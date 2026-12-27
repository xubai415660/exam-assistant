pub mod banks;
pub mod bridge;
pub mod capture;
pub mod commands;
pub mod db;
pub mod maintenance;
pub mod matcher;
pub mod models;
pub mod ocr;
pub mod receiver;
pub mod solve;
pub mod usage;
pub mod vault;
pub mod window;

use banks::BankService;
use bridge::server::spawn_bridge_server;
use bridge::{BridgeService, BRIDGE_DEFAULT_PORT};
use db::Database;
use models::ModelService;
use receiver::server::start_receiver_server;
use receiver::ReceiverService;
use solve::pipeline::SolveService;
use std::sync::Arc;
use tauri::{Manager, RunEvent, WindowEvent};
use window::{init_windows, register_default_shortcuts, setup_tray, WindowController};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            // 主窗口关闭默认隐藏至系统托盘，确保 18765 手机接收服务与 18766 插件桥接不断连
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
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
            let receiver_service = Arc::new(ReceiverService::new(&database, app_data_dir.clone()));
            let should_auto_start_receiver = receiver_service.auto_start_enabled();

            let initial_theme = database
                .get_setting("theme_mode")
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
                .unwrap_or_else(|| "dark".to_string());

            let win_ctrl = WindowController::new(initial_theme);
            init_windows(app.handle(), &win_ctrl);
            register_default_shortcuts(app.handle(), &win_ctrl);
            let _ = setup_tray(app.handle());

            app.manage(database);
            app.manage(bank_service);
            app.manage(model_service);
            app.manage(solve_service);
            app.manage(bridge_service);
            app.manage(receiver_service);
            app.manage(win_ctrl);

            spawn_bridge_server(app.handle(), BRIDGE_DEFAULT_PORT);
            if should_auto_start_receiver {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = start_receiver_server(&handle).await;
                });
            }
            // 启动后异步按保留策略清理过期原图，不阻塞冷启动
            {
                let cleanup_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    let db = cleanup_handle.state::<Database>();
                    let solve_svc = cleanup_handle.state::<SolveService>();
                    let _ = maintenance::run_retention_cleanup(&db, &solve_svc.app_data_dir);
                });
            }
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
            commands::permission_open_accessibility,
            commands::window_open_mock_exam,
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
            commands::solve::solve_get_mode,
            commands::solve::solve_set_mode,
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
            commands::bridge::extension_set_solve_mode,
            commands::bridge::extension_set_options,
            commands::bridge::extension_revoke_client,
            commands::bridge::extension_issue_pair_nonce,
            commands::bridge::extension_prepare_install,
            commands::bridge::extension_open_extensions_page,
            commands::bridge::extension_start_drag,
            commands::bridge::extension_open_install_dir,
            commands::bridge::extension_export_package,
            commands::bridge::extension_restart_bridge,
            commands::bridge::extension_install_launch,
            commands::receiver::receiver_get_pairing,
            commands::receiver::receiver_toggle,
            commands::receiver::receiver_set_auto_start,
            commands::receiver::receiver_set_port,
            commands::receiver::receiver_rotate_token,
            commands::receiver::receiver_list_interfaces,
            commands::receiver::receiver_set_interface,
            commands::receiver::receiver_toggle_tunnel,
            commands::receiver::receiver_send_test,
            commands::receiver::receiver_save_mipush,
            commands::receiver::receiver_copy_pair_json,
            commands::maintenance::maintenance_get_settings,
            commands::maintenance::maintenance_set_capture_retention,
            commands::maintenance::maintenance_set_onboarding_completed,
            commands::maintenance::maintenance_purge_all_captures,
            commands::maintenance::maintenance_import_extension_config,
            commands::maintenance::maintenance_seed_mock_exam_bank,
            commands::maintenance::maintenance_export_backup,
            commands::maintenance::maintenance_restore_backup,
            commands::maintenance::maintenance_export_diagnostics,
        ])
        .build(tauri::generate_context!())
        .expect("初始化 知微 · Lucid Desktop 失败");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(receiver) = app_handle.try_state::<Arc<ReceiverService>>() {
                receiver.tunnel.stop_sync();
                receiver.stop_server_and_disconnect();
            }
        }
    });
}
