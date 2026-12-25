use crate::receiver::{
    encode_pairing_fragment, IncomingAnswerPayload, ReceiverService, ReceiverStreamSignal,
    RECEIVER_TOKEN_HEADER,
};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, options, post};
use axum::{Json, Router};
use serde::Deserialize;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::sync::watch;
use tokio_stream::wrappers::ReceiverStream;

#[derive(Clone)]
struct ReceiverHttpState {
    service: Arc<ReceiverService>,
    app: Option<AppHandle>,
    port: u16,
    web_dir_override: Option<PathBuf>,
    apk_path_override: Option<PathBuf>,
}

const APP_ASSETS: &[(&str, &str)] = &[
    ("/app.js", "application/javascript; charset=utf-8"),
    ("/app.css", "text/css; charset=utf-8"),
    ("/app.webmanifest", "application/manifest+json; charset=utf-8"),
    ("/sw.js", "application/javascript; charset=utf-8"),
    ("/icon-192.png", "image/png"),
    ("/icon-512.png", "image/png"),
];

pub fn resolve_android_web_dir(app: Option<&AppHandle>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(a) = app {
        if let Ok(res_dir) = a.path().resource_dir() {
            candidates.push(res_dir.join("resources").join("android-web"));
            candidates.push(res_dir.join("android-web"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources").join("android-web"));
    candidates.push(
        manifest_dir
            .join("..")
            .join("..")
            .join("android")
            .join("web"),
    );

    candidates
        .into_iter()
        .find(|dir| dir.join("index.html").is_file())
}

pub fn resolve_android_apk_path(app: Option<&AppHandle>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(a) = app {
        if let Ok(res_dir) = a.path().resource_dir() {
            candidates.push(res_dir.join("resources").join("android").join("lucid-receiver.apk"));
            candidates.push(res_dir.join("android").join("lucid-receiver.apk"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(
        manifest_dir
            .join("resources")
            .join("android")
            .join("lucid-receiver.apk"),
    );

    if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
        return Some(found);
    }

    // 开发模式回退：扫描仓库 releases/ 下最新的 .apk 文件
    let releases_dir = manifest_dir.join("..").join("..").join("..").join("releases");
    if let Ok(rd) = std::fs::read_dir(&releases_dir) {
        let mut apks: Vec<(std::time::SystemTime, PathBuf)> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.eq_ignore_ascii_case("apk"))
                        .unwrap_or(false)
            })
            .map(|p| {
                let mtime = p
                    .metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                (mtime, p)
            })
            .collect();
        apks.sort_by_key(|a| std::cmp::Reverse(a.0));
        if let Some((_, latest)) = apks.into_iter().next() {
            return Some(latest);
        }
    }

    None
}

fn common_headers(resp: &mut Response) {
    let headers = resp.headers_mut();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, no-transform"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("X-Token, Content-Type"),
    );
}

fn json_response(status: StatusCode, body: serde_json::Value) -> Response {
    let mut resp = (status, Json(body)).into_response();
    common_headers(&mut resp);
    resp
}

fn extract_reader_id(addr: Option<SocketAddr>, headers: &HeaderMap) -> String {
    let peer = addr
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    if peer == "127.0.0.1" && headers.contains_key("cf-ray") {
        if let Some(cf_ip) = headers
            .get("cf-connecting-ip")
            .and_then(|v| v.to_str().ok())
        {
            if cf_ip.parse::<std::net::IpAddr>().is_ok() {
                return cf_ip.to_string();
            }
        }
    }
    peer
}

fn is_allowed_extension_origin(origin: &str) -> bool {
    let prefixes = [
        "chrome-extension://",
        "edge-extension://",
        "extension://",
        "moz-extension://",
        "safari-web-extension://",
    ];
    let Some(rest) = prefixes.iter().find_map(|p| origin.strip_prefix(p)) else {
        return false;
    };
    !rest.is_empty()
        && !rest.contains('/')
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// 严格校验本机写入权限（仅允许回环地址 + 拒绝代理头 + Host 白名单 + 可选扩展 Origin），公网隧道严格只读。
fn is_local_writer(addr: Option<SocketAddr>, headers: &HeaderMap, port: u16) -> bool {
    let is_loopback = addr.map(|a| a.ip().is_loopback()).unwrap_or(false);
    if !is_loopback {
        return false;
    }
    const PROXY_HEADERS: &[&str] = &[
        "forwarded",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        "cf-connecting-ip",
        "cf-ray",
    ];
    if PROXY_HEADERS.iter().any(|h| headers.contains_key(*h)) {
        return false;
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed_hosts = [
        format!("127.0.0.1:{port}"),
        format!("localhost:{port}"),
        format!("[::1]:{port}"),
    ];
    if !allowed_hosts.iter().any(|h| h == &host) {
        return false;
    }
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        return is_allowed_extension_origin(origin);
    }
    true
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StateQuery {
    token: Option<String>,
    receiver_id: Option<String>,
    since: Option<u64>,
    wait: Option<u64>,
}

#[derive(Debug, Default, Deserialize)]
struct TokenQuery {
    token: Option<String>,
}

fn extract_token<'a>(headers: &'a HeaderMap, query_token: Option<&'a str>) -> &'a str {
    headers
        .get(RECEIVER_TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty())
        .or(query_token)
        .unwrap_or("")
}

async fn handle_options(headers: HeaderMap) -> Response {
    let mut resp = StatusCode::NO_CONTENT.into_response();
    common_headers(&mut resp);
    if headers
        .get("access-control-request-private-network")
        .and_then(|v| v.to_str().ok())
        == Some("true")
    {
        resp.headers_mut().insert(
            "access-control-allow-private-network",
            HeaderValue::from_static("true"),
        );
    }
    resp
}

async fn handle_get_state(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<StateQuery>,
) -> Response {
    let reader = extract_reader_id(Some(addr), &headers);
    let token = extract_token(&headers, q.token.as_deref());
    if !st.service.accepts_token(&reader, token) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "口令无效或尝试次数过多" }),
        );
    }
    st.service.touch_poll_client(&reader, st.app.as_ref());

    let mut since = None;
    let mut wait = 0u64;
    if q.receiver_id.as_deref() == Some(st.service.instance_id().as_str()) {
        since = q.since;
        wait = q.wait.unwrap_or(0).min(15);
    }

    if let Some(cursor) = since {
        if st.service.current_seq() == cursor && wait > 0 {
            let mut rx = st.service.subscribe_stream();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
            loop {
                if st.service.current_seq() != cursor {
                    break;
                }
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if remaining.is_zero() {
                    let mut resp = StatusCode::NO_CONTENT.into_response();
                    common_headers(&mut resp);
                    return resp;
                }
                match tokio::time::timeout(remaining, rx.recv()).await {
                    Ok(Ok(ReceiverStreamSignal::Update(_))) => break,
                    Ok(Ok(ReceiverStreamSignal::Meta(_))) => continue,
                    Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => break,
                    Ok(Err(_)) | Err(_) => {
                        let mut resp = StatusCode::NO_CONTENT.into_response();
                        common_headers(&mut resp);
                        return resp;
                    }
                }
            }
        }
    }

    let snap = st.service.state_snapshot(since);
    json_response(StatusCode::OK, serde_json::to_value(snap).unwrap_or_default())
}

async fn handle_get_meta(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    let reader = extract_reader_id(Some(addr), &headers);
    let token = extract_token(&headers, q.token.as_deref());
    if !st.service.accepts_token(&reader, token) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "口令无效或尝试次数过多" }),
        );
    }
    st.service.touch_poll_client(&reader, st.app.as_ref());
    let meta = st.service.meta_snapshot();
    json_response(StatusCode::OK, serde_json::to_value(meta).unwrap_or_default())
}

