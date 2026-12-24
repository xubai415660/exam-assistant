use crate::bridge::BridgeService;
use crate::db::Database;
use crate::models::catalog::fetch_remote_models;
use crate::models::router::{run_vision_test, VisionTestResult};
use crate::models::store::{
    delete_model, delete_provider, get_active_route, get_provider, list_providers,
    merge_fetched_models, resolve_route_target, reveal_provider_api_key, set_active_route,
    upsert_model, upsert_provider, ActiveRouteConfig, FetchModelsResult, KeyringSecretStore,
    ModelItem, ModelUpsertPayload, ProviderItem, ProviderUpsertPayload, RouteSlot,
};
use crate::models::ModelService;
use serde::Serialize;
use tauri::{AppHandle, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMutationResponse {
    pub provider: ProviderItem,
    pub config_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelMutationResponse {
    pub model: ModelItem,
    pub config_version: i64,
}

#[tauri::command]
pub fn provider_list(db: State<'_, Database>) -> Result<Vec<ProviderItem>, String> {
    list_providers(&db, &KeyringSecretStore)
}

#[tauri::command]
pub fn provider_upsert(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    payload: ProviderUpsertPayload,
    api_key: Option<String>,
) -> Result<ProviderMutationResponse, String> {
    let (provider, config_version) = upsert_provider(&db, &KeyringSecretStore, payload, api_key)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(ProviderMutationResponse {
        provider,
        config_version,
    })
}

#[tauri::command]
pub fn provider_delete(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    id: String,
) -> Result<i64, String> {
    let ver = delete_provider(&db, &KeyringSecretStore, &id)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(ver)
}

#[tauri::command]
pub fn provider_reveal_key(db: State<'_, Database>, id: String) -> Result<String, String> {
    reveal_provider_api_key(&db, &KeyringSecretStore, &id)
}

#[tauri::command]
pub async fn provider_fetch_models(
    app: AppHandle,
    db: State<'_, Database>,
    model_svc: State<'_, ModelService>,
    bridge: State<'_, BridgeService>,
    provider_id: String,
) -> Result<FetchModelsResult, String> {
    let provider = get_provider(&db, &KeyringSecretStore, &provider_id)?;
    let api_key = reveal_provider_api_key(&db, &KeyringSecretStore, &provider_id)?;
    if api_key.trim().is_empty() {
        return Err(format!("供应商「{}」尚未配置 API Key，请先填写并保存。", provider.name));
    }
    let (used_url, entries) = fetch_remote_models(
        &model_svc.client,
        &provider.endpoint,
        &provider.protocol,
        &api_key,
        &provider.extra_headers,
    )
    .await?;
    let fetched_count = entries.len();
    let (added_count, models, config_version) = merge_fetched_models(&db, &provider_id, &entries)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(FetchModelsResult {
        provider_id,
        used_url,
        fetched_count,
        added_count,
        config_version,
        models,
    })
}

#[tauri::command]
pub fn model_upsert(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    payload: ModelUpsertPayload,
) -> Result<ModelMutationResponse, String> {
    let (model, config_version) = upsert_model(&db, payload)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(ModelMutationResponse {
        model,
        config_version,
    })
}

#[tauri::command]
pub fn model_delete(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    id: String,
) -> Result<i64, String> {
    let ver = delete_model(&db, &id)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(ver)
}

#[tauri::command]
pub fn route_get_active(db: State<'_, Database>) -> Result<ActiveRouteConfig, String> {
    get_active_route(&db)
}

#[tauri::command]
pub fn route_set_active(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    primary: RouteSlot,
    backup_enabled: bool,
    backup: Option<RouteSlot>,
) -> Result<ActiveRouteConfig, String> {
    let active = set_active_route(&db, primary, backup_enabled, backup)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(active)
}

#[tauri::command]
pub async fn route_test_vision(
    db: State<'_, Database>,
    model_svc: State<'_, ModelService>,
    target: String,
    slot_override: Option<RouteSlot>,
) -> Result<VisionTestResult, String> {
    let label = if target == "backup" {
        "backup"
    } else {
        "primary"
    };
    let slot = if let Some(ov) = slot_override {
        ov
    } else {
        let active = get_active_route(&db)?;
        if label == "backup" {
            active
                .backup
                .ok_or_else(|| "尚未配置备线供应商与模型".to_string())?
        } else {
            active.primary
        }
    };

    let resolved = resolve_route_target(&db, &KeyringSecretStore, &slot)?;
    Ok(run_vision_test(&model_svc.client, &db, label, &resolved, &model_svc.policy).await)
}
