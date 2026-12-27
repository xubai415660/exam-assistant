pub mod browsers;
pub mod server;

use crate::banks::{list_banks, SyncedBankItem};
use crate::db::Database;
use crate::matcher::{BankQuestion, MappedOptionDetail};
use crate::models::store::{
    bump_config_version, get_active_route, get_config_version, get_provider,
    reveal_provider_api_key, SecretStore,
};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use tokio::sync::{broadcast, watch};

pub const BRIDGE_DEFAULT_PORT: u16 = 18766;
pub const BRIDGE_TOKEN_HEADER: &str = "X-Lucid-Bridge-Token";
pub const BRIDGE_EXTENSION_ORIGIN_HEADER: &str = "X-Lucid-Extension-Origin";

pub fn normalize_solve_mode(raw: &str) -> &'static str {
    match raw.trim() {
        "bank_only" => "bank_only",
        "model_only" => "model_only",
        _ => "hybrid",
    }
}

pub fn get_banks_version(db: &Database) -> i64 {
    db.get_setting("banks_version")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<i64>(&s).ok())
        .unwrap_or(1)
}

pub fn bump_banks_version(db: &Database) -> i64 {
    let next = get_banks_version(db) + 1;
    let _ = db.set_setting("banks_version", &next.to_string());
    next
}

