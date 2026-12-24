use crate::vault::{delete_secret, get_secret, mask_secret, set_secret};
use chrono::Utc;
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;

pub const MIPUSH_KEYRING_ACCOUNT: &str = "mipush:app_secret";
const PUSH_URL: &str = "https://api.xmpush.xiaomi.com/v2/message/regid";
const PACKAGE_NAME: &str = "com.examassistant.receiver";
const NOTIFICATION_TTL_MS: i64 = 60_000;
const MAX_ANSWER_LENGTH: usize = 64;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiPushStoredConfig {
    pub enabled: bool,
    pub reg_id: String,
    pub channel_id: String,
    pub template_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MiPushConfigView {
    pub enabled: bool,
    pub reg_id: String,
    pub channel_id: String,
    pub template_id: String,
    pub has_secret: bool,
    pub masked_secret: String,
    pub configured: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MiPushSendResult {
    pub status: String,
    pub trace_id: String,
    pub receipt_id: String,
    pub detail: String,
}

pub fn validate_mipush_inputs(
    secret: &str,
    reg_id: &str,
    channel_id: &str,
    template_id: &str,
) -> Result<(), String> {
    if !secret.is_empty()
        && (secret.len() > 256 || !secret.bytes().all(|b| (0x21..=0x7E).contains(&b)))
    {
        return Err("MiPush AppSecret 格式无效（仅允许 1–256 位可见 ASCII 字符）。".into());
    }
    if !reg_id.is_empty()
        && (reg_id.len() < 8
            || reg_id.len() > 512
            || !reg_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '_' | '.' | '=' | '-')))
    {
        return Err("MiPush RegID 格式无效（需 8–512 位字母、数字或 +/_.=-）。".into());
    }
    let valid_id = |v: &str| {
        v.is_empty()
            || (v.len() <= 120
                && v.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
    };
    if !valid_id(channel_id) || !valid_id(template_id) {
        return Err("MiPush ChannelID / TemplateID 仅允许字母、数字、下划线与连字符。".into());
    }
    if !template_id.is_empty() && channel_id.is_empty() {
        return Err("填写 TemplateID 时必须同时填写 ChannelID（通知类别）。".into());
    }
    Ok(())
}

pub fn read_mipush_secret() -> Option<String> {
    get_secret(MIPUSH_KEYRING_ACCOUNT)
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn write_mipush_secret(secret: Option<&str>) -> Result<(), String> {
    match secret {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                delete_secret(MIPUSH_KEYRING_ACCOUNT)
            } else {
                set_secret(MIPUSH_KEYRING_ACCOUNT, trimmed)
            }
        }
        None => Ok(()),
    }
}

pub fn build_mipush_view(cfg: &MiPushStoredConfig) -> MiPushConfigView {
    let secret = read_mipush_secret();
    let has_secret = secret.is_some();
    let masked_secret = secret.as_deref().map(mask_secret).unwrap_or_default();
    let configured = cfg.enabled && has_secret && !cfg.reg_id.trim().is_empty();
    MiPushConfigView {
        enabled: cfg.enabled,
        reg_id: cfg.reg_id.clone(),
        channel_id: cfg.channel_id.clone(),
        template_id: cfg.template_id.clone(),
        has_secret,
        masked_secret,
        configured,
    }
}

