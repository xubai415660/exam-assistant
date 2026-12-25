use crate::db::Database;
use crate::models::catalog::{
    build_auth_headers, chat_url, extract_error_message, is_high_reasoning_effort,
    is_param_reject_error, parse_endpoint, provider_kind, reasoning_for, ProviderKind,
};
use crate::models::store::{
    get_fx_rate, update_model_test_result, ResolvedRouteTarget,
};
use crate::models::telemetry::{
    compute_cost, compute_tokens_per_sec, estimate_usage, normalize_usage, record_api_request_log,
    ApiRequestLogInput, NormalizedUsage, RawUsage,
};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};
use unicode_normalization::UnicodeNormalization;

/// 固定 `OK` 识图测试图片（与浏览器扩展端保持一致，实测验证视觉能力）
pub const TEST_IMAGE_DATA_URL: &str = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAgAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0/wAZeMtR8Oaxomk6ToH9s32ref5cX2xbfb5Sqx5ZSDwSeSOnfNZ//CW/EP8A6Jh/5X7f/Cjxb/yV74df9xP/ANJ1rqPFXiG38KeF9R1y6XfHaRFwmSPMcnCJkA43MVGccZyeKAOX/wCEt+If/RMP/K/b/wCFH/CW/EP/AKJh/wCV+3/wqvY+BfEuv2ceo+K/GGuWGpy5Y2WiXa20FshJKx4CnewycsSewy2Nx0PB2t67b+IdR8IeKriC61O2iF7Z30KBPtlqzldzIo2oythSOM54BxuYAr/8Jb8Q/wDomH/lft/8KP8AhLfiH/0TD/yv2/8AhVf4h+KovCnjvwVdX+pz2WkN9u+2BC5STESBNyJndhmGODjOajstN8R/Ea9k1DXm1LQPDcNxG9hpMZ8i6naJ8iWdgN6AkcICOQpBBUOwBc/4S34h/wDRMP8Ayv2/+FaHg3xlqPiPWNb0nVtA/sa+0nyPMi+2LcbvNVmHKqAOADwT17YrsK8/8Jf8le+Iv/cM/wDSdqADxb/yV74df9xP/wBJ1roPHHhv/hLvBeqaGJPLkuov3TlsASKQ6bjg/LuVc4GcZxzWf4y8G6j4j1jRNW0nX/7GvtJ8/wAuX7Gtxu81VU8MwA4BHIPXtis//hEviH/0U/8A8oFv/jQBXsfi/pOm2cdr43in8P67HlZ7WS1ldJMEjzImVWDRsQcHJ6EZIAY2PB1tqniDxlqPjfVtKn0mNrQaZptncfLMYBIXaSZCPlYtjAyMDPBGGJ/wiXxD/wCin/8AlAt/8aP+ES+If/RT/wDygW/+NAGX8T9Dh8R/EPwBpc91d2qSPfOJ7SQJLGyRxyKVYg4O5RzirkXi3xB4FlW08eR/bdMPmOniOygYoo3AIlxEi/u2OQARkHcoGcMwsf8ACJfEP/op/wD5QLf/ABqOfwX49ureW3uPiVHNBKhSSOTw9bMrqRgggnBBHGKAPQIJ4bq3iuLeWOaCVA8ckbBldSMggjggjnNcH4S/5K98Rf8AuGf+k7Uf8Il8Q/8Aop//AJQLf/GtDwb4N1Hw5rGt6tq2v/2zfat5HmS/Y1t9vlKyjhWIPBA4A6d80Af/2Q==";

#[derive(Debug, Clone)]
pub struct FailoverPolicy {
    pub normal_first_token_timeout: Duration,
    pub high_effort_first_token_timeout: Duration,
    pub normal_total_timeout: Duration,
    pub high_effort_total_timeout: Duration,
}

impl Default for FailoverPolicy {
    fn default() -> Self {
        Self {
            normal_first_token_timeout: Duration::from_secs(12),
            high_effort_first_token_timeout: Duration::from_secs(24),
            normal_total_timeout: Duration::from_secs(28),
            high_effort_total_timeout: Duration::from_secs(45),
        }
    }
}

impl FailoverPolicy {
    pub fn timeouts_for(&self, effort: &str) -> (Duration, Duration) {
        if is_high_reasoning_effort(effort) {
            (
                self.high_effort_first_token_timeout,
                self.high_effort_total_timeout,
            )
        } else {
            (self.normal_first_token_timeout, self.normal_total_timeout)
        }
    }
}

