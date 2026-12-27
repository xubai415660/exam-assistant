use crate::bridge::{BridgeService, BridgeStatusSnapshot};
use crate::capture::{list_monitors, read_capture_as_data_url, CaptureRegion, MonitorDescriptor};
use crate::db::Database;
use crate::solve::history::{
    cleanup_old_captures, delete_solve_record, export_solve_records, get_solve_record_detail,
    list_solve_records, update_solve_review, HistoryFilter, HistoryPageResult, ReviewPatch,
    SolveRecordDetail, SolveRecordSummary,
};
use crate::solve::pipeline::{
    retry_solve_record, trigger_solve_async, SolveService, WatchStateSnapshot,
};
use crate::window::{close_crop_overlays, open_crop_overlays};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn capture_list_monitors(app: AppHandle) -> Result<Vec<MonitorDescriptor>, String> {
    list_monitors(&app)
}

#[tauri::command]
pub fn crop_open_overlay(
    app: AppHandle,
    purpose: Option<String>,
    force_model: Option<bool>,
) -> Result<usize, String> {
    let p = purpose.as_deref().unwrap_or("solve");
    open_crop_overlays(&app, p, force_model.unwrap_or(false))
}

#[tauri::command]
pub fn crop_cancel(app: AppHandle) {
    close_crop_overlays(&app);
    let _ = app.emit("crop:cancelled", ());
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn crop_submit_selection(
    app: AppHandle,
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    region: CaptureRegion,
    save_as_watch_region: bool,
    trigger_solve: bool,
    force_model: Option<bool>,
    solve_mode_override: Option<String>,
) -> Result<Option<u64>, String> {
    close_crop_overlays(&app);
    if save_as_watch_region {
        let _ = solve_svc.set_watch_region(&app, &db, Some(region.clone()))?;
    }
    if trigger_solve {
        let req_id = trigger_solve_async(
            &app,
            "crop",
            Some(region),
            force_model.unwrap_or(false),
            None,
            solve_mode_override,
        )?;
        Ok(Some(req_id))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn solve_get_mode(bridge: State<'_, BridgeService>) -> String {
    bridge.get_solve_mode()
}

#[tauri::command]
pub fn solve_set_mode(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    mode: String,
) -> Result<BridgeStatusSnapshot, String> {
    bridge.set_solve_mode(&db, &mode, Some(&app))
}

#[tauri::command]
pub fn solve_trigger(
    app: AppHandle,
    mode: String,
    region: Option<CaptureRegion>,
    force_model: Option<bool>,
    sample_text: Option<String>,
    solve_mode_override: Option<String>,
) -> Result<u64, String> {
    trigger_solve_async(
        &app,
        &mode,
        region,
        force_model.unwrap_or(false),
        sample_text,
        solve_mode_override,
    )
}

#[tauri::command]
pub fn solve_cancel(solve_svc: State<'_, SolveService>, request_id: Option<u64>) -> bool {
    solve_svc.cancel_active(request_id, false)
}

#[tauri::command]
pub fn solve_retry(
    app: AppHandle,
    record_id: String,
    provider_id_override: Option<String>,
    model_id_override: Option<String>,
    effort_override: Option<String>,
    force_model: Option<bool>,
    solve_mode_override: Option<String>,
) -> Result<u64, String> {
    retry_solve_record(
        &app,
        &record_id,
        provider_id_override,
        model_id_override,
        effort_override,
        force_model.unwrap_or(true),
        solve_mode_override,
    )
}

#[tauri::command]
pub fn watch_get_state(solve_svc: State<'_, SolveService>) -> WatchStateSnapshot {
    solve_svc.get_watch_state()
}

#[tauri::command]
pub fn watch_set_region(
    app: AppHandle,
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    region: Option<CaptureRegion>,
) -> Result<WatchStateSnapshot, String> {
    solve_svc.set_watch_region(&app, &db, region)
}

#[tauri::command]
pub fn watch_set_enabled(
    app: AppHandle,
    solve_svc: State<'_, SolveService>,
    enabled: bool,
) -> Result<WatchStateSnapshot, String> {
    solve_svc.set_watch_enabled(&app, enabled)
}

#[tauri::command]
pub fn history_list(
    db: State<'_, Database>,
    filter: Option<HistoryFilter>,
    page: Option<usize>,
    page_size: Option<usize>,
) -> Result<HistoryPageResult, String> {
    list_solve_records(
        &db,
        &filter.unwrap_or_default(),
        page.unwrap_or(0),
        page_size.unwrap_or(30),
    )
}

#[tauri::command]
pub fn history_get_detail(
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    id: String,
) -> Result<SolveRecordDetail, String> {
    get_solve_record_detail(&db, &solve_svc.app_data_dir, &id)
}

#[tauri::command]
pub fn history_read_image(
    solve_svc: State<'_, SolveService>,
    rel_path: String,
) -> Result<String, String> {
    read_capture_as_data_url(&solve_svc.app_data_dir, &rel_path)
}

#[tauri::command]
pub fn history_update_review(
    db: State<'_, Database>,
    id: String,
    patch: ReviewPatch,
) -> Result<SolveRecordSummary, String> {
    update_solve_review(&db, &id, &patch)
}

#[tauri::command]
pub fn history_delete(
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    id: String,
) -> Result<(), String> {
    delete_solve_record(&db, &solve_svc.app_data_dir, &id)
}

#[tauri::command]
pub fn history_cleanup_captures(
    db: State<'_, Database>,
    solve_svc: State<'_, SolveService>,
    older_than_days: i64,
) -> Result<usize, String> {
    cleanup_old_captures(&db, &solve_svc.app_data_dir, older_than_days)
}

#[tauri::command]
pub fn history_export(
    db: State<'_, Database>,
    filter: Option<HistoryFilter>,
    format: String,
    output_path: String,
) -> Result<usize, String> {
    export_solve_records(
        &db,
        &filter.unwrap_or_default(),
        &format,
        &PathBuf::from(output_path),
    )
}
