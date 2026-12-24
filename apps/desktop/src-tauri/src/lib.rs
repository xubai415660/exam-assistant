pub mod banks;
pub mod bridge;
pub mod capture;
pub mod commands;
pub mod db;
pub mod matcher;
pub mod models;
pub mod ocr;
pub mod solve;
pub mod usage;
pub mod vault;
pub mod window;

use banks::BankService;
use bridge::server::spawn_bridge_server;
use bridge::{BridgeService, BRIDGE_DEFAULT_PORT};
use db::Database;
use models::ModelService;
use solve::pipeline::SolveService;
use tauri::Manager;
use window::{init_windows, register_default_shortcuts, setup_tray, WindowController};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
            let db_path = app_data_dir.join("lucid.db");
            let database = Database::open(&db_path)?;
            let bank_service = BankService::new(&database)?;
            let model_service = ModelService::new();
            let solve_service = SolveService::new(&database, app_data_dir.clone());
            let app_version = app.package_info().version.to_string();
            let bridge_service =
                BridgeService::new(&database, app_data_dir.clone(), app_version, BRIDGE_DEFAULT_PORT);

            let initial_theme = database
                .get_setting("theme_mode")
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
                .unwrap_or_else(|| "system".to_string());

            let win_ctrl = WindowController::new(initial_theme);
            init_windows(app.handle(), &win_ctrl);
            register_default_shortcuts(app.handle(), &win_ctrl);
            let _ = setup_tray(app.handle());

            app.manage(database);
            app.manage(bank_service);
            app.manage(model_service);
            app.manage(solve_service);
            app.manage(bridge_service);
            app.manage(win_ctrl);

            spawn_bridge_server(app.handle(), BRIDGE_DEFAULT_PORT);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system_get_diagnostics,
            commands::window_set_theme,
            commands::window_hud_toggle,
            commands::window_hud_show,
            commands::window_hud_hide,
            commands::window_hud_set_protection,
            commands::window_hud_set_opacity,
            commands::window_boss_toggle,
            commands::hud_push_payload,
            commands::permission_open_screen_capture,
            commands::ocr_run_sample_probe,
            commands::ocr_capture_screen,
            commands::db_run_self_test,
            commands::vault_test_roundtrip,
            commands::banks::bank_list,
            commands::banks::bank_preview_import,
            commands::banks::bank_commit_import,
            commands::banks::bank_discard_draft,
            commands::banks::bank_import_quizlens_db,
            commands::banks::bank_create_empty,
            commands::banks::bank_toggle_enabled,
            commands::banks::bank_update_meta,
            commands::banks::bank_delete,
            commands::banks::bank_query_questions,
            commands::banks::bank_upsert_question,
            commands::banks::bank_delete_question,
            commands::banks::bank_export_json,
            commands::banks::bank_export_template,
            commands::banks::bank_match_live,
            commands::models::provider_list,
            commands::models::provider_upsert,
            commands::models::provider_delete,
            commands::models::provider_reveal_key,
            commands::models::provider_fetch_models,
            commands::models::model_upsert,
            commands::models::model_delete,
            commands::models::route_get_active,
            commands::models::route_set_active,
            commands::models::route_test_vision,
            commands::health_run_check,
            commands::solve::capture_list_monitors,
            commands::solve::crop_open_overlay,
            commands::solve::crop_cancel,
            commands::solve::crop_submit_selection,
            commands::solve::solve_trigger,
            commands::solve::solve_cancel,
            commands::solve::solve_retry,
            commands::solve::watch_get_state,
            commands::solve::watch_set_region,
            commands::solve::watch_set_enabled,
            commands::solve::history_list,
            commands::solve::history_get_detail,
            commands::solve::history_read_image,
            commands::solve::history_update_review,
            commands::solve::history_delete,
            commands::solve::history_cleanup_captures,
            commands::solve::history_export,
            commands::usage::usage_get_overview,
            commands::usage::usage_get_breakdown,
            commands::usage::usage_list_logs,
            commands::usage::usage_recalculate_cost,
            commands::usage::usage_get_preferences,
            commands::usage::usage_set_preferences,
            commands::usage::usage_export_report,
            commands::bridge::extension_detect_browsers,
            commands::bridge::extension_get_status,
            commands::bridge::extension_sync_now,
            commands::bridge::extension_set_sync_mode,
            commands::bridge::extension_set_options,
            commands::bridge::extension_revoke_client,
            commands::bridge::extension_issue_pair_nonce,
            commands::bridge::extension_open_install_dir,
            commands::bridge::extension_restart_bridge,
            commands::bridge::extension_install_launch,
        ])
        .run(tauri::generate_context!())
        .expect("启动 知微 · Lucid Desktop 失败");
}