struct SseClientGuard {
    service: Arc<ReceiverService>,
    app: Option<AppHandle>,
    conn_id: u64,
}

impl Drop for SseClientGuard {
    fn drop(&mut self) {
        self.service
            .unregister_sse_client(self.conn_id, self.app.as_ref());
    }
}

async fn handle_get_stream(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    let reader = extract_reader_id(Some(addr), &headers);
    let token = extract_token(&headers, q.token.as_deref());
    if !st.service.accepts_token(&reader, token) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "口令无效或尝试次数过多" }),
        );
    }

    let (conn_id, mut shutdown_rx) = st.service.register_sse_client(st.app.as_ref());
    let mut broadcast_rx = st.service.subscribe_stream();
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, Infallible>>(32);

    let service = st.service.clone();
    let app = st.app.clone();

    tokio::spawn(async move {
        let _guard = SseClientGuard {
            service: service.clone(),
            app,
            conn_id,
        };

        // 首帧发送完整 state 与 meta，与既有 v2.5 APK 完全对齐
        let init_snap = service.state_snapshot(None);
        let mut last_seq = init_snap.latest.seq;
        let init_meta = service.meta_snapshot();

        let state_evt = Event::default()
            .id(last_seq.to_string())
            .event("state")
            .data(serde_json::to_string(&init_snap).unwrap_or_default());
        if tx.send(Ok(state_evt)).await.is_err() {
            return;
        }
        let meta_evt = Event::default()
            .id(last_seq.to_string())
            .event("meta")
            .data(serde_json::to_string(&init_meta).unwrap_or_default());
        if tx.send(Ok(meta_evt)).await.is_err() {
            return;
        }

        let mut heartbeat = tokio::time::interval(Duration::from_secs(12));
        heartbeat.tick().await;

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = heartbeat.tick() => {
                    let hb = Event::default()
                        .id(last_seq.to_string())
                        .event("heartbeat")
                        .data("{}");
                    if tx.send(Ok(hb)).await.is_err() {
                        break;
                    }
                }
                recv = broadcast_rx.recv() => {
                    match recv {
                        Ok(ReceiverStreamSignal::Update(entry)) => {
                            last_seq = entry.seq;
                            let evt = Event::default()
                                .id(last_seq.to_string())
                                .event("update")
                                .data(serde_json::to_string(entry.as_ref()).unwrap_or_default());
                            if tx.send(Ok(evt)).await.is_err() {
                                break;
                            }
                        }
                        Ok(ReceiverStreamSignal::Meta(_)) => {
                            let meta = service.meta_snapshot();
                            let evt = Event::default()
                                .id(last_seq.to_string())
                                .event("meta")
                                .data(serde_json::to_string(&meta).unwrap_or_default());
                            if tx.send(Ok(evt)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            let snap = service.state_snapshot(None);
                            last_seq = snap.latest.seq;
                            let evt = Event::default()
                                .id(last_seq.to_string())
                                .event("state")
                                .data(serde_json::to_string(&snap).unwrap_or_default());
                            if tx.send(Ok(evt)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        }
    });

    let stream = ReceiverStream::new(rx);
    let mut resp = Sse::new(stream).into_response();
    common_headers(&mut resp);
    resp.headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    resp
}

async fn handle_api_history_clear(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    let reader = extract_reader_id(Some(addr), &headers);
    let token = extract_token(&headers, q.token.as_deref());
    if !st.service.accepts_token(&reader, token) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "口令无效或尝试次数过多" }),
        );
    }
    let (seq, cleared) = st.service.clear_history();
    json_response(
        StatusCode::OK,
        serde_json::json!({ "ok": true, "seq": seq, "cleared": cleared }),
    )
}

