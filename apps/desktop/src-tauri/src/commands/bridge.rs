use crate::bridge::browsers::{
    cleanup_legacy_broken_extension_dir, copy_text_to_clipboard, detect_browsers,
    export_extension_package, human_readable_extension_path, launch_browser_with_url,
    open_browser_extensions_page, resolve_bundled_extension_source, reveal_directory,
    unpack_extension_to_best_dir, validate_extension_dir_structure, BrowserDetectionResult,
    ExportExtensionResult, InstallLaunchResult, OpenExtensionsPageResult, PrepareExtensionResult,
};
use crate::bridge::server::spawn_bridge_server;
use crate::bridge::{BridgeService, BridgeStatusSnapshot};
use crate::db::Database;
use std::path::PathBuf;
#[cfg(target_os = "windows")]
use tauri::Emitter;
use tauri::{AppHandle, State, WebviewWindow};

const DRAG_PREVIEW_ICON_PNG: &[u8] = include_bytes!("../../icons/128x128.png");

#[tauri::command]
pub fn extension_detect_browsers() -> BrowserDetectionResult {
    detect_browsers()
}

#[tauri::command]
pub fn extension_get_status(
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
) -> BridgeStatusSnapshot {
    bridge.status_snapshot(&db)
}

#[tauri::command]
pub fn extension_sync_now(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
) -> BridgeStatusSnapshot {
    bridge.notify_config_updated(&db, Some(&app));
    bridge.notify_bank_updated(&db, Some(&app));
    bridge.status_snapshot(&db)
}

#[tauri::command]
pub fn extension_set_sync_mode(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    mode: String,
) -> Result<BridgeStatusSnapshot, String> {
    bridge.set_sync_mode(&db, &mode, Some(&app))
}

#[tauri::command]
pub fn extension_set_solve_mode(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    mode: String,
) -> Result<BridgeStatusSnapshot, String> {
    bridge.set_solve_mode(&db, &mode, Some(&app))
}

#[tauri::command]
pub fn extension_set_options(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    auto_sync: Option<bool>,
    forward_hud: Option<bool>,
) -> Result<BridgeStatusSnapshot, String> {
    bridge.set_options(&db, auto_sync, forward_hud, Some(&app))
}

#[tauri::command]
pub fn extension_revoke_client(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    id: String,
) -> Result<BridgeStatusSnapshot, String> {
    bridge.revoke_client(&db, &id, Some(&app))
}

#[tauri::command]
pub fn extension_issue_pair_nonce(
    bridge: State<'_, BridgeService>,
    copy_to_clipboard: Option<bool>,
) -> String {
    let nonce = bridge.issue_pair_nonce();
    if copy_to_clipboard.unwrap_or(false) {
        let _ = copy_text_to_clipboard(&nonce);
    }
    nonce
}

#[tauri::command]
pub async fn extension_prepare_install(
    app: AppHandle,
    bridge: State<'_, BridgeService>,
) -> Result<PrepareExtensionResult, String> {
    let app_data_dir = bridge.app_data_dir.clone();
    let port = bridge.port;
    let pair_nonce = bridge.issue_pair_nonce();
    let pair_nonce_bg = pair_nonce.clone();
    let app_bg = app.clone();

    let (dst_dir, file_count, legacy_cleaned) = tokio::task::spawn_blocking(move || {
        let legacy_cleaned = cleanup_legacy_broken_extension_dir(&app_data_dir);
        let src = resolve_bundled_extension_source(&app_bg)?;
        let (dst_dir, file_count) =
            unpack_extension_to_best_dir(&src, &app_data_dir, &pair_nonce_bg, port)?;
        Ok::<_, String>((dst_dir, file_count, legacy_cleaned))
    })
    .await
    .map_err(|e| format!("后台准备扩展任务异常: {e}"))??;

    bridge.set_active_install_dir(dst_dir.clone());
    let install_dir = dst_dir.to_string_lossy().into_owned();
    let display_path = human_readable_extension_path(&dst_dir);
    let native_drag_supported = cfg!(any(target_os = "macos", target_os = "windows"));

    Ok(PrepareExtensionResult {
        ready: true,
        install_dir,
        display_path,
        file_count,
        pair_nonce,
        native_drag_supported,
        legacy_cleaned,
    })
}

