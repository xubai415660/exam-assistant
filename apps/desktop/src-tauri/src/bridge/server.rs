use crate::banks::{import_pushed_bank, load_enabled_banks_for_sync, BankService};
use crate::bridge::{
    get_banks_version, normalize_solve_mode, BridgeBankPushRequest, BridgeBanksResponse,
    BridgeConfigSnapshot, BridgeHandshakeEvent, BridgeHealthResponse, BridgeHistoryItem,
    BridgeHistoryResponse, BridgeOptionInput, BridgePairRequest, BridgePairResponse,
    BridgeReceiverStatus, BridgeReportRequest, BridgeService, BridgeSolveModeRequest,
    BridgeSolveModeResponse, BridgeSolveRequest, BridgeSolveSyncedEvent,
    BRIDGE_EXTENSION_ORIGIN_HEADER, BRIDGE_TOKEN_HEADER,
};
use crate::capture::preprocess_and_save_capture;
use crate::commands::HudDisplayPayload;
use crate::db::Database;
use crate::matcher::{MappedOptionDetail, MatchOptions, PageOption, PageQuestion};
#[cfg(test)]
use crate::models::router::FailoverPolicy;
#[cfg(test)]
use crate::models::store::SecretStore;
use crate::models::store::{get_active_route, get_config_version, KeyringSecretStore};
use crate::models::ModelService;
use crate::solve::history::{
    finalize_solve_record, insert_pending_solve_record, list_solve_records, FinalizeSolveUpdate,
    HistoryFilter, PendingSolveInsert,
};
use crate::solve::layout::{
    is_invalid_or_non_question_answer, merge_partial_bank_and_model, normalize_truncated_answer,
    BankHitRecord, ParsedAnswerSummary,
};
use crate::solve::pipeline::{execute_pipeline_core, SolveRunOptions};
use crate::window::{hide_hud, show_hud, WindowController};
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, options, post};
use axum::{Json, Router};
use base64::Engine;
use chrono::Utc;
use regex::Regex;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::ReceiverStream;

const PROXY_HEADERS: [&str; 7] = [
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "forwarded",
    "cf-connecting-ip",
    "via",
    "x-real-ip",
];

fn extension_origin_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(?:chrome|edge|moz)-extension://[a-z0-9-]+$").unwrap())
}

pub enum BridgeRuntime {
    Tauri(AppHandle),
    #[cfg(test)]
    Test(TestBridgeRuntime),
}

#[cfg(test)]
pub struct TestBridgeRuntime {
    pub db: Arc<Database>,
    pub bank_svc: Arc<BankService>,
    pub bridge_svc: Arc<BridgeService>,
    pub secrets: Arc<dyn SecretStore>,
    pub http_client: reqwest::Client,
    pub policy: FailoverPolicy,
    pub receiver_status: Option<BridgeReceiverStatus>,
}

#[derive(Clone)]
pub struct BridgeAppState {
    pub runtime: Arc<BridgeRuntime>,
    pub bound_port: u16,
}

impl BridgeAppState {
    fn with_bridge<F, R>(&self, f: F) -> R
    where
        F: FnOnce(&BridgeService) -> R,
    {
        match &*self.runtime {
            BridgeRuntime::Tauri(app) => {
                let svc = app.state::<BridgeService>();
                f(&svc)
            }
            #[cfg(test)]
            BridgeRuntime::Test(t) => f(&t.bridge_svc),
        }
    }

    fn with_db<F, R>(&self, f: F) -> R
    where
        F: FnOnce(&Database) -> R,
    {
        match &*self.runtime {
            BridgeRuntime::Tauri(app) => {
                let db = app.state::<Database>();
                f(&db)
            }
            #[cfg(test)]
            BridgeRuntime::Test(t) => f(&t.db),
        }
    }

    fn build_config(&self) -> Result<BridgeConfigSnapshot, String> {
        match &*self.runtime {
            BridgeRuntime::Tauri(app) => {
                let db = app.state::<Database>();
                let bridge = app.state::<BridgeService>();
                let receiver = app
                    .try_state::<std::sync::Arc<crate::receiver::ReceiverService>>()
                    .map(|r| {
                        let snap = r.pairing_snapshot(false);
                        let push_recommended = snap.running
                            && (snap.online_clients > 0 || !snap.lan_url.trim().is_empty());
                        BridgeReceiverStatus {
                            running: snap.running,
                            port: snap.port,
                            lan_url: snap.lan_url,
                            public_url: snap.public_url,
                            answer_url: format!("http://127.0.0.1:{}/answer", snap.port),
                            online_clients: snap.online_clients,
                            push_recommended,
                        }
                    });
                bridge.build_config_snapshot(&db, &KeyringSecretStore, receiver)
            }
            #[cfg(test)]
            BridgeRuntime::Test(t) => t.bridge_svc.build_config_snapshot(
                &t.db,
                t.secrets.as_ref(),
                t.receiver_status.clone(),
            ),
        }
    }

    #[allow(irrefutable_let_patterns)]
    fn app_handle(&self) -> Option<AppHandle> {
        if let BridgeRuntime::Tauri(app) = &*self.runtime {
            Some(app.clone())
        } else {
            None
        }
    }

    #[allow(irrefutable_let_patterns)]
    fn emit_status_changed(&self) {
        if let BridgeRuntime::Tauri(app) = &*self.runtime {
            let db = app.state::<Database>();
            let bridge = app.state::<BridgeService>();
            let _ = app.emit("bridge:status_changed", &bridge.status_snapshot(&db));
        }
    }

    #[allow(irrefutable_let_patterns)]
    fn emit_handshake_done(&self, ev: &BridgeHandshakeEvent) {
        if let BridgeRuntime::Tauri(app) = &*self.runtime {
            let _ = app.emit("bridge:handshake_done", ev);
        }
    }

    #[allow(irrefutable_let_patterns)]
    fn push_hud(
        &self,
        payload: &HudDisplayPayload,
        ensure_visible: bool,
        forward_receiver_request_id: Option<&str>,
    ) {
        if let BridgeRuntime::Tauri(app) = &*self.runtime {
            let win_ctrl = app.state::<WindowController>();
            if ensure_visible {
                let _ = show_hud(app, &win_ctrl);
            }
            let _ = app.emit("lucid:hud-payload", payload);
            if let Some(req_id) = forward_receiver_request_id {
                if let Some(receiver) =
                    app.try_state::<std::sync::Arc<crate::receiver::ReceiverService>>()
                {
                    receiver.publish_answer(crate::receiver::IncomingAnswerPayload {
                        status: Some(payload.status.clone()),
                        answer: Some(payload.answer.clone()),
                        qtype: Some(payload.qtype.clone()),
                        reason: Some(payload.reason.clone()),
                        question: Some(payload.question.clone()),
                        label: Some(payload.source_label.clone()),
                        model: Some(payload.model.clone()),
                        timestamp: Some(payload.timestamp),
                        request_id: Some(req_id.to_string()),
                        ..Default::default()
                    });
                }
            }
        }
    }

    #[allow(irrefutable_let_patterns)]
    fn set_hud_visible(&self, visible: bool) {
        if let BridgeRuntime::Tauri(app) = &*self.runtime {
            let win_ctrl = app.state::<WindowController>();
            if visible {
                let _ = show_hud(app, &win_ctrl);
            } else {
                let _ = hide_hud(app, &win_ctrl);
            }
        }
    }
}

/// 第 2/3 重安全防线：校验 Host 白名单、拒绝一切代理转发头、严格校验扩展 Origin 白名单
fn verify_security(
    headers: &HeaderMap,
    bound_port: u16,
    require_extension_origin: bool,
) -> Result<Option<String>, (StatusCode, Json<Value>)> {
    // 拒绝任何代理头
    for bad in PROXY_HEADERS {
        if headers.contains_key(bad) {
            return Err((
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "error": format!("安全策略拒绝携带代理头: {bad}") })),
            ));
        }
    }

    // 校验 Host 白名单（仅允许 127.0.0.1:<port> 或 localhost:<port>）
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let allowed_ip = format!("127.0.0.1:{bound_port}");
    let allowed_local = format!("localhost:{bound_port}");
    if host != allowed_ip && host != allowed_local {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "error": "安全策略拒绝非法 Host 请求头" })),
        ));
    }

    // 校验 Fetch Metadata 与 Referer：严防普通网页通过 no-cors / <img> / <script> 发起跨站探测
    if require_extension_origin {
        if let Some(sfs) = headers
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
        {
            if sfs != "none" && sfs != "same-origin" {
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "error": "安全策略拒绝跨站请求 (Sec-Fetch-Site)" })),
                ));
            }
        }
        if let Some(referer) = headers
            .get(header::REFERER)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let ref_origin = referer
                .find("://")
                .map(|idx| {
                    let rest = &referer[idx + 3..];
                    match rest.find('/') {
                        Some(slash) => &referer[..idx + 3 + slash],
                        None => referer,
                    }
                })
                .unwrap_or("");
            if !extension_origin_re().is_match(ref_origin) {
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "error": "安全策略拒绝非浏览器扩展来源 (Referer)" })),
                ));
            }
        }
    }

    // 校验 Origin 白名单（严防普通网页跨站访问）
    // 说明：Chrome/Edge MV3 扩展声明 host_permissions 后，对本机发起 GET 请求时会绕过 CORS 并省略 Origin 头；
    // 而普通网页只要携带任意非 CORS 简单自定义头（X-Lucid-Extension-Origin / X-Lucid-Bridge-Token），浏览器必定强制附带
    // 网页 Origin 并触发预检，绝不可能伪造「无 Origin + 携带扩展自定义头」的请求。
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match origin {
        Some(orig) => {
            if !extension_origin_re().is_match(orig) {
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "error": "安全策略拒绝非浏览器扩展来源 (Origin)" })),
                ));
            }
            Ok(Some(orig.to_string()))
        }
        None => {
            if !require_extension_origin {
                return Ok(None);
            }
            if let Some(ext_orig) = headers
                .get(BRIDGE_EXTENSION_ORIGIN_HEADER)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if extension_origin_re().is_match(ext_orig) {
                    return Ok(Some(ext_orig.to_string()));
                }
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "error": "安全策略拒绝非法扩展来源标识" })),
                ));
            }
            // 向后兼容已安装的 v3.1.1 扩展：其 MV3 GET 请求已携带自定义头 X-Lucid-Bridge-Token（probe 或令牌）
            if !extract_bridge_token(headers).is_empty() {
                return Ok(None);
            }
            Err((
                StatusCode::FORBIDDEN,
                Json(json!({ "ok": false, "error": "缺少浏览器扩展 Origin 请求头" })),
            ))
        }
    }
}

fn with_cors(mut resp: Response, origin: Option<String>) -> Response {
    if let Some(orig) = origin {
        if let Ok(val) = HeaderValue::from_str(&orig) {
            let h = resp.headers_mut();
            h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, val);
            h.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static(
                    "Content-Type, X-Lucid-Bridge-Token, X-Lucid-Extension-Origin",
                ),
            );
            h.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, OPTIONS"),
            );
            h.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
    }
    resp
}

