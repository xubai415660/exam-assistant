use crate::banks::BankService;
use crate::bridge::{
    BridgeConfigSnapshot, BridgeHandshakeEvent, BridgeHealthResponse, BridgePairRequest,
    BridgePairResponse, BridgeReportRequest, BridgeService, BridgeSolveRequest,
    BRIDGE_TOKEN_HEADER,
};
use crate::capture::preprocess_and_save_capture;
use crate::commands::HudDisplayPayload;
use crate::db::Database;
use crate::matcher::{MatchOptions, PageOption, PageQuestion};
#[cfg(test)]
use crate::models::router::FailoverPolicy;
#[cfg(test)]
use crate::models::store::SecretStore;
use crate::models::store::{get_active_route, get_config_version, KeyringSecretStore};
use crate::models::ModelService;
use crate::solve::history::{
    finalize_solve_record, insert_pending_solve_record, FinalizeSolveUpdate, PendingSolveInsert,
};
use crate::solve::layout::BankHitRecord;
use crate::solve::pipeline::{execute_pipeline_core, SolveRunOptions};
use crate::window::{hide_hud, show_hud, WindowController};
use axum::extract::State;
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
                bridge.build_config_snapshot(&db, &KeyringSecretStore)
            }
            #[cfg(test)]
            BridgeRuntime::Test(t) => t.bridge_svc.build_config_snapshot(&t.db, t.secrets.as_ref()),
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

    // 校验 Origin 白名单（严防普通网页跨站访问）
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
            if require_extension_origin {
                return Err((
                    StatusCode::FORBIDDEN,
                    Json(json!({ "ok": false, "error": "缺少浏览器扩展 Origin 请求头" })),
                ));
            }
            Ok(None)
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
                HeaderValue::from_static("Content-Type, X-Lucid-Bridge-Token"),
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
        Ok(origin) => with_cors(StatusCode::NO_CONTENT.into_response(), origin),
        Err(err) => err.into_response(),
    }
}