#[derive(Debug, Clone)]
pub struct ModelCallInput {
    pub scenario: String,
    pub solve_record_id: Option<String>,
    pub system_prompt: Option<String>,
    pub user_text: String,
    pub image_data_url: Option<String>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    pub stream: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamDeltaEvent {
    pub phase: String,
    pub delta: String,
    pub is_backup: bool,
    pub provider_name: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCallResult {
    pub content: String,
    pub reasoning: String,
    pub used_backup: bool,
    pub param_fallback: bool,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub used_url: String,
    pub usage: NormalizedUsage,
    pub usage_source: String,
    pub cost_usd: Option<f64>,
    pub cost_cny: Option<f64>,
    pub ttft_ms: Option<i64>,
    pub reasoning_ms: Option<i64>,
    pub total_ms: i64,
    pub tokens_per_sec: Option<f64>,
    pub log_id: String,
    pub primary_failure_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionTestResult {
    pub ok: bool,
    pub target: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub used_url: String,
    pub vision_supported: Option<bool>,
    pub param_fallback: bool,
    pub latency_ms: i64,
    pub reply: String,
    pub vision_error: Option<String>,
    pub error: Option<String>,
    pub usage_source: String,
    pub total_tokens: i64,
}

#[derive(Debug)]
struct RouteAttemptError {
    status_code: Option<i64>,
    status_kind: &'static str,
    message: String,
    retryable_failover: bool,
}

pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn is_anthropic_target(target: &ResolvedRouteTarget) -> bool {
    target.protocol == "anthropic"
        || parse_endpoint(&target.endpoint)
            .map(|u| provider_kind(&u) == ProviderKind::Anthropic)
            .unwrap_or(false)
}

fn split_data_url(data_url: &str) -> (String, String) {
    if let Some(rest) = data_url.strip_prefix("data:") {
        if let Some((meta, data)) = rest.split_once(',') {
            let mime = meta
                .split(';')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or("image/jpeg");
            return (mime.to_string(), data.to_string());
        }
    }
    ("image/jpeg".to_string(), data_url.to_string())
}

pub fn build_request_body(
    target: &ResolvedRouteTarget,
    input: &ModelCallInput,
    with_options: bool,
) -> Value {
    if is_anthropic_target(target) {
        return build_anthropic_body(target, input, with_options);
    }
    build_openai_body(target, input, with_options)
}

fn build_openai_body(
    target: &ResolvedRouteTarget,
    input: &ModelCallInput,
    with_options: bool,
) -> Value {
    let kind = parse_endpoint(&target.endpoint)
        .map(|u| provider_kind(&u))
        .unwrap_or(ProviderKind::Compatible);
    let reasoning = reasoning_for(
        &target.endpoint,
        &target.protocol,
        &target.model_id,
        &target.reasoning_effort,
    );

    let sys = input
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let user_text = if kind == ProviderKind::Qwen {
        if let Some(s) = sys {
            format!("{s}\n\n{}", input.user_text)
        } else {
            input.user_text.clone()
        }
    } else {
        input.user_text.clone()
    };

    let mut messages: Vec<Value> = Vec::new();
    if let Some(s) = sys {
        if kind != ProviderKind::Qwen {
            messages.push(json!({ "role": "system", "content": s }));
        }
    }

    if let Some(ref image) = input.image_data_url {
        let mut image_url = Map::new();
        image_url.insert("url".to_string(), json!(image));
        if matches!(kind, ProviderKind::Compatible | ProviderKind::Deepseek)
            && !target.image_detail.is_empty()
        {
            image_url.insert("detail".to_string(), json!(target.image_detail));
        }
        let image_part = json!({ "type": "image_url", "image_url": Value::Object(image_url) });
        let text_part = json!({ "type": "text", "text": user_text });
        let content = if kind == ProviderKind::Qwen {
            json!([image_part, text_part])
        } else {
            json!([text_part, image_part])
        };
        messages.push(json!({ "role": "user", "content": content }));
    } else {
        messages.push(json!({ "role": "user", "content": user_text }));
    }

    let mut body = Map::new();
    body.insert("model".to_string(), json!(target.model_id));
    body.insert("stream".to_string(), json!(input.stream));
    body.insert("messages".to_string(), Value::Array(messages));

    if with_options {
        if input.stream {
            body.insert(
                "stream_options".to_string(),
                json!({ "include_usage": true }),
            );
        }
        for (k, v) in reasoning.params {
            body.insert(k, v);
        }
        if !reasoning.active {
            if let Some(max_tokens) = input.max_tokens.filter(|&m| m > 0) {
                body.insert("max_tokens".to_string(), json!(max_tokens));
            }
            if let Some(temp) = input.temperature {
                body.insert("temperature".to_string(), json!(temp));
            }
        }
        if kind == ProviderKind::Qwen
            && target.image_detail == "high"
            && input.image_data_url.is_some()
        {
            body.insert("vl_high_resolution_images".to_string(), json!(true));
        }
    }

    Value::Object(body)
}

fn build_anthropic_body(
    target: &ResolvedRouteTarget,
    input: &ModelCallInput,
    with_options: bool,
) -> Value {
    let reasoning = reasoning_for(
        &target.endpoint,
        &target.protocol,
        &target.model_id,
        &target.reasoning_effort,
    );

    let mut parts: Vec<Value> = Vec::new();
    if let Some(ref image) = input.image_data_url {
        let (mime, b64) = split_data_url(image);
        parts.push(json!({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": mime,
                "data": b64
            }
        }));
    }
    parts.push(json!({ "type": "text", "text": input.user_text }));

    let mut body = Map::new();
    body.insert("model".to_string(), json!(target.model_id));
    body.insert("stream".to_string(), json!(input.stream));

    let base_max = input.max_tokens.filter(|&m| m > 0).unwrap_or(1024);
    let thinking_budget = reasoning
        .params
        .get("thinking")
        .and_then(|t| t.get("budget_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    let effective_max = if with_options && reasoning.active {
        base_max.max(thinking_budget.saturating_add(1024))
    } else {
        base_max
    };
    body.insert("max_tokens".to_string(), json!(effective_max));

    if let Some(sys) = input
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        body.insert("system".to_string(), json!(sys));
    }

    body.insert(
        "messages".to_string(),
        json!([{ "role": "user", "content": parts }]),
    );

    if with_options {
        for (k, v) in reasoning.params {
            body.insert(k, v);
        }
        if !reasoning.active {
            if let Some(temp) = input.temperature {
                body.insert("temperature".to_string(), json!(temp));
            }
        }
    }

    Value::Object(body)
}

fn extract_content_text(value: &Value) -> String {
    if let Some(s) = value.as_str() {
        return s.to_string();
    }
    if let Some(arr) = value.as_array() {
        let mut out = String::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(Value::as_str) {
                out.push_str(t);
            } else if let Some(s) = item.as_str() {
                out.push_str(s);
            }
        }
        return out;
    }
    String::new()
}

fn extract_anthropic_json_response(json: &Value) -> (String, String, Option<RawUsage>) {
    let mut content = String::new();
    let mut reasoning = String::new();
    if let Some(blocks) = json.get("content").and_then(Value::as_array) {
        for block in blocks {
            match block.get("type").and_then(Value::as_str) {
                Some("thinking") => {
                    if let Some(t) = block.get("thinking").and_then(Value::as_str) {
                        reasoning.push_str(t);
                    }
                }
                Some("text") => {
                    if let Some(t) = block.get("text").and_then(Value::as_str) {
                        content.push_str(t);
                    }
                }
                _ => {}
            }
        }
    }
    let usage = json.get("usage").and_then(RawUsage::from_json);
    (content, reasoning, usage)
}

fn is_retryable_http_status(status: u16) -> bool {
    status == 408 || status == 429 || (500..=599).contains(&status)
}

/// 在单条线路上执行调用（含 400/422 扩展参数自动降级重试、SSE 消费、精准遥测与落库）
async fn execute_single_route<F>(
    client: &reqwest::Client,
    db: &Database,
    target: &ResolvedRouteTarget,
    input: &ModelCallInput,
    is_backup: bool,
    policy: &FailoverPolicy,
    on_delta: &mut F,
) -> Result<ModelCallResult, RouteAttemptError>
where
    F: FnMut(StreamDeltaEvent),
{
    let used_url = chat_url(&target.endpoint, &target.protocol);
    if used_url.is_empty() {
        return Err(RouteAttemptError {
            status_code: Some(0),
            status_kind: "http_error",
            message: format!("供应商「{}」接口地址无效", target.provider_name),
            retryable_failover: true,
        });
    }
    let headers = match build_auth_headers(
        &target.protocol,
        &target.endpoint,
        &target.api_key,
        &target.extra_headers,
    ) {
        Ok(h) => h,
        Err(msg) => {
            return Err(RouteAttemptError {
                status_code: Some(0),
                status_kind: "http_error",
                message: msg,
                retryable_failover: false,
            });
        }
    };

    let fx_rate = get_fx_rate(db);
    let is_anthropic = is_anthropic_target(target);
    let (first_token_timeout, total_timeout) = policy.timeouts_for(&target.reasoning_effort);
    let mut param_fallback = false;

    for attempt in 0..2 {
        let with_options = attempt == 0;
        let body = build_request_body(target, input, with_options);
        let started_at = Instant::now();
        let deadline = started_at + total_timeout;

        let send_wait = first_token_timeout.min(total_timeout);
        let resp_res = tokio::time::timeout(
            send_wait,
            client
                .post(&used_url)
                .headers(headers.clone())
                .json(&body)
                .send(),
        )
        .await;

        let resp = match resp_res {
            Ok(Ok(r)) => r,
            Ok(Err(err)) => {
                let total_ms = started_at.elapsed().as_millis() as i64;
                let msg = format!("网络请求失败: {err}");
                let _ = record_api_request_log(
                    db,
                    &ApiRequestLogInput {
                        solve_record_id: input.solve_record_id.clone(),
                        scenario: input.scenario.clone(),
                        provider_id: target.provider_id.clone(),
                        provider_name: target.provider_name.clone(),
                        model_id: target.model_id.clone(),
                        reasoning_effort: target.reasoning_effort.clone(),
                        image_detail: target.image_detail.clone(),
                        is_backup,
                        status_code: Some(0),
                        status: "http_error".to_string(),
                        usage: NormalizedUsage::default(),
                        usage_source: "none".to_string(),
                        cost_usd: None,
                        cost_cny: None,
                        fx_rate_usd_cny: fx_rate,
                        ttft_ms: None,
                        reasoning_ms: None,
                        total_ms,
                        tokens_per_sec: None,
                        error_message: msg.clone(),
                    },
                );
                return Err(RouteAttemptError {
                    status_code: Some(0),
                    status_kind: "http_error",
                    message: msg,
                    retryable_failover: true,
                });
            }
            Err(_) => {
                let total_ms = started_at.elapsed().as_millis() as i64;
                let msg = format!(
                    "首字响应超时（>{:.1}s）",
                    send_wait.as_secs_f64()
                );
                let _ = record_api_request_log(
                    db,
                    &ApiRequestLogInput {
                        solve_record_id: input.solve_record_id.clone(),
                        scenario: input.scenario.clone(),
                        provider_id: target.provider_id.clone(),
                        provider_name: target.provider_name.clone(),
                        model_id: target.model_id.clone(),
                        reasoning_effort: target.reasoning_effort.clone(),
                        image_detail: target.image_detail.clone(),
                        is_backup,
                        status_code: Some(0),
                        status: "timeout".to_string(),
                        usage: NormalizedUsage::default(),
                        usage_source: "none".to_string(),
                        cost_usd: None,
                        cost_cny: None,
                        fx_rate_usd_cny: fx_rate,
                        ttft_ms: None,
                        reasoning_ms: None,
                        total_ms,
                        tokens_per_sec: None,
                        error_message: msg.clone(),
                    },
                );
                return Err(RouteAttemptError {
                    status_code: Some(0),
                    status_kind: "timeout",
                    message: msg,
                    retryable_failover: true,
                });
            }
        };

        let status = resp.status();
        let status_u16 = status.as_u16();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        if !status.is_success() {
            let err_body = resp.text().await.unwrap_or_default();
            let err_msg = extract_error_message(&err_body, status_u16);
            let total_ms = started_at.elapsed().as_millis() as i64;

            if attempt == 0 && is_param_reject_error(status_u16, &err_body) {
                let _ = record_api_request_log(
                    db,
                    &ApiRequestLogInput {
                        solve_record_id: input.solve_record_id.clone(),
                        scenario: input.scenario.clone(),
                        provider_id: target.provider_id.clone(),
                        provider_name: target.provider_name.clone(),
                        model_id: target.model_id.clone(),
                        reasoning_effort: target.reasoning_effort.clone(),
                        image_detail: target.image_detail.clone(),
                        is_backup,
                        status_code: Some(status_u16 as i64),
                        status: "param_retry".to_string(),
                        usage: NormalizedUsage::default(),
                        usage_source: "none".to_string(),
                        cost_usd: None,
                        cost_cny: None,
                        fx_rate_usd_cny: fx_rate,
                        ttft_ms: None,
                        reasoning_ms: None,
                        total_ms,
                        tokens_per_sec: None,
                        error_message: err_msg,
                    },
                );
                param_fallback = true;
                continue;
            }

            let _ = record_api_request_log(
                db,
                &ApiRequestLogInput {
                    solve_record_id: input.solve_record_id.clone(),
                    scenario: input.scenario.clone(),
                    provider_id: target.provider_id.clone(),
                    provider_name: target.provider_name.clone(),
                    model_id: target.model_id.clone(),
                    reasoning_effort: target.reasoning_effort.clone(),
                    image_detail: target.image_detail.clone(),
                    is_backup,
                    status_code: Some(status_u16 as i64),
                    status: "http_error".to_string(),
                    usage: NormalizedUsage::default(),
                    usage_source: "none".to_string(),
                    cost_usd: None,
                    cost_cny: None,
                    fx_rate_usd_cny: fx_rate,
                    ttft_ms: None,
                    reasoning_ms: None,
                    total_ms,
                    tokens_per_sec: None,
                    error_message: err_msg.clone(),
                },
            );
            return Err(RouteAttemptError {
                status_code: Some(status_u16 as i64),
                status_kind: "http_error",
                message: err_msg,
                retryable_failover: is_retryable_http_status(status_u16),
            });
        }

        // 成功响应：区分非流式 JSON 与 SSE 流式
        let mut full_content = String::new();
        let mut full_reasoning = String::new();
        let mut raw_usage: Option<RawUsage> = None;
        let mut first_reasoning_at: Option<Instant> = None;
        let mut first_content_at: Option<Instant> = None;
        let mut first_stream_token_at: Option<Instant> = None;
        let mut was_stream = false;

        if !input.stream || content_type.contains("application/json") {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let body_text = match tokio::time::timeout(remaining, resp.text()).await {
                Ok(Ok(t)) => t,
                Ok(Err(err)) => {
                    let msg = format!("读取响应正文失败: {err}");
                    log_failure(
                        db,
                        target,
                        input,
                        is_backup,
                        fx_rate,
                        Some(status_u16 as i64),
                        "http_error",
                        started_at.elapsed().as_millis() as i64,
                        &msg,
                    );
                    return Err(RouteAttemptError {
                        status_code: Some(status_u16 as i64),
                        status_kind: "http_error",
                        message: msg,
                        retryable_failover: true,
                    });
                }
                Err(_) => {
                    let msg = format!("请求总超时（>{:.1}s）", total_timeout.as_secs_f64());
                    log_failure(
                        db,
                        target,
                        input,
                        is_backup,
                        fx_rate,
                        Some(0),
                        "timeout",
                        started_at.elapsed().as_millis() as i64,
                        &msg,
                    );
                    return Err(RouteAttemptError {
                        status_code: Some(0),
                        status_kind: "timeout",
                        message: msg,
                        retryable_failover: true,
                    });
                }
            };

            let parsed: Value = match serde_json::from_str(&body_text) {
                Ok(v) => v,
                Err(_) => {
                    let msg = "接口返回非 JSON 响应".to_string();
                    log_failure(
                        db,
                        target,
                        input,
                        is_backup,
                        fx_rate,
                        Some(status_u16 as i64),
                        "http_error",
                        started_at.elapsed().as_millis() as i64,
                        &msg,
                    );
                    return Err(RouteAttemptError {
                        status_code: Some(status_u16 as i64),
                        status_kind: "http_error",
                        message: msg,
                        retryable_failover: true,
                    });
                }
            };

            if parsed.get("error").is_some() && !parsed["error"].is_null() {
                let msg = extract_error_message(&body_text, status_u16);
                log_failure(
                    db,
                    target,
                    input,
                    is_backup,
                    fx_rate,
                    Some(status_u16 as i64),
                    "http_error",
                    started_at.elapsed().as_millis() as i64,
                    &msg,
                );
                return Err(RouteAttemptError {
                    status_code: Some(status_u16 as i64),
                    status_kind: "http_error",
                    message: msg,
                    retryable_failover: true,
                });
            }

            if is_anthropic {
                let (c, r, u) = extract_anthropic_json_response(&parsed);
                full_content = c;
                full_reasoning = r;
                raw_usage = u;
            } else {
                let msg_obj = parsed.pointer("/choices/0/message").unwrap_or(&Value::Null);
                full_content = extract_content_text(msg_obj.get("content").unwrap_or(&Value::Null));
                full_reasoning = extract_content_text(
                    msg_obj
                        .get("reasoning_content")
                        .or_else(|| msg_obj.get("reasoning"))
                        .unwrap_or(&Value::Null),
                );
                raw_usage = parsed.get("usage").and_then(RawUsage::from_json);
            }

            if !full_content.trim().is_empty() {
                first_content_at = Some(Instant::now());
                on_delta(StreamDeltaEvent {
                    phase: "content".to_string(),
                    delta: full_content.clone(),
                    is_backup,
                    provider_name: target.provider_name.clone(),
                    model_id: target.model_id.clone(),
                });
            }
        } else {
            was_stream = true;
            let mut stream = resp.bytes_stream();
            let mut buffer: Vec<u8> = Vec::new();
            let mut done_flag = false;
            let first_token_deadline = started_at + first_token_timeout;

            while !done_flag {
                let now = Instant::now();
                let wait_until = if first_stream_token_at.is_none() {
                    first_token_deadline.min(deadline)
                } else {
                    deadline
                };
                if now >= wait_until {
                    let is_ft = first_stream_token_at.is_none() && wait_until == first_token_deadline;
                    let msg = if is_ft {
                        format!("首字响应超时（>{:.1}s）", first_token_timeout.as_secs_f64())
                    } else {
                        format!("请求总超时（>{:.1}s）", total_timeout.as_secs_f64())
                    };
                    log_failure(
                        db,
                        target,
                        input,
                        is_backup,
                        fx_rate,
                        Some(0),
                        "timeout",
                        started_at.elapsed().as_millis() as i64,
                        &msg,
                    );
                    return Err(RouteAttemptError {
                        status_code: Some(0),
                        status_kind: "timeout",
                        message: msg,
                        retryable_failover: true,
                    });
                }

                let next_chunk =
                    tokio::time::timeout(wait_until.saturating_duration_since(now), stream.next())
                        .await;
                let chunk_opt = match next_chunk {
                    Ok(item) => item,
                    Err(_) => {
                        let is_ft =
                            first_stream_token_at.is_none() && wait_until == first_token_deadline;
                        let msg = if is_ft {
                            format!("首字响应超时（>{:.1}s）", first_token_timeout.as_secs_f64())
                        } else {
                            format!("请求总超时（>{:.1}s）", total_timeout.as_secs_f64())
                        };
                        log_failure(
                            db,
                            target,
                            input,
                            is_backup,
                            fx_rate,
                            Some(0),
                            "timeout",
                            started_at.elapsed().as_millis() as i64,
                            &msg,
                        );
                        return Err(RouteAttemptError {
                            status_code: Some(0),
                            status_kind: "timeout",
                            message: msg,
                            retryable_failover: true,
                        });
                    }
                };

                let Some(chunk_res) = chunk_opt else {
                    // 流结束，处理剩余字节缓冲区
                    let tail_bytes = std::mem::take(&mut buffer);
                    let tail = String::from_utf8_lossy(&tail_bytes);
                    if !tail.trim().is_empty() {
                        for line in tail.split('\n') {
                            if let Err(err_msg) = consume_sse_line(
                                line,
                                is_anthropic,
                                target,
                                is_backup,
                                &mut full_content,
                                &mut full_reasoning,
                                &mut raw_usage,
                                &mut first_reasoning_at,
                                &mut first_content_at,
                                &mut first_stream_token_at,
                                &mut done_flag,
                                on_delta,
                            ) {
                                log_failure(
                                    db,
                                    target,
                                    input,
                                    is_backup,
                                    fx_rate,
                                    Some(status_u16 as i64),
                                    "http_error",
                                    started_at.elapsed().as_millis() as i64,
                                    &err_msg,
                                );
                                return Err(RouteAttemptError {
                                    status_code: Some(status_u16 as i64),
                                    status_kind: "http_error",
                                    message: err_msg,
                                    retryable_failover: true,
                                });
                            }
                        }
                    }
                    break;
                };

                let bytes = match chunk_res {
                    Ok(b) => b,
                    Err(err) => {
                        let msg = format!("流式传输中断: {err}");
                        log_failure(
                            db,
                            target,
                            input,
                            is_backup,
                            fx_rate,
                            Some(0),
                            "http_error",
                            started_at.elapsed().as_millis() as i64,
                            &msg,
                        );
                        return Err(RouteAttemptError {
                            status_code: Some(0),
                            status_kind: "http_error",
                            message: msg,
                            retryable_failover: true,
                        });
                    }
                };

                buffer.extend_from_slice(&bytes);
                while let Some(pos) = buffer.iter().position(|&b| b == b'\n') {
                    let line_bytes: Vec<u8> = buffer.drain(..=pos).collect();
                    let trimmed = line_bytes.strip_suffix(b"\n").unwrap_or(&line_bytes);
                    let line = String::from_utf8_lossy(trimmed);
                    if let Err(err_msg) = consume_sse_line(
                        &line,
                        is_anthropic,
                        target,
                        is_backup,
                        &mut full_content,
                        &mut full_reasoning,
                        &mut raw_usage,
                        &mut first_reasoning_at,
                        &mut first_content_at,
                        &mut first_stream_token_at,
                        &mut done_flag,
                        on_delta,
                    ) {
                        log_failure(
                            db,
                            target,
                            input,
                            is_backup,
                            fx_rate,
                            Some(status_u16 as i64),
                            "http_error",
                            started_at.elapsed().as_millis() as i64,
                            &err_msg,
                        );
                        return Err(RouteAttemptError {
                            status_code: Some(status_u16 as i64),
                            status_kind: "http_error",
                            message: err_msg,
                            retryable_failover: true,
                        });
                    }
                    if done_flag {
                        break;
                    }
                }
            }
        }

        let finished_at = Instant::now();
        let total_ms = finished_at.duration_since(started_at).as_millis() as i64;

        if full_content.trim().is_empty() {
            let msg = "模型未返回有效内容".to_string();
            log_failure(
                db,
                target,
                input,
                is_backup,
                fx_rate,
                Some(status_u16 as i64),
                "http_error",
                total_ms,
                &msg,
            );
            return Err(RouteAttemptError {
                status_code: Some(status_u16 as i64),
                status_kind: "http_error",
                message: msg,
                retryable_failover: true,
            });
        }

        let (usage, usage_source) = if let Some(raw) = raw_usage {
            (normalize_usage(&raw, is_anthropic), "exact".to_string())
        } else {
            let combined_input = match input.system_prompt.as_deref() {
                Some(sys) if !sys.trim().is_empty() => format!("{sys}\n{}", input.user_text),
                _ => input.user_text.clone(),
            };
            (
                estimate_usage(
                    &combined_input,
                    input.image_data_url.is_some(),
                    &target.image_detail,
                    &full_content,
                    &full_reasoning,
                ),
                "estimated".to_string(),
            )
        };

        let cost = compute_cost(&usage, target.pricing.as_ref(), fx_rate);
        let ttft_ms = first_content_at.map(|t| t.duration_since(started_at).as_millis() as i64);
        let reasoning_ms = first_reasoning_at.map(|r_start| {
            let r_end = first_content_at.unwrap_or(finished_at);
            r_end.saturating_duration_since(r_start).as_millis() as i64
        });
        let tokens_per_sec = if was_stream {
            first_stream_token_at.and_then(|t0| {
                let gen_ms = finished_at.saturating_duration_since(t0).as_millis() as i64;
                compute_tokens_per_sec(usage.output_tokens, gen_ms)
            })
        } else {
            None
        };

        let log_id = record_api_request_log(
            db,
            &ApiRequestLogInput {
                solve_record_id: input.solve_record_id.clone(),
                scenario: input.scenario.clone(),
                provider_id: target.provider_id.clone(),
                provider_name: target.provider_name.clone(),
                model_id: target.model_id.clone(),
                reasoning_effort: target.reasoning_effort.clone(),
                image_detail: target.image_detail.clone(),
                is_backup,
                status_code: Some(status_u16 as i64),
                status: "ok".to_string(),
                usage: usage.clone(),
                usage_source: usage_source.clone(),
                cost_usd: cost.cost_usd,
                cost_cny: cost.cost_cny,
                fx_rate_usd_cny: fx_rate,
                ttft_ms,
                reasoning_ms,
                total_ms,
                tokens_per_sec,
                error_message: String::new(),
            },
        )
        .unwrap_or_default();

        on_delta(StreamDeltaEvent {
            phase: "done".to_string(),
            delta: String::new(),
            is_backup,
            provider_name: target.provider_name.clone(),
            model_id: target.model_id.clone(),
        });

        return Ok(ModelCallResult {
            content: full_content,
            reasoning: full_reasoning,
            used_backup: is_backup,
            param_fallback,
            provider_id: target.provider_id.clone(),
            provider_name: target.provider_name.clone(),
            model_id: target.model_id.clone(),
            used_url,
            usage,
            usage_source,
            cost_usd: cost.cost_usd,
            cost_cny: cost.cost_cny,
            ttft_ms,
            reasoning_ms,
            total_ms,
            tokens_per_sec,
            log_id,
            primary_failure_reason: None,
        });
    }

    Err(RouteAttemptError {
        status_code: Some(400),
        status_kind: "http_error",
        message: "参数降级重试后仍被接口拒绝".to_string(),
        retryable_failover: false,
    })
}

#[allow(clippy::too_many_arguments)]
fn consume_sse_line<F>(
    raw_line: &str,
    is_anthropic: bool,
    target: &ResolvedRouteTarget,
    is_backup: bool,
    full_content: &mut String,
    full_reasoning: &mut String,
    raw_usage: &mut Option<RawUsage>,
    first_reasoning_at: &mut Option<Instant>,
    first_content_at: &mut Option<Instant>,
    first_stream_token_at: &mut Option<Instant>,
    done_flag: &mut bool,
    on_delta: &mut F,
) -> Result<(), String>
where
    F: FnMut(StreamDeltaEvent),
{
    let line = raw_line.trim();
    if !line.starts_with("data:") {
        return Ok(());
    }
    let payload = line[5..].trim();
    if payload.is_empty() {
        return Ok(());
    }
    if payload == "[DONE]" {
        *done_flag = true;
        return Ok(());
    }

    let Ok(json) = serde_json::from_str::<Value>(payload) else {
        return Ok(());
    };

    if is_anthropic {
        let ev_type = json.get("type").and_then(Value::as_str).unwrap_or("");
        match ev_type {
            "error" => {
                let msg = extract_error_message(payload, 500);
                return Err(msg);
            }
            "message_start" => {
                if let Some(u) = json.pointer("/message/usage").and_then(RawUsage::from_json) {
                    match raw_usage {
                        Some(existing) => existing.merge_from(&u),
                        None => *raw_usage = Some(u),
                    }
                }
            }
            "content_block_delta" => {
                let delta_type = json
                    .pointer("/delta/type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if delta_type == "thinking_delta" {
                    if let Some(t) = json.pointer("/delta/thinking").and_then(Value::as_str) {
                        if !t.is_empty() {
                            let now = Instant::now();
                            if first_reasoning_at.is_none() {
                                *first_reasoning_at = Some(now);
                            }
                            if first_stream_token_at.is_none() {
                                *first_stream_token_at = Some(now);
                            }
                            full_reasoning.push_str(t);
                            on_delta(StreamDeltaEvent {
                                phase: "thinking".to_string(),
                                delta: t.to_string(),
                                is_backup,
                                provider_name: target.provider_name.clone(),
                                model_id: target.model_id.clone(),
                            });
                        }
                    }
                } else if delta_type == "text_delta" {
                    if let Some(t) = json.pointer("/delta/text").and_then(Value::as_str) {
                        if !t.is_empty() {
                            let now = Instant::now();
                            if first_content_at.is_none() && !t.trim().is_empty() {
                                *first_content_at = Some(now);
                            }
                            if first_stream_token_at.is_none() {
                                *first_stream_token_at = Some(now);
                            }
                            full_content.push_str(t);
                            on_delta(StreamDeltaEvent {
                                phase: "content".to_string(),
                                delta: t.to_string(),
                                is_backup,
                                provider_name: target.provider_name.clone(),
                                model_id: target.model_id.clone(),
                            });
                        }
                    }
                }
            }
            "message_delta" => {
                if let Some(u) = json.get("usage").and_then(RawUsage::from_json) {
                    match raw_usage {
                        Some(existing) => existing.merge_from(&u),
                        None => *raw_usage = Some(u),
                    }
                }
            }
            "message_stop" => {
                *done_flag = true;
            }
            _ => {}
        }
        return Ok(());
    }

    // OpenAI 兼容协议 SSE 帧解析
    if json.get("error").is_some() && !json["error"].is_null() {
        return Err(extract_error_message(payload, 500));
    }
    if let Some(u) = json.get("usage").and_then(RawUsage::from_json) {
        match raw_usage {
            Some(existing) => existing.merge_from(&u),
            None => *raw_usage = Some(u),
        }
    }
    let Some(choice) = json.pointer("/choices/0") else {
        return Ok(());
    };
    let delta = choice.get("delta").unwrap_or(&Value::Null);
    let r_text = extract_content_text(
        delta
            .get("reasoning_content")
            .or_else(|| delta.get("reasoning"))
            .unwrap_or(&Value::Null),
    );
    if !r_text.is_empty() {
        let now = Instant::now();
        if first_reasoning_at.is_none() {
            *first_reasoning_at = Some(now);
        }
        if first_stream_token_at.is_none() {
            *first_stream_token_at = Some(now);
        }
        full_reasoning.push_str(&r_text);
        on_delta(StreamDeltaEvent {
            phase: "thinking".to_string(),
            delta: r_text,
            is_backup,
            provider_name: target.provider_name.clone(),
            model_id: target.model_id.clone(),
        });
    }

    let c_text = extract_content_text(delta.get("content").unwrap_or(&Value::Null));
    if !c_text.is_empty() {
        let now = Instant::now();
        if first_content_at.is_none() && !c_text.trim().is_empty() {
            *first_content_at = Some(now);
        }
        if first_stream_token_at.is_none() {
            *first_stream_token_at = Some(now);
        }
        full_content.push_str(&c_text);
        on_delta(StreamDeltaEvent {
            phase: "content".to_string(),
            delta: c_text,
            is_backup,
            provider_name: target.provider_name.clone(),
            model_id: target.model_id.clone(),
        });
    }

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn log_failure(
    db: &Database,
    target: &ResolvedRouteTarget,
    input: &ModelCallInput,
    is_backup: bool,
    fx_rate: f64,
    status_code: Option<i64>,
    status: &str,
    total_ms: i64,
    error_message: &str,
) {
    let _ = record_api_request_log(
        db,
        &ApiRequestLogInput {
            solve_record_id: input.solve_record_id.clone(),
            scenario: input.scenario.clone(),
            provider_id: target.provider_id.clone(),
            provider_name: target.provider_name.clone(),
            model_id: target.model_id.clone(),
            reasoning_effort: target.reasoning_effort.clone(),
            image_detail: target.image_detail.clone(),
            is_backup,
            status_code,
            status: status.to_string(),
            usage: NormalizedUsage::default(),
            usage_source: "none".to_string(),
            cost_usd: None,
            cost_cny: None,
            fx_rate_usd_cny: fx_rate,
            ttft_ms: None,
            reasoning_ms: None,
            total_ms,
            tokens_per_sec: None,
            error_message: error_message.to_string(),
        },
    );
}

/// 主备双线路流式容灾调度入口：主线超时或遇 408/429/5xx/空响应时无感切备线并双记日志
pub async fn execute_with_failover<F>(
    client: &reqwest::Client,
    db: &Database,
    primary: &ResolvedRouteTarget,
    backup: Option<&ResolvedRouteTarget>,
    input: &ModelCallInput,
    policy: &FailoverPolicy,
    mut on_delta: F,
) -> Result<ModelCallResult, String>
where
    F: FnMut(StreamDeltaEvent),
{
    match execute_single_route(client, db, primary, input, false, policy, &mut on_delta).await {
        Ok(res) => Ok(res),
        Err(primary_err) => {
            if primary_err.retryable_failover {
                if let Some(backup_target) = backup {
                    on_delta(StreamDeltaEvent {
                        phase: "failover".to_string(),
                        delta: format!(
                            "主线失败（{}），已自动切换备线 {} / {}",
                            primary_err.message, backup_target.provider_name, backup_target.model_id
                        ),
                        is_backup: true,
                        provider_name: backup_target.provider_name.clone(),
                        model_id: backup_target.model_id.clone(),
                    });
                    return match execute_single_route(
                        client,
                        db,
                        backup_target,
                        input,
                        true,
                        policy,
                        &mut on_delta,
                    )
                    .await
                    {
                        Ok(mut backup_res) => {
                            backup_res.primary_failure_reason = Some(primary_err.message);
                            Ok(backup_res)
                        }
                        Err(backup_err) => Err(format!(
                            "主线失败（{}）；备线亦失败（{}）",
                            primary_err.message, backup_err.message
                        )),
                    };
                }
            }
            let _ = primary_err.status_code;
            let _ = primary_err.status_kind;
            Err(primary_err.message)
        }
    }
}

fn is_ok_reply(reply: &str) -> bool {
    let cleaned: String = reply
        .nfkc()
        .collect::<String>()
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    cleaned == "OK"
}

/// 固定 `OK` 测试图实测识图连通性与延迟，并自动回写模型 supports_vision 与实测延迟
pub async fn run_vision_test(
    client: &reqwest::Client,
    db: &Database,
    target_label: &str,
    target: &ResolvedRouteTarget,
    policy: &FailoverPolicy,
) -> VisionTestResult {
    let start = Instant::now();
    let used_url = chat_url(&target.endpoint, &target.protocol);

    let vision_input = ModelCallInput {
        scenario: "vision_test".to_string(),
        solve_record_id: None,
        system_prompt: None,
        user_text: "请只回复图片框内的两个英文字母。".to_string(),
        image_data_url: Some(TEST_IMAGE_DATA_URL.to_string()),
        max_tokens: Some(32),
        temperature: Some(0.0),
        stream: false,
    };

    let mut noop = |_ev: StreamDeltaEvent| {};
    let is_backup = target_label == "backup";

    match execute_single_route(
        client,
        db,
        target,
        &vision_input,
        is_backup,
        policy,
        &mut noop,
    )
    .await
    {
        Ok(res) => {
            let latency_ms = start.elapsed().as_millis() as i64;
            if is_ok_reply(&res.content) {
                let _ = update_model_test_result(
                    db,
                    &target.provider_id,
                    &target.model_id,
                    Some(true),
                    latency_ms,
                );
                return VisionTestResult {
                    ok: true,
                    target: target_label.to_string(),
                    provider_id: target.provider_id.clone(),
                    provider_name: target.provider_name.clone(),
                    model_id: target.model_id.clone(),
                    used_url,
                    vision_supported: Some(true),
                    param_fallback: res.param_fallback,
                    latency_ms,
                    reply: res.content.chars().take(50).collect(),
                    vision_error: None,
                    error: None,
                    usage_source: res.usage_source,
                    total_tokens: res.usage.total_tokens,
                };
            }

            // 收到回复但未识别出 OK：再探测纯文本连通性
            let vision_err = format!(
                "模型未识别出测试图中的 OK（实际回复：{}）",
                res.content.chars().take(32).collect::<String>()
            );
            let _ = update_model_test_result(
                db,
                &target.provider_id,
                &target.model_id,
                Some(false),
                latency_ms,
            );
            VisionTestResult {
                ok: true,
                target: target_label.to_string(),
                provider_id: target.provider_id.clone(),
                provider_name: target.provider_name.clone(),
                model_id: target.model_id.clone(),
                used_url,
                vision_supported: Some(false),
                param_fallback: res.param_fallback,
                latency_ms,
                reply: res.content.chars().take(50).collect(),
                vision_error: Some(vision_err),
                error: None,
                usage_source: res.usage_source,
                total_tokens: res.usage.total_tokens,
            }
        }
        Err(vision_err) => {
            // 识图失败后探测纯文本连通性以区分「模型仅文本」与「密钥/网络故障」
            let text_input = ModelCallInput {
                scenario: "vision_test".to_string(),
                solve_record_id: None,
                system_prompt: None,
                user_text: "请仅回复OK".to_string(),
                image_data_url: None,
                max_tokens: Some(16),
                temperature: Some(0.0),
                stream: false,
            };
            let quick_policy = FailoverPolicy {
                normal_first_token_timeout: Duration::from_secs(12),
                high_effort_first_token_timeout: Duration::from_secs(15),
                normal_total_timeout: Duration::from_secs(15),
                high_effort_total_timeout: Duration::from_secs(15),
            };
            match execute_single_route(
                client,
                db,
                target,
                &text_input,
                is_backup,
                &quick_policy,
                &mut noop,
            )
            .await
            {
                Ok(text_res) => {
                    let latency_ms = start.elapsed().as_millis() as i64;
                    let _ = update_model_test_result(
                        db,
                        &target.provider_id,
                        &target.model_id,
                        Some(false),
                        latency_ms,
                    );
                    VisionTestResult {
                        ok: true,
                        target: target_label.to_string(),
                        provider_id: target.provider_id.clone(),
                        provider_name: target.provider_name.clone(),
                        model_id: target.model_id.clone(),
                        used_url,
                        vision_supported: Some(false),
                        param_fallback: text_res.param_fallback,
                        latency_ms,
                        reply: text_res.content.chars().take(50).collect(),
                        vision_error: Some(vision_err.message),
                        error: None,
                        usage_source: text_res.usage_source,
                        total_tokens: text_res.usage.total_tokens,
                    }
                }
                Err(_) => VisionTestResult {
                    ok: false,
                    target: target_label.to_string(),
                    provider_id: target.provider_id.clone(),
                    provider_name: target.provider_name.clone(),
                    model_id: target.model_id.clone(),
                    used_url,
                    vision_supported: None,
                    param_fallback: false,
                    latency_ms: start.elapsed().as_millis() as i64,
                    reply: String::new(),
                    vision_error: Some(vision_err.message.clone()),
                    error: Some(vision_err.message),
                    usage_source: "none".to_string(),
                    total_tokens: 0,
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::store::ModelPricingRow;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn read_http_request(socket: &mut tokio::net::TcpStream) -> (String, String) {
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        let mut header_end = None;
        let mut content_len = 0usize;

        loop {
            let n = socket.read(&mut tmp).await.unwrap_or(0);
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    let headers_str = String::from_utf8_lossy(&buf[..pos]);
                    for line in headers_str.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(h_end) = header_end {
                if buf.len() >= h_end + content_len {
                    break;
                }
            }
        }
        let h_end = header_end.unwrap_or(buf.len());
        let headers = String::from_utf8_lossy(&buf[..h_end]).to_string();
        let body = String::from_utf8_lossy(&buf[h_end..]).to_string();
        (headers, body)
    }

    async fn spawn_mock_server<F, Fut>(handler: F) -> String
    where
        F: Fn(usize, String, String) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Vec<u8>> + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let counter = Arc::new(AtomicUsize::new(0));
        let handler = Arc::new(handler);

        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let idx = counter.fetch_add(1, Ordering::SeqCst);
                let h = handler.clone();
                tokio::spawn(async move {
                    let (headers, body) = read_http_request(&mut socket).await;
                    let response_bytes = h(idx, headers, body).await;
                    let _ = socket.write_all(&response_bytes).await;
                    let _ = socket.shutdown().await;
                });
            }
        });

        format!("http://{addr}")
    }

    fn test_target(
        provider_id: &str,
        provider_name: &str,
        protocol: &str,
        endpoint: String,
        model_id: &str,
        effort: &str,
        pricing: Option<ModelPricingRow>,
    ) -> ResolvedRouteTarget {
        ResolvedRouteTarget {
            provider_id: provider_id.to_string(),
            provider_name: provider_name.to_string(),
            protocol: protocol.to_string(),
            endpoint,
            api_key: "sk-unit-test-key".to_string(),
            extra_headers: HashMap::new(),
            model_id: model_id.to_string(),
            reasoning_effort: effort.to_string(),
            image_detail: "auto".to_string(),
            pricing,
        }
    }

    #[tokio::test]
    async fn param_reject_400_strips_stream_options_and_logs_retry_plus_ok() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lucid_param_retry_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();

        let base_url = spawn_mock_server(|attempt, _headers, body| async move {
            let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            if attempt == 0 {
                // 第一次必须携带 stream_options 与 reasoning_effort
                assert!(parsed.get("stream_options").is_some());
                assert!(parsed.get("reasoning_effort").is_some());
                let err = r#"{"error":{"message":"Unknown parameter: stream_options"}}"#;
                format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    err.len(),
                    err
                )
                .into_bytes()
            } else {
                // 降级重试后必须剥离 stream_options 与 reasoning_effort
                assert!(parsed.get("stream_options").is_none());
                assert!(parsed.get("reasoning_effort").is_none());
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"答案\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"：A\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":500,\"completion_tokens\":20,\"prompt_tokens_details\":{\"cached_tokens\":100}}}\n\n",
                    "data: [DONE]\n\n"
                );
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                )
                .into_bytes()
            }
        })
        .await;

        let target = test_target(
            "relay",
            "自定义中转",
            "openai_compatible",
            base_url,
            "gpt-4o",
            "low",
            Some(ModelPricingRow {
                currency: "USD".to_string(),
                input_price_per_m: Some(2.5),
                output_price_per_m: Some(10.0),
                cache_read_price_per_m: Some(1.25),
                cache_write_price_per_m: None,
            }),
        );

        let input = ModelCallInput {
            scenario: "crop".to_string(),
            solve_record_id: None,
            system_prompt: Some("你是答题助手".to_string()),
            user_text: "测试题".to_string(),
            image_data_url: None,
            max_tokens: Some(128),
            temperature: Some(0.1),
            stream: true,
        };

        let client = build_http_client();
        let res = execute_with_failover(
            &client,
            &db,
            &target,
            None,
            &input,
            &FailoverPolicy::default(),
            |_| {},
        )
        .await
        .expect("参数降级后应成功");

        assert!(res.param_fallback);
        assert!(!res.used_backup);
        assert_eq!(res.content, "答案：A");
        assert_eq!(res.usage.uncached_input_tokens, 400);
        assert_eq!(res.usage.cache_read_tokens, 100);
        assert_eq!(res.usage.output_tokens, 20);
        assert_eq!(res.usage_source, "exact");
        assert!(res.cost_usd.is_some());
        assert!(res.cost_cny.is_some());

        // 校验日志表有 2 行（param_retry + ok）且日汇总正确累加
        let statuses: Vec<(String, i64)> = db
            .with_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT status, status_code FROM api_request_logs ORDER BY rowid ASC")
                    .unwrap();
                let rows = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                Ok(rows)
            })
            .unwrap();
        assert_eq!(
            statuses,
            vec![("param_retry".to_string(), 400), ("ok".to_string(), 200)]
        );

        let (req_cnt, ok_cnt, total_tok): (i64, i64, i64) = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT request_count, success_count, total_tokens FROM daily_usage_rollups WHERE provider_id = 'relay'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!((req_cnt, ok_cnt, total_tok), (2, 1, 520));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn primary_429_fails_over_to_backup_sse_and_logs_both_attempts() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lucid_failover_429_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();

        let primary_url = spawn_mock_server(|_idx, _h, _b| async move {
            let err = r#"{"error":{"message":"Rate limit reached"}}"#;
            format!(
                "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                err.len(),
                err
            )
            .into_bytes()
        })
        .await;

        let backup_url = spawn_mock_server(|_idx, _h, _b| async move {
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先分析题干\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"【答案】B\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":1000,\"completion_tokens\":50,\"prompt_tokens_details\":{\"cached_tokens\":400}}}\n\n",
                "data: [DONE]\n\n"
            );
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            )
            .into_bytes()
        })
        .await;

        let primary = test_target(
            "qwen",
            "阿里云百炼",
            "openai_compatible",
            primary_url,
            "qwen3-vl-plus",
            "",
            Some(ModelPricingRow {
                currency: "CNY".to_string(),
                input_price_per_m: Some(2.0),
                output_price_per_m: Some(6.0),
                cache_read_price_per_m: Some(0.2),
                cache_write_price_per_m: None,
            }),
        );
        let backup = test_target(
            "gemini",
            "Google Gemini",
            "openai_compatible",
            backup_url,
            "gemini-2.5-flash",
            "low",
            Some(ModelPricingRow {
                currency: "USD".to_string(),
                input_price_per_m: Some(0.3),
                output_price_per_m: Some(2.5),
                cache_read_price_per_m: Some(0.03),
                cache_write_price_per_m: None,
            }),
        );

        let input = ModelCallInput {
            scenario: "region".to_string(),
            solve_record_id: None,
            system_prompt: None,
            user_text: "哪项正确？".to_string(),
            image_data_url: None,
            max_tokens: Some(64),
            temperature: Some(0.05),
            stream: true,
        };

        let mut phases = Vec::new();
        let client = build_http_client();
        let res = execute_with_failover(
            &client,
            &db,
            &primary,
            Some(&backup),
            &input,
            &FailoverPolicy::default(),
            |ev| phases.push(ev.phase),
        )
        .await
        .expect("备线容灾应成功");

        assert!(res.used_backup);
        assert_eq!(res.provider_id, "gemini");
        assert_eq!(res.content, "【答案】B");
        assert_eq!(res.reasoning, "先分析题干");
        assert!(res.primary_failure_reason.as_deref().unwrap_or("").contains("429"));
        assert!(phases.contains(&"failover".to_string()));
        assert!(phases.contains(&"thinking".to_string()));
        assert!(phases.contains(&"content".to_string()));
        assert!(phases.contains(&"done".to_string()));

        // 验证双日志均独立写入 api_request_logs
        let rows: Vec<(String, i32, String, Option<i64>)> = db
            .with_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT provider_id, is_backup, status, status_code FROM api_request_logs ORDER BY rowid ASC")
                    .unwrap();
                let list = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                Ok(list)
            })
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], ("qwen".to_string(), 0, "http_error".to_string(), Some(429)));
        assert_eq!(rows[1], ("gemini".to_string(), 1, "ok".to_string(), Some(200)));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn primary_timeout_fails_over_and_estimates_unpriced_backup() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lucid_failover_to_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();

        let slow_primary = spawn_mock_server(|_idx, _h, _b| async move {
            tokio::time::sleep(Duration::from_millis(450)).await;
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_vec()
        })
        .await;

        let fast_backup = spawn_mock_server(|_idx, _h, _b| async move {
            // 不返回 usage 字段，触发 estimated 降级估算
            let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"最终答案选C\"}}]}\n\ndata: [DONE]\n\n";
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            )
            .into_bytes()
        })
        .await;

        let primary = test_target("qwen", "百炼", "openai_compatible", slow_primary, "qwen3-vl-plus", "", None);
        let backup = test_target("relay", "未定价备线", "openai_compatible", fast_backup, "custom-vl", "", None);
        let fast_policy = FailoverPolicy {
            normal_first_token_timeout: Duration::from_millis(120),
            high_effort_first_token_timeout: Duration::from_millis(240),
            normal_total_timeout: Duration::from_millis(500),
            high_effort_total_timeout: Duration::from_millis(800),
        };
        let input = ModelCallInput {
            scenario: "auto_watch".to_string(),
            solve_record_id: None,
            system_prompt: None,
            user_text: "请识别本题".to_string(),
            image_data_url: Some(TEST_IMAGE_DATA_URL.to_string()),
            max_tokens: None,
            temperature: None,
            stream: true,
        };

        let client = build_http_client();
        let res = execute_with_failover(
            &client,
            &db,
            &primary,
            Some(&backup),
            &input,
            &fast_policy,
            |_| {},
        )
        .await
        .expect("超时切备线应成功");

        assert!(res.used_backup);
        assert_eq!(res.usage_source, "estimated");
        assert!(res.usage.uncached_input_tokens >= 255);
        assert_eq!(res.cost_usd, None);
        assert_eq!(res.cost_cny, None);

        let logs: Vec<(String, String, Option<f64>)> = db
            .with_conn(|conn| {
                let mut stmt = conn
                    .prepare("SELECT status, usage_source, cost_usd FROM api_request_logs ORDER BY rowid ASC")
                    .unwrap();
                let list = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                Ok(list)
            })
            .unwrap();
        assert_eq!(logs[0], ("timeout".to_string(), "none".to_string(), None));
        assert_eq!(logs[1], ("ok".to_string(), "estimated".to_string(), None));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn anthropic_native_sse_stream_parses_thinking_text_and_cache_usage() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lucid_anthropic_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();

        let base_url = spawn_mock_server(|_idx, headers, body| async move {
            let lower_h = headers.to_ascii_lowercase();
            assert!(lower_h.contains("x-api-key: sk-unit-test-key"));
            assert!(lower_h.contains("anthropic-version: 2023-06-01"));
            let parsed: Value = serde_json::from_str(&body).unwrap();
            assert!(parsed.get("thinking").is_some());
            assert!(parsed.get("temperature").is_none());

            let sse = concat!(
                "event: message_start\n",
                "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":200,\"cache_read_input_tokens\":800,\"cache_creation_input_tokens\":100}}}\n\n",
                "event: content_block_delta\n",
                "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"推理过程\"}}\n\n",
                "event: content_block_delta\n",
                "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"OK\"}}\n\n",
                "event: message_delta\n",
                "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":40}}\n\n",
                "event: message_stop\n",
                "data: {\"type\":\"message_stop\"}\n\n"
            );
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            )
            .into_bytes()
        })
        .await;

        let target = test_target(
            "anthropic",
            "Anthropic Claude",
            "anthropic",
            base_url,
            "claude-sonnet-4-5",
            "low",
            Some(ModelPricingRow {
                currency: "USD".to_string(),
                input_price_per_m: Some(3.0),
                output_price_per_m: Some(15.0),
                cache_read_price_per_m: Some(0.3),
                cache_write_price_per_m: Some(3.75),
            }),
        );
        let input = ModelCallInput {
            scenario: "crop".to_string(),
            solve_record_id: None,
            system_prompt: Some("仅回复OK".to_string()),
            user_text: "读图".to_string(),
            image_data_url: Some(TEST_IMAGE_DATA_URL.to_string()),
            max_tokens: Some(64),
            temperature: Some(0.1),
            stream: true,
        };

        let client = build_http_client();
        let res = execute_with_failover(
            &client,
            &db,
            &target,
            None,
            &input,
            &FailoverPolicy::default(),
            |_| {},
        )
        .await
        .expect("Anthropic SSE 应成功");

        assert_eq!(res.content, "OK");
        assert_eq!(res.reasoning, "推理过程");
        // Anthropic 原生语义：input_tokens 不含缓存，uncached 保持 200
        assert_eq!(res.usage.uncached_input_tokens, 200);
        assert_eq!(res.usage.cache_read_tokens, 800);
        assert_eq!(res.usage.cache_write_tokens, 100);
        assert_eq!(res.usage.total_input_tokens, 1100);
        assert_eq!(res.usage.output_tokens, 40);
        assert_eq!(res.usage.total_tokens, 1140);
        // 成本: (200*3 + 800*0.3 + 100*3.75 + 40*15) / 1e6 = (600+240+375+600)/1e6 = 0.001815 USD
        assert_eq!(res.cost_usd, Some(0.001815));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn sse_stream_handles_multibyte_utf8_split_across_tcp_chunks() {
        let tmp_dir =
            std::env::temp_dir().join(format!("lucid_utf8_split_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut req_buf = vec![0u8; 4096];
                let _ = socket.read(&mut req_buf).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"【答案】B（三次握手建立连接）\"}}]}\n\n",
                    "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":20}}\n\n",
                    "data: [DONE]\n\n"
                );
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    sse.len()
                );
                let _ = socket.write_all(header.as_bytes()).await;
                // 故意按 5 字节切分，强制在 3 字节中文 UTF-8 字符中间断开 TCP 分片
                for chunk in sse.as_bytes().chunks(5) {
                    let _ = socket.write_all(chunk).await;
                    let _ = socket.flush().await;
                    tokio::time::sleep(Duration::from_millis(2)).await;
                }
            }
        });

        let target = test_target(
            "qwen",
            "Qwen",
            "openai_compatible",
            format!("http://{addr}/v1"),
            "qwen3-vl-plus",
            "",
            None,
        );
        let input = ModelCallInput {
            scenario: "crop".to_string(),
            solve_record_id: None,
            system_prompt: None,
            user_text: "识题".to_string(),
            image_data_url: None,
            max_tokens: Some(64),
            temperature: Some(0.1),
            stream: true,
        };
        let client = build_http_client();
        let res = execute_with_failover(
            &client,
            &db,
            &target,
            None,
            &input,
            &FailoverPolicy::default(),
            |_| {},
        )
        .await
        .expect("跨分片 UTF-8 SSE 必须完整解码");

        assert_eq!(res.content, "【答案】B（三次握手建立连接）");
        assert!(!res.content.contains('\u{FFFD}'));
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