fn extract_bridge_token(headers: &HeaderMap) -> String {
    headers
        .get(BRIDGE_TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn require_valid_token(
    state: &BridgeAppState,
    headers: &HeaderMap,
) -> Result<(String, String), (StatusCode, Json<Value>)> {
    let token = extract_bridge_token(headers);
    let found = state.with_db(|db| state.with_bridge(|b| b.authenticate_token(db, &token)));
    match found {
        Ok(Some(pair)) => Ok(pair),
        Ok(None) => Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "桥接令牌无效或已被吊销，请重新配对。" })),
        )),
        Err(err) => Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": err })),
        )),
    }
}

async fn handle_options(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    match verify_security(&headers, state.bound_port, true) {
        Ok(origin) => {
            let mut resp = with_cors(StatusCode::NO_CONTENT.into_response(), origin);
            if headers
                .get("access-control-request-private-network")
                .and_then(|v| v.to_str().ok())
                .map(|v| v.eq_ignore_ascii_case("true"))
                .unwrap_or(false)
            {
                resp.headers_mut().insert(
                    header::HeaderName::from_static("access-control-allow-private-network"),
                    HeaderValue::from_static("true"),
                );
            }
            resp
        }
        Err(err) => err.into_response(),
    }
}

async fn handle_bridge_health(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };

    let token = extract_bridge_token(&headers);
    let (app_version, config_version, banks_version, paired) = state.with_db(|db| {
        state.with_bridge(|b| {
            let ver = get_config_version(db);
            let bver = get_banks_version(db);
            let is_paired = !token.is_empty()
                && b.authenticate_token(db, &token)
                    .ok()
                    .flatten()
                    .is_some();
            (b.app_version.clone(), ver, bver, is_paired)
        })
    });

    let body = BridgeHealthResponse {
        ok: true,
        app_version,
        config_version,
        banks_version,
        supported_modes: vec!["desktop_proxy".to_string(), "full_offline".to_string()],
        paired,
    };
    with_cors(Json(body).into_response(), origin)
}

