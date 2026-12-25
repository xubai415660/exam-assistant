pub mod mipush;
pub mod network;
pub mod server;
pub mod tunnel;

use crate::db::Database;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{Local, Utc};
use mipush::{
    build_mipush_view, read_mipush_secret, send_mipush_notification, validate_mipush_inputs,
    write_mipush_secret, MiPushConfigView, MiPushSendResult, MiPushStoredConfig,
};
use network::{discover_lan_interfaces, LanDiscoveryResult, LanInterfaceItem};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use tokio::sync::{broadcast, watch};
use tunnel::{normalize_protocol, TunnelManager, TunnelStatusSnapshot};

pub const RECEIVER_DEFAULT_PORT: u16 = 18765;
pub const RECEIVER_TOKEN_HEADER: &str = "X-Token";
pub const RECEIVER_VERSION: &str = "2.5";
const ANSWERS_LIMIT: usize = 200;

/// 生成 100% 对齐 `packages/protocol/src/index.ts` 与既有 v2.5 APK 的无填充 Base64URL 配对片段。
pub fn encode_pairing_fragment(lan_url: &str, public_url: &str, token: &str) -> String {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PairPayload<'a> {
        lan_url: &'a str,
        public_url: &'a str,
        token: &'a str,
    }
    let raw = serde_json::to_string(&PairPayload {
        lan_url,
        public_url,
        token,
    })
    .unwrap_or_default();
    URL_SAFE_NO_PAD.encode(raw.as_bytes())
}

/// 生成 100% 兼容既有 v2.5 APK 的扫码链接：{target}/?token={token}#pair={base64url}
pub fn build_pairing_qr_link(lan_url: &str, public_url: &str, token: &str) -> String {
    let target = if !public_url.trim().is_empty() {
        public_url.trim().trim_end_matches('/')
    } else {
        lan_url.trim().trim_end_matches('/')
    };
    if target.is_empty() {
        return String::new();
    }
    let encoded_token: String =
        url::form_urlencoded::byte_serialize(token.as_bytes()).collect();
    let fragment = encode_pairing_fragment(lan_url, public_url, token);
    format!("{target}/?token={encoded_token}#pair={fragment}")
}

/// 生成局域网扫码下载 APK 链接（优先局域网直下，无局域网时回退公网）。
pub fn build_apk_download_url(lan_url: &str, public_url: &str, token: &str) -> String {
    let base = if !lan_url.trim().is_empty() {
        lan_url.trim().trim_end_matches('/')
    } else {
        public_url.trim().trim_end_matches('/')
    };
    if base.is_empty() {
        return String::new();
    }
    let encoded_token: String =
        url::form_urlencoded::byte_serialize(token.as_bytes()).collect();
    format!("{base}/download/android.apk?token={encoded_token}")
}

