use crate::bridge::browsers::{
    copy_text_to_clipboard, detect_browsers, launch_browser_with_url,
    resolve_bundled_extension_source, reveal_directory, stable_extension_dir,
    unpack_extension_to_stable_dir, BrowserDetectionResult, InstallLaunchResult,
};
use crate::bridge::server::spawn_bridge_server;
use crate::bridge::{BridgeService, BridgeStatusSnapshot};
use crate::db::Database;
use tauri::{AppHandle, State};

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
pub fn extension_open_install_dir(bridge: State<'_, BridgeService>) -> Result<String, String> {
    let dir = stable_extension_dir(&bridge.app_data_dir);
    if !dir.exists() {
        return Err("插件目录尚未解压，请先点击「一键安装插件」。".into());
    }
    let dir_str = dir.to_string_lossy().into_owned();
    let _ = copy_text_to_clipboard(&dir_str);
    let _ = reveal_directory(&dir);
    Ok(dir_str)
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

/// 一键解压扩展至固定非受限目录、复制路径、签发一次性 pairNonce 并唤起目标 Chromium 浏览器
#[tauri::command]
pub fn extension_install_launch(
    app: AppHandle,
    bridge: State<'_, BridgeService>,
    browser_id: Option<String>,
) -> Result<InstallLaunchResult, String> {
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
            "本机未检测到 Chrome / Edge / Brave 等 Chromium 内核浏览器，请先安装后再加载插件。".to_string()
        })?;

    let src_dir = resolve_bundled_extension_source(&app)?;
    let dst_dir = stable_extension_dir(&bridge.app_data_dir);
    let pair_nonce = bridge.issue_pair_nonce();
    unpack_extension_to_stable_dir(&src_dir, &dst_dir, &pair_nonce, bridge.port)?;

    let install_dir_str = dst_dir.to_string_lossy().into_owned();
    let clipboard_copied = copy_text_to_clipboard(&install_dir_str);
    let guide_url = format!("http://127.0.0.1:{}/install-guide", bridge.port);

    // 离线轨：优先打开本地图文引导页（避免系统/浏览器拦截外部传入 chrome://），并高亮打开解压目录
    let opened = launch_browser_with_url(&target, &guide_url);
    let _ = reveal_directory(&dst_dir);

    Ok(InstallLaunchResult {
        ok: true,
        mode: "offline_guide".to_string(),
        browser_id: target.id,
        browser_name: target.name,
        install_dir: install_dir_str,
        clipboard_copied,
        opened_url: if opened {
            guide_url.clone()
        } else {
            String::new()
        },
        guide_url,
        extensions_url: target.extensions_url,
        pair_nonce,
        note: "扩展目录已解压至固定目录并复制路径，请在浏览器扩展管理页开启开发者模式后加载该目录。".to_string(),
    })
}