async fn handle_bridge_health(State(state): State<BridgeAppState>, headers: HeaderMap) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };

    let token = extract_bridge_token(&headers);
    let (app_version, config_version, paired) = state.with_db(|db| {
        state.with_bridge(|b| {
            let ver = get_config_version(db);
            let is_paired = !token.is_empty()
                && b.authenticate_token(db, &token)
                    .ok()
                    .flatten()
                    .is_some();
            (b.app_version.clone(), ver, is_paired)
        })
    });

    let body = BridgeHealthResponse {
        ok: true,
        app_version,
        config_version,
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

async fn handle_bridge_solve(
    State(state): State<BridgeAppState>,
    headers: HeaderMap,
    Json(req): Json<BridgeSolveRequest>,
) -> Response {
    let origin = match verify_security(&headers, state.bound_port, true) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    if let Err(e) = require_valid_token(&state, &headers) {
        return with_cors(e.into_response(), origin);
    }

    let start = Instant::now();
    let force_model = req.force_model.unwrap_or(false);
    let forward_hud = state.with_bridge(|b| b.get_forward_hud());

    // 路径 A：若提供了结构化题干/选项且未强制走模型，先走桌面 SQLite 高速题库匹配（0 Token 秒出）
    if !force_model {
        if let Some(ref q_text) = req.question_text {
            let trimmed_q = q_text.trim();
            if !trimmed_q.is_empty() {
                let page_opts: Vec<PageOption> = req
                    .options
                    .clone()
                    .unwrap_or_default()
                    .into_iter()
                    .enumerate()
                    .map(|(i, text)| PageOption {
                        letter: char::from(b'A' + (i as u8).min(25)).to_string(),
                        text,
                    })
                    .collect();
                let pq = PageQuestion {
                    page_number: Some(1),
                    qtype: None,
                    stem: trimmed_q.to_string(),
                    options: page_opts,
                    complete: Some(true),
                };
                let matched = match &*state.runtime {
                    BridgeRuntime::Tauri(app) => {
                        let db = app.state::<Database>();
                        let bank_svc = app.state::<BankService>();
                        bank_svc.match_live(
                            &db,
                            &pq,
                            &MatchOptions {
                                ocr_tolerance: true,
                                resolve_conflict_by_priority: false,
                            },
                        )
                    }
                    #[cfg(test)]
                    BridgeRuntime::Test(t) => t.bank_svc.match_live(
                        &t.db,
                        &pq,
                        &MatchOptions {
                            ocr_tolerance: true,
                            resolve_conflict_by_priority: false,
                        },
                    ),
                };

                if let Ok(res) = matched {
                    if res.status == "hit" {
                        if let Some(mapped) = res.mapped {
                            let record_id = uuid::Uuid::new_v4().to_string();
                            let bq = res.bank_question;
                            let bank_name =
                                res.bank_name.unwrap_or_else(|| "本地题库".to_string());
                            let qtype = res.qtype.unwrap_or_else(|| "单选题".to_string());
                            let explanation =
                                bq.as_ref().map(|x| x.explanation.clone()).unwrap_or_default();
                            let reason = if explanation.is_empty() {
                                format!("命中桌面本地题库「{bank_name}」")
                            } else {
                                format!("命中桌面本地题库「{bank_name}」\n{explanation}")
                            };
                            let total_ms = start.elapsed().as_millis() as i64;
                            let opts_vec = req.options.clone().unwrap_or_default();

                            let hit_rec = BankHitRecord {
                                page_number: 1,
                                bank_id: res.bank_id.unwrap_or_default(),
                                bank_name: bank_name.clone(),
                                question_id: bq.as_ref().and_then(|x| x.id),
                                reordered: mapped.reordered,
                                qtype: qtype.clone(),
                                answer_display: mapped.answer_display.clone(),
                                multi_token: mapped.multi_token.clone(),
                                single_answer_only: mapped.single_answer_only.clone(),
                                qa_answer: mapped.qa_answer.clone(),
                                explanation,
                                prompt: trimmed_q.to_string(),
                                options: opts_vec.clone(),
                            };

                            let _ = state.with_db(|db| {
                                insert_pending_solve_record(
                                    db,
                                    &PendingSolveInsert {
                                        id: record_id.clone(),
                                        trigger_source: "bridge".to_string(),
                                        layout: "single".to_string(),
                                        screenshot_path: None,
                                        thumb_path: None,
                                        image_dhash: None,
                                        ocr_text: trimmed_q.to_string(),
                                    },
                                )?;
                                finalize_solve_record(
                                    db,
                                    &FinalizeSolveUpdate {
                                        id: record_id.clone(),
                                        layout: "single".to_string(),
                                        result_source: "bank".to_string(),
                                        status: "done".to_string(),
                                        ocr_text: trimmed_q.to_string(),
                                        qtype: qtype.clone(),
                                        question_text: trimmed_q.to_string(),
                                        options: opts_vec,
                                        answer: mapped.single_answer_only.clone(),
                                        reason: reason.clone(),
                                        raw_output: String::new(),
                                        bank_hits: vec![hit_rec],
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
                                        answer: mapped.single_answer_only.clone(),
                                        qtype: qtype.clone(),
                                        source_label: "插件代理 · 本地题库".to_string(),
                                        model: "本地题库".to_string(),
                                        reason: reason.clone(),
                                        question: trimmed_q.to_string(),
                                        latency_ms: total_ms.max(0) as u64,
                                        timestamp: Utc::now().timestamp_millis(),
                                        used_backup: Some(false),
                                    },
                                    true,
                                    Some(&req.request_id),
                                );
                            }

                            return with_cors(
                                Json(json!({
                                    "ok": true,
                                    "requestId": req.request_id,
                                    "recordId": record_id,
                                    "source": "bank",
                                    "answer": mapped.single_answer_only,
                                    "qtype": qtype,
                                    "reason": reason,
                                    "question": trimmed_q,
                                    "displayModel": "本地题库",
                                    "usedBackup": false,
                                    "latencyMs": total_ms
                                }))
                                .into_response(),
                                origin,
                            );
                        }
                    }
                }
            }
        }
    }

    // 路径 B：基于插件传来的题目截图，直接复用 M4 三级混合识题流水线（本地题库 + M3 VLM 流式容灾 + 自动落库与遥测）
    let Some(img_data_url) = req.image_data_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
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
        force_model,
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
        Ok(done) => {
            if forward_hud {
                state.push_hud(&done.hud_payload, true, Some(&req.request_id));
            }
            with_cors(
                Json(json!({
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
                    "latencyMs": done.record.total_duration_ms
                }))
                .into_response(),
                origin,
            )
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
    if let Err(e) = require_valid_token(&state, &headers) {
        return with_cors(e.into_response(), origin);
    }

    let forward_hud = state.with_bridge(|b| b.get_forward_hud());
    let answer = req.answer.unwrap_or_default();
    let reason = req.reason.unwrap_or_default();
    let question = req.question_text.unwrap_or_default();
    let model = req.display_model.unwrap_or_else(|| "浏览器扩展".to_string());
    let duration_ms = req.duration_ms.unwrap_or(0);
    let ts = req.timestamp.unwrap_or_else(|| Utc::now().timestamp_millis());

    let mut saved_record_id = None;
    if req.status == "done" && !answer.trim().is_empty() {
        let rid = uuid::Uuid::new_v4().to_string();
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
                    result_source: if model.contains("题库") { "bank" } else { "model" }.to_string(),
                    status: "done".to_string(),
                    ocr_text: String::new(),
                    qtype: "扩展回流".to_string(),
                    question_text: question.clone(),
                    options: Vec::new(),
                    answer: answer.clone(),
                    reason: reason.clone(),
                    raw_output: String::new(),
                    bank_hits: Vec::new(),
                    display_model: model.clone(),
                    used_backup: false,
                    total_duration_ms: duration_ms as i64,
                },
            )
        });
        saved_record_id = Some(rid);
    }

    if forward_hud && (req.status == "done" || req.status == "error") {
        state.push_hud(
            &HudDisplayPayload {
                request_id: None,
                record_id: saved_record_id.clone(),
                status: req.status,
                answer,
                qtype: "插件回流".to_string(),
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
        crate::bridge::browsers::stable_extension_dir(&b.app_data_dir)
            .to_string_lossy()
            .into_owned()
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
    <h1>知微 · Lucid 浏览器插件离线安装（3 步完成）</h1>
    <p class="sub">浏览器安全策略限制外部程序直接打开内部扩展页，请按以下 3 步加载已解压好的插件目录。加载完成后扩展将自动与桌面端完成握手与首次模型同步。</p>
    <div class="step">
      <div class="step-title">第 1 步 · 打开浏览器扩展管理页并开启「开发者模式」</div>
      <div>在当前浏览器新建标签页，地址栏输入 <code>chrome://extensions</code>（Edge 为 <code>edge://extensions</code>），打开右上角 <strong>开发者模式</strong>。</div>
    </div>
    <div class="step">
      <div class="step-title">第 2 步 · 点击「加载已解压的扩展程序」并选择以下目录</div>
      <div>目录路径已自动复制到剪贴板，系统文件管理器也已为你定位：</div>
      <div class="path-box" id="dirPath">{escaped_dir}</div>
      <button type="button" onclick="navigator.clipboard.writeText(document.getElementById('dirPath').textContent).then(()=>this.textContent='已复制路径 ✓')">复制插件目录路径</button>
    </div>
    <div class="step">
      <div class="step-title">第 3 步 · 自动握手与配置同步</div>
      <div>加载完成后无需手动填写 API Key，扩展将自动连接 <code>127.0.0.1</code> 与知微桌面端完成首次配置同步，桌面端引导窗会自动亮起绿色对勾。</div>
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

    if status != "ping" && state.with_bridge(|b| b.get_forward_hud()) {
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
}
