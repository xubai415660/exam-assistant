use crate::db::Database;
use crate::models::catalog::{
    chat_url, known_vision, match_pricing_preset, normalize_effort, normalize_image_detail,
    parse_endpoint, reasoning_hint, vision_hint, vision_order, FetchedModelEntry,
};
use crate::vault;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub trait SecretStore: Send + Sync {
    fn get_secret(&self, account: &str) -> Result<Option<String>, String>;
    fn set_secret(&self, account: &str, secret: &str) -> Result<(), String>;
    fn delete_secret(&self, account: &str) -> Result<(), String>;
}

pub struct KeyringSecretStore;

impl SecretStore for KeyringSecretStore {
    fn get_secret(&self, account: &str) -> Result<Option<String>, String> {
        vault::get_secret(account)
    }

    fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {
        vault::set_secret(account, secret)
    }

    fn delete_secret(&self, account: &str) -> Result<(), String> {
        vault::delete_secret(account)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelItem {
    pub id: String,
    pub provider_id: String,
    pub model_id: String,
    pub display_name: String,
    pub supports_vision: Option<bool>,
    pub vision_inferred: bool,
    pub supports_reasoning: bool,
    pub context_window: Option<i64>,
    pub price_currency: String,
    pub input_price_per_m: Option<f64>,
    pub output_price_per_m: Option<f64>,
    pub cache_read_price_per_m: Option<f64>,
    pub cache_write_price_per_m: Option<f64>,
    pub is_custom: bool,
    pub enabled: bool,
    pub last_tested_at: Option<i64>,
    pub last_test_latency_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderItem {
    pub id: String,
    pub name: String,
    pub preset_type: String,
    pub protocol: String,
    pub endpoint: String,
    pub resolved_chat_url: String,
    pub keyring_ref: String,
    pub icon_key: String,
    pub extra_headers: HashMap<String, String>,
    pub enabled: bool,
    pub sort_order: i32,
    pub has_key: bool,
    pub masked_api_key: String,
    pub models: Vec<ModelItem>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUpsertPayload {
    pub id: Option<String>,
    pub name: String,
    pub preset_type: Option<String>,
    pub protocol: String,
    pub endpoint: String,
    pub icon_key: Option<String>,
    pub extra_headers: Option<HashMap<String, String>>,
    pub enabled: Option<bool>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelUpsertPayload {
    pub id: Option<String>,
    pub provider_id: String,
    pub model_id: String,
    pub display_name: Option<String>,
    pub supports_vision: Option<bool>,
    pub supports_reasoning: Option<bool>,
    pub context_window: Option<i64>,
    pub price_currency: Option<String>,
    pub input_price_per_m: Option<f64>,
    pub output_price_per_m: Option<f64>,
    pub cache_read_price_per_m: Option<f64>,
    pub cache_write_price_per_m: Option<f64>,
    pub is_custom: Option<bool>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RouteSlot {
    pub provider_id: String,
    pub model_id: String,
    #[serde(default)]
    pub reasoning_effort: String,
    #[serde(default = "default_image_detail")]
    pub image_detail: String,
}

fn default_image_detail() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRouteConfig {
    pub primary: RouteSlot,
    pub backup_enabled: bool,
    pub backup: Option<RouteSlot>,
    #[serde(default)]
    pub config_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchModelsResult {
    pub provider_id: String,
    pub used_url: String,
    pub fetched_count: usize,
    pub added_count: usize,
    pub config_version: i64,
    pub models: Vec<ModelItem>,
}

#[derive(Debug, Clone)]
pub struct ResolvedRouteTarget {
    pub provider_id: String,
    pub provider_name: String,
    pub protocol: String,
    pub endpoint: String,
    pub api_key: String,
    pub extra_headers: HashMap<String, String>,
    pub model_id: String,
    pub reasoning_effort: String,
    pub image_detail: String,
    pub pricing: Option<ModelPricingRow>,
}

#[derive(Debug, Clone)]
pub struct ModelPricingRow {
    pub currency: String,
    pub input_price_per_m: Option<f64>,
    pub output_price_per_m: Option<f64>,
    pub cache_read_price_per_m: Option<f64>,
    pub cache_write_price_per_m: Option<f64>,
}

pub fn get_config_version(db: &Database) -> i64 {
    db.get_setting("config_version")
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(1)
}

pub fn bump_config_version(db: &Database) -> Result<i64, String> {
    db.with_conn(|conn| {
        let current: i64 = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'config_version'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("读取配置版本失败: {e}"))?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(1);
        let next = current + 1;
        let now = Utc::now().timestamp_millis();
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at) VALUES ('config_version', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![next.to_string(), now],
        )
        .map_err(|e| format!("递增配置版本失败: {e}"))?;
        Ok(next)
    })
}

pub fn get_fx_rate(db: &Database) -> f64 {
    db.get_setting("fx_rate_usd_cny")
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|r| r.is_finite() && *r > 0.0)
        .unwrap_or(7.2)
}

fn map_model_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ModelItem> {
    let model_id: String = row.get(2)?;
    let supports_vision: Option<bool> = row.get::<_, Option<i32>>(4)?.map(|v| v != 0);
    let vision_inferred = supports_vision.is_none() && vision_hint(&model_id);
    Ok(ModelItem {
        id: row.get(0)?,
        provider_id: row.get(1)?,
        model_id,
        display_name: row.get(3)?,
        supports_vision,
        vision_inferred,
        supports_reasoning: row.get::<_, Option<i32>>(5)?.unwrap_or(0) != 0,
        context_window: row.get(6)?,
        price_currency: row.get(7)?,
        input_price_per_m: row.get(8)?,
        output_price_per_m: row.get(9)?,
        cache_read_price_per_m: row.get(10)?,
        cache_write_price_per_m: row.get(11)?,
        is_custom: row.get::<_, i32>(12)? != 0,
        enabled: row.get::<_, i32>(13)? != 0,
        last_tested_at: row.get(14)?,
        last_test_latency_ms: row.get(15)?,
    })
}

fn load_models_by_provider(
    conn: &rusqlite::Connection,
    provider_id: Option<&str>,
) -> Result<HashMap<String, Vec<ModelItem>>, String> {
    let mut grouped: HashMap<String, Vec<ModelItem>> = HashMap::new();
    let sql = if provider_id.is_some() {
        "SELECT id, provider_id, model_id, display_name, supports_vision, supports_reasoning,
                context_window, price_currency, input_price_per_m, output_price_per_m,
                cache_read_price_per_m, cache_write_price_per_m, is_custom, enabled,
                last_tested_at, last_test_latency_ms
         FROM models WHERE provider_id = ?1"
    } else {
        "SELECT id, provider_id, model_id, display_name, supports_vision, supports_reasoning,
                context_window, price_currency, input_price_per_m, output_price_per_m,
                cache_read_price_per_m, cache_write_price_per_m, is_custom, enabled,
                last_tested_at, last_test_latency_ms
         FROM models"
    };

    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| format!("查询模型表失败: {e}"))?;

    let rows = if let Some(pid) = provider_id {
        stmt.query_map(params![pid], map_model_row)
            .map_err(|e| format!("读取模型列表失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
    } else {
        stmt.query_map([], map_model_row)
            .map_err(|e| format!("读取模型列表失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
    }
    .map_err(|e| format!("解析模型记录失败: {e}"))?;

    for item in rows {
        grouped
            .entry(item.provider_id.clone())
            .or_default()
            .push(item);
    }
    for list in grouped.values_mut() {
        list.sort_by(|a, b| {
            vision_order(&a.model_id, a.supports_vision)
                .cmp(&vision_order(&b.model_id, b.supports_vision))
                .then_with(|| b.is_custom.cmp(&a.is_custom))
                .then_with(|| {
                    a.model_id
                        .to_ascii_lowercase()
                        .cmp(&b.model_id.to_ascii_lowercase())
                })
        });
    }
    Ok(grouped)
}

pub fn list_providers(db: &Database, secrets: &dyn SecretStore) -> Result<Vec<ProviderItem>, String> {
    let raw_providers = db.with_conn(|conn| {
        let mut models_map = load_models_by_provider(conn, None)?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, preset_type, protocol, endpoint, keyring_ref, icon_key,
                        extra_headers_json, enabled, sort_order, created_at, updated_at
                 FROM providers
                 ORDER BY sort_order ASC, created_at ASC",
            )
            .map_err(|e| format!("查询供应商列表失败: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let protocol: String = row.get(3)?;
                let endpoint: String = row.get(4)?;
                let headers_raw: String = row.get::<_, Option<String>>(7)?.unwrap_or_else(|| "{}".into());
                let extra_headers: HashMap<String, String> =
                    serde_json::from_str(&headers_raw).unwrap_or_default();
                let resolved_chat_url = chat_url(&endpoint, &protocol);
                Ok((
                    id,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    protocol,
                    endpoint,
                    resolved_chat_url,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?.unwrap_or_else(|| "custom".into()),
                    extra_headers,
                    row.get::<_, i32>(8)? != 0,
                    row.get::<_, i32>(9)?,
                    row.get::<_, i64>(10)?,
                    row.get::<_, i64>(11)?,
                ))
            })
            .map_err(|e| format!("读取供应商失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("解析供应商失败: {e}"))?;

        let mut list = Vec::with_capacity(rows.len());
        for (
            id,
            name,
            preset_type,
            protocol,
            endpoint,
            resolved_chat_url,
            keyring_ref,
            icon_key,
            extra_headers,
            enabled,
            sort_order,
            created_at,
            updated_at,
        ) in rows
        {
            let models = models_map.remove(&id).unwrap_or_default();
            list.push((
                id,
                name,
                preset_type,
                protocol,
                endpoint,
                resolved_chat_url,
                keyring_ref,
                icon_key,
                extra_headers,
                enabled,
                sort_order,
                models,
                created_at,
                updated_at,
            ));
        }
        Ok(list)
    })?;

    let mut out = Vec::with_capacity(raw_providers.len());
    for (
        id,
        name,
        preset_type,
        protocol,
        endpoint,
        resolved_chat_url,
        keyring_ref,
        icon_key,
        extra_headers,
        enabled,
        sort_order,
        models,
        created_at,
        updated_at,
    ) in raw_providers
    {
        let secret = secrets.get_secret(&keyring_ref).ok().flatten().unwrap_or_default();
        let has_key = !secret.trim().is_empty();
        let masked_api_key = if has_key {
            vault::mask_secret(&secret)
        } else {
            String::new()
        };
        out.push(ProviderItem {
            id,
            name,
            preset_type,
            protocol,
            endpoint,
            resolved_chat_url,
            keyring_ref,
            icon_key,
            extra_headers,
            enabled,
            sort_order,
            has_key,
            masked_api_key,
            models,
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

pub fn get_provider(
    db: &Database,
    secrets: &dyn SecretStore,
    provider_id: &str,
) -> Result<ProviderItem, String> {
    list_providers(db, secrets)?
        .into_iter()
        .find(|p| p.id == provider_id)
        .ok_or_else(|| format!("未找到供应商: {provider_id}"))
}

pub fn upsert_provider(
    db: &Database,
    secrets: &dyn SecretStore,
    payload: ProviderUpsertPayload,
    api_key: Option<String>,
) -> Result<(ProviderItem, i64), String> {
    let name = payload.name.trim().to_string();
    if name.is_empty() {
        return Err("供应商名称不能为空".to_string());
    }
    let endpoint = payload.endpoint.trim().to_string();
    if parse_endpoint(&endpoint).is_none() {
        return Err("API 接口地址格式无效（请使用 http:// 或 https:// 地址）".to_string());
    }
    let protocol = match payload.protocol.trim() {
        "anthropic" => "anthropic".to_string(),
        "gemini" => "gemini".to_string(),
        _ => "openai_compatible".to_string(),
    };
    let now = Utc::now().timestamp_millis();

    let id = payload
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            let short = uuid::Uuid::new_v4().simple().to_string();
            format!("custom-{}", &short[..8])
        });
    let keyring_ref = format!("provider:{id}");

    // 先处理钥匙串写入/清空，严禁将明文密钥写入 SQLite
    if let Some(raw_key) = api_key {
        let trimmed = raw_key.trim();
        if trimmed.is_empty() {
            secrets.delete_secret(&keyring_ref)?;
        } else {
            secrets.set_secret(&keyring_ref, trimmed)?;
        }
    }

    let extra_headers_json =
        serde_json::to_string(&payload.extra_headers.unwrap_or_default()).unwrap_or_else(|_| "{}".into());

    db.with_conn(|conn| {
        let exists: bool = conn
            .query_row("SELECT 1 FROM providers WHERE id = ?1", params![id], |_| Ok(true))
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);

        if exists {
            conn.execute(
                "UPDATE providers
                 SET name = ?2,
                     protocol = ?3,
                     endpoint = ?4,
                     icon_key = COALESCE(?5, icon_key),
                     extra_headers_json = ?6,
                     enabled = COALESCE(?7, enabled),
                     sort_order = COALESCE(?8, sort_order),
                     updated_at = ?9
                 WHERE id = ?1",
                params![
                    id,
                    name,
                    protocol,
                    endpoint,
                    payload.icon_key,
                    extra_headers_json,
                    payload.enabled.map(|b| if b { 1 } else { 0 }),
                    payload.sort_order,
                    now
                ],
            )
            .map_err(|e| format!("更新供应商失败: {e}"))?;
        } else {
            let preset_type = payload
                .preset_type
                .unwrap_or_else(|| "compatible".to_string());
            let icon_key = payload.icon_key.unwrap_or_else(|| "custom".to_string());
            let enabled = if payload.enabled.unwrap_or(true) { 1 } else { 0 };
            let sort_order = payload.sort_order.unwrap_or(100);
            conn.execute(
                "INSERT INTO providers (
                    id, name, preset_type, protocol, endpoint, keyring_ref, icon_key,
                    extra_headers_json, enabled, sort_order, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                params![
                    id,
                    name,
                    preset_type,
                    protocol,
                    endpoint,
                    keyring_ref,
                    icon_key,
                    extra_headers_json,
                    enabled,
                    sort_order,
                    now
                ],
            )
            .map_err(|e| format!("新增供应商失败: {e}"))?;
        }
        Ok(())
    })?;

    let version = bump_config_version(db)?;
    let item = get_provider(db, secrets, &id)?;
    Ok((item, version))
}

pub fn delete_provider(
    db: &Database,
    secrets: &dyn SecretStore,
    provider_id: &str,
) -> Result<i64, String> {
    let keyring_ref = db.with_conn(|conn| {
        let kref: Option<String> = conn
            .query_row(
                "SELECT keyring_ref FROM providers WHERE id = ?1",
                params![provider_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(kref) = kref else {
            return Err(format!("供应商不存在: {provider_id}"));
        };
        conn.execute("DELETE FROM providers WHERE id = ?1", params![provider_id])
            .map_err(|e| format!("删除供应商失败: {e}"))?;
        Ok(kref)
    })?;

    let _ = secrets.delete_secret(&keyring_ref);

    // 若生效路由指向了被删供应商，重置对应槽位
    let mut route = get_active_route(db)?;
    let mut route_changed = false;
    if route.primary.provider_id == provider_id {
        route.primary.provider_id.clear();
        route.primary.model_id.clear();
        route_changed = true;
    }
    if route
        .backup
        .as_ref()
        .map(|b| b.provider_id == provider_id)
        .unwrap_or(false)
    {
        route.backup_enabled = false;
        route.backup = None;
        route_changed = true;
    }
    if route_changed {
        let _ = save_active_route_raw(db, &route);
    }

    bump_config_version(db)
}

pub fn reveal_provider_api_key(
    db: &Database,
    secrets: &dyn SecretStore,
    provider_id: &str,
) -> Result<String, String> {
    let keyring_ref: String = db.with_conn(|conn| {
        conn.query_row(
            "SELECT keyring_ref FROM providers WHERE id = ?1",
            params![provider_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("供应商不存在: {provider_id}"))
    })?;
    Ok(secrets.get_secret(&keyring_ref)?.unwrap_or_default())
}

pub fn upsert_model(db: &Database, payload: ModelUpsertPayload) -> Result<(ModelItem, i64), String> {
    let provider_id = payload.provider_id.trim().to_string();
    let model_id = payload.model_id.trim().to_string();
    if provider_id.is_empty() || model_id.is_empty() {
        return Err("供应商 ID 与模型 ID 均不能为空".to_string());
    }
    let currency = match payload.price_currency.as_deref() {
        Some("CNY") => "CNY".to_string(),
        _ => "USD".to_string(),
    };

    let item = db.with_conn(|conn| {
        let existing_id: Option<String> = if let Some(ref explicit_id) = payload.id {
            conn.query_row(
                "SELECT id FROM models WHERE id = ?1",
                params![explicit_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            conn.query_row(
                "SELECT id FROM models WHERE provider_id = ?1 AND model_id = ?2",
                params![provider_id, model_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        };

        let display_name = payload
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| model_id.clone());

        let supports_vision_db = payload.supports_vision.map(|b| if b { 1 } else { 0 });
        let supports_reasoning_db = if payload
            .supports_reasoning
            .unwrap_or_else(|| reasoning_hint(&model_id))
        {
            1
        } else {
            0
        };
        let enabled_db = if payload.enabled.unwrap_or(true) { 1 } else { 0 };

        let row_id = if let Some(id) = existing_id {
            conn.execute(
                "UPDATE models
                 SET model_id = ?2,
                     display_name = ?3,
                     supports_vision = ?4,
                     supports_reasoning = ?5,
                     context_window = ?6,
                     price_currency = ?7,
                     input_price_per_m = ?8,
                     output_price_per_m = ?9,
                     cache_read_price_per_m = ?10,
                     cache_write_price_per_m = ?11,
                     enabled = ?12
                 WHERE id = ?1",
                params![
                    id,
                    model_id,
                    display_name,
                    supports_vision_db,
                    supports_reasoning_db,
                    payload.context_window,
                    currency,
                    payload.input_price_per_m,
                    payload.output_price_per_m,
                    payload.cache_read_price_per_m,
                    payload.cache_write_price_per_m,
                    enabled_db
                ],
            )
            .map_err(|e| format!("更新模型配置失败: {e}"))?;
            id
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            let preset = match_pricing_preset(&model_id);
            let final_currency = if payload.price_currency.is_some() {
                currency
            } else {
                preset
                    .as_ref()
                    .map(|p| p.currency.to_string())
                    .unwrap_or_else(|| "USD".to_string())
            };
            let p_in = payload
                .input_price_per_m
                .or_else(|| preset.as_ref().map(|p| p.input_price_per_m));
            let p_out = payload
                .output_price_per_m
                .or_else(|| preset.as_ref().map(|p| p.output_price_per_m));
            let p_cr = payload
                .cache_read_price_per_m
                .or_else(|| preset.as_ref().and_then(|p| p.cache_read_price_per_m));
            let p_cw = payload
                .cache_write_price_per_m
                .or_else(|| preset.as_ref().and_then(|p| p.cache_write_price_per_m));
            let final_vision = payload
                .supports_vision
                .or_else(|| known_vision(&model_id))
                .map(|b| if b { 1 } else { 0 });
            let is_custom_db = if payload.is_custom.unwrap_or(true) { 1 } else { 0 };

            conn.execute(
                "INSERT INTO models (
                    id, provider_id, model_id, display_name, supports_vision, supports_reasoning,
                    context_window, price_currency, input_price_per_m, output_price_per_m,
                    cache_read_price_per_m, cache_write_price_per_m, is_custom, enabled
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    new_id,
                    provider_id,
                    model_id,
                    display_name,
                    final_vision,
                    supports_reasoning_db,
                    payload.context_window,
                    final_currency,
                    p_in,
                    p_out,
                    p_cr,
                    p_cw,
                    is_custom_db,
                    enabled_db
                ],
            )
            .map_err(|e| format!("添加模型失败: {e}"))?;
            new_id
        };

        conn.query_row(
            "SELECT id, provider_id, model_id, display_name, supports_vision, supports_reasoning,
                    context_window, price_currency, input_price_per_m, output_price_per_m,
                    cache_read_price_per_m, cache_write_price_per_m, is_custom, enabled,
                    last_tested_at, last_test_latency_ms
             FROM models WHERE id = ?1",
            params![row_id],
            map_model_row,
        )
        .map_err(|e| format!("读回模型记录失败: {e}"))
    })?;

    let version = bump_config_version(db)?;
    Ok((item, version))
}

pub fn delete_model(db: &Database, id: &str) -> Result<i64, String> {
    db.with_conn(|conn| {
        let affected = conn
            .execute("DELETE FROM models WHERE id = ?1", params![id])
            .map_err(|e| format!("删除模型失败: {e}"))?;
        if affected == 0 {
            return Err(format!("模型不存在: {id}"));
        }
        Ok(())
    })?;
    bump_config_version(db)
}

pub fn merge_fetched_models(
    db: &Database,
    provider_id: &str,
    entries: &[FetchedModelEntry],
) -> Result<(usize, Vec<ModelItem>, i64), String> {
    let (added, models) = db.with_conn(|conn| {
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启模型同步事务失败: {e}"))?;
        let mut added_count = 0usize;

        for entry in entries {
            let existing: Option<(String, Option<i32>, Option<i64>)> = tx
                .query_row(
                    "SELECT id, supports_vision, context_window FROM models WHERE provider_id = ?1 AND model_id = ?2",
                    params![provider_id, entry.id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            if let Some((row_id, existing_vision, existing_ctx)) = existing {
                // 保留用户已实测/手动锁定的 supports_vision 与价格，只补充缺失元数据
                let next_vision = existing_vision.or_else(|| entry.supports_vision.map(|b| if b { 1 } else { 0 }));
                let next_ctx = existing_ctx.or(entry.context_window);
                tx.execute(
                    "UPDATE models
                     SET supports_vision = ?2,
                         supports_reasoning = CASE WHEN supports_reasoning = 1 THEN 1 ELSE ?3 END,
                         context_window = ?4
                     WHERE id = ?1",
                    params![
                        row_id,
                        next_vision,
                        if entry.supports_reasoning { 1 } else { 0 },
                        next_ctx
                    ],
                )
                .map_err(|e| format!("更新拉取模型元数据失败: {e}"))?;
            } else {
                let new_id = uuid::Uuid::new_v4().to_string();
                let preset = match_pricing_preset(&entry.id);
                let currency = preset.as_ref().map(|p| p.currency).unwrap_or("USD");
                let display_name = preset
                    .as_ref()
                    .map(|p| p.label.to_string())
                    .unwrap_or_else(|| entry.id.clone());
                let vision_db = entry.supports_vision.map(|b| if b { 1 } else { 0 });

                tx.execute(
                    "INSERT INTO models (
                        id, provider_id, model_id, display_name, supports_vision, supports_reasoning,
                        context_window, price_currency, input_price_per_m, output_price_per_m,
                        cache_read_price_per_m, cache_write_price_per_m, is_custom, enabled
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, 1)",
                    params![
                        new_id,
                        provider_id,
                        entry.id,
                        display_name,
                        vision_db,
                        if entry.supports_reasoning { 1 } else { 0 },
                        entry.context_window,
                        currency,
                        preset.as_ref().map(|p| p.input_price_per_m),
                        preset.as_ref().map(|p| p.output_price_per_m),
                        preset.as_ref().and_then(|p| p.cache_read_price_per_m),
                        preset.as_ref().and_then(|p| p.cache_write_price_per_m),
                    ],
                )
                .map_err(|e| format!("写入拉取模型失败: {e}"))?;
                added_count += 1;
            }
        }

        tx.commit().map_err(|e| format!("提交模型同步事务失败: {e}"))?;
        let mut map = load_models_by_provider(conn, Some(provider_id))?;
        Ok((added_count, map.remove(provider_id).unwrap_or_default()))
    })?;

    let version = bump_config_version(db)?;
    Ok((added, models, version))
}

pub fn update_model_test_result(
    db: &Database,
    provider_id: &str,
    model_id: &str,
    supports_vision: Option<bool>,
    latency_ms: i64,
) -> Result<(), String> {
    let now = Utc::now().timestamp_millis();
    db.with_conn(|conn| {
        let vision_db = supports_vision.map(|b| if b { 1 } else { 0 });
        conn.execute(
            "UPDATE models
             SET supports_vision = COALESCE(?3, supports_vision),
                 last_tested_at = ?4,
                 last_test_latency_ms = ?5
             WHERE provider_id = ?1 AND model_id = ?2",
            params![provider_id, model_id, vision_db, now, latency_ms],
        )
        .map_err(|e| format!("回写模型测速结果失败: {e}"))?;
        Ok(())
    })
}

fn save_active_route_raw(db: &Database, route: &ActiveRouteConfig) -> Result<(), String> {
    let raw = serde_json::to_string(route).map_err(|e| format!("序列化路由配置失败: {e}"))?;
    db.set_setting("active_route", &raw)
}

pub fn get_active_route(db: &Database) -> Result<ActiveRouteConfig, String> {
    let version = get_config_version(db);
    let stored = db.get_setting("active_route")?;
    if let Some(raw) = stored {
        if let Ok(mut parsed) = serde_json::from_str::<ActiveRouteConfig>(&raw) {
            parsed.primary.reasoning_effort = normalize_effort(&parsed.primary.reasoning_effort).to_string();
            parsed.primary.image_detail = normalize_image_detail(&parsed.primary.image_detail).to_string();
            if let Some(ref mut b) = parsed.backup {
                b.reasoning_effort = normalize_effort(&b.reasoning_effort).to_string();
                b.image_detail = normalize_image_detail(&b.image_detail).to_string();
            }
            parsed.config_version = version;
            return Ok(parsed);
        }
    }
    Ok(ActiveRouteConfig {
        primary: RouteSlot {
            provider_id: "qwen".to_string(),
            model_id: "qwen3-vl-plus".to_string(),
            reasoning_effort: String::new(),
            image_detail: "auto".to_string(),
        },
        backup_enabled: false,
        backup: Some(RouteSlot {
            provider_id: "gemini".to_string(),
            model_id: "gemini-2.5-flash".to_string(),
            reasoning_effort: String::new(),
            image_detail: "auto".to_string(),
        }),
        config_version: version,
    })
}

pub fn set_active_route(
    db: &Database,
    mut primary: RouteSlot,
    backup_enabled: bool,
    mut backup: Option<RouteSlot>,
) -> Result<ActiveRouteConfig, String> {
    primary.provider_id = primary.provider_id.trim().to_string();
    primary.model_id = primary.model_id.trim().to_string();
    primary.reasoning_effort = normalize_effort(&primary.reasoning_effort).to_string();
    primary.image_detail = normalize_image_detail(&primary.image_detail).to_string();

    if let Some(ref mut b) = backup {
        b.provider_id = b.provider_id.trim().to_string();
        b.model_id = b.model_id.trim().to_string();
        b.reasoning_effort = normalize_effort(&b.reasoning_effort).to_string();
        b.image_detail = normalize_image_detail(&b.image_detail).to_string();
    }

    let mut cfg = ActiveRouteConfig {
        primary,
        backup_enabled,
        backup,
        config_version: get_config_version(db),
    };
    save_active_route_raw(db, &cfg)?;
    cfg.config_version = bump_config_version(db)?;
    Ok(cfg)
}

pub fn resolve_route_target(
    db: &Database,
    secrets: &dyn SecretStore,
    slot: &RouteSlot,
) -> Result<ResolvedRouteTarget, String> {
    if slot.provider_id.trim().is_empty() || slot.model_id.trim().is_empty() {
        return Err("请先选择供应商与模型".to_string());
    }

    let (provider_name, protocol, endpoint, keyring_ref, extra_headers, pricing) = db.with_conn(|conn| {
        let p = conn
            .query_row(
                "SELECT name, protocol, endpoint, keyring_ref, extra_headers_json FROM providers WHERE id = ?1",
                params![slot.provider_id],
                |r| {
                    let headers_raw: String = r.get::<_, Option<String>>(4)?.unwrap_or_else(|| "{}".into());
                    let extra_headers: HashMap<String, String> =
                        serde_json::from_str(&headers_raw).unwrap_or_default();
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        extra_headers,
                    ))
                },
            )
            .optional()
            .map_err(|e| format!("查询供应商配置失败: {e}"))?
            .ok_or_else(|| format!("未找到供应商: {}", slot.provider_id))?;

        let pricing = conn
            .query_row(
                "SELECT price_currency, input_price_per_m, output_price_per_m,
                        cache_read_price_per_m, cache_write_price_per_m
                 FROM models WHERE provider_id = ?1 AND model_id = ?2",
                params![slot.provider_id, slot.model_id],
                |r| {
                    Ok(ModelPricingRow {
                        currency: r.get(0)?,
                        input_price_per_m: r.get(1)?,
                        output_price_per_m: r.get(2)?,
                        cache_read_price_per_m: r.get(3)?,
                        cache_write_price_per_m: r.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("查询模型单价失败: {e}"))?;

        Ok((p.0, p.1, p.2, p.3, p.4, pricing))
    })?;

    if parse_endpoint(&endpoint).is_none() {
        return Err(format!("供应商「{provider_name}」接口地址无效"));
    }

    let api_key = secrets
        .get_secret(&keyring_ref)?
        .unwrap_or_default()
        .trim()
        .to_string();
    if api_key.is_empty() {
        return Err(format!("供应商「{provider_name}」尚未配置 API Key"));
    }

    Ok(ResolvedRouteTarget {
        provider_id: slot.provider_id.clone(),
        provider_name,
        protocol,
        endpoint,
        api_key,
        extra_headers,
        model_id: slot.model_id.clone(),
        reasoning_effort: normalize_effort(&slot.reasoning_effort).to_string(),
        image_detail: normalize_image_detail(&slot.image_detail).to_string(),
        pricing,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct MemorySecretStore {
        map: Mutex<HashMap<String, String>>,
    }

    impl MemorySecretStore {
        fn new() -> Self {
            Self {
                map: Mutex::new(HashMap::new()),
            }
        }
    }

    impl SecretStore for MemorySecretStore {
        fn get_secret(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.map.lock().unwrap().get(account).cloned())
        }
        fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {
            self.map
                .lock()
                .unwrap()
                .insert(account.to_string(), secret.to_string());
            Ok(())
        }
        fn delete_secret(&self, account: &str) -> Result<(), String> {
            self.map.lock().unwrap().remove(account);
            Ok(())
        }
    }

    #[test]
    fn provider_model_crud_keyring_masking_and_config_version_bump() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lucid_models_store_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();
        let secrets = MemorySecretStore::new();

        let initial_ver = get_config_version(&db);
        assert_eq!(initial_ver, 1);

        let presets = list_providers(&db, &secrets).unwrap();
        assert_eq!(presets.len(), 7);
        let qwen = presets.iter().find(|p| p.id == "qwen").unwrap();
        assert!(qwen.models.iter().any(|m| m.model_id == "qwen3-vl-plus"));

        // 新增自定义供应商并写入秘密存储
        let raw_secret = "sk-test-secret-99887766";
        let (created, v2) = upsert_provider(
            &db,
            &secrets,
            ProviderUpsertPayload {
                id: None,
                name: "测试中转站".to_string(),
                preset_type: Some("compatible".to_string()),
                protocol: "openai_compatible".to_string(),
                endpoint: "https://relay.example.com".to_string(),
                icon_key: None,
                extra_headers: None,
                enabled: Some(true),
                sort_order: Some(90),
            },
            Some(raw_secret.to_string()),
        )
        .unwrap();
        assert_eq!(v2, initial_ver + 1);
        assert!(created.has_key);
        assert_eq!(created.masked_api_key, "sk-t••••7766");
        assert_eq!(created.resolved_chat_url, "https://relay.example.com/v1/chat/completions");
        assert_eq!(
            reveal_provider_api_key(&db, &secrets, &created.id).unwrap(),
            raw_secret
        );

        // 校验明文 API Key 绝未写入 SQLite providers 表
        let db_dump: String = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT name || endpoint || keyring_ref || extra_headers_json FROM providers WHERE id = ?1",
                    params![created.id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap();
        assert!(!db_dump.contains(raw_secret));

        // 新增自定义模型并更新单价
        let (model, v3) = upsert_model(
            &db,
            ModelUpsertPayload {
                id: None,
                provider_id: created.id.clone(),
                model_id: "my-vision-pro".to_string(),
                display_name: Some("My Vision Pro".to_string()),
                supports_vision: Some(true),
                supports_reasoning: Some(true),
                context_window: Some(128_000),
                price_currency: Some("CNY".to_string()),
                input_price_per_m: Some(1.5),
                output_price_per_m: Some(4.5),
                cache_read_price_per_m: Some(0.15),
                cache_write_price_per_m: Some(1.8),
                is_custom: Some(true),
                enabled: Some(true),
            },
        )
        .unwrap();
        assert_eq!(v3, v2 + 1);
        assert_eq!(model.input_price_per_m, Some(1.5));
        assert_eq!(model.cache_write_price_per_m, Some(1.8));

        // 切换生效路由递增 configVersion
        let route_cfg = set_active_route(
            &db,
            RouteSlot {
                provider_id: created.id.clone(),
                model_id: model.model_id.clone(),
                reasoning_effort: "low".to_string(),
                image_detail: "high".to_string(),
            },
            true,
            Some(RouteSlot {
                provider_id: "qwen".to_string(),
                model_id: "qwen3-vl-plus".to_string(),
                reasoning_effort: "".to_string(),
                image_detail: "auto".to_string(),
            }),
        )
        .unwrap();
        assert_eq!(route_cfg.config_version, v3 + 1);
        assert!(route_cfg.backup_enabled);

        // 删除供应商同时清理密钥并递增版本
        let v5 = delete_provider(&db, &secrets, &created.id).unwrap();
        assert_eq!(v5, route_cfg.config_version + 1);
        assert_eq!(secrets.get_secret(&created.keyring_ref).unwrap(), None);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