async fn handle_download_apk(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    let reader = extract_reader_id(Some(addr), &headers);
    let token = extract_token(&headers, q.token.as_deref());
    if !st.service.accepts_token(&reader, token) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "口令无效或尝试次数过多" }),
        );
    }

    let apk_path = st
        .apk_path_override
        .clone()
        .or_else(|| resolve_android_apk_path(st.app.as_ref()));
    let Some(path) = apk_path else {
        return json_response(
            StatusCode::NOT_FOUND,
            serde_json::json!({ "error": "桌面端尚未内置 Android APK 安装包" }),
        );
    };

    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mut resp = Response::new(axum::body::Body::from(bytes));
            *resp.status_mut() = StatusCode::OK;
            common_headers(&mut resp);
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/vnd.android.package-archive"),
            );
            resp.headers_mut().insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"lucid-android.apk\""),
            );
            resp
        }
        Err(e) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            serde_json::json!({ "error": format!("读取 Android APK 失败: {e}") }),
        ),
    }
}

async fn serve_static_mobile_asset(
    st: &ReceiverHttpState,
    addr: SocketAddr,
    headers: &HeaderMap,
    q: &TokenQuery,
    req_path: &str,
) -> Response {
    let reader = extract_reader_id(Some(addr), headers);
    let token = extract_token(headers, q.token.as_deref());
    if !st.service.accepts_token(&reader, token) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "口令无效或尝试次数过多" }),
        );
    }
    st.service.touch_poll_client(&reader, st.app.as_ref());

    let web_dir = st
        .web_dir_override
        .clone()
        .or_else(|| resolve_android_web_dir(st.app.as_ref()));
    let Some(dir) = web_dir else {
        return json_response(
            StatusCode::NOT_FOUND,
            serde_json::json!({ "error": "移动端静态资源未就绪，请先执行 pnpm sync:assets" }),
        );
    };

    let cur_token = st.service.current_token();
    let encoded_token: String =
        url::form_urlencoded::byte_serialize(cur_token.as_bytes()).collect();
    let auth_query = format!("?token={encoded_token}");

    if req_path == "/" || req_path == "/index.html" {
        let index_path = dir.join("index.html");
        match tokio::fs::read_to_string(&index_path).await {
            Ok(mut html) => {
                for (asset, _) in APP_ASSETS {
                    html = html.replace(&format!("\".{asset}\""), &format!("\".{asset}{auth_query}\""));
                }
                let mut resp = (StatusCode::OK, html).into_response();
                common_headers(&mut resp);
                resp.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("text/html; charset=utf-8"),
                );
                resp
            }
            Err(_) => json_response(
                StatusCode::NOT_FOUND,
                serde_json::json!({ "error": "未找到 index.html" }),
            ),
        }
    } else if let Some((_, content_type)) = APP_ASSETS.iter().find(|(p, _)| *p == req_path) {
        let file_path = dir.join(req_path.trim_start_matches('/'));
        match tokio::fs::read(&file_path).await {
            Ok(mut bytes) => {
                if req_path == "/app.webmanifest" {
                    if let Ok(mut manifest) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                        let lan_url = st.service.lan_url();
                        let public_url = st.service.public_url();
                        let frag = encode_pairing_fragment(&lan_url, &public_url, &cur_token);
                        let start_url = if !lan_url.is_empty() || !public_url.is_empty() {
                            format!("/{auth_query}#pair={frag}")
                        } else {
                            format!("/{auth_query}")
                        };
                        manifest["start_url"] = serde_json::Value::String(start_url);
                        if let Some(icons) = manifest.get_mut("icons").and_then(|v| v.as_array_mut())
                        {
                            for icon in icons {
                                if let Some(src) = icon.get("src").and_then(|v| v.as_str()) {
                                    icon["src"] =
                                        serde_json::Value::String(format!("{src}{auth_query}"));
                                }
                            }
                        }
                        if let Ok(rebuilt) = serde_json::to_vec(&manifest) {
                            bytes = rebuilt;
                        }
                    }
                }
                let mut resp = Response::new(axum::body::Body::from(bytes));
                *resp.status_mut() = StatusCode::OK;
                common_headers(&mut resp);
                if let Ok(hv) = HeaderValue::from_str(content_type) {
                    resp.headers_mut().insert(header::CONTENT_TYPE, hv);
                }
                resp
            }
            Err(_) => json_response(
                StatusCode::NOT_FOUND,
                serde_json::json!({ "error": "资源不存在" }),
            ),
        }
    } else {
        json_response(
            StatusCode::NOT_FOUND,
            serde_json::json!({ "error": "未找到此地址" }),
        )
    }
}