#[tauri::command]
pub async fn extension_open_extensions_page(
    bridge: State<'_, BridgeService>,
    browser_id: Option<String>,
) -> Result<OpenExtensionsPageResult, String> {
    let port = bridge.port;
    tokio::task::spawn_blocking(move || {
        let detected = detect_browsers();
        let target = browser_id
            .as_deref()
            .and_then(|id| detected.browsers.iter().find(|b| b.id == id))
            .or_else(|| {
                detected
                    .recommended_browser_id
                    .as_deref()
                    .and_then(|id| detected.browsers.iter().find(|b| b.id == id))
            })
            .or_else(|| detected.browsers.first())
            .cloned()
            .ok_or_else(|| {
                "本机未检测到 Chrome / Edge / Brave 等 Chromium 内核浏览器，请先安装后再加载插件。"
                    .to_string()
            })?;

        let guide_url = format!("http://127.0.0.1:{port}/install-guide");
        Ok(open_browser_extensions_page(&target, &guide_url))
    })
    .await
    .map_err(|e| format!("打开浏览器扩展页任务异常: {e}"))?
}

#[tauri::command]
pub async fn extension_start_drag(
    window: WebviewWindow,
    app: AppHandle,
    bridge: State<'_, BridgeService>,
) -> Result<bool, String> {
    let mut dst_dir = bridge.current_install_dir();
    let need_prepare = !dst_dir.exists() || validate_extension_dir_structure(&dst_dir).is_err();
    if need_prepare {
        let app_data_dir = bridge.app_data_dir.clone();
        let port = bridge.port;
        let pair_nonce = bridge.issue_pair_nonce();
        let app_bg = app.clone();
        let (prepared_dir, _) = tokio::task::spawn_blocking(move || {
            let src = resolve_bundled_extension_source(&app_bg)?;
            unpack_extension_to_best_dir(&src, &app_data_dir, &pair_nonce, port)
        })
        .await
        .map_err(|e| format!("准备待拖出插件目录失败: {e}"))??;
        bridge.set_active_install_dir(prepared_dir.clone());
        dst_dir = prepared_dir;
    }

    let canonical = std::fs::canonicalize(&dst_dir)
        .map_err(|e| format!("无法定位待拖出的插件目录: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let win_handle = window.clone();
        window
            .run_on_main_thread(move || {
                let item = drag::DragItem::Files(vec![canonical]);
                let preview = drag::Image::Raw(DRAG_PREVIEW_ICON_PNG.to_vec());
                let res = drag::start_drag(
                    &win_handle,
                    item,
                    preview,
                    |_result, _cursor| {},
                    drag::Options::default(),
                )
                .map_err(|e| format!("启动 macOS 原生文件拖出失败: {e}"));
                let _ = tx.send(res);
            })
            .map_err(|e| format!("调度主线程拖拽失败: {e}"))?;

        let started = tokio::task::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(3))
                .map_err(|_| "启动系统原生文件拖拽超时，请改用下方「在访达中选中文件夹」拖入。".to_string())?
        })
        .await
        .map_err(|e| format!("等待拖拽状态异常: {e}"))?;

        started?;
        Ok(true)
    }

    #[cfg(target_os = "windows")]
    {
        // Windows OLE DoDragDrop 在主线程会同步阻塞至用户松手，异步调度并在失败时通过事件通知前端兜底
        let win_handle = window.clone();
        let app_emit = app.clone();
        window
            .run_on_main_thread(move || {
                let item = drag::DragItem::Files(vec![canonical]);
                let preview = drag::Image::Raw(DRAG_PREVIEW_ICON_PNG.to_vec());
                if let Err(err) = drag::start_drag(
                    &win_handle,
                    item,
                    preview,
                    |_result, _cursor| {},
                    drag::Options::default(),
                ) {
                    let _ = app_emit.emit(
                        "bridge:drag_error",
                        format!("系统原生文件拖出失败（{err}），请点击下方「在资源管理器中选中文件夹」手动拖入。"),
                    );
                }
            })
            .map_err(|e| format!("调度主线程拖拽失败: {e}"))?;
        Ok(true)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, canonical);
        Err("当前系统暂不支持弹窗原生拖出，请点击「定位文件夹」后手动拖入浏览器。".into())
    }
}