fn sanitize_answer_for_band(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    // 过滤不可见控制字符与方向控制符，防止手环显示错序
    let clean: String = collapsed
        .chars()
        .filter(|c| !c.is_control() && !matches!(*c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        .collect();
    if clean.chars().count() > MAX_ANSWER_LENGTH {
        let mut s: String = clean.chars().take(MAX_ANSWER_LENGTH - 1).collect();
        s.push('…');
        s
    } else {
        clean
    }
}

pub async fn send_mipush_notification(
    cfg: &MiPushStoredConfig,
    secret: &str,
    answer: &str,
    request_id: Option<&str>,
    is_test: bool,
    generated_ms: Option<i64>,
) -> MiPushSendResult {
    let clean_answer = sanitize_answer_for_band(answer);
    if clean_answer.is_empty() || clean_answer == "···" || clean_answer == "—" {
        return MiPushSendResult {
            status: "skipped".to_string(),
            trace_id: String::new(),
            receipt_id: String::new(),
            detail: "答案为空，跳过推送".to_string(),
        };
    }

    let req_id = request_id
        .filter(|s| s.len() >= 8 && s.len() <= 64)
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());

    let mut hasher = Sha256::new();
    hasher.update(req_id.as_bytes());
    let trace_full = format!("{:x}", hasher.finalize());
    let trace_id = trace_full[..20].to_string();
    let short_trace = trace_id[..6].to_string();

    let body = if is_test {
        format!("{clean_answer} · {short_trace}")
    } else {
        clean_answer
    };

    let now_ms = Utc::now().timestamp_millis();
    let gen_ms = generated_ms
        .filter(|&t| t > 0 && t <= now_ms + 1_000)
        .unwrap_or(now_ms);
    let ttl = NOTIFICATION_TTL_MS - (now_ms - gen_ms).max(0);
    if ttl <= 0 {
        return MiPushSendResult {
            status: "expired".to_string(),
            trace_id: short_trace,
            receipt_id: String::new(),
            detail: "通知超过 60s 有效期，已跳过".to_string(),
        };
    }

    let notify_id = u32::from_str_radix(&trace_id[..8], 16).unwrap_or(1) & 0x7fff_ffff;
    let payload_json = serde_json::json!({ "resultId": trace_id }).to_string();

    let mut fields: Vec<(&str, String)> = vec![
        ("registration_id", cfg.reg_id.trim().to_string()),
        ("restricted_package_name", PACKAGE_NAME.to_string()),
        ("payload", payload_json),
        (
            "title",
            if is_test {
                "知微接收端测试".to_string()
            } else {
                "知微识题结果".to_string()
            },
        ),
        ("description", body.clone()),
        ("pass_through", "0".to_string()),
        ("time_to_live", ttl.to_string()),
        ("notify_id", notify_id.to_string()),
        ("extra.jobkey", trace_id.clone()),
        ("extra.notify_foreground", "1".to_string()),
        ("extra.notify_effect", "1".to_string()),
    ];
    if !cfg.channel_id.trim().is_empty() {
        fields.push(("extra.channel_id", cfg.channel_id.trim().to_string()));
    }
    if !cfg.template_id.trim().is_empty() {
        fields.push(("extra.template_id", cfg.template_id.trim().to_string()));
        fields.push((
            "extra.template_param",
            serde_json::json!({ "result": body }).to_string(),
        ));
    }

    let client = match reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(4))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return MiPushSendResult {
                status: "transport_error".to_string(),
                trace_id: short_trace,
                receipt_id: String::new(),
                detail: format!("创建 HTTP 客户端失败: {e}"),
            };
        }
    };

    let form_body = {
        let mut form_encoder = url::form_urlencoded::Serializer::new(String::new());
        for (k, v) in &fields {
            form_encoder.append_pair(k, v);
        }
        form_encoder.finish()
    };

    let resp = match client
        .post(PUSH_URL)
        .header("Authorization", format!("key={}", secret.trim()))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return MiPushSendResult {
                status: "transport_error".to_string(),
                trace_id: short_trace,
                receipt_id: String::new(),
                detail: format!("MiPush 网络请求失败: {e}"),
            };
        }
    };

    let status_code = resp.status();
    if !status_code.is_success() {
        return MiPushSendResult {
            status: format!("http_{}", status_code.as_u16()),
            trace_id: short_trace,
            receipt_id: String::new(),
            detail: format!("MiPush 网关返回 HTTP {}", status_code.as_u16()),
        };
    }

    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return MiPushSendResult {
            status: "invalid_response".to_string(),
            trace_id: short_trace,
            receipt_id: String::new(),
            detail: "MiPush 返回了无法解析的响应体".to_string(),
        };
    };

    let code = json.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
    let result_str = json.get("result").and_then(|v| v.as_str()).unwrap_or("");
    let receipt = json
        .get("data")
        .and_then(|d| d.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if code == 0 && result_str == "ok" {
        MiPushSendResult {
            status: "accepted".to_string(),
            trace_id: short_trace,
            receipt_id: receipt,
            detail: "已提交至小米系统推送通道".to_string(),
        }
    } else {
        let reason = json
            .get("reason")
            .or_else(|| json.get("description"))
            .and_then(|v| v.as_str())
            .unwrap_or("MiPush 拒绝了此次推送");
        MiPushSendResult {
            status: format!("provider_{code}"),
            trace_id: short_trace,
            receipt_id: receipt,
            detail: format!("MiPush 错误 ({code}): {reason}"),
        }
    }
}