async fn handle_index(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    serve_static_mobile_asset(&st, addr, &headers, &q, "/").await
}

async fn handle_asset(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    uri: axum::http::Uri,
) -> Response {
    serve_static_mobile_asset(&st, addr, &headers, &q, uri.path()).await
}

async fn handle_favicon() -> Response {
    let mut resp = StatusCode::NO_CONTENT.into_response();
    common_headers(&mut resp);
    resp
}

async fn handle_local_answer(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<IncomingAnswerPayload>,
) -> Response {
    if !is_local_writer(Some(addr), &headers, st.port) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "只接受本机扩展或桌面端推送" }),
        );
    }
    if let Some(status) = payload.status.as_deref() {
        if !matches!(status, "idle" | "loading" | "done" | "error" | "ping") {
            return json_response(
                StatusCode::BAD_REQUEST,
                serde_json::json!({ "error": "推送状态无效" }),
            );
        }
    }
    let (seq, accepted) = st.service.publish_answer(payload);
    json_response(
        StatusCode::OK,
        serde_json::json!({
            "ok": true,
            "seq": seq,
            "accepted": accepted
        }),
    )
}

async fn handle_local_status(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<serde_json::Value>,
) -> Response {
    if !is_local_writer(Some(addr), &headers, st.port) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "只接受本机扩展状态同步" }),
        );
    }
    let meta_seq = st.service.update_extension_status(&payload);
    json_response(
        StatusCode::OK,
        serde_json::json!({ "ok": true, "metaSeq": meta_seq }),
    )
}

