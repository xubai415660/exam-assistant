use crate::banks::{BankService, BankSummary};
use crate::bridge::BridgeService;
use crate::db::Database;
use crate::maintenance::{
    export_diagnostics_bundle, export_lucid_backup, get_maintenance_settings,
    import_legacy_extension_config, purge_all_captures, restore_lucid_backup,
    run_retention_cleanup, seed_mock_exam_bank, set_capture_retention_days,
    set_onboarding_completed, BackupExportResult, BackupRestoreResult, DiagnosticsExportResult,
    LegacyConfigImportResult, MaintenanceSettings, PurgeCapturesResult,
};
use crate::models::store::KeyringSecretStore;
use crate::ocr::{check_accessibility_permission, check_screen_permission};
use crate::receiver::ReceiverService;
use crate::solve::pipeline::SolveService;
use crate::window::{snapshot_state, WindowController};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State};

#[tauri::command]
pub fn maintenance_get_settings(
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
) -> MaintenanceSettings {
    get_maintenance_settings(&db, &solve_svc.app_data_dir)
}

#[tauri::command]
pub fn maintenance_set_capture_retention(
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    days: i64,
) -> Result<MaintenanceSettings, String> {
    set_capture_retention_days(&db, days)?;
    let _ = run_retention_cleanup(&db, &solve_svc.app_data_dir);
    Ok(get_maintenance_settings(&db, &solve_svc.app_data_dir))
}

#[tauri::command]
pub fn maintenance_set_onboarding_completed(
    db: State<'_, Database>,
    completed: bool,
) -> Result<bool, String> {
    set_onboarding_completed(&db, completed)
}

#[tauri::command]
pub fn maintenance_purge_all_captures(
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
) -> Result<PurgeCapturesResult, String> {
    purge_all_captures(&db, &solve_svc.app_data_dir)
}

#[tauri::command]
pub fn maintenance_import_extension_config(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    file_path: String,
) -> Result<LegacyConfigImportResult, String> {
    let raw = std::fs::read_to_string(&file_path)
        .map_err(|e| format!("读取旧版扩展配置文件失败: {e}"))?;
    let res = import_legacy_extension_config(&db, &KeyringSecretStore, &raw)?;
    if bridge.get_auto_sync() {
        bridge.notify_config_updated(&db, Some(&app));
    }
    Ok(res)
}

#[tauri::command]
pub fn maintenance_seed_mock_exam_bank(
    app: AppHandle,
    db: State<'_, Database>,
    bank_svc: State<'_, BankService>,
    bridge: State<'_, BridgeService>,
) -> Result<BankSummary, String> {
    let summary = seed_mock_exam_bank(&db, &bank_svc)?;
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(summary)
}

#[tauri::command]
pub fn maintenance_export_backup(
    app: AppHandle,
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    output_path: String,
    include_captures: bool,
) -> Result<BackupExportResult, String> {
    let app_ver = app.package_info().version.to_string();
    export_lucid_backup(
        &db,
        &solve_svc.app_data_dir,
        &app_ver,
        &PathBuf::from(output_path),
        include_captures,
    )
}

#[tauri::command]
pub fn maintenance_restore_backup(
    app: AppHandle,
    db: State<'_, Database>,
    bank_svc: State<'_, BankService>,
    solve_svc: State<'_, SolveService>,
    bridge: State<'_, BridgeService>,
    backup_path: String,
) -> Result<BackupRestoreResult, String> {
    let res = restore_lucid_backup(
        &db,
        &bank_svc,
        &solve_svc.app_data_dir,
        &PathBuf::from(backup_path),
    )?;
    bridge.notify_config_updated(&db, Some(&app));
    bridge.notify_bank_updated(&db, Some(&app));
    Ok(res)
}

#[tauri::command]
pub fn maintenance_export_diagnostics(
    app: AppHandle,
    db: State<'_, Database>,
    win_ctrl: State<'_, WindowController>,
    bridge: State<'_, BridgeService>,
    receiver: State<'_, Arc<ReceiverService>>,
    output_path: String,
) -> Result<DiagnosticsExportResult, String> {
    let bridge_snap = bridge.status_snapshot(&db);
    let receiver_snap = receiver.pairing_snapshot(false);
    let meta = serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "appVersion": app.package_info().version.to_string(),
        "screenPermission": check_screen_permission(),
        "accessibilityPermission": check_accessibility_permission(),
        "hud": snapshot_state(&app, &win_ctrl),
        "bridge18766": {
            "running": bridge_snap.running,
            "port": bridge_snap.port,
            "syncMode": bridge_snap.sync_mode,
            "configVersion": bridge_snap.config_version,
            "onlineCount": bridge_snap.online_count,
            "pairedCount": bridge_snap.paired_clients.len(),
        },
        "receiver18765": {
            "running": receiver_snap.running,
            "port": receiver_snap.port,
            "autoStart": receiver_snap.auto_start,
            "onlineClients": receiver_snap.online_clients,
            "hasLanUrl": !receiver_snap.lan_url.is_empty(),
            "hasPublicUrl": !receiver_snap.public_url.is_empty(),
            "tunnelStatus": receiver_snap.tunnel.status,
            "mipushConfigured": receiver_snap.mipush.configured,
        }
    });
    export_diagnostics_bundle(&db, &PathBuf::from(output_path), meta)
}