async fn handle_bridge_pair(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(req): Json<BridgePairRequest>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };

    let nonce_ok = state.with_bridge(|b| b.consume_pair_nonce(&req.pair_nonce));
    if let Err(err) = nonce_ok {
        return with_cors(
            (StatusCode::UNAUTHORIZED, Json(json!({ "ok": false, "error": err }))).into_response(),
            origin,
        );
    }

    let created = state.with_db(|db| {
        state.with_bridge(|b| b.create_paired_client(db, &req.extension_id, &req.browser_name))
    });

    match created {
        Ok((client_id, bridge_token, sync_mode, config_version)) => {
            let (primary_model, enabled_bank_count) = state.with_db(|db| {
                let model = get_active_route(db)
                    .map(|r| r.primary.model_id)
                    .unwrap_or_default();
                let cnt = crate::banks::list_banks(db)
                    .map(|l| l.into_iter().filter(|b| b.enabled).count())
                    .unwrap_or(0);
                (model, cnt)
            });

            state.emit_handshake_done(&BridgeHandshakeEvent {
                client_id,
                browser_name: req.browser_name,
                extension_id: req.extension_id,
                sync_mode: sync_mode.clone(),
                config_version,
                primary_model,
                enabled_bank_count,
            });
            state.emit_status_changed();

            let resp = BridgePairResponse {
                ok: true,
                bridge_token,
                sync_mode,
                config_version,
            };
            with_cors(Json(resp).into_response(), origin)
        }
        Err(err) => with_cors(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_solve_mode(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(req): Json<BridgeSolveModeRequest>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let (client_id, _) = match require_valid_token(&state, &headers) {
        Ok(p) => p,
        Err(e) => return with_cors(e.into_response(), origin),
    };

    let mode_raw = req.solve_mode.trim();
    if !matches!(mode_raw, "bank_only" | "hybrid" | "model_only") {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": "非法识题模式，仅支持 bank_only / hybrid / model_only" })),
            )
                .into_response(),
            origin,
        );
    }

    let app_opt = state.app_handle();
    let updated = state.with_db(|db| {
        state.with_bridge(|b| b.set_solve_mode(db, mode_raw, app_opt.as_ref()))
    });

    match updated {
        Ok(snap) => {
            state.with_db(|db| {
                state.with_bridge(|b| b.mark_client_synced(db, &client_id, snap.config_version))
            });
            let resp = BridgeSolveModeResponse {
                ok: true,
                solve_mode: snap.solve_mode,
                config_version: snap.config_version,
            };
            with_cors(Json(resp).into_response(), origin)
        }
        Err(err) => with_cors(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_config(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let (client_id, _) = match require_valid_token(&state, &headers) {
        Ok(p) => p,
        Err(e) => return with_cors(e.into_response(), origin),
    };

    match state.build_config() {
        Ok(snapshot) => {
            state.with_db(|db| {
                state.with_bridge(|b| b.mark_client_synced(db, &client_id, snapshot.config_version))
            });
            state.emit_status_changed();
            with_cors(Json(snapshot).into_response(), origin)
        }
        Err(err) => with_cors(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_events(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let (client_id, _) = match require_valid_token(&state, &headers) {
        Ok(p) => p,
        Err(e) => return with_cors(e.into_response(), origin),
    };

    let (mut broadcast_rx, mut revoke_rx, initial_ver, initial_mode) = state.with_db(|db| {
        state.with_bridge(|b| {
            (
                b.subscribe_events(),
                b.register_sse_client(&client_id),
                get_config_version(db),
                b.get_sync_mode(),
            )
        })
    });
    state.emit_status_changed();

    let (tx, rx) = mpsc::channel::<Result<Event, Infallible>>(32);
    let state_for_task = state.clone();
    let cid_for_task = client_id.clone();

    tokio::spawn(async move {
        // 首次连接立即推送当前状态摘要
        let init_data = json!({
            "configVersion": initial_ver,
            "syncMode": initial_mode,
            "timestamp": Utc::now().timestamp_millis()
        })
        .to_string();
        if tx
            .send(Ok(Event::default().event("status_updated").data(init_data)))
            .await
            .is_err()
        {
            state_for_task.with_bridge(|b| b.prune_closed_sse_clients());
            state_for_task.emit_status_changed();
            return;
        }

        loop {
            tokio::select! {
                _ = revoke_rx.changed() => {
                    if *revoke_rx.borrow() {
                        let revoked_data = json!({
                            "clientId": cid_for_task,
                            "reason": "revoked_by_desktop",
                            "timestamp": Utc::now().timestamp_millis()
                        })
                        .to_string();
                        let _ = tx.send(Ok(Event::default().event("revoked").data(revoked_data))).await;
                        break;
                    }
                }
                recv = broadcast_rx.recv() => {
                    match recv {
                        Ok(msg) => {
                            if let Some(ref target) = msg.target_client_id {
                                if target != &cid_for_task {
                                    continue;
                                }
                            }
                            let is_revoked = msg.event_type == "revoked";
                            if tx
                                .send(Ok(Event::default().event(msg.event_type).data(msg.data_json)))
                                .await
                                .is_err()
                            {
                                break;
                            }
                            if is_revoked {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
                _ = tx.closed() => {
                    break;
                }
            }
        }

        drop(revoke_rx);
        state_for_task.with_bridge(|b| b.prune_closed_sse_clients());
        state_for_task.emit_status_changed();
    });

    let sse = Sse::new(ReceiverStream::new(rx))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(20)).text("ping"));
    with_cors(sse.into_response(), origin)
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BanksSyncQuery {
    since_version: Option<i64>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistorySyncQuery {
    limit: Option<usize>,
}

fn leading_upper_letter_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([A-F])\s*[.、．:：)）]\s*(.+)$").unwrap())
}

fn leading_lower_letter_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // 对齐 matcher/mod.rs：小写点号后必须带空白，避免误拆代码属性如 "a.b"
    RE.get_or_init(|| Regex::new(r"^([a-f])\s*(?:[、．:：)）]\s*|\.\s+)(.+)$").unwrap())
}

fn split_leading_option_letter(raw: &str) -> Option<(String, String)> {
    leading_upper_letter_re()
        .captures(raw)
        .or_else(|| leading_lower_letter_re().captures(raw))
        .map(|cap| {
            (
                cap.get(1).unwrap().as_str().to_ascii_uppercase(),
                cap.get(2).unwrap().as_str().trim().to_string(),
            )
        })
}

/// 严格保留结构化选项真实字母（A–F），彻底杜绝按数组下标硬猜 A/B/C/D；仅对旧版纯字符串做向后兼容
fn parse_bridge_options(opts: &[BridgeOptionInput]) -> Vec<PageOption> {
    let mut out = Vec::with_capacity(opts.len());
    for (idx, item) in opts.iter().enumerate() {
        match item {
            BridgeOptionInput::Structured { letter, text } => {
                let raw_text = text.trim();
                if raw_text.is_empty() {
                    continue;
                }
                let explicit_letter = letter
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_ascii_uppercase());
                let (resolved_letter, resolved_text) = if let Some(l) = explicit_letter {
                    (l, raw_text.to_string())
                } else if let Some((l, rest)) = split_leading_option_letter(raw_text) {
                    (l, rest)
                } else {
                    (String::new(), raw_text.to_string())
                };
                out.push(PageOption {
                    letter: resolved_letter,
                    text: resolved_text,
                });
            }
            BridgeOptionInput::Plain(raw) => {
                let raw_text = raw.trim();
                if raw_text.is_empty() {
                    continue;
                }
                if let Some((l, rest)) = split_leading_option_letter(raw_text) {
                    out.push(PageOption {
                        letter: l,
                        text: rest,
                    });
                } else {
                    let fallback_letter = char::from(b'A' + (idx as u8).min(25)).to_string();
                    out.push(PageOption {
                        letter: fallback_letter,
                        text: raw_text.to_string(),
                    });
                }
            }
        }
    }
    out
}

fn flatten_bridge_option_texts(opts: &[BridgeOptionInput]) -> Vec<String> {
    parse_bridge_options(opts)
        .into_iter()
        .map(|o| {
            if o.letter.is_empty() {
                o.text
            } else {
                format!("{}. {}", o.letter, o.text)
            }
        })
        .collect()
}

fn build_page_questions_from_request(req: &BridgeSolveRequest) -> Vec<PageQuestion> {
    if let Some(ref qs) = req.questions {
        if !qs.is_empty() {
            return qs
                .iter()
                .enumerate()
                .map(|(idx, q)| PageQuestion {
                    page_number: q.page_number.or(Some((idx + 1) as i32)),
                    qtype: q.qtype.clone(),
                    stem: q.stem.trim().to_string(),
                    options: parse_bridge_options(&q.options),
                    complete: q.complete.or(Some(true)),
                })
                .collect();
        }
    }
    if let Some(ref q_text) = req.question_text {
        let trimmed = q_text.trim();
        if !trimmed.is_empty() {
            let page_opts = req
                .options
                .as_deref()
                .map(parse_bridge_options)
                .unwrap_or_default();
            return vec![PageQuestion {
                page_number: Some(1),
                qtype: None,
                stem: trimmed.to_string(),
                options: page_opts,
                complete: Some(true),
            }];
        }
    }
    Vec::new()
}

fn describe_miss_reason(reason: &str, detail_hint: &str) -> (&'static str, String) {
    match reason {
        "empty_index" => (
            "empty_index",
            "桌面本地题库为空或未启用任何题库".to_string(),
        ),
        "stem_not_found" => ("stem_not_found", "题库未收录此题".to_string()),
        "options_mismatch" => (
            "options_mismatch",
            "题干已定位但页面选项与题库选项数量或文本不一致".to_string(),
        ),
        "incomplete_question" => (
            "incomplete_question",
            "页面仅提取到残缺题干或部分选项（可能被滚动截断）".to_string(),
        ),
        "bank_answer_conflict" => (
            "bank_answer_conflict",
            if detail_hint.is_empty() {
                "多题库答案存在冲突".to_string()
            } else {
                format!("多题库答案冲突（{detail_hint}）")
            },
        ),
        "empty_stem" => (
            "empty_stem",
            "当前页面未提取到有效题干文本（可能为纯图题）".to_string(),
        ),
        _ => (
            "stem_not_found",
            if detail_hint.is_empty() {
                "本地题库未能精确命中".to_string()
            } else {
                detail_hint.to_string()
            },
        ),
    }
}

fn format_question_block(stem: &str, options: &[PageOption]) -> String {
    let mut lines = Vec::new();
    let trimmed_stem = stem.trim();
    if !trimmed_stem.is_empty() {
        lines.push(trimmed_stem.to_string());
    }
    for o in options {
        let t = o.text.trim();
        if t.is_empty() {
            continue;
        }
        if o.letter.is_empty() {
            lines.push(t.to_string());
        } else {
            lines.push(format!("{}. {}", o.letter, t));
        }
    }
    lines.join("\n")
}

async fn handle_bridge_banks(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Query(query): Query<BanksSyncQuery>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    if let Err(e) = require_valid_token(&state, &headers) {
        return with_cors(e.into_response(), origin);
    }

    let current_ver = state.with_db(get_banks_version);
    if let Some(since) = query.since_version {
        if since >= current_ver {
            let (total_banks, total_questions) = state.with_db(|db| {
                let enabled: Vec<_> = crate::banks::list_banks(db)
                    .map(|l| l.into_iter().filter(|b| b.enabled).collect())
                    .unwrap_or_default();
                let q_sum: usize = enabled.iter().map(|b| b.total_count.max(0) as usize).sum();
                (enabled.len(), q_sum)
            });
            return with_cors(
                Json(BridgeBanksResponse {
                    ok: true,
                    banks_version: current_ver,
                    unchanged: true,
                    total_banks,
                    total_questions,
                    banks: Vec::new(),
                })
                .into_response(),
                origin,
            );
        }
    }

    let res = state.with_db(load_enabled_banks_for_sync);
    match res {
        Ok(banks) => {
            let total_banks = banks.len();
            let total_questions: usize = banks.iter().map(|b| b.total_count).sum();
            with_cors(
                Json(BridgeBanksResponse {
                    ok: true,
                    banks_version: current_ver,
                    unchanged: false,
                    total_banks,
                    total_questions,
                    banks,
                })
                .into_response(),
                origin,
            )
        }
        Err(err) => with_cors(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_banks_push(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(req): Json<BridgeBankPushRequest>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    if let Err(e) = require_valid_token(&state, &headers) {
        return with_cors(e.into_response(), origin);
    }

    let imported = match &*state.runtime {
        BridgeRuntime::Tauri(app) => {
            let db = app.state::<Database>();
            let bank_svc = app.state::<BankService>();
            import_pushed_bank(
                &db,
                &bank_svc,
                req.id.as_deref(),
                &req.name,
                req.description.as_deref().unwrap_or(""),
                req.questions,
            )
        }
        #[cfg(test)]
        BridgeRuntime::Test(t) => import_pushed_bank(
            &t.db,
            &t.bank_svc,
            req.id.as_deref(),
            &req.name,
            req.description.as_deref().unwrap_or(""),
            req.questions,
        ),
    };

    match imported {
        Ok((summary, inserted)) => {
            let banks_version = state.with_db(|db| {
                if inserted {
                    let app_opt = state.app_handle();
                    state.with_bridge(|b| b.notify_bank_updated(db, app_opt.as_ref()));
                }
                get_banks_version(db)
            });
            with_cors(
                Json(json!({
                    "ok": true,
                    "inserted": inserted,
                    "bankId": summary.id,
                    "name": summary.name,
                    "totalCount": summary.total_count,
                    "banksVersion": banks_version
                }))
                .into_response(),
                origin,
            )
        }
        Err(err) => with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_history(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Query(query): Query<HistorySyncQuery>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    if let Err(e) = require_valid_token(&state, &headers) {
        return with_cors(e.into_response(), origin);
    }

    let limit = query.limit.unwrap_or(50).clamp(1, 100);
    let page_res = state.with_db(|db| list_solve_records(db, &HistoryFilter::default(), 0, limit));
    match page_res {
        Ok(page) => {
            let items: Vec<BridgeHistoryItem> = page
                .items
                .into_iter()
                .map(|r| {
                    let reordered = r.bank_hits.iter().any(|h| h.reordered);
                    let mapped_options: Vec<MappedOptionDetail> = r
                        .bank_hits
                        .iter()
                        .flat_map(|h| h.mapped_options.clone())
                        .collect();
                    BridgeHistoryItem {
                        id: r.id,
                        created_at: r.created_at,
                        trigger_source: r.trigger_source,
                        layout: r.layout,
                        result_source: r.result_source,
                        status: r.status,
                        qtype: r.qtype,
                        question_text: r.question_text,
                        options: r.options,
                        answer: r.answer,
                        reason: r.reason,
                        display_model: r.display_model,
                        used_backup: r.used_backup,
                        total_duration_ms: r.total_duration_ms,
                        reordered,
                        mapped_options,
                    }
                })
                .collect();
            with_cors(
                Json(BridgeHistoryResponse {
                    ok: true,
                    total: page.total,
                    items,
                })
                .into_response(),
                origin,
            )
        }
        Err(err) => with_cors(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_solve(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(req): Json<BridgeSolveRequest>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let (client_id, _) = match require_valid_token(&state, &headers) {
        Ok(p) => p,
        Err(e) => return with_cors(e.into_response(), origin),
    };

    let start = Instant::now();
    let force_model = req.force_model.unwrap_or(false);
    let effective_mode = if force_model {
        "model_only".to_string()
    } else if let Some(ref mode) = req.solve_mode {
        normalize_solve_mode(mode).to_string()
    } else {
        state.with_bridge(|b| b.get_solve_mode())
    };
    let forward_hud = state.with_bridge(|b| b.get_forward_hud());

    let page_questions = build_page_questions_from_request(&req);
    let mut pre_bank_hits: Vec<BankHitRecord> = Vec::new();
    let mut primary_miss_reason: Option<String> = None;
    let mut primary_miss_detail: Option<String> = None;
    let mut conflict_notes: Vec<String> = Vec::new();

    // 路径 A：非 model_only 且提供了结构化题干/选项时，优先走桌面 SQLite 高速题库匹配（支持单题与同屏多题）
    if effective_mode != "model_only" && !page_questions.is_empty() {
        let match_opts = MatchOptions {
            ocr_tolerance: true,
            resolve_conflict_by_priority: false,
        };
        for (idx, pq) in page_questions.iter().enumerate() {
            let page_no = pq.page_number.unwrap_or((idx + 1) as i32);
            let matched = match &*state.runtime {
                BridgeRuntime::Tauri(app) => {
                    let db = app.state::<Database>();
                    let bank_svc = app.state::<BankService>();
                    bank_svc.match_live(&db, pq, &match_opts)
                }
                #[cfg(test)]
                BridgeRuntime::Test(t) => t.bank_svc.match_live(&t.db, pq, &match_opts),
            };
            match matched {
                Ok(res) if res.status == "hit" => {
                    if let Some(mapped) = res.mapped {
                        let bq = res.bank_question;
                        let qtype = res
                            .qtype
                            .or_else(|| pq.qtype.clone())
                            .unwrap_or_else(|| "单选题".to_string());
                        pre_bank_hits.push(BankHitRecord {
                            page_number: page_no,
                            bank_id: res.bank_id.unwrap_or_default(),
                            bank_name: res.bank_name.unwrap_or_else(|| "本地题库".to_string()),
                            question_id: bq.as_ref().and_then(|x| x.id),
                            reordered: mapped.reordered,
                            mapped_options: mapped.mapped_options,
                            qtype,
                            answer_display: mapped.answer_display,
                            multi_token: mapped.multi_token,
                            single_answer_only: mapped.single_answer_only,
                            qa_answer: mapped.qa_answer,
                            explanation: bq
                                .as_ref()
                                .map(|x| x.explanation.clone())
                                .unwrap_or_default(),
                            prompt: pq.stem.clone(),
                            options: pq
                                .options
                                .iter()
                                .map(|o| {
                                    if o.letter.is_empty() {
                                        o.text.clone()
                                    } else {
                                        format!("{}. {}", o.letter, o.text)
                                    }
                                })
                                .collect(),
                        });
                    }
                }
                Ok(res) if res.status == "conflict" => {
                    let hint = res
                        .candidates
                        .iter()
                        .map(|c| format!("{}({})", c.bank_name, c.answer))
                        .collect::<Vec<_>>()
                        .join(" vs ");
                    let (code, detail) = describe_miss_reason("bank_answer_conflict", &hint);
                    if primary_miss_reason.is_none() {
                        primary_miss_reason = Some(code.to_string());
                        primary_miss_detail = Some(detail.clone());
                    }
                    conflict_notes.push(format!("第{page_no}题{detail}"));
                }
                Ok(res) => {
                    let raw_reason = res.reason.as_deref().unwrap_or("stem_not_found");
                    let (code, detail) = describe_miss_reason(raw_reason, "");
                    if primary_miss_reason.is_none() {
                        primary_miss_reason = Some(code.to_string());
                        primary_miss_detail = Some(detail);
                    }
                }
                Err(_) => {
                    if primary_miss_reason.is_none() {
                        primary_miss_reason = Some("empty_index".to_string());
                        primary_miss_detail = Some("桌面题库查询失败".to_string());
                    }
                }
            }
        }

        // 情形 1A：全部题目均精确命中桌面题库 -> 0 Token 秒出
        if pre_bank_hits.len() == page_questions.len() {
            let record_id = uuid::Uuid::new_v4().to_string();
            let is_multi = pre_bank_hits.len() > 1 || req.layout.as_deref() == Some("multi");
            let total_ms = start.elapsed().as_millis() as i64;
            let now_ts = Utc::now().timestamp_millis();

            let (answer, qtype, reason, question_text, options_vec, bank_name) = if is_multi
                && pre_bank_hits.len() > 1
            {
                let ans = pre_bank_hits
                    .iter()
                    .map(|h| format!("{}:{}", h.page_number, h.multi_token))
                    .collect::<Vec<_>>()
                    .join("  ");
                let rsn = pre_bank_hits
                    .iter()
                    .map(|h| {
                        format!(
                            "{}: 命中桌面题库「{}」{}{}",
                            h.page_number,
                            h.bank_name,
                            if h.reordered { "（选项换序已重映射）" } else { "" },
                            if h.explanation.is_empty() {
                                String::new()
                            } else {
                                format!(" · {}", h.explanation)
                            }
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let qt_text = pre_bank_hits
                    .iter()
                    .map(|h| format!("{}. {}", h.page_number, h.prompt))
                    .collect::<Vec<_>>()
                    .join("\n");
                let bname = pre_bank_hits[0].bank_name.clone();
                (
                    ans,
                    format!("同屏多题({}道)", pre_bank_hits.len()),
                    rsn,
                    qt_text,
                    Vec::new(),
                    bname,
                )
            } else {
                let hit = &pre_bank_hits[0];
                let mut rsn = format!(
                    "命中桌面本地题库「{}」{}",
                    hit.bank_name,
                    if hit.reordered {
                        "（已按当前页面选项顺序重映射字母）"
                    } else {
                        ""
                    }
                );
                if !hit.explanation.is_empty() {
                    rsn.push('\n');
                    rsn.push_str(&hit.explanation);
                }
                let q_block = format_question_block(&page_questions[0].stem, &page_questions[0].options);
                (
                    hit.single_answer_only.clone(),
                    hit.qtype.clone(),
                    rsn,
                    q_block,
                    hit.options.clone(),
                    hit.bank_name.clone(),
                )
            };

            let reordered = pre_bank_hits.iter().any(|h| h.reordered);
            let mapped_options: Vec<MappedOptionDetail> = pre_bank_hits
                .iter()
                .flat_map(|h| h.mapped_options.clone())
                .collect();

            let _ = state.with_db(|db| {
                insert_pending_solve_record(
                    db,
                    &PendingSolveInsert {
                        id: record_id.clone(),
                        trigger_source: "bridge".to_string(),
                        layout: if is_multi { "multi" } else { "single" }.to_string(),
                        screenshot_path: None,
                        thumb_path: None,
                        image_dhash: None,
                        ocr_text: question_text.clone(),
                    },
                )?;
                finalize_solve_record(
                    db,
                    &FinalizeSolveUpdate {
                        id: record_id.clone(),
                        layout: if is_multi { "multi" } else { "single" }.to_string(),
                        result_source: "bank".to_string(),
                        status: "done".to_string(),
                        ocr_text: question_text.clone(),
                        qtype: qtype.clone(),
                        question_text: question_text.clone(),
                        options: options_vec.clone(),
                        answer: answer.clone(),
                        reason: reason.clone(),
                        raw_output: String::new(),
                        bank_hits: pre_bank_hits.clone(),
                        display_model: "本地题库".to_string(),
                        used_backup: false,
                        total_duration_ms: total_ms,
                    },
                )
            });

            if forward_hud {
                state.push_hud(
                    &HudDisplayPayload {
                        request_id: None,
                        record_id: Some(record_id.clone()),
                        status: "done".to_string(),
                        answer: answer.clone(),
                        qtype: qtype.clone(),
                        source_label: "插件代理 · 本地题库".to_string(),
                        model: "本地题库".to_string(),
                        reason: reason.clone(),
                        question: question_text.clone(),
                        latency_ms: total_ms.max(0) as u64,
                        timestamp: now_ts,
                        used_backup: Some(false),
                    },
                    true,
                    Some(&req.request_id),
                );
            }

            state.with_bridge(|b| {
                b.notify_solve_synced(&BridgeSolveSyncedEvent {
                    record_id: record_id.clone(),
                    origin_client_id: Some(client_id.clone()),
                    trigger_source: "bridge".to_string(),
                    result_source: "bank".to_string(),
                    status: "done".to_string(),
                    qtype: qtype.clone(),
                    question_text: question_text.clone(),
                    options: options_vec,
                    answer: answer.clone(),
                    reason: reason.clone(),
                    display_model: "本地题库".to_string(),
                    used_backup: false,
                    duration_ms: total_ms,
                    reordered,
                    mapped_options: mapped_options.clone(),
                    timestamp: now_ts,
                });
            });

            return with_cors(
                Json(json!({
                    "ok": true,
                    "requestId": req.request_id,
                    "recordId": record_id,
                    "source": "bank",
                    "answer": answer,
                    "qtype": qtype,
                    "reason": reason,
                    "question": question_text,
                    "displayModel": "本地题库",
                    "usedBackup": false,
                    "latencyMs": total_ms,
                    "reordered": reordered,
                    "mappedOptions": mapped_options,
                    "bankName": bank_name
                }))
                .into_response(),
                origin,
            );
        }
    }

    // 情形 1B：仅题库模式（bank_only）严格绝不调用大模型，直接返回清晰诊断信息
    if effective_mode == "bank_only" {
        let total_ms = start.elapsed().as_millis() as i64;
        let (miss_code, miss_detail) = if let (Some(code), Some(detail)) =
            (primary_miss_reason.clone(), primary_miss_detail.clone())
        {
            (code, detail)
        } else {
            let (c, d) = describe_miss_reason("empty_stem", "");
            (c.to_string(), d)
        };

        let partial_answer = if !pre_bank_hits.is_empty() {
            pre_bank_hits
                .iter()
                .map(|h| format!("{}:{}", h.page_number, h.multi_token))
                .collect::<Vec<_>>()
                .join("  ")
        } else {
            String::new()
        };
        let mapped_options: Vec<MappedOptionDetail> = pre_bank_hits
            .iter()
            .flat_map(|h| h.mapped_options.clone())
            .collect();
        let reordered = pre_bank_hits.iter().any(|h| h.reordered);
        let q_preview = page_questions
            .first()
            .map(|pq| format_question_block(&pq.stem, &pq.options))
            .unwrap_or_default();

        return with_cors(
            Json(json!({
                "ok": true,
                "requestId": req.request_id,
                "source": "miss",
                "answer": partial_answer,
                "qtype": if pre_bank_hits.is_empty() { "仅题库未命中" } else { "仅题库部分命中" },
                "reason": format!("仅题库模式未命中全部题目（{miss_detail}），未调用大模型。"),
                "question": q_preview,
                "displayModel": "仅题库模式",
                "usedBackup": false,
                "latencyMs": total_ms,
                "reordered": reordered,
                "mappedOptions": mapped_options,
                "missReason": miss_code,
                "missDetail": miss_detail
            }))
            .into_response(),
            origin,
        );
    }

    // 路径 B：hybrid 未全命中或 model_only，基于插件传来的题目截图复用 M4 三级混合识题流水线（含容灾与遥测）
    let Some(img_data_url) = req
        .image_data_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return with_cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": "代理识题缺少 imageDataUrl 或未命中题库" })),
            )
                .into_response(),
            origin,
        );
    };

    let b64 = img_data_url
        .split_once(',')
        .map(|(_, d)| d)
        .unwrap_or(img_data_url);
    let raw_bytes = match base64::engine::general_purpose::STANDARD.decode(b64) {
        Ok(b) => b,
        Err(_) => {
            return with_cors(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "ok": false, "error": "imageDataUrl Base64 解码失败" })),
                )
                    .into_response(),
                origin,
            );
        }
    };

    let app_data_dir = state.with_bridge(|b| b.app_data_dir.clone());
    let image_detail = state.with_db(|db| {
        get_active_route(db)
            .map(|r| r.primary.image_detail)
            .unwrap_or_else(|_| "auto".to_string())
    });
    let cap_mode = if req.layout.as_deref() == Some("multi") {
        "fullscreen"
    } else {
        "crop"
    };

    let captured = match preprocess_and_save_capture(&app_data_dir, &raw_bytes, cap_mode, &image_detail) {
        Ok(c) => c,
        Err(err) => {
            return with_cors(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "ok": false, "error": err })),
                )
                    .into_response(),
                origin,
            );
        }
    };

    let (_cancel_tx, mut cancel_rx) = watch::channel(false);
    let run_opts = SolveRunOptions {
        trigger_source: "bridge".to_string(),
        solve_mode: effective_mode.to_string(),
        force_model: effective_mode == "model_only",
        is_auto: false,
        provider_id_override: None,
        model_id_override: None,
        effort_override: None,
    };

    let done_res = match &*state.runtime {
        BridgeRuntime::Tauri(app) => {
            let db = app.state::<Database>();
            let bank_svc = app.state::<BankService>();
            let model_svc = app.state::<ModelService>();
            execute_pipeline_core(
                0,
                &db,
                &bank_svc,
                &model_svc.client,
                &KeyringSecretStore,
                &model_svc.policy,
                &app_data_dir,
                captured,
                None,
                run_opts,
                &mut cancel_rx,
                |_| {},
            )
            .await
        }
        #[cfg(test)]
        BridgeRuntime::Test(t) => {
            execute_pipeline_core(
                0,
                &t.db,
                &t.bank_svc,
                &t.http_client,
                t.secrets.as_ref(),
                &t.policy,
                &app_data_dir,
                captured,
                None,
                run_opts,
                &mut cancel_rx,
                |_| {},
            )
            .await
        }
    };

    match done_res {
        Ok(mut done) => {
            // 若同屏多题在步骤 1 存在插件结构化选项的题库部分命中，强采题库命中题并与模型结果合并
            if effective_mode == "hybrid"
                && !pre_bank_hits.is_empty()
                && done.record.result_source != "bank"
            {
                let merged = merge_partial_bank_and_model(
                    &pre_bank_hits,
                    &ParsedAnswerSummary {
                        answer: done.record.answer.clone(),
                        qtype: done.record.qtype.clone(),
                        reason: done.record.reason.clone(),
                        question: done.record.question_text.clone(),
                        raw: String::new(),
                    },
                );
                done.record.layout = "multi".to_string();
                done.record.answer = merged.answer;
                done.record.qtype = merged.qtype;
                done.record.reason = merged.reason;
                done.record.result_source = "hybrid".to_string();
                if !done.record.display_model.starts_with("题库+") {
                    done.record.display_model = format!("题库+{}", done.record.display_model);
                }
                done.record.bank_hits = pre_bank_hits.clone();
                done.hud_payload.answer = done.record.answer.clone();
                done.hud_payload.qtype = done.record.qtype.clone();
                done.hud_payload.reason = done.record.reason.clone();
                done.hud_payload.model = done.record.display_model.clone();
                // 局部更新合并后的答案与命中明细，保留已落盘的 ocr_text（及 FTS 索引）与 raw_output
                let _ = state.with_db(|db| {
                    crate::solve::history::patch_solve_record_hybrid_merge(
                        db,
                        &done.record.id,
                        &done.record.layout,
                        &done.record.result_source,
                        &done.record.qtype,
                        &done.record.answer,
                        &done.record.reason,
                        &done.record.bank_hits,
                        &done.record.display_model,
                    )
                });
            }

            let reordered = done.record.bank_hits.iter().any(|h| h.reordered);
            let mapped_options: Vec<MappedOptionDetail> = done
                .record
                .bank_hits
                .iter()
                .flat_map(|h| h.mapped_options.clone())
                .collect();

            let is_non_valid = matches!(
                done.record.result_source.as_str(),
                "invalid" | "miss" | "error"
            ) || is_invalid_or_non_question_answer(
                &done.record.answer,
                &done.record.reason,
            );
            if forward_hud && !is_non_valid {
                state.push_hud(&done.hud_payload, true, Some(&req.request_id));
            }

            state.with_bridge(|b| {
                b.notify_solve_synced(&BridgeSolveSyncedEvent {
                    record_id: done.record.id.clone(),
                    origin_client_id: Some(client_id.clone()),
                    trigger_source: done.record.trigger_source.clone(),
                    result_source: done.record.result_source.clone(),
                    status: done.record.status.clone(),
                    qtype: done.record.qtype.clone(),
                    question_text: done.record.question_text.clone(),
                    options: done.record.options.clone(),
                    answer: done.record.answer.clone(),
                    reason: done.record.reason.clone(),
                    display_model: done.record.display_model.clone(),
                    used_backup: done.record.used_backup,
                    duration_ms: done.record.total_duration_ms,
                    reordered,
                    mapped_options: mapped_options.clone(),
                    timestamp: done.record.created_at,
                });
            });

            let mut resp_obj = json!({
                "ok": true,
                "requestId": req.request_id,
                "recordId": done.record.id,
                "source": done.record.result_source,
                "answer": done.record.answer,
                "qtype": done.record.qtype,
                "reason": done.record.reason,
                "question": done.record.question_text,
                "displayModel": done.record.display_model,
                "usedBackup": done.record.used_backup,
                "latencyMs": done.record.total_duration_ms,
                "reordered": reordered,
                "mappedOptions": mapped_options
            });
            if effective_mode == "hybrid" && done.record.result_source != "bank" {
                if let Some(code) = primary_miss_reason {
                    resp_obj["missReason"] = json!(code);
                }
                if let Some(detail) = primary_miss_detail {
                    resp_obj["missDetail"] = json!(detail);
                } else if !conflict_notes.is_empty() {
                    resp_obj["missDetail"] = json!(conflict_notes.join("；"));
                }
            }

            with_cors(Json(resp_obj).into_response(), origin)
        }
        Err(err) => with_cors(
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "ok": false, "requestId": req.request_id, "error": err })),
            )
                .into_response(),
            origin,
        ),
    }
}

async fn handle_bridge_report(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(req): Json<BridgeReportRequest>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let (client_id, _) = match require_valid_token(&state, &headers) {
        Ok(p) => p,
        Err(e) => return with_cors(e.into_response(), origin),
    };

    let forward_hud = state.with_bridge(|b| b.get_forward_hud());
    let answer = normalize_truncated_answer(&req.answer.unwrap_or_default());
    let reason = req.reason.unwrap_or_default();
    let is_invalid_report = req.status == "done"
        && is_invalid_or_non_question_answer(&answer, &reason);
    let question = req.question_text.unwrap_or_default();
    let options_vec = req
        .options
        .as_deref()
        .map(flatten_bridge_option_texts)
        .unwrap_or_default();
    let qtype = req
        .qtype
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "扩展回流".to_string());
    let model = req.display_model.unwrap_or_else(|| "浏览器扩展".to_string());
    let result_source = if is_invalid_report {
        "invalid".to_string()
    } else {
        req.result_source
            .filter(|s| matches!(s.as_str(), "bank" | "model" | "hybrid" | "miss" | "error" | "invalid"))
            .unwrap_or_else(|| {
                if model.contains("题库+") {
                    "hybrid".to_string()
                } else if model.contains("题库") {
                    "bank".to_string()
                } else {
                    "model".to_string()
                }
            })
    };
    let reordered = req.reordered.unwrap_or(false);
    let mapped_options = req.mapped_options.unwrap_or_default();
    let duration_ms = req.duration_ms.unwrap_or(0);
    let ts = req.timestamp.unwrap_or_else(|| Utc::now().timestamp_millis());

    let mut saved_record_id = None;
    if req.status == "done" && !answer.trim().is_empty() {
        let rid = uuid::Uuid::new_v4().to_string();
        let bank_hits = if !mapped_options.is_empty() || reordered {
            vec![BankHitRecord {
                page_number: 1,
                bank_id: String::new(),
                bank_name: model.clone(),
                question_id: None,
                reordered,
                mapped_options: mapped_options.clone(),
                qtype: qtype.clone(),
                answer_display: answer.clone(),
                multi_token: answer.clone(),
                single_answer_only: answer.clone(),
                qa_answer: answer.clone(),
                explanation: reason.clone(),
                prompt: question.clone(),
                options: options_vec.clone(),
            }]
        } else {
            Vec::new()
        };
        let _ = state.with_db(|db| {
            insert_pending_solve_record(
                db,
                &PendingSolveInsert {
                    id: rid.clone(),
                    trigger_source: "bridge".to_string(),
                    layout: "single".to_string(),
                    screenshot_path: None,
                    thumb_path: None,
                    image_dhash: None,
                    ocr_text: String::new(),
                },
            )?;
            finalize_solve_record(
                db,
                &FinalizeSolveUpdate {
                    id: rid.clone(),
                    layout: "single".to_string(),
                    result_source: result_source.clone(),
                    status: "done".to_string(),
                    ocr_text: String::new(),
                    qtype: qtype.clone(),
                    question_text: question.clone(),
                    options: options_vec.clone(),
                    answer: answer.clone(),
                    reason: reason.clone(),
                    raw_output: String::new(),
                    bank_hits,
                    display_model: model.clone(),
                    used_backup: false,
                    total_duration_ms: duration_ms as i64,
                },
            )
        });
        saved_record_id = Some(rid.clone());

        state.with_bridge(|b| {
            b.notify_solve_synced(&BridgeSolveSyncedEvent {
                record_id: rid,
                origin_client_id: Some(client_id),
                trigger_source: "bridge".to_string(),
                result_source: result_source.clone(),
                status: "done".to_string(),
                qtype: qtype.clone(),
                question_text: question.clone(),
                options: options_vec,
                answer: answer.clone(),
                reason: reason.clone(),
                display_model: model.clone(),
                used_backup: false,
                duration_ms: duration_ms as i64,
                reordered,
                mapped_options,
                timestamp: ts,
            });
        });
    }

    if forward_hud
        && !is_invalid_report
        && (req.status == "done" || req.status == "error")
        && !matches!(result_source.as_str(), "invalid" | "miss")
    {
        state.push_hud(
            &HudDisplayPayload {
                request_id: None,
                record_id: saved_record_id.clone(),
                status: req.status,
                answer,
                qtype,
                source_label: format!("扩展 · {model}"),
                model,
                reason,
                question,
                latency_ms: duration_ms,
                timestamp: ts,
                used_backup: Some(false),
            },
            true,
            Some(&req.request_id),
        );
    }

    with_cors(
        Json(json!({ "ok": true, "recordId": saved_record_id })).into_response(),
        origin,
    )
}

/// 静态离线安装引导页（协议拦截降级页，严禁返回任何密钥或敏感配置）
async fn handle_install_guide(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    if let Err(e) = verify_security(&headers, state.bound_port, false) {
        return e.into_response();
    }
    let install_dir = state.with_bridge(|b| {
        b.current_install_dir().to_string_lossy().into_owned()
    });
    let escaped_dir = install_dir
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");

    let html = format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>知微 · Lucid 浏览器插件离线安装引导</title>
  <style>
    :root {{ color-scheme: light dark; }}
    body {{
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
      background: #0e1015; color: #f1f5f9; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px;
    }}
    .card {{
      max-width: 640px; width: 100%; background: rgba(22, 26, 36, 0.88);
      border: 1px solid rgba(255,255,255,0.12); border-radius: 18px; padding: 28px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45); backdrop-filter: blur(24px);
    }}
    h1 {{ margin: 0 0 8px; font-size: 20px; }}
    p.sub {{ margin: 0 0 20px; color: #94a3b8; font-size: 13.5px; line-height: 1.6; }}
    .step {{ background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }}
    .step-title {{ font-weight: 600; font-size: 14px; color: #93c5fd; margin-bottom: 6px; }}
    .path-box {{
      font-family: ui-monospace, Menlo, monospace; font-size: 12px; background: #0b0d12;
      border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 10px 12px;
      word-break: break-all; color: #e2e8f0; margin-top: 8px;
    }}
    button {{
      margin-top: 10px; background: #5b7cfa; color: #fff; border: 0; border-radius: 8px;
      padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer;
    }}
    button:hover {{ opacity: 0.92; }}
    code {{ font-family: ui-monospace, Menlo, monospace; background: rgba(91,124,250,0.2); padding: 2px 6px; border-radius: 4px; color: #c7d2fe; }}
  </style>
</head>
<body>
  <div class="card">
    <h1>知微 · Lucid 浏览器插件离线安装（2 步完成）</h1>
    <p class="sub">浏览器安全策略限制外部直接写入扩展，只需把准备好的「文稿 → Lucid-Extension」文件夹拖入浏览器扩展页即可自动完成同步。</p>
    <div class="step">
      <div class="step-title">第 1 步 · 打开浏览器扩展页并拨开「开发者模式」</div>
      <div>在当前浏览器新建标签页，地址栏输入 <code>chrome://extensions</code>（Edge 为 <code>edge://extensions</code>），打开右上角 <strong>开发者模式</strong>。</div>
    </div>
    <div class="step">
      <div class="step-title">第 2 步 · 直接拖入「文稿 → Lucid-Extension」松手即装</div>
      <div><strong>一拖即装（推荐）：</strong>在访达/资源管理器打开「文稿」，将 <code>Lucid-Extension</code> 文件夹本体（或桌面端导出的 <code>.crx</code> 文件）直接拖入第 1 步的扩展页空白处松手即可。</div>
      <div style="margin-top:6px;"><strong>手动选择兜底：</strong>也可点击左上角 <strong>「加载未打包的扩展程序」</strong>（Edge 为 <strong>「加载解压缩的扩展」</strong>），在「文稿」中选择 <code>Lucid-Extension</code>：</div>
      <div class="path-box" id="dirPath">{escaped_dir}</div>
      <button type="button" onclick="navigator.clipboard.writeText(document.getElementById('dirPath').textContent).then(()=>this.textContent='已复制路径 ✓')">复制插件目录路径</button>
    </div>
    <div class="step">
      <div class="step-title">完成 · 自动同步桌面模型与题库</div>
      <div>装好后无需手动填写 API Key，插件会自动连接知微桌面端完成首次配置与题库同步。</div>
    </div>
  </div>
</body>
</html>"#
    );

    Html(html).into_response()
}

// ========== 旧版 v2.5 兼容层（/health, /answer, /status, /clear-history, /window）==========

async fn handle_legacy_health(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    let origin = match verify_security(&headers, state.bound_port, false) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let ver = state.with_bridge(|b| b.app_version.clone());
    with_cors(
        Json(json!({ "ok": true, "service": "lucid-desktop-bridge", "version": ver }))
            .into_response(),
        origin,
    )
}

async fn handle_legacy_answer(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, false) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let status = body
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("done")
        .to_string();
    let answer = body
        .get("answer")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let qtype = body
        .get("qtype")
        .and_then(Value::as_str)
        .unwrap_or("扩展同步")
        .to_string();
    let reason = body
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let question = body
        .get("question")
        .or_else(|| body.get("questionText"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("浏览器扩展")
        .to_string();
    let used_backup = body.get("usedBackup").and_then(Value::as_bool).unwrap_or(false);
    let ts = body
        .get("timestamp")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| Utc::now().timestamp_millis());

    let is_invalid_legacy = status == "done"
        && is_invalid_or_non_question_answer(&answer, &reason);
    if status != "ping" && !is_invalid_legacy && state.with_bridge(|b| b.get_forward_hud()) {
        state.push_hud(
            &HudDisplayPayload {
                request_id: None,
                record_id: None,
                status,
                answer,
                qtype,
                source_label: format!("扩展 · {model}"),
                model,
                reason,
                question,
                latency_ms: 0,
                timestamp: ts,
                used_backup: Some(used_backup),
            },
            true,
            None,
        );
    }

    with_cors(Json(json!({ "ok": true })).into_response(), origin)
}

async fn handle_legacy_status(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(_body): Json<Value>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, false) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    with_cors(Json(json!({ "ok": true })).into_response(), origin)
}

async fn handle_legacy_clear_history(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, false) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    state.push_hud(
        &HudDisplayPayload {
            request_id: None,
            record_id: None,
            status: "idle".to_string(),
            answer: "等待识题".to_string(),
            qtype: "已清屏".to_string(),
            source_label: "待机".to_string(),
            model: String::new(),
            reason: String::new(),
            question: String::new(),
            latency_ms: 0,
            timestamp: Utc::now().timestamp_millis(),
            used_backup: Some(false),
        },
        false,
        None,
    );
    with_cors(Json(json!({ "ok": true })).into_response(), origin)
}

async fn handle_legacy_window(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, false) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    if let Some(vis) = body.get("visible").and_then(Value::as_bool) {
        state.set_hud_visible(vis);
    }
    with_cors(Json(json!({ "ok": true })).into_response(), origin)
}

pub fn build_bridge_router(state: BridgeAppState) -> Router {
    Router::new()
        .route("/bridge/health", get(handle_bridge_health).options(handle_options))
        .route("/bridge/pair", post(handle_bridge_pair).options(handle_options))
        .route("/bridge/config", get(handle_bridge_config).options(handle_options))
        .route("/bridge/solve-mode", post(handle_bridge_solve_mode).options(handle_options))
        .route("/bridge/banks", get(handle_bridge_banks).options(handle_options))
        .route("/bridge/banks/push", post(handle_bridge_banks_push).options(handle_options))
        .route("/bridge/history", get(handle_bridge_history).options(handle_options))
        .route("/bridge/events", get(handle_bridge_events).options(handle_options))
        .route("/bridge/solve", post(handle_bridge_solve).options(handle_options))
        .route("/bridge/report", post(handle_bridge_report).options(handle_options))
        .route("/install-guide", get(handle_install_guide))
        // 旧版 v2.5 兼容路由
        .route("/health", get(handle_legacy_health).options(handle_options))
        .route("/answer", post(handle_legacy_answer).options(handle_options))
        .route("/status", post(handle_legacy_status).options(handle_options))
        .route("/clear-history", post(handle_legacy_clear_history).options(handle_options))
        .route("/window", post(handle_legacy_window).options(handle_options))
        .route("/bridge/{*rest}", options(handle_options))
        .with_state(state)
}

/// 启动 127.0.0.1:18766 进程内原生桥接服务（严禁绑定 0.0.0.0，端口冲突显式上报）
pub fn spawn_bridge_server(app: &AppHandle, port: u16) {
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        match tokio::net::TcpListener::bind(addr).await {
            Ok(listener) => {
                let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
                {
                    let svc = app_clone.state::<BridgeService>();
                    svc.set_running_state(true, None);
                    let db = app_clone.state::<Database>();
                    let _ = app_clone.emit("bridge:status_changed", &svc.status_snapshot(&db));
                }
                let state = BridgeAppState {
                    runtime: Arc::new(BridgeRuntime::Tauri(app_clone.clone())),
                    bound_port,
                };
                let router = build_bridge_router(state);
                if let Err(err) = axum::serve(listener, router).await {
                    let svc = app_clone.state::<BridgeService>();
                    svc.set_running_state(false, Some(format!("18766 桥接服务异常退出: {err}")));
                }
            }
            Err(err) => {
                let msg = if err.kind() == std::io::ErrorKind::AddrInUse {
                    format!("端口 {port} 已被占用（可能仍有旧版防录屏接收端在运行），请先关闭占用程序后重试。")
                } else {
                    format!("绑定 127.0.0.1:{port} 失败: {err}")
                };
                let svc = app_clone.state::<BridgeService>();
                svc.set_running_state(false, Some(msg));
                let db = app_clone.state::<Database>();
                let _ = app_clone.emit("bridge:status_changed", &svc.status_snapshot(&db));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::banks::{create_empty_bank, upsert_question, UpsertQuestionPayload};
    use crate::models::router::build_http_client;
    use futures_util::StreamExt;
    use std::collections::HashMap;
    use std::sync::Mutex;

    struct MemSecrets(Mutex<HashMap<String, String>>);
    impl MemSecrets {
        fn with(entries: &[(&str, &str)]) -> Self {
            let mut m = HashMap::new();
            for (k, v) in entries {
                m.insert((*k).to_string(), (*v).to_string());
            }
            Self(Mutex::new(m))
        }
    }
    impl SecretStore for MemSecrets {
        fn get_secret(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(account).cloned())
        }
        fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(account.to_string(), secret.to_string());
            Ok(())
        }
        fn delete_secret(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    async fn spawn_test_bridge() -> (
        u16,
        Arc<Database>,
        Arc<BankService>,
        Arc<BridgeService>,
        std::path::PathBuf,
    ) {
        let tmp = std::env::temp_dir().join(format!("lucid_m6a_{}", uuid::Uuid::new_v4()));
        let db = Arc::new(Database::open(&tmp.join("lucid.db")).unwrap());
        let bank_svc = Arc::new(BankService::new(&db).unwrap());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let bridge_svc = Arc::new(BridgeService::new(&db, tmp.clone(), "0.1.0-test".into(), port));
        bridge_svc.set_running_state(true, None);
        let secrets = Arc::new(MemSecrets::with(&[
            ("provider:qwen", "sk-qwen-top-secret-key-999"),
            ("provider:gemini", "sk-gemini-backup-secret-888"),
        ]));

        let state = BridgeAppState {
            runtime: Arc::new(BridgeRuntime::Test(TestBridgeRuntime {
                db: db.clone(),
                bank_svc: bank_svc.clone(),
                bridge_svc: bridge_svc.clone(),
                secrets,
                http_client: build_http_client(),
                policy: FailoverPolicy::default(),
                receiver_status: Some(BridgeReceiverStatus {
                    running: true,
                    port: 18765,
                    lan_url: "http://192.168.1.20:18765".to_string(),
                    public_url: String::new(),
                    answer_url: "http://127.0.0.1:18765/answer".to_string(),
                    online_clients: 1,
                    push_recommended: true,
                }),
            })),
            bound_port: port,
        };
        let router = build_bridge_router(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        (port, db, bank_svc, bridge_svc, tmp)
    }

    #[tokio::test]
    async fn rejects_webpage_origin_and_proxy_headers_on_bridge_endpoints() {
        let (port, _db, _bank, bridge_svc, tmp) = spawn_test_bridge().await;
        let client = build_http_client();
        let base = format!("http://127.0.0.1:{port}");
        let nonce = bridge_svc.active_pair_nonce();

        // 1. 普通网页 Origin 访问 /bridge/health 和 /bridge/config 必须被 403 拒绝
        let r1 = client
            .get(format!("{base}/bridge/health"))
            .header("Origin", "https://evil.example.com")
            .send()
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::FORBIDDEN);

        let r2 = client
            .get(format!("{base}/bridge/config"))
            .header("Origin", "http://localhost:3000")
            .send()
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::FORBIDDEN);

        // 2. 缺失 Origin 访问 /bridge/* 同样必须被 403 拒绝
        let r3 = client
            .post(format!("{base}/bridge/pair"))
            .json(&json!({ "pairNonce": nonce, "extensionId": "abc", "browserName": "Chrome" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::FORBIDDEN);

        // 3. 携带代理头 X-Forwarded-For 即使伪造扩展 Origin 也必须被 403 拒绝
        let r4 = client
            .get(format!("{base}/bridge/health"))
            .header("Origin", "chrome-extension://abcdefghijklmnop")
            .header("X-Forwarded-For", "8.8.8.8")
            .send()
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::FORBIDDEN);

        // 4. 旧版 /answer 也拒绝普通网页 Origin
        let r5 = client
            .post(format!("{base}/answer"))
            .header("Origin", "https://malicious.site")
            .json(&json!({ "status": "done", "answer": "A" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r5.status(), StatusCode::FORBIDDEN);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn desktop_proxy_never_exposes_api_key_and_full_offline_opt_in_does() {
        let (port, db, _bank, bridge_svc, tmp) = spawn_test_bridge().await;
        let client = build_http_client();
        let base = format!("http://127.0.0.1:{port}");
        let ext_origin = "chrome-extension://lucidtestextensionid";
        let nonce = bridge_svc.active_pair_nonce();

        // 首次使用一次性 pairNonce 配对成功
        let pair_resp = client
            .post(format!("{base}/bridge/pair"))
            .header("Origin", ext_origin)
            .json(&json!({
                "pairNonce": nonce,
                "extensionId": "lucidtestextensionid",
                "browserName": "Google Chrome"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(pair_resp.status(), StatusCode::OK);
        let pair_json: BridgePairResponse = pair_resp.json().await.unwrap();
        assert!(pair_json.ok);
        assert_eq!(pair_json.sync_mode, "desktop_proxy");

        // 重放同一个 pairNonce 必须 401 拒绝
        let replay = client
            .post(format!("{base}/bridge/pair"))
            .header("Origin", ext_origin)
            .json(&json!({
                "pairNonce": nonce,
                "extensionId": "lucidtestextensionid",
                "browserName": "Google Chrome"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);

        // 数据库 paired_clients 仅存 SHA-256 哈希，不存明文 bridgeToken
        let stored_hash: String = db
            .with_conn(|conn| {
                conn.query_row("SELECT token_hash FROM paired_clients LIMIT 1", [], |r| r.get(0))
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_ne!(stored_hash, pair_json.bridge_token);
        assert_eq!(stored_hash, crate::bridge::sha256_hex(&pair_json.bridge_token));

        // 默认 desktop_proxy 模式获取 /bridge/config：响应文本中绝对不能出现任何 apiKey
        let cfg_resp = client
            .get(format!("{base}/bridge/config"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(cfg_resp.status(), StatusCode::OK);
        let cfg_text = cfg_resp.text().await.unwrap();
        assert!(!cfg_text.contains("sk-qwen-top-secret-key-999"));
        assert!(!cfg_text.contains("apiKey"));

        // 用户显式授权切换至 full_offline 后才下发完整密钥配置
        bridge_svc.set_sync_mode(&db, "full_offline", None).unwrap();
        let cfg_offline = client
            .get(format!("{base}/bridge/config"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(cfg_offline.status(), StatusCode::OK);
        let snap: BridgeConfigSnapshot = cfg_offline.json().await.unwrap();
        assert_eq!(snap.sync_mode, "full_offline");
        assert_eq!(
            snap.primary.api_key.as_deref(),
            Some("sk-qwen-top-secret-key-999")
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn revoke_client_immediately_severs_sse_and_bridge_solve_records_bank_hit() {
        let (port, db, bank_svc, bridge_svc, tmp) = spawn_test_bridge().await;
        let client = build_http_client();
        let base = format!("http://127.0.0.1:{port}");
        let ext_origin = "edge-extension://lucidedgeext123";
        let nonce = bridge_svc.active_pair_nonce();

        // 配对
        let pair_json: BridgePairResponse = client
            .post(format!("{base}/bridge/pair"))
            .header("Origin", ext_origin)
            .json(&json!({
                "pairNonce": nonce,
                "extensionId": "lucidedgeext123",
                "browserName": "Microsoft Edge"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();

        // 导入 1 道本地题库题，测试 /bridge/solve 代理识题 0 Token 命中并写入 solve_records
        let bank = create_empty_bank(&db, "M6A桥接题库", "").unwrap();
        upsert_question(
            &db,
            &bank_svc,
            &UpsertQuestionPayload {
                id: None,
                bank_id: bank.id,
                seq_no: Some("1".into()),
                qtype: "单选题".into(),
                category: None,
                prompt: "CSS 中 flex: 1 等价于什么？".into(),
                options: vec!["1 1 0%".into(), "1 0 auto".into(), "0 1 auto".into(), "1 1 auto".into()],
                answer: "A".into(),
                explanation: Some("标准展开".into()),
            },
        )
        .unwrap();

        let solve_resp = client
            .post(format!("{base}/bridge/solve"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({
                "requestId": "ext-req-1",
                "questionText": "CSS 中 flex: 1 等价于什么？",
                "options": ["1 0 auto", "1 1 0%", "0 1 auto", "1 1 auto"],
                "layout": "single",
                "forceModel": false
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(solve_resp.status(), StatusCode::OK);
        let solve_json: Value = solve_resp.json().await.unwrap();
        assert_eq!(solve_json["source"], "bank");
        assert!(solve_json["answer"].as_str().unwrap_or("").starts_with("B"));

        let bridge_records: i64 = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM solve_records WHERE trigger_source = 'bridge' AND result_source = 'bank'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(bridge_records, 1);

        // 验证 /bridge/report 按 packages/protocol 字段回传结果落库
        let report_resp = client
            .post(format!("{base}/bridge/report"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({
                "requestId": "ext-report-1",
                "status": "done",
                "answer": "A",
                "reason": "离线模式回传验证",
                "questionText": "离线回传测试题",
                "displayModel": "qwen3-vl-plus",
                "timestamp": 1700000000000_i64
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(report_resp.status(), StatusCode::OK);
        let report_json: Value = report_resp.json().await.unwrap();
        assert_eq!(report_json["ok"], true);
        assert!(report_json["recordId"].as_str().is_some());

        // 建立真实 SSE 连接 -> 吊销授权 -> SSE 必须立刻收到 revoked 并断开
        let sse_resp = client
            .get(format!("{base}/bridge/events"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
        let mut stream = sse_resp.bytes_stream();

        // 读取首帧 status_updated
        let first = tokio::time::timeout(Duration::from_secs(2), stream.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(String::from_utf8_lossy(&first).contains("status_updated"));

        let clients = bridge_svc.list_active_clients(&db);
        assert_eq!(clients.len(), 1);
        let cid = clients[0].id.clone();

        // 吊销客户端
        bridge_svc.revoke_client(&db, &cid, None).unwrap();

        // 在 2 秒内应收到 revoked 并看到流自然结束 (None)
        let mut saw_revoked = false;
        let ended = tokio::time::timeout(Duration::from_secs(2), async {
            while let Some(chunk) = stream.next().await {
                if let Ok(bytes) = chunk {
                    let s = String::from_utf8_lossy(&bytes);
                    if s.contains("revoked") {
                        saw_revoked = true;
                    }
                }
            }
        })
        .await;
        assert!(ended.is_ok(), "吊销后 SSE 连接应立即关闭");
        assert!(saw_revoked, "吊销后应下发 revoked 事件");

        // 吊销后继续携带旧令牌访问 /bridge/config 必须 401 拒绝
        let after_revoke = client
            .get(format!("{base}/bridge/config"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(after_revoke.status(), StatusCode::UNAUTHORIZED);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn m8_structured_options_bank_only_zero_model_and_full_sync_contracts() {
        let (port, db, bank_svc, bridge_svc, tmp) = spawn_test_bridge().await;
        let client = build_http_client();
        let base = format!("http://127.0.0.1:{port}");
        let ext_origin = "chrome-extension://lucidm8synctestid";
        let nonce = bridge_svc.active_pair_nonce();

        // 1. 普通网页 Origin 访问新增全量同步路由必须全部 403 拒绝
        for path in ["/bridge/banks", "/bridge/history"] {
            let blocked = client
                .get(format!("{base}{path}"))
                .header("Origin", "https://attacker.example.com")
                .send()
                .await
                .unwrap();
            assert_eq!(blocked.status(), StatusCode::FORBIDDEN, "网页 Origin 应被 {path} 拒绝");
        }
        let blocked_push = client
            .post(format!("{base}/bridge/banks/push"))
            .header("Origin", "https://attacker.example.com")
            .json(&json!({ "name": "恶意库", "questions": [] }))
            .send()
            .await
            .unwrap();
        assert_eq!(blocked_push.status(), StatusCode::FORBIDDEN);

        // 2. 配对并验证 GET /bridge/config 包含 receiver、solveMode、banksVersion 且绝不含明文 apiKey
        let pair_json: BridgePairResponse = client
            .post(format!("{base}/bridge/pair"))
            .header("Origin", ext_origin)
            .json(&json!({
                "pairNonce": nonce,
                "extensionId": "lucidm8synctestid",
                "browserName": "Google Chrome"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();

        let cfg_text = client
            .get(format!("{base}/bridge/config"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(!cfg_text.contains("sk-qwen-top-secret-key-999"));
        assert!(!cfg_text.contains("apiKey"));
        let cfg_val: Value = serde_json::from_str(&cfg_text).unwrap();
        assert_eq!(cfg_val["solveMode"], "hybrid");
        assert_eq!(cfg_val["receiver"]["running"], true);
        assert_eq!(cfg_val["receiver"]["answerUrl"], "http://127.0.0.1:18765/answer");
        assert_eq!(cfg_val["receiver"]["onlineClients"], 1);

        // 3. 写入含 A./B. 前缀与 E/F 选项的题库，验证 /bridge/banks 全量 + sinceVersion 增量契约
        let bank = create_empty_bank(&db, "M8 同步测试题库", "同步测试").unwrap();
        upsert_question(
            &db,
            &bank_svc,
            &UpsertQuestionPayload {
                id: None,
                bank_id: bank.id.clone(),
                seq_no: Some("1".into()),
                qtype: "单选题".into(),
                category: None,
                prompt: "双列网格测试题：CSS 中 flex: 1 等价于？".into(),
                options: vec![
                    "A. 1 1 0%".into(),
                    "B. 1 0 auto".into(),
                    "C. 0 1 auto".into(),
                    "D. 1 1 auto".into(),
                ],
                answer: "A".into(),
                explanation: Some("flex: 1 展开为 1 1 0%".into()),
            },
        )
        .unwrap();
        upsert_question(
            &db,
            &bank_svc,
            &UpsertQuestionPayload {
                id: None,
                bank_id: bank.id,
                seq_no: Some("2".into()),
                qtype: "多选题".into(),
                category: None,
                prompt: "六选项测试：以下哪些属于浏览器存储？".into(),
                options: vec![
                    "A. localStorage".into(),
                    "B. sessionStorage".into(),
                    "C. IndexedDB".into(),
                    "D. Cookie".into(),
                    "E. Cache Storage".into(),
                    "F. WebSocket".into(),
                ],
                answer: "ACE".into(),
                explanation: Some("WebSocket 是通信协议".into()),
            },
        )
        .unwrap();

        let banks_resp: Value = client
            .get(format!("{base}/bridge/banks"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(banks_resp["ok"], true);
        assert_eq!(banks_resp["unchanged"], false);
        assert_eq!(banks_resp["totalBanks"], 1);
        assert_eq!(banks_resp["totalQuestions"], 2);
        let ver1 = banks_resp["banksVersion"].as_i64().unwrap();

        let unchanged_resp: Value = client
            .get(format!("{base}/bridge/banks?sinceVersion={ver1}"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(unchanged_resp["unchanged"], true);
        assert_eq!(unchanged_resp["banks"].as_array().unwrap().len(), 0);

        // 4. 测试 POST /bridge/banks/push 推送新库 -> 版本递增并立即可同步
        let push_resp: Value = client
            .post(format!("{base}/bridge/banks/push"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({
                "name": "插件推送本地题库",
                "questions": [{
                    "number": "1",
                    "type": "判断题",
                    "prompt": "HTTPS 使用 TLS 加密传输。",
                    "options": [],
                    "answer": "正确",
                    "explanation": "HTTPS = HTTP + TLS"
                }]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(push_resp["ok"], true);
        assert_eq!(push_resp["inserted"], true);
        assert!(push_resp["banksVersion"].as_i64().unwrap() > ver1);

        // 5. 建立 SSE 监听 solve_synced，然后测试乱序双列结构化选项 {C, A, D, B} 透传绝不按索引重编
        let sse_resp = client
            .get(format!("{base}/bridge/events"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
        let mut sse_stream = sse_resp.bytes_stream();
        let _ = tokio::time::timeout(Duration::from_secs(2), sse_stream.next()).await;

        let grid_solve: Value = client
            .post(format!("{base}/bridge/solve"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({
                "requestId": "m8-grid-1",
                "questionText": "双列网格测试题：CSS 中 flex: 1 等价于？",
                "options": [
                    { "letter": "C", "text": "1 1 0%" },
                    { "letter": "A", "text": "1 1 auto" },
                    { "letter": "D", "text": "0 1 auto" },
                    { "letter": "B", "text": "1 0 auto" }
                ],
                "layout": "single",
                "solveMode": "hybrid"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(grid_solve["ok"], true);
        assert_eq!(grid_solve["source"], "bank");
        assert!(grid_solve["answer"].as_str().unwrap().starts_with("C"));
        assert_eq!(grid_solve["reordered"], true);
        assert_eq!(grid_solve["mappedOptions"][0]["pageLetter"], "C");
        assert_eq!(grid_solve["mappedOptions"][0]["bankLetter"], "A");
        assert_eq!(grid_solve["mappedOptions"][0]["text"], "1 1 0%");

        // 验证 SSE 实时收到 solve_synced 事件
        let mut saw_solve_synced = false;
        let _ = tokio::time::timeout(Duration::from_secs(2), async {
            while let Some(Ok(chunk)) = sse_stream.next().await {
                let s = String::from_utf8_lossy(&chunk);
                if s.contains("solve_synced") && s.contains("1 1 0%") {
                    saw_solve_synced = true;
                    break;
                }
            }
        })
        .await;
        assert!(saw_solve_synced, "SSE 应实时下发 solve_synced 事件");

        // 6. 验证多题透传 questions[] 含 E/F 选项全部 0 Token 命中桌面题库
        let multi_solve: Value = client
            .post(format!("{base}/bridge/solve"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({
                "requestId": "m8-multi-1",
                "layout": "multi",
                "solveMode": "hybrid",
                "questions": [
                    {
                        "pageNumber": 1,
                        "type": "单选题",
                        "stem": "双列网格测试题：CSS 中 flex: 1 等价于？",
                        "options": [
                            { "letter": "D", "text": "1 1 0%" },
                            { "letter": "A", "text": "1 0 auto" },
                            { "letter": "B", "text": "0 1 auto" },
                            { "letter": "C", "text": "1 1 auto" }
                        ]
                    },
                    {
                        "pageNumber": 2,
                        "type": "多选题",
                        "stem": "六选项测试：以下哪些属于浏览器存储？",
                        "options": [
                            { "letter": "F", "text": "localStorage" },
                            { "letter": "B", "text": "sessionStorage" },
                            { "letter": "E", "text": "IndexedDB" },
                            { "letter": "D", "text": "Cookie" },
                            { "letter": "A", "text": "Cache Storage" },
                            { "letter": "C", "text": "WebSocket" }
                        ]
                    }
                ]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(multi_solve["source"], "bank");
        assert_eq!(multi_solve["answer"], "1:D  2:AEF");

        // 7. 验证 bank_only 未命中绝不触发模型调用且返回清晰 missReason
        let bank_only_miss: Value = client
            .post(format!("{base}/bridge/solve"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({
                "requestId": "m8-bank-only-miss",
                "questionText": "这是一道绝不在任何题库中的全新题目",
                "options": [
                    { "letter": "A", "text": "选项一" },
                    { "letter": "B", "text": "选项二" }
                ],
                "solveMode": "bank_only"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(bank_only_miss["ok"], true);
        assert_eq!(bank_only_miss["source"], "miss");
        assert_eq!(bank_only_miss["missReason"], "stem_not_found");
        assert!(!bank_only_miss["missDetail"].as_str().unwrap_or("").is_empty());

        let api_log_cnt: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM api_request_logs", [], |r| r.get(0))
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(api_log_cnt, 0, "bank_only 未命中绝不能触发任何大模型请求");

        // 8. 验证 GET /bridge/history 返回完整记录与 mappedOptions
        let hist_resp: Value = client
            .get(format!("{base}/bridge/history?limit=10"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(hist_resp["ok"], true);
        assert!(hist_resp["items"].as_array().unwrap().len() >= 2);
        let first_item = &hist_resp["items"][0];
        assert!(first_item["answer"].as_str().is_some());
        assert!(first_item["reason"].as_str().is_some());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn chrome_mv3_get_without_origin_succeeds_while_cross_site_blocked() {
        let (port, _db, _bank_svc, bridge_svc, tmp) = spawn_test_bridge().await;
        let client = build_http_client();
        let base = format!("http://127.0.0.1:{port}");
        let ext_origin = "chrome-extension://limiejcfmgclkkpbmgekadachdolpode";
        let nonce = bridge_svc.active_pair_nonce();

        // 1. 模拟 Chrome MV3 Service Worker（带 host_permissions）：GET /bridge/health 省略 Origin 但携带自定义头
        let mv3_health_compat = client
            .get(format!("{base}/bridge/health"))
            .header("Sec-Fetch-Site", "none")
            .header(BRIDGE_TOKEN_HEADER, "probe")
            .send()
            .await
            .unwrap();
        assert_eq!(mv3_health_compat.status(), StatusCode::OK);

        let mv3_health_ext_hdr = client
            .get(format!("{base}/bridge/health"))
            .header("Sec-Fetch-Site", "none")
            .header(BRIDGE_EXTENSION_ORIGIN_HEADER, ext_origin)
            .send()
            .await
            .unwrap();
        assert_eq!(mv3_health_ext_hdr.status(), StatusCode::OK);

        // 2. 裸 GET（既无 Origin 也无扩展自定义头）必须继续 403 拒绝
        let bare_get = client
            .get(format!("{base}/bridge/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(bare_get.status(), StatusCode::FORBIDDEN);

        // 3. 模拟网页跨站请求（即使伪造自定义头，只要带 Sec-Fetch-Site: cross-site / Referer / 网页 Origin 都必须 403）
        let cross_site = client
            .get(format!("{base}/bridge/health"))
            .header("Sec-Fetch-Site", "cross-site")
            .header(BRIDGE_EXTENSION_ORIGIN_HEADER, ext_origin)
            .send()
            .await
            .unwrap();
        assert_eq!(cross_site.status(), StatusCode::FORBIDDEN);

        let web_referer = client
            .get(format!("{base}/bridge/health"))
            .header("Referer", "https://evil.example.com/page")
            .header(BRIDGE_EXTENSION_ORIGIN_HEADER, ext_origin)
            .send()
            .await
            .unwrap();
        assert_eq!(web_referer.status(), StatusCode::FORBIDDEN);

        let web_origin_wins = client
            .get(format!("{base}/bridge/health"))
            .header("Origin", "https://evil.example.com")
            .header(BRIDGE_EXTENSION_ORIGIN_HEADER, ext_origin)
            .header(BRIDGE_TOKEN_HEADER, "probe")
            .send()
            .await
            .unwrap();
        assert_eq!(web_origin_wins.status(), StatusCode::FORBIDDEN);

        // 4. 配对后，无 Origin 的 MV3 GET /bridge/config 凭有效令牌可正常同步且零明文 Key
        let pair_json: BridgePairResponse = client
            .post(format!("{base}/bridge/pair"))
            .header(BRIDGE_EXTENSION_ORIGIN_HEADER, ext_origin)
            .json(&json!({
                "pairNonce": nonce,
                "extensionId": "limiejcfmgclkkpbmgekadachdolpode",
                "browserName": "Google Chrome"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(pair_json.ok);

        let mv3_cfg = client
            .get(format!("{base}/bridge/config"))
            .header("Sec-Fetch-Site", "none")
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(mv3_cfg.status(), StatusCode::OK);
        let cfg_text = mv3_cfg.text().await.unwrap();
        assert!(!cfg_text.contains("apiKey"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn m11_connection_state_five_modes_and_solve_mode_bumps_config_version() {
        let (port, db, _bank_svc, bridge_svc, tmp) = spawn_test_bridge().await;
        let client = build_http_client();
        let base = format!("http://127.0.0.1:{port}");
        let ext_origin = "chrome-extension://m11statemachinetestid";

        // 1. 初始从未配对 -> unpaired
        bridge_svc.set_running_state(true, None);
        let s0 = bridge_svc.status_snapshot(&db);
        assert_eq!(s0.connection_state, "unpaired");

        // 2. 配对但不连 SSE（模拟 Chrome MV3 休眠待机）-> standby
        let nonce = bridge_svc.active_pair_nonce();
        let pair_json: BridgePairResponse = client
            .post(format!("{base}/bridge/pair"))
            .header("Origin", ext_origin)
            .json(&json!({
                "pairNonce": nonce,
                "extensionId": "m11statemachinetestid",
                "browserName": "Google Chrome"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let s_standby = bridge_svc.status_snapshot(&db);
        assert_eq!(s_standby.connection_state, "standby");
        assert!(s_standby.last_seen_at.is_some());

        // 3. 建立 SSE -> online
        let sse_resp = client
            .get(format!("{base}/bridge/events"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
        let s_online = bridge_svc.status_snapshot(&db);
        assert_eq!(s_online.connection_state, "online");
        assert_eq!(s_online.online_count, 1);

        // 4. BUG-021 修复校验：set_solve_mode 与 set_sync_mode 必须递增 config_version
        let v_before = s_online.config_version;
        let s_after_mode = bridge_svc.set_solve_mode(&db, "bank_only", None).unwrap();
        assert!(s_after_mode.config_version > v_before);
        assert_eq!(s_after_mode.solve_mode, "bank_only");

        let v_mid = s_after_mode.config_version;
        let s_after_sync = bridge_svc.set_sync_mode(&db, "desktop_proxy", None).unwrap();
        assert!(s_after_sync.config_version > v_mid);

        // 5. POST /bridge/solve-mode：扩展回推模式同步桌面并递增版本；普通网页 Origin 必须 403
        let bad_mode = client
            .post(format!("{base}/bridge/solve-mode"))
            .header("Origin", "https://evil.example.com")
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({ "solveMode": "model_only" }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_mode.status(), StatusCode::FORBIDDEN);

        // 非法枚举值必须返回 400 且不得写入 SQLite 或递增 config_version
        let v_before_invalid = bridge_svc.status_snapshot(&db).config_version;
        let invalid_enum = client
            .post(format!("{base}/bridge/solve-mode"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({ "solveMode": "hack_unknown_mode" }))
            .send()
            .await
            .unwrap();
        assert_eq!(invalid_enum.status(), StatusCode::BAD_REQUEST);
        assert_eq!(bridge_svc.get_solve_mode(), "bank_only");
        assert_eq!(bridge_svc.status_snapshot(&db).config_version, v_before_invalid);

        let v_before_push = bridge_svc.status_snapshot(&db).config_version;
        let ok_mode: Value = client
            .post(format!("{base}/bridge/solve-mode"))
            .header("Origin", ext_origin)
            .header(BRIDGE_TOKEN_HEADER, &pair_json.bridge_token)
            .json(&json!({ "solveMode": "model_only" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ok_mode["ok"], true);
        assert_eq!(ok_mode["solveMode"], "model_only");
        assert!(ok_mode["configVersion"].as_i64().unwrap() > v_before_push);
        assert_eq!(bridge_svc.get_solve_mode(), "model_only");

        // 6. 吊销全部客户端 -> revoked
        drop(sse_resp);
        let cid = bridge_svc.list_active_clients(&db)[0].id.clone();
        let s_revoked = bridge_svc.revoke_client(&db, &cid, None).unwrap();
        assert_eq!(s_revoked.connection_state, "revoked");
        assert!(s_revoked.has_revoked_clients);

        // 7. 端口冲突 -> port_conflict
        bridge_svc.set_running_state(false, Some("端口 18766 已被占用".into()));
        let s_conflict = bridge_svc.status_snapshot(&db);
        assert_eq!(s_conflict.connection_state, "port_conflict");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