async fn handle_local_clear_history(
    State(st): State<ReceiverHttpState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !is_local_writer(Some(addr), &headers, st.port) {
        return json_response(
            StatusCode::FORBIDDEN,
            serde_json::json!({ "error": "只接受本机清空历史指令" }),
        );
    }
    let (seq, cleared) = st.service.clear_history();
    json_response(
        StatusCode::OK,
        serde_json::json!({ "ok": true, "seq": seq, "cleared": cleared }),
    )
}

fn build_router(state: ReceiverHttpState) -> Router {
    Router::new()
        .route("/", get(handle_index))
        .route("/index.html", get(handle_index))
        .route("/favicon.ico", get(handle_favicon))
        .route("/app.js", get(handle_asset))
        .route("/app.css", get(handle_asset))
        .route("/app.webmanifest", get(handle_asset))
        .route("/sw.js", get(handle_asset))
        .route("/icon-192.png", get(handle_asset))
        .route("/icon-512.png", get(handle_asset))
        .route("/api/state", get(handle_get_state).options(handle_options))
        .route("/latest", get(handle_get_state).options(handle_options))
        .route("/api/meta", get(handle_get_meta).options(handle_options))
        .route("/api/stream", get(handle_get_stream).options(handle_options))
        .route(
            "/api/history/clear",
            post(handle_api_history_clear).options(handle_options),
        )
        .route("/download/android.apk", get(handle_download_apk))
        .route("/answer", post(handle_local_answer))
        .route("/status", post(handle_local_status))
        .route("/clear-history", post(handle_local_clear_history))
        .route("/api/{*rest}", options(handle_options))
        .with_state(state)
}

