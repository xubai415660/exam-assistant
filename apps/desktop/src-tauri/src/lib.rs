pub mod banks;
pub mod commands;
pub mod db;
pub mod matcher;
pub mod ocr;
pub mod vault;
pub mod window;

use banks::BankService;
use db::Database;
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
            app.manage(win_ctrl);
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
        ])
        .run(tauri::generate_context!())
        .expect("启动 知微 · Lucid Desktop 失败");
}