#[tauri::command]
pub async fn extension_open_install_dir(
    app: AppHandle,
    bridge: State<'_, BridgeService>,
) -> Result<String, String> {
    let mut dir = bridge.current_install_dir();
    let app_data_dir = bridge.app_data_dir.clone();
    let port = bridge.port;
    let need_prepare = !dir.exists() || validate_extension_dir_structure(&dir).is_err();
    let pair_nonce = if need_prepare {
        Some(bridge.issue_pair_nonce())
    } else {
        None
    };
    let app_bg = app.clone();

    let resolved = tokio::task::spawn_blocking(move || {
        if let Some(nonce) = pair_nonce {
            let src = resolve_bundled_extension_source(&app_bg)?;
            let (best_dir, _) = unpack_extension_to_best_dir(&src, &app_data_dir, &nonce, port)?;
            dir = best_dir;
        }
        let dir_str = dir.to_string_lossy().into_owned();
        let _ = copy_text_to_clipboard(&dir_str);
        let _ = reveal_directory(&dir);
        Ok::<_, String>((dir, dir_str))
    })
    .await
    .map_err(|e| format!("定位扩展目录任务异常: {e}"))??;

    bridge.set_active_install_dir(resolved.0);
    Ok(resolved.1)
}

#[tauri::command]
pub async fn extension_export_package(
    app: AppHandle,
    format: String,
    output_path: String,
) -> Result<ExportExtensionResult, String> {
    let trimmed = output_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("导出文件路径不能为空。".into());
    }
    tokio::task::spawn_blocking(move || {
        export_extension_package(&app, &format, &PathBuf::from(trimmed))
    })
    .await
    .map_err(|e| format!("导出扩展安装包任务异常: {e}"))?
}

#[tauri::command]
pub fn extension_restart_bridge(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
) -> BridgeStatusSnapshot {
    if !bridge.is_running() {
        spawn_bridge_server(&app, bridge.port);
    }
    bridge.status_snapshot(&db)
}

/// 一键解压扩展至可见目录、复制路径、签发一次性 pairNonce 并唤起目标 Chromium 浏览器
#[tauri::command]
pub async fn extension_install_launch(
    app: AppHandle,
    bridge: State<'_, BridgeService>,
    browser_id: Option<String>,
) -> Result<InstallLaunchResult, String> {
    let app_data_dir = bridge.app_data_dir.clone();
    let port = bridge.port;
    let pair_nonce = bridge.issue_pair_nonce();
    let pair_nonce_bg = pair_nonce.clone();
    let app_bg = app.clone();

    let (dst_dir, res) = tokio::task::spawn_blocking(move || {
        let detected = detect_browsers();
        let target = browser_id
            .as_deref()
            .and_then(|id| detected.browsers.iter().find(|b| b.id == id))
            .or_else(|| {
                detected
                    .recommended_browser_id
                    .as_deref()
                    .and_then(|id| detected.browsers.iter().find(|b| b.id == id))
            })
            .or_else(|| detected.browsers.first())
            .cloned()
            .ok_or_else(|| {
                "本机未检测到 Chrome / Edge / Brave 等 Chromium 内核浏览器，请先安装后再加载插件。"
                    .to_string()
            })?;

        let _ = cleanup_legacy_broken_extension_dir(&app_data_dir);
        let src = resolve_bundled_extension_source(&app_bg)?;
        let (dst_dir, _) =
            unpack_extension_to_best_dir(&src, &app_data_dir, &pair_nonce_bg, port)?;

        let install_dir_str = dst_dir.to_string_lossy().into_owned();
        let readable = human_readable_extension_path(&dst_dir);
        let clipboard_copied = copy_text_to_clipboard(&install_dir_str);
        let guide_url = format!("http://127.0.0.1:{port}/install-guide");

        let ext_open = open_browser_extensions_page(&target, &guide_url);
        let opened = ext_open.opened_directly || launch_browser_with_url(&target, &guide_url);
        let _ = reveal_directory(&dst_dir);

        Ok::<_, String>((
            dst_dir,
            InstallLaunchResult {
                ok: true,
                mode: if ext_open.opened_directly {
                    "direct_extensions".to_string()
                } else {
                    "offline_guide".to_string()
                },
                browser_id: target.id,
                browser_name: target.name,
                install_dir: install_dir_str,
                clipboard_copied,
                opened_url: if opened {
                    if ext_open.opened_directly {
                        target.extensions_url.clone()
                    } else {
                        guide_url.clone()
                    }
                } else {
                    String::new()
                },
                guide_url,
                extensions_url: target.extensions_url,
                pair_nonce: pair_nonce_bg,
                note: format!(
                    "扩展已释放至「{readable}」并高亮选中，可直接拖入浏览器扩展页，或点击「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」）。"
                ),
            },
        ))
    })
    .await
    .map_err(|e| format!("启动插件安装任务异常: {e}"))??;

    bridge.set_active_install_dir(dst_dir);
    Ok(res)
}
