pub mod banks;

use crate::db::{Database, DbDiagnostics, DbSelfTestResult};
use crate::ocr::{
    capture_screen_and_ocr, check_screen_permission, open_screen_permission_settings,
    run_sample_ocr_probe, OcrProbeResult, ScreenPermissionStatus,
};
use crate::vault::{run_roundtrip_probe, VaultRoundtripResult};
use crate::window::{
    hide_hud, set_hud_opacity, set_hud_protection, set_theme_mode, show_hud, snapshot_state,
    toggle_boss_key, toggle_hud, HudStateSnapshot, WindowController,
};
use serde::{Deserialize, Serialize};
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudDisplayPayload {
    pub status: String,
    pub answer: String,
    pub qtype: String,
    pub source_label: String,
    pub model: String,
    pub reason: String,
    pub question: String,
    pub latency_ms: u64,
    pub timestamp: i64,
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
    })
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
