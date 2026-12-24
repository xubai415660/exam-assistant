pub mod banks;
pub mod bridge;
pub mod maintenance;
pub mod models;
pub mod receiver;
pub mod solve;
pub mod usage;

use crate::banks::list_banks;
use crate::bridge::BridgeService;
use crate::db::{Database, DbDiagnostics, DbSelfTestResult};
use crate::models::router::run_vision_test;
use crate::models::store::{get_active_route, resolve_route_target, KeyringSecretStore};
use crate::models::ModelService;
use crate::ocr::{
    capture_screen_and_ocr, check_accessibility_permission, check_screen_permission,
    open_accessibility_permission_settings, open_screen_permission_settings, run_sample_ocr_probe,
    AccessibilityPermissionStatus, OcrProbeResult, ScreenPermissionStatus,
};
use crate::receiver::ReceiverService;
use crate::vault::{run_roundtrip_probe, VaultRoundtripResult};
use crate::window::{
    hide_hud, open_mock_exam_window, set_hud_opacity, set_hud_protection, set_theme_mode, show_hud,
    snapshot_state, toggle_boss_key, toggle_hud, HudStateSnapshot, WindowController,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemDiagnostics {
    pub os: String,
    pub arch: String,
    pub app_version: String,
    pub db: DbDiagnostics,
    pub hud: HudStateSnapshot,
    pub screen_permission: ScreenPermissionStatus,
    pub accessibility_permission: AccessibilityPermissionStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudDisplayPayload {
    #[serde(default)]
    pub request_id: Option<u64>,
    #[serde(default)]
    pub record_id: Option<String>,
    pub status: String,
    pub answer: String,
    pub qtype: String,
    pub source_label: String,
    pub model: String,
    pub reason: String,
    pub question: String,
    pub latency_ms: u64,
    pub timestamp: i64,
    #[serde(default)]
    pub used_backup: Option<bool>,
}

#[tauri::command]
pub fn system_get_diagnostics(
    app: AppHandle,
    db: State<'_, Database>,
    win_ctrl: State<'_, WindowController>,
) -> Result<SystemDiagnostics, String> {
    Ok(SystemDiagnostics {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        app_version: app.package_info().version.to_string(),
        db: db.diagnostics()?,
        hud: snapshot_state(&app, &win_ctrl),
        screen_permission: check_screen_permission(),
        accessibility_permission: check_accessibility_permission(),
    })
}

#[tauri::command]
pub fn permission_open_accessibility() -> bool {
    open_accessibility_permission_settings()
}

#[tauri::command]
pub fn window_open_mock_exam(app: AppHandle) -> Result<(), String> {
    open_mock_exam_window(&app)
}

#[tauri::command]
pub fn window_set_theme(
    app: AppHandle,
    db: State<'_, Database>,
    win_ctrl: State<'_, WindowController>,
    mode: String,
) -> Result<HudStateSnapshot, String> {
    let normalized = match mode.as_str() {
        "light" => "light",
        "dark" => "dark",
        _ => "system",
    };
    db.set_setting("theme_mode", &serde_json::to_string(normalized).unwrap_or_else(|_| "\"system\"".into()))?;
    Ok(set_theme_mode(&app, &win_ctrl, normalized))
}

#[tauri::command]
pub fn window_hud_toggle(app: AppHandle, win_ctrl: State<'_, WindowController>) -> HudStateSnapshot {
    toggle_hud(&app, &win_ctrl)
}

#[tauri::command]
pub fn window_hud_show(app: AppHandle, win_ctrl: State<'_, WindowController>) -> HudStateSnapshot {
    show_hud(&app, &win_ctrl)
}

#[tauri::command]
pub fn window_hud_hide(app: AppHandle, win_ctrl: State<'_, WindowController>) -> HudStateSnapshot {
    hide_hud(&app, &win_ctrl)
}

#[tauri::command]
pub fn window_hud_set_protection(
    app: AppHandle,
    win_ctrl: State<'_, WindowController>,
    enabled: bool,
) -> HudStateSnapshot {
    set_hud_protection(&app, &win_ctrl, enabled)
}

#[tauri::command]
pub fn window_hud_set_opacity(
    app: AppHandle,
    win_ctrl: State<'_, WindowController>,
    alpha: f64,
) -> HudStateSnapshot {
    set_hud_opacity(&app, &win_ctrl, alpha)
}

#[tauri::command]
pub fn window_boss_toggle(app: AppHandle, win_ctrl: State<'_, WindowController>) -> HudStateSnapshot {
    toggle_boss_key(&app, &win_ctrl)
}

#[tauri::command]
pub fn hud_push_payload(
    app: AppHandle,
    win_ctrl: State<'_, WindowController>,
    payload: HudDisplayPayload,
    ensure_visible: Option<bool>,
) -> Result<HudStateSnapshot, String> {
    if ensure_visible.unwrap_or(true) {
        let _ = show_hud(&app, &win_ctrl);
    }
    app.emit("lucid:hud-payload", &payload)
        .map_err(|e| format!("推送浮窗内容失败: {e}"))?;
    Ok(snapshot_state(&app, &win_ctrl))
}

#[tauri::command]
pub fn permission_open_screen_capture() -> bool {
    open_screen_permission_settings()
}

#[tauri::command]
pub fn ocr_run_sample_probe(sample_text: Option<String>) -> OcrProbeResult {
    run_sample_ocr_probe(sample_text)
}

#[tauri::command]
pub fn ocr_capture_screen() -> OcrProbeResult {
    capture_screen_and_ocr()
}

#[tauri::command]
pub fn db_run_self_test(db: State<'_, Database>) -> Result<DbSelfTestResult, String> {
    db.run_self_test()
}

#[tauri::command]
pub fn vault_test_roundtrip(sample_secret: Option<String>) -> VaultRoundtripResult {
    run_roundtrip_probe(sample_secret)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheckItem {
    pub id: String,
    pub label: String,
    pub level: String,
    pub summary: String,
    pub detail: String,
    pub latency_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheckReport {
    pub overall: String,
    pub checked_at: i64,
    pub items: Vec<HealthCheckItem>,
}

/// 考前一键全链路体检：并发检查权限、防录屏浮窗、本地题库与主/备模型识图延迟
#[tauri::command]
pub async fn health_run_check(
    app: AppHandle,
    db: State<'_, Database>,
    win_ctrl: State<'_, WindowController>,
    model_svc: State<'_, ModelService>,
    bridge: State<'_, BridgeService>,
    receiver: State<'_, Arc<ReceiverService>>,
    test_models: Option<bool>,
) -> Result<HealthCheckReport, String> {
    let run_vision_probes = test_models.unwrap_or(true);
    let perm = check_screen_permission();
    let hud = snapshot_state(&app, &win_ctrl);
    let banks = list_banks(&db).unwrap_or_default();
    let active_route = get_active_route(&db)?;

    let mut items: Vec<HealthCheckItem> = Vec::with_capacity(6);

    // 1. 系统屏幕录制与快捷键权限
    items.push(HealthCheckItem {
        id: "permission".to_string(),
        label: "系统录屏与快捷键".to_string(),
        level: if perm.granted { "ok" } else { "error" }.to_string(),
        summary: if perm.granted {
            format!("权限正常 · {} 组快捷键", hud.registered_shortcuts.len())
        } else {
            "缺少屏幕录制权限".to_string()
        },
        detail: perm.detail,
        latency_ms: None,
    });

    // 2. 防录屏浮窗状态
    let hud_ok = hud.sharing_protected && hud.actual_sharing_type == 0;
    items.push(HealthCheckItem {
        id: "hud".to_string(),
        label: "防录屏浮窗保护".to_string(),
        level: if hud_ok { "ok" } else { "warn" }.to_string(),
        summary: if hud_ok {
            "系统级防录屏已生效".to_string()
        } else if !hud.sharing_protected {
            "防录屏保护已手动关闭".to_string()
        } else {
            format!("待验证（sharingType={}）", hud.actual_sharing_type)
        },
        detail: if hud_ok {
            "浮窗已开启不可捕获与非激活模式，点击交互不抢考场焦点".to_string()
        } else {
            "建议保持防录屏保护开启，避免录屏或共享屏幕暴露浮窗".to_string()
        },
        latency_ms: None,
    });

    // 3. 本地题库就绪态
    let enabled_banks: Vec<_> = banks.iter().filter(|b| b.enabled).collect();
    let enabled_questions: i64 = enabled_banks.iter().map(|b| b.total_count).sum();
    items.push(HealthCheckItem {
        id: "banks".to_string(),
        label: "本地题库索引".to_string(),
        level: if !enabled_banks.is_empty() {
            "ok"
        } else {
            "warn"
        }
        .to_string(),
        summary: if !enabled_banks.is_empty() {
            format!("已启用 {} 个题库（{} 题）", enabled_banks.len(), enabled_questions)
        } else {
            "未启用本地题库".to_string()
        },
        detail: if !enabled_banks.is_empty() {
            "Rust 内存倒排索引就绪，命中题目 0 Token 秒出".to_string()
        } else {
            "当前无启用题库，识题将直接调用视觉模型".to_string()
        },
        latency_ms: None,
    });

    // 4 & 5. 主线与备线模型并发识图测速
    let primary_resolved = resolve_route_target(&db, &KeyringSecretStore, &active_route.primary);
    let backup_resolved = if active_route.backup_enabled {
        active_route
            .backup
            .as_ref()
            .map(|slot| resolve_route_target(&db, &KeyringSecretStore, slot))
    } else {
        None
    };

    let primary_fut = async {
        match primary_resolved {
            Ok(ref target) if run_vision_probes => {
                let res =
                    run_vision_test(&model_svc.client, &db, "primary", target, &model_svc.policy)
                        .await;
                vision_test_to_health_item("primary_model", "主线视觉模型", &res)
            }
            Ok(ref target) => HealthCheckItem {
                id: "primary_model".to_string(),
                label: "主线视觉模型".to_string(),
                level: "ok".to_string(),
                summary: format!("{} · {}", target.provider_name, target.model_id),
                detail: "密钥与端点已就绪（点击「重新体检」可执行真实识图测速）".to_string(),
                latency_ms: None,
            },
            Err(err) => HealthCheckItem {
                id: "primary_model".to_string(),
                label: "主线视觉模型".to_string(),
                level: "error".to_string(),
                summary: "主线未就绪".to_string(),
                detail: err,
                latency_ms: None,
            },
        }
    };

    let backup_fut = async {
        match backup_resolved {
            Some(Ok(ref target)) if run_vision_probes => {
                let res =
                    run_vision_test(&model_svc.client, &db, "backup", target, &model_svc.policy)
                        .await;
                vision_test_to_health_item("backup_model", "备线容灾模型", &res)
            }
            Some(Ok(ref target)) => HealthCheckItem {
                id: "backup_model".to_string(),
                label: "备线容灾模型".to_string(),
                level: "ok".to_string(),
                summary: format!("{} · {}", target.provider_name, target.model_id),
                detail: "备线已启用，主线超时或异常时自动切换".to_string(),
                latency_ms: None,
            },
            Some(Err(err)) => HealthCheckItem {
                id: "backup_model".to_string(),
                label: "备线容灾模型".to_string(),
                level: "warn".to_string(),
                summary: "备线配置未完成".to_string(),
                detail: err,
                latency_ms: None,
            },
            None => HealthCheckItem {
                id: "backup_model".to_string(),
                label: "备线容灾模型".to_string(),
                level: "muted".to_string(),
                summary: "未开启备线（可选）".to_string(),
                detail: "可在「模型与路由」中开启备线以抵御单线路超时或限流".to_string(),
                latency_ms: None,
            },
        }
    };

    let (primary_item, backup_item) = tokio::join!(primary_fut, backup_fut);
    items.push(primary_item);
    items.push(backup_item);

    // 6. 手机/多端接收与插件桥接真实状态
    let bridge_snap = bridge.status_snapshot(&db);
    let receiver_snap = receiver.pairing_snapshot(false);
    let (multi_level, multi_summary, multi_detail) = if let Some(ref err) = receiver_snap.bind_error
    {
        (
            "error",
            format!("手机接收 :{} 端口冲突", receiver_snap.port),
            err.clone(),
        )
    } else if let Some(ref err) = bridge_snap.bind_error {
        (
            "error",
            format!("插件桥接 :{} 端口冲突", bridge_snap.port),
            err.clone(),
        )
    } else if receiver_snap.running {
        (
            "ok",
            format!(
                "手机 {} 台 · 插件 {} 个",
                receiver_snap.online_clients, bridge_snap.online_count
            ),
            format!(
                "内置 :{} 手机接收与 :{} 插件桥接运行正常{}",
                receiver_snap.port,
                bridge_snap.port,
                if receiver_snap.mipush.configured {
                    "（MiPush 已启用）"
                } else {
                    ""
                }
            ),
        )
    } else {
        (
            "muted",
            format!("手机接收未启动 · 插件 {} 个", bridge_snap.online_count),
            "可在「多端协同」一键启动内置 18765 手机接收服务并扫码直连".to_string(),
        )
    };
    items.push(HealthCheckItem {
        id: "receiver".to_string(),
        label: "手机/多端协同".to_string(),
        level: multi_level.to_string(),
        summary: multi_summary,
        detail: multi_detail,
        latency_ms: None,
    });

    let overall = if items.iter().any(|i| i.level == "error") {
        "error"
    } else if items.iter().any(|i| i.level == "warn") {
        "warn"
    } else {
        "ok"
    }
    .to_string();

    Ok(HealthCheckReport {
        overall,
        checked_at: Utc::now().timestamp_millis(),
        items,
    })
}

fn vision_test_to_health_item(
    id: &str,
    label: &str,
    res: &crate::models::router::VisionTestResult,
) -> HealthCheckItem {
    if res.ok && res.vision_supported == Some(true) {
        let slow = res.latency_ms > 8500;
        let fallback_note = if res.param_fallback {
            "（已自动降级扩展参数）"
        } else {
            ""
        };
        HealthCheckItem {
            id: id.to_string(),
            label: label.to_string(),
            level: if slow { "warn" } else { "ok" }.to_string(),
            summary: format!(
                "{}ms · 识图 OK{}",
                res.latency_ms,
                if slow { "（偏慢）" } else { "" }
            ),
            detail: if slow {
                format!(
                    "{} / {} 延迟超过 8.5s{}，建议调低思考档位或切换省流画质",
                    res.provider_name, res.model_id, fallback_note
                )
            } else {
                format!(
                    "{} / {} 固定 OK 测试图校验通过{}",
                    res.provider_name, res.model_id, fallback_note
                )
            },
            latency_ms: Some(res.latency_ms),
        }
    } else if res.ok && res.vision_supported == Some(false) {
        HealthCheckItem {
            id: id.to_string(),
            label: label.to_string(),
            level: "error".to_string(),
            summary: format!("{}ms · 仅支持文本", res.latency_ms),
            detail: res
                .vision_error
                .clone()
                .unwrap_or_else(|| format!("{} 未通过识图校验，请改选视觉模型", res.model_id)),
            latency_ms: Some(res.latency_ms),
        }
    } else {
        HealthCheckItem {
            id: id.to_string(),
            label: label.to_string(),
            level: "error".to_string(),
            summary: "连通失败".to_string(),
            detail: res
                .error
                .clone()
                .unwrap_or_else(|| "模型请求失败，请检查接口地址与 API Key".to_string()),
            latency_ms: Some(res.latency_ms),
        }
    }
}