fn generate_high_entropy_token() -> String {
    // 使用两个随机 UUID v4 拼接取 32 字节 Base64URL，高熵且免 URL 转义歧义
    let mut bytes = Vec::with_capacity(32);
    bytes.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(&bytes[..24])
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverEntry {
    pub seq: u64,
    pub status: String,
    pub answer: String,
    pub qtype: String,
    pub reason: String,
    pub question: String,
    pub label: String,
    pub model: String,
    pub timestamp: i64,
    pub time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clear_history: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverExtensionStatus {
    pub auto_recognize_enabled: Option<bool>,
    pub display_mode: String,
    pub display_channels: Vec<String>,
    pub push_to_phone: bool,
    pub browser: String,
    pub version: String,
    pub updated_at: i64,
}

impl Default for ReceiverExtensionStatus {
    fn default() -> Self {
        Self {
            auto_recognize_enabled: None,
            display_mode: String::new(),
            display_channels: Vec::new(),
            push_to_phone: true,
            browser: String::new(),
            version: String::new(),
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStateSnapshot {
    pub receiver_id: String,
    pub latest: ReceiverEntry,
    pub history: Vec<ReceiverEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updates: Option<Vec<ReceiverEntry>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverMetaSnapshot {
    pub meta_seq: u64,
    pub version: String,
    pub notifications_configured: bool,
    pub has_lan_url: bool,
    pub has_public_url: bool,
    pub extension: ReceiverExtensionStatus,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IncomingAnswerPayload {
    pub status: Option<String>,
    pub answer: Option<String>,
    pub qtype: Option<String>,
    pub reason: Option<String>,
    pub question: Option<String>,
    pub label: Option<String>,
    pub model: Option<String>,
    pub timestamp: Option<i64>,
    pub request_id: Option<String>,
    pub started_at: Option<i64>,
    pub test_notification: Option<bool>,
    pub extension_status: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPairingSnapshot {
    pub running: bool,
    pub auto_start: bool,
    pub port: u16,
    pub bind_error: Option<String>,
    pub lan_ip: String,
    pub lan_url: String,
    pub public_url: String,
    pub token: String,
    pub qr_content: String,
    pub apk_download_url: String,
    pub apk_available: bool,
    pub pair_json: String,
    pub online_clients: usize,
    pub last_client_seen_at: Option<i64>,
    pub interfaces: Vec<LanInterfaceItem>,
    pub skipped_virtual: Vec<String>,
    pub tunnel: TunnelStatusSnapshot,
    pub mipush: MiPushConfigView,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverClientsChangedEvent {
    pub online_clients: usize,
    pub last_client_seen_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverTestPushResult {
    pub ok: bool,
    pub seq: u64,
    pub online_clients: usize,
    pub mipush: Option<MiPushSendResult>,
}

#[derive(Debug, Clone)]
pub enum ReceiverStreamSignal {
    Update(Box<ReceiverEntry>),
    Meta(u64),
}

struct StateInner {
    instance_id: String,
    request_id: String,
    request_started_at: i64,
    terminal_requests: VecDeque<String>,
    latest: ReceiverEntry,
    history: VecDeque<ReceiverEntry>,
    updates: VecDeque<ReceiverEntry>,
    meta_seq: u64,
    extension_status: ReceiverExtensionStatus,
}

impl StateInner {
    fn new() -> Self {
        Self {
            instance_id: uuid::Uuid::new_v4().simple().to_string()[..24].to_string(),
            request_id: String::new(),
            request_started_at: 0,
            terminal_requests: VecDeque::new(),
            latest: ReceiverEntry {
                seq: 0,
                status: "idle".to_string(),
                answer: "等待识题".to_string(),
                qtype: "已就绪".to_string(),
                reason: String::new(),
                question: String::new(),
                label: String::new(),
                model: String::new(),
                timestamp: 0,
                time: String::new(),
                clear_history: None,
            },
            history: VecDeque::with_capacity(ANSWERS_LIMIT),
            updates: VecDeque::with_capacity(ANSWERS_LIMIT),
            meta_seq: 0,
            extension_status: ReceiverExtensionStatus::default(),
        }
    }

    fn finish_request(&mut self, request_id: String) {
        if !self.terminal_requests.iter().any(|r| r == &request_id) {
            self.terminal_requests.push_back(request_id);
            while self.terminal_requests.len() > ANSWERS_LIMIT * 2 {
                self.terminal_requests.pop_front();
            }
        }
    }

    fn apply_extension_status(&mut self, raw: &serde_json::Value) -> bool {
        let Some(obj) = raw.as_object() else {
            return false;
        };
        if let Some(v) = obj.get("autoRecognizeEnabled") {
            if v.is_null() {
                self.extension_status.auto_recognize_enabled = None;
            } else if let Some(b) = v.as_bool() {
                self.extension_status.auto_recognize_enabled = Some(b);
            }
        }
        if let Some(mode) = obj.get("displayMode").and_then(|v| v.as_str()) {
            if matches!(mode, "answer_only" | "qa" | "") {
                self.extension_status.display_mode = mode.to_string();
            }
        }
        if let Some(arr) = obj.get("displayChannels").and_then(|v| v.as_array()) {
            self.extension_status.display_channels = arr
                .iter()
                .filter_map(|v| v.as_str())
                .filter(|s| matches!(*s, "badge" | "page" | "bookmark"))
                .map(str::to_string)
                .collect();
        }
        if let Some(b) = obj.get("pushToPhone").and_then(|v| v.as_bool()) {
            self.extension_status.push_to_phone = b;
        }
        if let Some(b) = obj.get("browser").and_then(|v| v.as_str()) {
            self.extension_status.browser = b.trim().chars().take(40).collect();
        }
        if let Some(v) = obj.get("version").and_then(|v| v.as_str()) {
            self.extension_status.version = v.trim().chars().take(24).collect();
        }
        let ts = obj
            .get("updatedAt")
            .and_then(|v| v.as_i64())
            .filter(|&n| n > 0)
            .unwrap_or_else(|| Utc::now().timestamp_millis());
        self.extension_status.updated_at = ts;
        self.meta_seq += 1;
        true
    }
}

struct AuthFailureWindow {
    failures: Vec<i64>,
    blocked_until: i64,
}

pub struct ReceiverService {
    pub app_data_dir: PathBuf,
    running: AtomicBool,
    auto_start: AtomicBool,
    port: Mutex<u16>,
    bind_error: Mutex<Option<String>>,
    token: Mutex<String>,
    selected_ip: Mutex<String>,
    discovery_cache: Mutex<LanDiscoveryResult>,
    mipush_cfg: Mutex<MiPushStoredConfig>,
    state: Mutex<StateInner>,
    stream_tx: broadcast::Sender<ReceiverStreamSignal>,
    sse_clients: Mutex<HashMap<u64, watch::Sender<bool>>>,
    next_sse_id: AtomicU64,
    recent_poll_clients: Mutex<HashMap<String, i64>>,
    last_client_seen_at: Mutex<Option<i64>>,
    auth_failures: Mutex<HashMap<String, AuthFailureWindow>>,
    server_shutdown: Mutex<Option<watch::Sender<bool>>>,
    server_done: Mutex<Option<watch::Receiver<bool>>>,
    server_generation: AtomicU64,
    pub tunnel: TunnelManager,
}

impl ReceiverService {
    pub fn new(db: &Database, app_data_dir: PathBuf) -> Self {
        // 1. 一次配对、重启免重扫：从 SQLite 读取既有口令，仅首次启动生成高熵口令并落库
        let existing_token = db
            .get_setting("receiver_token")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
            .filter(|s| s.trim().len() >= 12);
        let token = match existing_token {
            Some(t) => t,
            None => {
                let fresh = generate_high_entropy_token();
                let _ = db.set_setting(
                    "receiver_token",
                    &serde_json::to_string(&fresh).unwrap_or_default(),
                );
                fresh
            }
        };

        let auto_start = db
            .get_setting("receiver_auto_start")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<bool>(&raw).ok())
            .unwrap_or(true);

        let port = db
            .get_setting("receiver_port")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<u16>(&raw).ok())
            .filter(|&p| p >= 1024)
            .unwrap_or(RECEIVER_DEFAULT_PORT);

        let saved_ip = db
            .get_setting("receiver_selected_ip")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
            .unwrap_or_default();

        let discovery = discover_lan_interfaces();
        let selected_ip = if !saved_ip.is_empty()
            && discovery.interfaces.iter().any(|i| i.ip == saved_ip)
        {
            saved_ip
        } else {
            discovery.recommended_ip.clone()
        };

        let tunnel_protocol = db
            .get_setting("receiver_tunnel_protocol")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
            .unwrap_or_else(|| "auto".to_string());

        let mipush_cfg = db
            .get_setting("receiver_mipush_config")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<MiPushStoredConfig>(&raw).ok())
            .unwrap_or_default();

        let (stream_tx, _) = broadcast::channel(128);

        Self {
            app_data_dir,
            running: AtomicBool::new(false),
            auto_start: AtomicBool::new(auto_start),
            port: Mutex::new(port),
            bind_error: Mutex::new(None),
            token: Mutex::new(token),
            selected_ip: Mutex::new(selected_ip),
            discovery_cache: Mutex::new(discovery),
            mipush_cfg: Mutex::new(mipush_cfg),
            state: Mutex::new(StateInner::new()),
            stream_tx,
            sse_clients: Mutex::new(HashMap::new()),
            next_sse_id: AtomicU64::new(1),
            recent_poll_clients: Mutex::new(HashMap::new()),
            last_client_seen_at: Mutex::new(None),
            auth_failures: Mutex::new(HashMap::new()),
            server_shutdown: Mutex::new(None),
            server_done: Mutex::new(None),
            server_generation: AtomicU64::new(0),
            tunnel: TunnelManager::new(tunnel_protocol),
        }
    }

    pub fn auto_start_enabled(&self) -> bool {
        self.auto_start.load(Ordering::SeqCst)
    }

    pub fn set_auto_start(&self, db: &Database, enabled: bool) -> Result<(), String> {
        self.auto_start.store(enabled, Ordering::SeqCst);
        db.set_setting(
            "receiver_auto_start",
            if enabled { "true" } else { "false" },
        )
    }

    pub fn port(&self) -> u16 {
        *self.port.lock().unwrap()
    }

    pub fn set_port(&self, db: &Database, port: u16) -> Result<(), String> {
        if port < 1024 {
            return Err("端口号必须在 1024–65535 之间。".into());
        }
        *self.port.lock().unwrap() = port;
        db.set_setting("receiver_port", &port.to_string())
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn set_running(&self, running: bool, err: Option<String>) {
        self.running.store(running, Ordering::SeqCst);
        *self.bind_error.lock().unwrap() = err;
    }

    pub fn next_server_generation(&self) -> u64 {
        self.server_generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn set_running_if_generation(&self, generation: u64, running: bool, err: Option<String>) -> bool {
        if self.server_generation.load(Ordering::SeqCst) != generation {
            return false;
        }
        self.set_running(running, err);
        true
    }

    pub fn register_server_handles(
        &self,
        shutdown_tx: watch::Sender<bool>,
        done_rx: watch::Receiver<bool>,
    ) {
        let old = self.server_shutdown.lock().unwrap().replace(shutdown_tx);
        if let Some(prev) = old {
            let _ = prev.send(true);
        }
        *self.server_done.lock().unwrap() = Some(done_rx);
    }

    pub fn stop_server_and_disconnect(&self) {
        self.server_generation.fetch_add(1, Ordering::SeqCst);
        if let Some(tx) = self.server_shutdown.lock().unwrap().take() {
            let _ = tx.send(true);
        }
        self.kick_all_sse_clients();
        self.set_running(false, None);
    }

    /// 异步停止旧服务并限时等待原监听器释放端口，避免换端口/重启时 AddrInUse 或旧退出回调覆写状态。
    pub async fn stop_server_and_wait(&self) {
        self.stop_server_and_disconnect();
        let done_rx = self.server_done.lock().unwrap().take();
        if let Some(mut rx) = done_rx {
            if !*rx.borrow() {
                let _ = tokio::time::timeout(std::time::Duration::from_millis(1500), rx.changed()).await;
            }
        }
    }

    pub fn current_token(&self) -> String {
        self.token.lock().unwrap().clone()
    }

    /// 常量时间比对口令并带单 IP 防爆破限频。
    pub fn accepts_token(&self, reader_id: &str, provided: &str) -> bool {
        let now = Utc::now().timestamp_millis();
        {
            let map = self.auth_failures.lock().unwrap();
            if let Some(win) = map.get(reader_id) {
                if win.blocked_until > now {
                    return false;
                }
            }
        }
        let expected = self.token.lock().unwrap().clone();
        let matched = constant_time_eq(expected.as_bytes(), provided.as_bytes());
        if matched {
            self.auth_failures.lock().unwrap().remove(reader_id);
            return true;
        }
        let mut map = self.auth_failures.lock().unwrap();
        let entry = map.entry(reader_id.to_string()).or_insert(AuthFailureWindow {
            failures: Vec::new(),
            blocked_until: 0,
        });
        entry.failures.retain(|&ts| now - ts <= 60_000);
        entry.failures.push(now);
        if entry.failures.len() >= 20 {
            entry.blocked_until = now + 60_000;
            entry.failures.clear();
        }
        false
    }

    /// 一键轮换口令：持久化新口令并立刻踢出全部在线旧设备。
    pub fn rotate_token(&self, db: &Database, app: Option<&AppHandle>) -> Result<String, String> {
        let fresh = generate_high_entropy_token();
        db.set_setting(
            "receiver_token",
            &serde_json::to_string(&fresh).unwrap_or_default(),
        )?;
        *self.token.lock().unwrap() = fresh.clone();
        self.auth_failures.lock().unwrap().clear();
        self.recent_poll_clients.lock().unwrap().clear();
        self.kick_all_sse_clients();
        if let Some(a) = app {
            self.emit_pairing_updated(a);
            self.emit_clients_changed(a);
        }
        Ok(fresh)
    }

    pub fn refresh_interfaces(&self) -> LanDiscoveryResult {
        let disc = discover_lan_interfaces();
        let mut cur_ip = self.selected_ip.lock().unwrap();
        if cur_ip.is_empty() || !disc.interfaces.iter().any(|i| i.ip == *cur_ip) {
            *cur_ip = disc.recommended_ip.clone();
        }
        *self.discovery_cache.lock().unwrap() = disc.clone();
        disc
    }

    pub fn set_selected_interface(
        &self,
        db: &Database,
        ip: &str,
        app: Option<&AppHandle>,
    ) -> Result<(), String> {
        let clean = ip.trim();
        if !clean.is_empty() && !network::usable_lan_ip(clean) {
            return Err(format!("无效或非物理局域网 IP 地址: {clean}"));
        }
        *self.selected_ip.lock().unwrap() = clean.to_string();
        db.set_setting(
            "receiver_selected_ip",
            &serde_json::to_string(clean).unwrap_or_default(),
        )?;
        if let Some(a) = app {
            self.emit_pairing_updated(a);
        }
        Ok(())
    }

    pub fn lan_url(&self) -> String {
        let ip = self.selected_ip.lock().unwrap().clone();
        if ip.is_empty() {
            String::new()
        } else {
            format!("http://{ip}:{}", self.port())
        }
    }

    pub fn public_url(&self) -> String {
        self.tunnel.public_url()
    }

    pub fn mipush_config(&self) -> MiPushStoredConfig {
        self.mipush_cfg.lock().unwrap().clone()
    }

    pub fn save_mipush(
        &self,
        db: &Database,
        cfg: MiPushStoredConfig,
        app_secret: Option<String>,
        app: Option<&AppHandle>,
    ) -> Result<MiPushConfigView, String> {
        let secret_to_validate = app_secret.as_deref().unwrap_or("");
        validate_mipush_inputs(
            secret_to_validate,
            cfg.reg_id.trim(),
            cfg.channel_id.trim(),
            cfg.template_id.trim(),
        )?;
        if let Some(secret) = app_secret.as_deref() {
            write_mipush_secret(Some(secret))?;
        }
        let clean = MiPushStoredConfig {
            enabled: cfg.enabled,
            reg_id: cfg.reg_id.trim().to_string(),
            channel_id: cfg.channel_id.trim().to_string(),
            template_id: cfg.template_id.trim().to_string(),
        };
        db.set_setting(
            "receiver_mipush_config",
            &serde_json::to_string(&clean).unwrap_or_default(),
        )?;
        *self.mipush_cfg.lock().unwrap() = clean.clone();
        // 触发 meta 变更，通知移动端 notificationsConfigured 更新
        {
            let mut s = self.state.lock().unwrap();
            s.meta_seq += 1;
            let _ = self.stream_tx.send(ReceiverStreamSignal::Meta(s.meta_seq));
        }
        if let Some(a) = app {
            self.emit_pairing_updated(a);
        }
        Ok(build_mipush_view(&clean))
    }

    pub fn save_tunnel_protocol(&self, db: &Database, protocol: &str) -> Result<String, String> {
        let proto = normalize_protocol(protocol);
        db.set_setting(
            "receiver_tunnel_protocol",
            &serde_json::to_string(&proto).unwrap_or_default(),
        )?;
        Ok(proto)
    }

    pub fn register_sse_client(&self, app: Option<&AppHandle>) -> (u64, watch::Receiver<bool>) {
        let id = self.next_sse_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = watch::channel(false);
        self.sse_clients.lock().unwrap().insert(id, tx);
        *self.last_client_seen_at.lock().unwrap() = Some(Utc::now().timestamp_millis());
        if let Some(a) = app {
            self.emit_clients_changed(a);
        }
        (id, rx)
    }

    pub fn unregister_sse_client(&self, id: u64, app: Option<&AppHandle>) {
        self.sse_clients.lock().unwrap().remove(&id);
        if let Some(a) = app {
            self.emit_clients_changed(a);
        }
    }

    pub fn touch_poll_client(&self, reader_id: &str, app: Option<&AppHandle>) {
        let now = Utc::now().timestamp_millis();
        let prev_count = self.online_client_count();
        {
            let mut map = self.recent_poll_clients.lock().unwrap();
            map.insert(reader_id.to_string(), now);
            map.retain(|_, &mut ts| now - ts <= 25_000);
        }
        *self.last_client_seen_at.lock().unwrap() = Some(now);
        if self.online_client_count() != prev_count {
            if let Some(a) = app {
                self.emit_clients_changed(a);
            }
        }
    }

    pub fn kick_all_sse_clients(&self) {
        let mut map = self.sse_clients.lock().unwrap();
        for (_, tx) in map.drain() {
            let _ = tx.send(true);
        }
    }

    pub fn online_client_count(&self) -> usize {
        let sse_count = self.sse_clients.lock().unwrap().len();
        let now = Utc::now().timestamp_millis();
        let poll_count = {
            let mut map = self.recent_poll_clients.lock().unwrap();
            map.retain(|_, &mut ts| now - ts <= 25_000);
            map.len()
        };
        if sse_count > 0 {
            sse_count
        } else {
            poll_count
        }
    }

    pub fn subscribe_stream(&self) -> broadcast::Receiver<ReceiverStreamSignal> {
        self.stream_tx.subscribe()
    }

    pub fn instance_id(&self) -> String {
        self.state.lock().unwrap().instance_id.clone()
    }

    pub fn state_snapshot(&self, since: Option<u64>) -> ReceiverStateSnapshot {
        let s = self.state.lock().unwrap();
        let updates = since
            .filter(|&seq| seq < s.latest.seq)
            .map(|seq| {
                s.updates
                    .iter()
                    .filter(|e| e.seq > seq)
                    .cloned()
                    .collect::<Vec<_>>()
            });
        ReceiverStateSnapshot {
            receiver_id: s.instance_id.clone(),
            latest: s.latest.clone(),
            history: s.history.iter().cloned().collect(),
            updates,
        }
    }

    pub fn current_seq(&self) -> u64 {
        self.state.lock().unwrap().latest.seq
    }

    pub fn meta_snapshot(&self) -> ReceiverMetaSnapshot {
        let mipush_view = build_mipush_view(&self.mipush_config());
        let lan_url = self.lan_url();
        let public_url = self.public_url();
        let s = self.state.lock().unwrap();
        ReceiverMetaSnapshot {
            meta_seq: s.meta_seq,
            version: RECEIVER_VERSION.to_string(),
            notifications_configured: mipush_view.configured,
            has_lan_url: !lan_url.is_empty(),
            has_public_url: !public_url.is_empty(),
            extension: s.extension_status.clone(),
        }
    }

    pub fn update_extension_status(&self, raw: &serde_json::Value) -> u64 {
        let mut s = self.state.lock().unwrap();
        if s.apply_extension_status(raw) {
            let _ = self.stream_tx.send(ReceiverStreamSignal::Meta(s.meta_seq));
        }
        s.meta_seq
    }

    /// 发布识题状态或答案至手机接收端，必要时异步推送 MiPush。
    pub fn publish_answer(&self, payload: IncomingAnswerPayload) -> (u64, bool) {
        let now_local = Local::now();
        let now_ms = Utc::now().timestamp_millis();
        let timestamp = payload
            .timestamp
            .filter(|&t| t > 0)
            .unwrap_or(now_ms);
        let status = payload
            .status
            .clone()
            .filter(|s| matches!(s.as_str(), "idle" | "loading" | "done" | "error" | "ping"))
            .unwrap_or_else(|| "done".to_string());
        let request_id = payload
            .request_id
            .clone()
            .filter(|s| s.len() <= 128)
            .unwrap_or_default();
        let started_at = payload
            .started_at
            .filter(|&t| t > 0 && t <= now_ms + 60_000)
            .unwrap_or(0);
        let is_test = status == "ping" && payload.test_notification == Some(true);

        let mut entry = ReceiverEntry {
            seq: 0,
            status: status.clone(),
            answer: payload.answer.clone().unwrap_or_default(),
            qtype: payload.qtype.clone().unwrap_or_default(),
            reason: payload.reason.clone().unwrap_or_default(),
            question: payload.question.clone().unwrap_or_default(),
            label: payload.label.clone().unwrap_or_default(),
            model: payload.model.clone().unwrap_or_default(),
            timestamp,
            time: now_local.format("%H:%M:%S").to_string(),
            clear_history: None,
        };

        let (seq, accepted_answer, meta_seq_opt, push_entry_opt) = {
            let mut s = self.state.lock().unwrap();
            let meta_updated = payload
                .extension_status
                .as_ref()
                .map(|raw| s.apply_extension_status(raw))
                .unwrap_or(false);
            let meta_seq_opt = if meta_updated { Some(s.meta_seq) } else { None };

            if !request_id.is_empty() && s.terminal_requests.iter().any(|r| r == &request_id) {
                (s.latest.seq, false, meta_seq_opt, None)
            } else if status == "idle" {
                if !request_id.is_empty() && started_at > 0 {
                    s.finish_request(request_id.clone());
                }
                if request_id.is_empty()
                    || request_id != s.request_id
                    || s.latest.status != "loading"
                {
                    (s.latest.seq, false, meta_seq_opt, None)
                } else {
                    s.request_id.clear();
                    entry.answer = "等待识题".to_string();
                    entry.qtype = "已就绪".to_string();
                    entry.seq = s.latest.seq + 1;
                    s.latest = entry.clone();
                    s.updates.push_back(entry.clone());
                    while s.updates.len() > ANSWERS_LIMIT {
                        s.updates.pop_front();
                    }
                    (entry.seq, false, meta_seq_opt, Some(entry))
                }
            } else if status == "ping" && (!is_test || s.latest.status == "loading") {
                (s.latest.seq, false, meta_seq_opt, None)
            } else {
                let mut rejected = false;
                if !request_id.is_empty() && started_at > 0 {
                    if started_at < s.request_started_at {
                        rejected = true;
                    } else {
                        s.request_id = request_id.clone();
                        s.request_started_at = started_at;
                    }
                } else if status == "loading"
                    || request_id.is_empty()
                    || s.request_id.is_empty()
                    || s.latest.status != "loading"
                {
                    s.request_id = request_id.clone();
                } else if (status == "done" || status == "error") && request_id != s.request_id {
                    rejected = true;
                }

                if rejected {
                    (s.latest.seq, false, meta_seq_opt, None)
                } else {
                    entry.seq = s.latest.seq + 1;
                    s.latest = entry.clone();
                    s.updates.push_back(entry.clone());
                    while s.updates.len() > ANSWERS_LIMIT {
                        s.updates.pop_front();
                    }
                    if !request_id.is_empty() && (status == "done" || status == "error") {
                        s.finish_request(request_id.clone());
                        if s.request_id == request_id {
                            s.request_id.clear();
                        }
                    }
                    let accepted = status == "done"
                        && !entry.answer.is_empty()
                        && entry.answer != "OK"
                        && entry.answer != "···";
                    if accepted {
                        s.history.push_front(entry.clone());
                        while s.history.len() > ANSWERS_LIMIT {
                            s.history.pop_back();
                        }
                    }
                    (entry.seq, accepted, meta_seq_opt, Some(entry))
                }
            }
        };

        if let Some(mseq) = meta_seq_opt {
            let _ = self.stream_tx.send(ReceiverStreamSignal::Meta(mseq));
        }
        if let Some(pushed) = push_entry_opt {
            let _ = self
                .stream_tx
                .send(ReceiverStreamSignal::Update(Box::new(pushed)));
        }

        // 若启用了 MiPush 且属于有效答案，异步后台发送（不阻塞接口响应）
        if accepted_answer && !is_test {
            let cfg = self.mipush_config();
            if cfg.enabled && !cfg.reg_id.is_empty() {
                if let Some(secret) = read_mipush_secret() {
                    let ans = payload.answer.unwrap_or_default();
                    let req = payload.request_id;
                    tauri::async_runtime::spawn(async move {
                        let _ = send_mipush_notification(
                            &cfg,
                            &secret,
                            &ans,
                            req.as_deref(),
                            false,
                            Some(timestamp),
                        )
                        .await;
                    });
                }
            }
        }

        (seq, accepted_answer)
    }

    pub fn clear_history(&self) -> (u64, usize) {
        let now_local = Local::now();
        let entry = {
            let mut s = self.state.lock().unwrap();
            let cleared = s.history.len();
            s.history.clear();
            s.request_id.clear();
            let entry = ReceiverEntry {
                seq: s.latest.seq + 1,
                status: "idle".to_string(),
                answer: "等待识题".to_string(),
                qtype: "已就绪".to_string(),
                reason: String::new(),
                question: String::new(),
                label: String::new(),
                model: String::new(),
                timestamp: Utc::now().timestamp_millis(),
                time: now_local.format("%H:%M:%S").to_string(),
                clear_history: Some(true),
            };
            s.latest = entry.clone();
            s.updates.clear();
            s.updates.push_back(entry.clone());
            (entry, cleared)
        };
        let seq = entry.0.seq;
        let cleared = entry.1;
        let _ = self
            .stream_tx
            .send(ReceiverStreamSignal::Update(Box::new(entry.0)));
        (seq, cleared)
    }

    pub async fn send_test_push(&self) -> ReceiverTestPushResult {
        let req_id = uuid::Uuid::new_v4().simple().to_string();
        let now_ms = Utc::now().timestamp_millis();
        let (seq, _) = self.publish_answer(IncomingAnswerPayload {
            status: Some("ping".to_string()),
            answer: Some("A（知微桌面端测试推送成功）".to_string()),
            qtype: Some("连通测试".to_string()),
            reason: Some("手机已成功连通桌面端内置 18765 接收服务，考场识题结果将实时送达。".to_string()),
            label: Some("测试推送".to_string()),
            model: Some("知微 · Lucid".to_string()),
            timestamp: Some(now_ms),
            request_id: Some(req_id.clone()),
            test_notification: Some(true),
            ..Default::default()
        });

        let cfg = self.mipush_config();
        let mipush_res = if cfg.enabled && !cfg.reg_id.is_empty() {
            if let Some(secret) = read_mipush_secret() {
                Some(
                    send_mipush_notification(
                        &cfg,
                        &secret,
                        "A（测试推送成功）",
                        Some(&req_id),
                        true,
                        Some(now_ms),
                    )
                    .await,
                )
            } else {
                Some(MiPushSendResult {
                    status: "missing_secret".to_string(),
                    trace_id: String::new(),
                    receipt_id: String::new(),
                    detail: "系统钥匙串中尚未配置 MiPush AppSecret".to_string(),
                })
            }
        } else {
            None
        };

        ReceiverTestPushResult {
            ok: true,
            seq,
            online_clients: self.online_client_count(),
            mipush: mipush_res,
        }
    }

    pub fn pairing_snapshot(&self, apk_available: bool) -> ReceiverPairingSnapshot {
        let disc = self.discovery_cache.lock().unwrap().clone();
        let lan_ip = self.selected_ip.lock().unwrap().clone();
        let lan_url = self.lan_url();
        let public_url = self.public_url();
        let token = self.current_token();
        let qr_content = build_pairing_qr_link(&lan_url, &public_url, &token);
        let apk_download_url = build_apk_download_url(&lan_url, &public_url, &token);
        let pair_json = serde_json::json!({
            "lanUrl": lan_url,
            "publicUrl": public_url,
            "token": token
        })
        .to_string();

        ReceiverPairingSnapshot {
            running: self.is_running(),
            auto_start: self.auto_start_enabled(),
            port: self.port(),
            bind_error: self.bind_error.lock().unwrap().clone(),
            lan_ip,
            lan_url,
            public_url,
            token,
            qr_content,
            apk_download_url,
            apk_available,
            pair_json,
            online_clients: self.online_client_count(),
            last_client_seen_at: *self.last_client_seen_at.lock().unwrap(),
            interfaces: disc.interfaces,
            skipped_virtual: disc.skipped_virtual,
            tunnel: self.tunnel.snapshot(),
            mipush: build_mipush_view(&self.mipush_config()),
        }
    }

    pub fn emit_pairing_updated(&self, app: &AppHandle) {
        let apk_ok = server::resolve_android_apk_path(Some(app)).is_some();
        let snap = self.pairing_snapshot(apk_ok);
        let _ = app.emit("receiver:pairing_updated", &snap);
    }

    pub fn emit_clients_changed(&self, app: &AppHandle) {
        let ev = ReceiverClientsChangedEvent {
            online_clients: self.online_client_count(),
            last_client_seen_at: *self.last_client_seen_at.lock().unwrap(),
        };
        let _ = app.emit("receiver:clients_changed", &ev);
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
