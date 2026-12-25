use crate::bridge::browsers::copy_text_to_clipboard;
use crate::bridge::BridgeService;
use crate::db::Database;
use crate::receiver::mipush::{MiPushConfigView, MiPushStoredConfig};
use crate::receiver::network::LanDiscoveryResult;
use crate::receiver::server::{resolve_android_apk_path, start_receiver_server};
use crate::receiver::tunnel::TunnelStatusSnapshot;
use crate::receiver::{ReceiverPairingSnapshot, ReceiverService, ReceiverTestPushResult};
use std::sync::Arc;
use tauri::{AppHandle, State};

#[tauri::command]
pub fn receiver_get_pairing(
    app: AppHandle,
    receiver: State<'_, Arc<ReceiverService>>,
) -> ReceiverPairingSnapshot {
    let apk_ok = resolve_android_apk_path(Some(&app)).is_some();
    receiver.pairing_snapshot(apk_ok)
}

#[tauri::command]
pub async fn receiver_toggle(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    receiver: State<'_, Arc<ReceiverService>>,
    enabled: bool,
) -> Result<ReceiverPairingSnapshot, String> {
    if enabled {
        let _ = start_receiver_server(&app).await;
    } else {
        receiver.tunnel.stop().await;
        receiver.stop_server_and_disconnect();
        receiver.emit_pairing_updated(&app);
        receiver.emit_clients_changed(&app);
    }
    bridge.notify_config_updated(&db, Some(&app));
    let apk_ok = resolve_android_apk_path(Some(&app)).is_some();
    Ok(receiver.pairing_snapshot(apk_ok))
}

#[tauri::command]
pub fn receiver_set_auto_start(
    app: AppHandle,
    db: State<'_, Database>,
    receiver: State<'_, Arc<ReceiverService>>,
    enabled: bool,
) -> Result<ReceiverPairingSnapshot, String> {
    receiver.set_auto_start(&db, enabled)?;
    receiver.emit_pairing_updated(&app);
    let apk_ok = resolve_android_apk_path(Some(&app)).is_some();
    Ok(receiver.pairing_snapshot(apk_ok))
}

#[tauri::command]
pub async fn receiver_set_port(
    app: AppHandle,
    db: State<'_, Database>,
    bridge: State<'_, BridgeService>,
    receiver: State<'_, Arc<ReceiverService>>,
    port: u16,
) -> Result<ReceiverPairingSnapshot, String> {
    let was_running = receiver.is_running();
    receiver.set_port(&db, port)?;
    if was_running {
        receiver.tunnel.stop().await;
        let _ = start_receiver_server(&app).await;
    } else {
        receiver.emit_pairing_updated(&app);
    }
    bridge.notify_config_updated(&db, Some(&app));
    let apk_ok = resolve_android_apk_path(Some(&app)).is_some();
    Ok(receiver.pairing_snapshot(apk_ok))
}

#[tauri::command]
pub fn receiver_rotate_token(
    app: AppHandle,
    db: State<'_, Database>,
    receiver: State<'_, Arc<ReceiverService>>,
) -> Result<ReceiverPairingSnapshot, String> {
    let _ = receiver.rotate_token(&db, Some(&app))?;
    let apk_ok = resolve_android_apk_path(Some(&app)).is_some();
    Ok(receiver.pairing_snapshot(apk_ok))
}

#[tauri::command]
pub fn receiver_list_interfaces(
    app: AppHandle,
    receiver: State<'_, Arc<ReceiverService>>,
) -> LanDiscoveryResult {
    let res = receiver.refresh_interfaces();
    receiver.emit_pairing_updated(&app);
    res
}

#[tauri::command]
pub fn receiver_set_interface(
    app: AppHandle,
    db: State<'_, Database>,
    receiver: State<'_, Arc<ReceiverService>>,
    ip: String,
) -> Result<ReceiverPairingSnapshot, String> {
    receiver.set_selected_interface(&db, &ip, Some(&app))?;
    let apk_ok = resolve_android_apk_path(Some(&app)).is_some();
    Ok(receiver.pairing_snapshot(apk_ok))
}

#[tauri::command]
pub async fn receiver_toggle_tunnel(
    app: AppHandle,
    db: State<'_, Database>,
    receiver: State<'_, Arc<ReceiverService>>,
    enabled: bool,
    protocol: Option<String>,
) -> Result<TunnelStatusSnapshot, String> {
    let proto = receiver.save_tunnel_protocol(&db, protocol.as_deref().unwrap_or("auto"))?;
    if !enabled {
        let snap = receiver.tunnel.stop().await;
        receiver.emit_pairing_updated(&app);
        return Ok(snap);
    }
    if !receiver.is_running() {
        start_receiver_server(&app).await?;
    }
    receiver.tunnel.stop().await;
    let port = receiver.port();
    let app_for_cb = app.clone();
    let svc_for_cb = receiver.inner().clone();
    let snap = receiver.tunnel.start(port, &proto, move || {
        svc_for_cb.emit_pairing_updated(&app_for_cb);
    })?;
    receiver.emit_pairing_updated(&app);
    Ok(snap)
}

#[tauri::command]
pub async fn receiver_send_test(
    receiver: State<'_, Arc<ReceiverService>>,
) -> Result<ReceiverTestPushResult, String> {
    Ok(receiver.send_test_push().await)
}

#[tauri::command]
pub fn receiver_save_mipush(
    app: AppHandle,
    db: State<'_, Database>,
    receiver: State<'_, Arc<ReceiverService>>,
    payload: MiPushStoredConfig,
    app_secret: Option<String>,
) -> Result<MiPushConfigView, String> {
    receiver.save_mipush(&db, payload, app_secret, Some(&app))
}

#[tauri::command]
pub fn receiver_copy_pair_json(receiver: State<'_, Arc<ReceiverService>>) -> Result<String, String> {
    let snap = receiver.pairing_snapshot(false);
    let _ = copy_text_to_clipboard(&snap.pair_json);
    Ok(snap.pair_json)
}