/// 在 Tauri 进程内原生拉起 0.0.0.0:<port> 接收服务（零终端、零黑框、零 Python）。
pub async fn start_receiver_server(app: &AppHandle) -> Result<(), String> {
    let service = app.state::<Arc<ReceiverService>>().inner().clone();
    service.stop_server_and_wait().await;
    let generation = service.next_server_generation();
    let port = service.port();

    let bind_addr = format!("0.0.0.0:{port}");
    let listener = match tokio::net::TcpListener::bind(&bind_addr).await {
        Ok(l) => l,
        Err(e) => {
            let msg = if e.kind() == std::io::ErrorKind::AddrInUse {
                format!(
                    "端口 {port} 已被占用（可能仍有旧版终端接收端或其他进程在运行），请先关闭占用程序或更换备用端口后重试。"
                )
            } else {
                format!("启动 {bind_addr} 手机接收服务失败: {e}")
            };
            if service.set_running_if_generation(generation, false, Some(msg.clone())) {
                service.emit_pairing_updated(app);
            }
            return Err(msg);
        }
    };

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let (done_tx, done_rx) = watch::channel(false);
    service.register_server_handles(shutdown_tx, done_rx);
    service.set_running(true, None);
    service.emit_pairing_updated(app);

    let http_state = ReceiverHttpState {
        service: service.clone(),
        app: Some(app.clone()),
        port,
        web_dir_override: None,
        apk_path_override: None,
    };
    let router = build_router(http_state);
    let app_clone = app.clone();

    tauri::async_runtime::spawn(async move {
        let serve_res = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.changed().await;
        })
        .await;

        let _ = done_tx.send(true);
        let err_msg = serve_res.err().map(|e| format!("18765 接收服务异常退出: {e}"));
        if service.set_running_if_generation(generation, false, err_msg) {
            service.emit_pairing_updated(&app_clone);
        }
    });

    Ok(())
}