// ========== 协议契约结构（严格对齐 packages/protocol/src/index.ts）==========

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeHealthResponse {
    pub ok: bool,
    pub app_version: String,
    pub config_version: i64,
    pub banks_version: i64,
    pub supported_modes: Vec<String>,
    pub paired: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgePairRequest {
    pub pair_nonce: String,
    pub extension_id: String,
    pub browser_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgePairResponse {
    pub ok: bool,
    pub bridge_token: String,
    pub sync_mode: String,
    pub config_version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeModelRoute {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    /// 仅在 full_offline 模式且用户显式授权时下发
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeReceiverStatus {
    pub running: bool,
    pub port: u16,
    pub lan_url: String,
    pub public_url: String,
    pub answer_url: String,
    pub online_clients: usize,
    pub push_recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeConfigSnapshot {
    pub config_version: i64,
    pub banks_version: i64,
    pub sync_mode: String,
    pub solve_mode: String,
    pub solve_mode_updated_at: i64,
    pub primary: BridgeModelRoute,
    pub backup_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup: Option<BridgeModelRoute>,
    pub syllabus_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_prompt: Option<String>,
    pub auto_recognize_enabled: bool,
    pub enabled_bank_count: usize,
    pub total_enabled_questions: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receiver: Option<BridgeReceiverStatus>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum BridgeOptionInput {
    Structured {
        #[serde(default)]
        letter: Option<String>,
        text: String,
    },
    Plain(String),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgePageQuestionInput {
    pub page_number: Option<i32>,
    #[serde(rename = "type", default)]
    pub qtype: Option<String>,
    pub stem: String,
    #[serde(default)]
    pub options: Vec<BridgeOptionInput>,
    pub complete: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSolveRequest {
    pub request_id: String,
    pub image_data_url: Option<String>,
    pub question_text: Option<String>,
    pub options: Option<Vec<BridgeOptionInput>>,
    pub questions: Option<Vec<BridgePageQuestionInput>>,
    pub layout: Option<String>,
    pub solve_mode: Option<String>,
    pub force_model: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeReportRequest {
    pub request_id: String,
    pub status: String,
    pub answer: Option<String>,
    pub reason: Option<String>,
    pub question_text: Option<String>,
    pub options: Option<Vec<BridgeOptionInput>>,
    pub qtype: Option<String>,
    pub result_source: Option<String>,
    pub display_model: Option<String>,
    pub reordered: Option<bool>,
    pub mapped_options: Option<Vec<MappedOptionDetail>>,
    pub duration_ms: Option<u64>,
    pub timestamp: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeBanksResponse {
    pub ok: bool,
    pub banks_version: i64,
    pub unchanged: bool,
    pub total_banks: usize,
    pub total_questions: usize,
    pub banks: Vec<SyncedBankItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeBankPushRequest {
    pub id: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub questions: Vec<BankQuestion>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeHistoryItem {
    pub id: String,
    pub created_at: i64,
    pub trigger_source: String,
    pub layout: String,
    pub result_source: String,
    pub status: String,
    pub qtype: String,
    pub question_text: String,
    pub options: Vec<String>,
    pub answer: String,
    pub reason: String,
    pub display_model: String,
    pub used_backup: bool,
    pub total_duration_ms: i64,
    pub reordered: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub mapped_options: Vec<MappedOptionDetail>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeHistoryResponse {
    pub ok: bool,
    pub total: i64,
    pub items: Vec<BridgeHistoryItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSolveSyncedEvent {
    pub record_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin_client_id: Option<String>,
    pub trigger_source: String,
    pub result_source: String,
    pub status: String,
    pub qtype: String,
    pub question_text: String,
    pub options: Vec<String>,
    pub answer: String,
    pub reason: String,
    pub display_model: String,
    pub used_backup: bool,
    pub duration_ms: i64,
    pub reordered: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub mapped_options: Vec<MappedOptionDetail>,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedClientItem {
    pub id: String,
    pub client_type: String,
    pub name: String,
    pub client_identifier: String,
    pub sync_mode: String,
    pub last_config_version: i64,
    pub last_seen_at: Option<i64>,
    pub created_at: i64,
    pub online: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSolveModeRequest {
    pub solve_mode: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeSolveModeResponse {
    pub ok: bool,
    pub solve_mode: String,
    pub config_version: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatusSnapshot {
    pub running: bool,
    pub port: u16,
    pub bind_error: Option<String>,
    /// 四维语义状态：online | standby | revoked | unpaired | port_conflict
    pub connection_state: String,
    pub last_seen_at: Option<i64>,
    pub has_revoked_clients: bool,
    pub sync_mode: String,
    pub solve_mode: String,
    pub auto_sync: bool,
    pub forward_hud: bool,
    pub config_version: i64,
    pub banks_version: i64,
    pub online_count: usize,
    pub paired_clients: Vec<PairedClientItem>,
    pub install_dir: String,
    pub active_pair_nonce: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeHandshakeEvent {
    pub client_id: String,
    pub browser_name: String,
    pub extension_id: String,
    pub sync_mode: String,
    pub config_version: i64,
    pub primary_model: String,
    pub enabled_bank_count: usize,
}

#[derive(Debug, Clone)]
pub struct BridgeSseBroadcast {
    pub event_type: String,
    pub target_client_id: Option<String>,
    pub data_json: String,
}

struct PairNonceSlot {
    nonce: String,
    expires_at: i64,
    consumed: bool,
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub struct BridgeService {
    pub app_data_dir: PathBuf,
    pub app_version: String,
    pub port: u16,
    running: AtomicBool,
    bind_error: Mutex<Option<String>>,
    sync_mode: Mutex<String>,
    solve_mode: Mutex<String>,
    auto_sync: AtomicBool,
    forward_hud: AtomicBool,
    nonce_slot: Mutex<PairNonceSlot>,
    active_install_dir: Mutex<Option<PathBuf>>,
    event_tx: broadcast::Sender<BridgeSseBroadcast>,
    sse_clients: Mutex<HashMap<String, Vec<watch::Sender<bool>>>>,
}

impl BridgeService {
    pub fn new(db: &Database, app_data_dir: PathBuf, app_version: String, port: u16) -> Self {
        let sync_mode = db
            .get_setting("bridge_sync_mode")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<String>(&s).ok())
            .filter(|m| m == "desktop_proxy" || m == "full_offline")
            .unwrap_or_else(|| "desktop_proxy".to_string());
        let solve_mode = db
            .get_setting("bridge_solve_mode")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<String>(&s).ok())
            .map(|m| normalize_solve_mode(&m).to_string())
            .unwrap_or_else(|| "hybrid".to_string());
        let auto_sync = db
            .get_setting("bridge_auto_sync")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<bool>(&s).ok())
            .unwrap_or(true);
        let forward_hud = db
            .get_setting("bridge_forward_hud")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<bool>(&s).ok())
            .unwrap_or(true);

        let (event_tx, _) = broadcast::channel(64);
        let initial_nonce = Self::gen_nonce();
        let expires_at = Utc::now().timestamp_millis() + 15 * 60 * 1000;

        Self {
            app_data_dir,
            app_version,
            port,
            running: AtomicBool::new(false),
            bind_error: Mutex::new(None),
            sync_mode: Mutex::new(sync_mode),
            solve_mode: Mutex::new(solve_mode),
            auto_sync: AtomicBool::new(auto_sync),
            forward_hud: AtomicBool::new(forward_hud),
            nonce_slot: Mutex::new(PairNonceSlot {
                nonce: initial_nonce,
                expires_at,
                consumed: false,
            }),
            active_install_dir: Mutex::new(None),
            event_tx,
            sse_clients: Mutex::new(HashMap::new()),
        }
    }

    pub fn current_install_dir(&self) -> PathBuf {
        if let Some(dir) = self.active_install_dir.lock().unwrap().clone() {
            return dir;
        }
        for cand in browsers::extension_dir_candidates(&self.app_data_dir) {
            if browsers::validate_extension_dir_structure(&cand).is_ok() {
                return cand;
            }
        }
        browsers::stable_extension_dir(&self.app_data_dir)
    }

    pub fn set_active_install_dir(&self, dir: PathBuf) {
        *self.active_install_dir.lock().unwrap() = Some(dir);
    }

    fn gen_nonce() -> String {
        uuid::Uuid::new_v4().simple().to_string()
    }

    pub fn set_running_state(&self, running: bool, bind_error: Option<String>) {
        self.running.store(running, Ordering::SeqCst);
        *self.bind_error.lock().unwrap() = bind_error;
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn get_sync_mode(&self) -> String {
        self.sync_mode.lock().unwrap().clone()
    }

    pub fn get_solve_mode(&self) -> String {
        self.solve_mode.lock().unwrap().clone()
    }

    pub fn get_solve_mode_updated_at(&self, db: &Database) -> i64 {
        db.get_setting("solve_mode_updated_at")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<i64>(&s).ok())
            .unwrap_or(0)
    }

    pub fn set_solve_mode(
        &self,
        db: &Database,
        mode: &str,
        app: Option<&AppHandle>,
    ) -> Result<BridgeStatusSnapshot, String> {
        let normalized = normalize_solve_mode(mode);
        let now = Utc::now().timestamp_millis();
        db.set_setting(
            "bridge_solve_mode",
            &serde_json::to_string(normalized).unwrap(),
        )?;
        db.set_setting("solve_mode_updated_at", &now.to_string())?;
        // 必须递增 config_version，避免扩展重连对比版本号时静默跳过 solveMode 对齐（BUG-021）
        let _ = bump_config_version(db)?;
        *self.solve_mode.lock().unwrap() = normalized.to_string();
        if let Some(a) = app {
            let _ = a.emit(
                "solve:mode_changed",
                serde_json::json!({
                    "solveMode": normalized,
                    "configVersion": get_config_version(db),
                    "updatedAt": now,
                }),
            );
        }
        self.notify_config_updated(db, app);
        Ok(self.status_snapshot(db))
    }

    pub fn get_auto_sync(&self) -> bool {
        self.auto_sync.load(Ordering::SeqCst)
    }

    pub fn get_forward_hud(&self) -> bool {
        self.forward_hud.load(Ordering::SeqCst)
    }

    pub fn issue_pair_nonce(&self) -> String {
        let mut slot = self.nonce_slot.lock().unwrap();
        let next = Self::gen_nonce();
        slot.nonce = next.clone();
        slot.expires_at = Utc::now().timestamp_millis() + 15 * 60 * 1000;
        slot.consumed = false;
        let ext_dir = self.current_install_dir();
        let _ = browsers::write_ephemeral_pair_file(&ext_dir, &next, self.port);
        next
    }

    pub fn active_pair_nonce(&self) -> String {
        let mut slot = self.nonce_slot.lock().unwrap();
        let now = Utc::now().timestamp_millis();
        if slot.consumed || now >= slot.expires_at {
            let next = Self::gen_nonce();
            slot.nonce = next.clone();
            slot.expires_at = now + 15 * 60 * 1000;
            slot.consumed = false;
        }
        slot.nonce.clone()
    }

    /// 校验并立即消费一次性 pairNonce（防重放）
    pub fn consume_pair_nonce(&self, provided: &str) -> Result<(), String> {
        let trimmed = provided.trim();
        if trimmed.is_empty() {
            return Err("缺少一次性配对码 (pairNonce)".into());
        }
        let mut slot = self.nonce_slot.lock().unwrap();
        let now = Utc::now().timestamp_millis();
        if slot.consumed || now >= slot.expires_at || slot.nonce != trimmed {
            return Err("配对码无效、已过期或已被使用，请在桌面端重新生成配对码。".into());
        }
        slot.consumed = true;
        Ok(())
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<BridgeSseBroadcast> {
        self.event_tx.subscribe()
    }

    pub fn register_sse_client(&self, client_id: &str) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        let mut map = self.sse_clients.lock().unwrap();
        map.entry(client_id.to_string()).or_default().push(tx);
        rx
    }

    pub fn prune_closed_sse_clients(&self) {
        let mut map = self.sse_clients.lock().unwrap();
        map.retain(|_, list| {
            list.retain(|tx| !tx.is_closed());
            !list.is_empty()
        });
    }

    pub fn online_client_ids(&self) -> Vec<String> {
        self.prune_closed_sse_clients();
        self.sse_clients.lock().unwrap().keys().cloned().collect()
    }

    pub fn set_sync_mode(&self, db: &Database, mode: &str, app: Option<&AppHandle>) -> Result<BridgeStatusSnapshot, String> {
        let normalized = if mode == "full_offline" {
            "full_offline"
        } else {
            "desktop_proxy"
        };
        db.set_setting(
            "bridge_sync_mode",
            &serde_json::to_string(normalized).unwrap(),
        )?;
        *self.sync_mode.lock().unwrap() = normalized.to_string();
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE paired_clients SET sync_mode = ?1 WHERE client_type = 'extension' AND revoked_at IS NULL",
                params![normalized],
            )
            .map_err(|e| format!("更新客户端同步模式失败: {e}"))?;
            Ok(())
        })?;
        // 同步递增 config_version，确保在线与休眠待机扩展唤醒后均拉取最新同步模式
        let _ = bump_config_version(db)?;
        self.notify_config_updated(db, app);
        Ok(self.status_snapshot(db))
    }

    pub fn set_options(
        &self,
        db: &Database,
        auto_sync: Option<bool>,
        forward_hud: Option<bool>,
        app: Option<&AppHandle>,
    ) -> Result<BridgeStatusSnapshot, String> {
        if let Some(v) = auto_sync {
            db.set_setting("bridge_auto_sync", if v { "true" } else { "false" })?;
            self.auto_sync.store(v, Ordering::SeqCst);
        }
        if let Some(v) = forward_hud {
            db.set_setting("bridge_forward_hud", if v { "true" } else { "false" })?;
            self.forward_hud.store(v, Ordering::SeqCst);
        }
        let snap = self.status_snapshot(db);
        if let Some(a) = app {
            let _ = a.emit("bridge:status_changed", &snap);
        }
        Ok(snap)
    }

    pub fn create_paired_client(
        &self,
        db: &Database,
        extension_id: &str,
        browser_name: &str,
    ) -> Result<(String, String, String, i64), String> {
        let id = uuid::Uuid::new_v4().to_string();
        let raw_token = format!(
            "lucid_bt_{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let token_hash = sha256_hex(&raw_token);
        let sync_mode = self.get_sync_mode();
        let cfg_ver = get_config_version(db);
        let now = Utc::now().timestamp_millis();
        let clean_ext_id = extension_id.trim().to_string();
        let clean_browser = if browser_name.trim().is_empty() {
            "Chromium".to_string()
        } else {
            browser_name.trim().to_string()
        };

        let mut revoked_ids: Vec<String> = Vec::new();
        db.with_conn(|conn| {
            // 同一 extension_id 重新配对时自动吊销旧记录，避免冗余列表项与遗留 SSE 广播
            if !clean_ext_id.is_empty() {
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT id FROM paired_clients
                     WHERE client_type = 'extension' AND client_identifier = ?1 AND revoked_at IS NULL",
                ) {
                    if let Ok(rows) = stmt.query_map(params![clean_ext_id], |r| r.get::<_, String>(0)) {
                        for cid in rows.flatten() {
                            revoked_ids.push(cid);
                        }
                    }
                }
                conn.execute(
                    "UPDATE paired_clients SET revoked_at = ?1
                     WHERE client_type = 'extension' AND client_identifier = ?2 AND revoked_at IS NULL",
                    params![now, clean_ext_id],
                )
                .map_err(|e| format!("清理旧配对记录失败: {e}"))?;
            }
            conn.execute(
                "INSERT INTO paired_clients (
                    id, client_type, name, client_identifier, token_hash,
                    sync_mode, last_config_version, last_seen_at, created_at, revoked_at
                 ) VALUES (?1, 'extension', ?2, ?3, ?4, ?5, ?6, ?7, ?7, NULL)",
                params![id, clean_browser, clean_ext_id, token_hash, sync_mode, cfg_ver, now],
            )
            .map_err(|e| format!("保存配对客户端失败: {e}"))?;
            Ok(())
        })?;

        if !revoked_ids.is_empty() {
            let mut map = self.sse_clients.lock().unwrap();
            for old_id in revoked_ids {
                if let Some(handles) = map.remove(&old_id) {
                    for tx in handles {
                        let _ = tx.send(true);
                    }
                }
            }
        }

        Ok((id, raw_token, sync_mode, cfg_ver))
    }

    /// 校验 X-Lucid-Bridge-Token 的 SHA-256 哈希并返回 (client_id, sync_mode)
    pub fn authenticate_token(
        &self,
        db: &Database,
        token: &str,
    ) -> Result<Option<(String, String)>, String> {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let hash = sha256_hex(trimmed);
        let now = Utc::now().timestamp_millis();
        db.with_conn(|conn| {
            let found: Option<(String, String)> = conn
                .query_row(
                    "SELECT id, sync_mode FROM paired_clients
                     WHERE token_hash = ?1 AND revoked_at IS NULL",
                    params![hash],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| format!("校验桥接令牌失败: {e}"))?;
            if let Some((ref cid, _)) = found {
                let _ = conn.execute(
                    "UPDATE paired_clients SET last_seen_at = ?2 WHERE id = ?1",
                    params![cid, now],
                );
            }
            Ok(found)
        })
    }

    pub fn mark_client_synced(&self, db: &Database, client_id: &str, config_version: i64) {
        let now = Utc::now().timestamp_millis();
        let _ = db.with_conn(|conn| {
            let _ = conn.execute(
                "UPDATE paired_clients SET last_config_version = ?2, last_seen_at = ?3 WHERE id = ?1",
                params![client_id, config_version, now],
            );
            Ok(())
        });
    }

    /// 吊销指定客户端授权：立即写 revoked_at、发 revoked SSE 事件并强制切断所有活跃 SSE 连接
    pub fn revoke_client(
        &self,
        db: &Database,
        client_id: &str,
        app: Option<&AppHandle>,
    ) -> Result<BridgeStatusSnapshot, String> {
        let now = Utc::now().timestamp_millis();
        db.with_conn(|conn| {
            let affected = conn
                .execute(
                    "UPDATE paired_clients SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL",
                    params![client_id, now],
                )
                .map_err(|e| format!("吊销客户端授权失败: {e}"))?;
            if affected == 0 {
                return Err(format!("未找到活跃的配对客户端: {client_id}"));
            }
            Ok(())
        })?;

        // 先广播 revoked 事件，再立刻触发该客户端的所有 SSE 关闭通道
        let _ = self.event_tx.send(BridgeSseBroadcast {
            event_type: "revoked".to_string(),
            target_client_id: Some(client_id.to_string()),
            data_json: serde_json::json!({
                "clientId": client_id,
                "reason": "revoked_by_desktop",
                "timestamp": now
            })
            .to_string(),
        });

        if let Some(senders) = self.sse_clients.lock().unwrap().remove(client_id) {
            for tx in senders {
                let _ = tx.send(true);
            }
        }

        let snap = self.status_snapshot(db);
        if let Some(a) = app {
            let _ = a.emit("bridge:status_changed", &snap);
        }
        Ok(snap)
    }

    pub fn list_active_clients(&self, db: &Database) -> Vec<PairedClientItem> {
        let online_ids = self.online_client_ids();
        db.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, client_type, name, client_identifier, sync_mode,
                            last_config_version, last_seen_at, created_at
                     FROM paired_clients
                     WHERE client_type = 'extension' AND revoked_at IS NULL
                     ORDER BY COALESCE(last_seen_at, created_at) DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let id: String = r.get(0)?;
                    let online = online_ids.iter().any(|x| x == &id);
                    Ok(PairedClientItem {
                        id,
                        client_type: r.get(1)?,
                        name: r.get(2)?,
                        client_identifier: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        sync_mode: r.get(4)?,
                        last_config_version: r.get(5)?,
                        last_seen_at: r.get(6)?,
                        created_at: r.get(7)?,
                        online,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            Ok(rows)
        })
        .unwrap_or_default()
    }

    pub fn status_snapshot(&self, db: &Database) -> BridgeStatusSnapshot {
        let clients = self.list_active_clients(db);
        let online_count = clients.iter().filter(|c| c.online).count();
        let running = self.is_running();
        let bind_error = self.bind_error.lock().unwrap().clone();
        let last_seen_at = clients
            .iter()
            .filter_map(|c| c.last_seen_at.or(Some(c.created_at)))
            .max();
        let has_revoked_clients: bool = db
            .with_conn(|conn| {
                let cnt: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM paired_clients
                         WHERE client_type = 'extension' AND revoked_at IS NOT NULL",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                Ok(cnt > 0)
            })
            .unwrap_or(false);

        let connection_state = if !running && bind_error.is_some() {
            "port_conflict"
        } else if online_count > 0 {
            "online"
        } else if running && !clients.is_empty() {
            // 18766 正常运行且存在未吊销配对记录：Chrome MV3 Service Worker 休眠属健康待机态（BUG-019）
            "standby"
        } else if clients.is_empty() && has_revoked_clients {
            "revoked"
        } else {
            "unpaired"
        }
        .to_string();

        BridgeStatusSnapshot {
            running,
            port: self.port,
            bind_error,
            connection_state,
            last_seen_at,
            has_revoked_clients,
            sync_mode: self.get_sync_mode(),
            solve_mode: self.get_solve_mode(),
            auto_sync: self.get_auto_sync(),
            forward_hud: self.get_forward_hud(),
            config_version: get_config_version(db),
            banks_version: get_banks_version(db),
            online_count,
            paired_clients: clients,
            install_dir: self
                .current_install_dir()
                .to_string_lossy()
                .into_owned(),
            active_pair_nonce: self.active_pair_nonce(),
        }
    }

    /// 构建生效配置快照：desktop_proxy 模式下绝不下发任何 apiKey
    pub fn build_config_snapshot(
        &self,
        db: &Database,
        secrets: &dyn SecretStore,
        receiver: Option<BridgeReceiverStatus>,
    ) -> Result<BridgeConfigSnapshot, String> {
        let sync_mode = self.get_sync_mode();
        let solve_mode = self.get_solve_mode();
        let include_keys = sync_mode == "full_offline";
        let route = get_active_route(db)?;
        let config_version = get_config_version(db);
        let banks_version = get_banks_version(db);

        let build_route = |provider_id: &str,
                           model_id: &str,
                           effort: &str,
                           detail: &str|
         -> BridgeModelRoute {
            let prov = get_provider(db, secrets, provider_id).ok();
            let api_key = if include_keys {
                reveal_provider_api_key(db, secrets, provider_id)
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            } else {
                None
            };
            BridgeModelRoute {
                provider_id: if provider_id.is_empty() {
                    None
                } else {
                    Some(provider_id.to_string())
                },
                provider_name: prov.as_ref().map(|p| p.name.clone()),
                endpoint: prov.as_ref().map(|p| p.endpoint.clone()),
                api_key,
                model: model_id.to_string(),
                reasoning_effort: Some(effort.to_string()),
                image_detail: Some(detail.to_string()),
            }
        };

        let primary = build_route(
            &route.primary.provider_id,
            &route.primary.model_id,
            &route.primary.reasoning_effort,
            &route.primary.image_detail,
        );
        let backup = route.backup.as_ref().map(|b| {
            build_route(&b.provider_id, &b.model_id, &b.reasoning_effort, &b.image_detail)
        });

        let enabled_banks: Vec<_> = list_banks(db)
            .map(|list| list.into_iter().filter(|b| b.enabled).collect())
            .unwrap_or_default();
        let enabled_bank_count = enabled_banks.len();
        let total_enabled_questions: usize = enabled_banks
            .iter()
            .map(|b| b.total_count.max(0) as usize)
            .sum();

        let syllabus_mode = db
            .get_setting("syllabus_mode")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<String>(&s).ok())
            .unwrap_or_else(|| "frontend".to_string());
        let custom_prompt = db
            .get_setting("custom_syllabus_prompt")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<String>(&s).ok())
            .filter(|s| !s.trim().is_empty());

        Ok(BridgeConfigSnapshot {
            config_version,
            banks_version,
            sync_mode,
            solve_mode,
            solve_mode_updated_at: self.get_solve_mode_updated_at(db),
            primary,
            backup_enabled: route.backup_enabled,
            backup,
            syllabus_mode,
            custom_prompt,
            auto_recognize_enabled: false,
            enabled_bank_count,
            total_enabled_questions,
            receiver,
            updated_at: Utc::now().timestamp_millis(),
        })
    }

    pub fn notify_config_updated(&self, db: &Database, app: Option<&AppHandle>) {
        let ver = get_config_version(db);
        let _ = self.event_tx.send(BridgeSseBroadcast {
            event_type: "config_updated".to_string(),
            target_client_id: None,
            data_json: serde_json::json!({
                "configVersion": ver,
                "banksVersion": get_banks_version(db),
                "syncMode": self.get_sync_mode(),
                "solveMode": self.get_solve_mode(),
                "timestamp": Utc::now().timestamp_millis()
            })
            .to_string(),
        });
        if let Some(a) = app {
            let _ = a.emit("bridge:status_changed", &self.status_snapshot(db));
        }
    }

    pub fn notify_bank_updated(&self, db: &Database, app: Option<&AppHandle>) {
        let banks_version = bump_banks_version(db);
        let enabled_banks: Vec<_> = list_banks(db)
            .map(|list| list.into_iter().filter(|b| b.enabled).collect())
            .unwrap_or_default();
        let enabled_count = enabled_banks.len();
        let total_questions: usize = enabled_banks
            .iter()
            .map(|b| b.total_count.max(0) as usize)
            .sum();
        let _ = self.event_tx.send(BridgeSseBroadcast {
            event_type: "bank_updated".to_string(),
            target_client_id: None,
            data_json: serde_json::json!({
                "banksVersion": banks_version,
                "enabledBankCount": enabled_count,
                "totalEnabledQuestions": total_questions,
                "configVersion": get_config_version(db),
                "timestamp": Utc::now().timestamp_millis()
            })
            .to_string(),
        });
        if let Some(a) = app {
            let _ = a.emit("bridge:status_changed", &self.status_snapshot(db));
        }
    }

    pub fn notify_solve_synced(&self, event: &BridgeSolveSyncedEvent) {
        if let Ok(data_json) = serde_json::to_string(event) {
            let _ = self.event_tx.send(BridgeSseBroadcast {
                event_type: "solve_synced".to_string(),
                target_client_id: None,
                data_json,
            });
        }
    }
}