/// 测试辅助：将路由器绑定到随机本机端口，方便完整验证真实 TCP + SSE + 鉴权。
#[cfg(test)]
async fn spawn_test_receiver(
    service: Arc<ReceiverService>,
    web_dir: Option<PathBuf>,
    apk_path: Option<PathBuf>,
) -> (u16, watch::Sender<bool>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let state = ReceiverHttpState {
        service,
        app: None,
        port,
        web_dir_override: web_dir,
        apk_path_override: apk_path,
    };
    let router = build_router(state);
    tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.changed().await;
        })
        .await;
    });
    (port, shutdown_tx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::receiver::{build_pairing_qr_link, encode_pairing_fragment};
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    fn temp_db() -> (Database, PathBuf) {
        let dir = std::env::temp_dir().join(format!("lucid_m6b_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("lucid.db")).unwrap();
        (db, dir)
    }

    #[test]
    fn pairing_qr_format_matches_protocol_single_source_of_truth() {
        let lan = "http://192.168.1.20:18765";
        let pub_url = "https://lucid-demo.trycloudflare.com";
        let tok = "AbCdEf1234567890";

        let frag = encode_pairing_fragment(lan, pub_url, tok);
        assert!(!frag.contains('='));
        assert!(!frag.contains('+'));
        assert!(!frag.contains('/'));

        let decoded_bytes = URL_SAFE_NO_PAD.decode(&frag).unwrap();
        let decoded: serde_json::Value = serde_json::from_slice(&decoded_bytes).unwrap();
        assert_eq!(decoded["lanUrl"], lan);
        assert_eq!(decoded["publicUrl"], pub_url);
        assert_eq!(decoded["token"], tok);

        // 优先公网地址
        let qr_pub = build_pairing_qr_link(lan, pub_url, tok);
        assert_eq!(qr_pub, format!("{pub_url}/?token={tok}#pair={frag}"));

        // 无公网地址时回退局域网
        let frag_lan = encode_pairing_fragment(lan, "", tok);
        let qr_lan = build_pairing_qr_link(lan, "", tok);
        assert_eq!(qr_lan, format!("{lan}/?token={tok}#pair={frag_lan}"));
    }

    #[test]
    fn token_persists_across_restarts_until_explicit_rotation() {
        let (db, dir) = temp_db();
        let svc1 = ReceiverService::new(&db, dir.clone());
        let first_token = svc1.current_token();
        assert!(first_token.len() >= 16);
        assert!(svc1.auto_start_enabled());

        // 模拟桌面端重启：重新构造 ReceiverService 必须沿用同一口令
        let svc2 = ReceiverService::new(&db, dir.clone());
        assert_eq!(svc2.current_token(), first_token);

        // 主动重置口令后落库新口令
        let rotated = svc2.rotate_token(&db, None).unwrap();
        assert_ne!(rotated, first_token);
        let svc3 = ReceiverService::new(&db, dir.clone());
        assert_eq!(svc3.current_token(), rotated);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn receiver_auth_sse_rotation_kick_and_apk_download_work() {
        let (db, dir) = temp_db();
        let svc = Arc::new(ReceiverService::new(&db, dir.clone()));
        let token = svc.current_token();

        // 写入模拟静态网页与模拟 APK
        let web_dir = dir.join("web");
        std::fs::create_dir_all(&web_dir).unwrap();
        std::fs::write(
            web_dir.join("index.html"),
            r#"<!doctype html><link rel="stylesheet" href="./app.css"><script src="./app.js"></script>"#,
        )
        .unwrap();
        let fake_apk = dir.join("test.apk");
        std::fs::write(&fake_apk, b"PK\x03\x04FAKE_APK_PAYLOAD").unwrap();

        let (port, shutdown) =
            spawn_test_receiver(svc.clone(), Some(web_dir), Some(fake_apk)).await;
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();

        // 1. 无口令与错口令访问全部 403
        let r_no_tok = client.get(format!("{base}/api/state")).send().await.unwrap();
        assert_eq!(r_no_tok.status(), StatusCode::FORBIDDEN);
        let r_bad_tok = client
            .get(format!("{base}/api/meta"))
            .header(RECEIVER_TOKEN_HEADER, "wrong-token")
            .send()
            .await
            .unwrap();
        assert_eq!(r_bad_tok.status(), StatusCode::FORBIDDEN);

        // 2. 正确口令读取 /api/state 与 /api/meta，且 / 静态资源自动注入 ?token=
        let r_state = client
            .get(format!("{base}/api/state"))
            .header(RECEIVER_TOKEN_HEADER, &token)
            .send()
            .await
            .unwrap();
        assert_eq!(r_state.status(), StatusCode::OK);
        let state_json: serde_json::Value = r_state.json().await.unwrap();
        assert_eq!(state_json["latest"]["status"], "idle");

        let r_html = client
            .get(format!("{base}/?token={token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(r_html.status(), StatusCode::OK);
        let html_text = r_html.text().await.unwrap();
        assert!(html_text.contains(&format!("./app.css?token={token}")));

        // 3. 代理头伪造 POST /answer 必须被拒绝（公网隧道只读）
        let r_proxy_post = client
            .post(format!("{base}/answer"))
            .header("X-Forwarded-For", "1.2.3.4")
            .json(&serde_json::json!({ "status": "done", "answer": "B" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r_proxy_post.status(), StatusCode::FORBIDDEN);

        // 4. 下载 APK 鉴权通过返回安装包字节
        let r_apk = client
            .get(format!("{base}/download/android.apk?token={token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(r_apk.status(), StatusCode::OK);
        assert_eq!(r_apk.bytes().await.unwrap().as_ref(), b"PK\x03\x04FAKE_APK_PAYLOAD");

        // 5. 建立 SSE 流并验证在线计数 = 1；轮换口令瞬间踢出旧 SSE 连接，旧口令立即失效
        let mut sse_resp = client
            .get(format!("{base}/api/stream?token={token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
        let first_chunk = tokio::time::timeout(Duration::from_secs(2), sse_resp.chunk())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let first_text = String::from_utf8_lossy(&first_chunk);
        assert!(first_text.contains("event: state"));
        assert!(svc.online_client_count() >= 1);

        // 轮换口令 -> SSE 必须在 1.5s 内结束，且旧 token 立刻 403
        let new_token = svc.rotate_token(&db, None).unwrap();
        let drained = tokio::time::timeout(Duration::from_secs(2), async {
            while let Ok(Some(_)) = sse_resp.chunk().await {}
        })
        .await;
        assert!(drained.is_ok(), "重置口令后必须立刻切断旧 SSE 连接");

        let r_old_tok = client
            .get(format!("{base}/api/state?token={token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(r_old_tok.status(), StatusCode::FORBIDDEN);

        let r_new_tok = client
            .get(format!("{base}/api/state?token={new_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(r_new_tok.status(), StatusCode::OK);

        let _ = shutdown.send(true);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
