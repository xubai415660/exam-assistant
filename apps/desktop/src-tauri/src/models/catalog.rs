use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    Deepseek,
    Qwen,
    Zhipu,
    Anthropic,
    Compatible,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedModelEntry {
    pub id: String,
    pub supports_vision: Option<bool>,
    pub supports_reasoning: bool,
    pub context_window: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PricingPreset {
    pub label: &'static str,
    pub currency: &'static str,
    pub input_price_per_m: f64,
    pub output_price_per_m: f64,
    pub cache_read_price_per_m: Option<f64>,
    pub cache_write_price_per_m: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct ReasoningPlan {
    pub active: bool,
    pub params: Map<String, Value>,
}

fn scheme_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[\w+.-]+://").unwrap())
}

fn qwen_host_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$|\.maas\.aliyuncs\.com$").unwrap()
    })
}

fn trailing_endpoint_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)/(?:chat/completions|messages|models)$").unwrap())
}

fn version_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)/(?:v\d+\w*|openai)$").unwrap())
}

fn vision_hint_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(vl|vision|omni|multimodal|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo|gpt-[5-9]|gpt-\d{2}|\bo[1-9](?:[-.]|$)|gemini|claude-[3-9]|claude-(sonnet|opus|haiku)|qvq|qwen3\.[5-9]|glm-[4-9].*v|doubao.*(seed|1\.5|1\.6|2)|step-1v|internvl|pixtral|llava|minicpm-v|grok-[2-9]|kimi)",
        )
        .unwrap()
    })
}

fn utility_model_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(embedding|tts|whisper|transcribe|dall-e|moderation|rerank|bge-|sora|midjourney|flux|suno|kling|cogvideo|veo|wanx|audio-preview|realtime)",
        )
        .unwrap()
    })
}

fn reasoning_hint_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(gpt-[5-9]|gpt-\d{2}|\bo[1-9](?:[-.]|$)|reasoner|thinking|qvq|r1|gemini-2\.5|gemini-3|claude-(?:3\.7|4|sonnet-4|opus-4)|deepseek-flash|glm-5\.3)",
        )
        .unwrap()
    })
}

fn flash_glm_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^glm-5\.3-flash(?:x)?(?:-|$)").unwrap())
}

fn known_vision_true_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:deepseek-flash|deepseek-v4-flash-vision-exp)(?:$|:\w+$)").unwrap()
    })
}

fn known_vision_false_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:deepseek-(?:chat|reasoner|v3(?:[.-].*)?|r1(?:-.*)?|v4-(?:pro|flash)|pro)|glm-5(?:[.-](?:2|3|4))?(?:-air|-turbo|-plus)?|qwen-(?:turbo|plus|max)(?:-latest|-\d{4}-\d{2}-\d{2})?|gpt-3\.5(?:-.*)?)$",
        )
        .unwrap()
    })
}

fn param_reject_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(stream_options|include_usage|reasoning_effort|reasoning|enable_thinking|thinking|budget_tokens|temperature|max_tokens|vl_high_resolution_images|unsupported parameter|unknown parameter|extra_forbidden|unrecognized request argument|invalid.*effort)",
        )
        .unwrap()
    })
}

pub fn parse_endpoint(raw: &str) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = if scheme_re().is_match(trimmed) {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&normalized).ok()?;
    let scheme = parsed.scheme();
    if (scheme == "https" || scheme == "http")
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.host_str().is_some()
    {
        Some(parsed)
    } else {
        None
    }
}

pub fn provider_kind(url: &Url) -> ProviderKind {
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    if host == "api.deepseek.com" {
        return ProviderKind::Deepseek;
    }
    if qwen_host_re().is_match(&host) {
        return ProviderKind::Qwen;
    }
    if host == "open.bigmodel.cn" {
        return ProviderKind::Zhipu;
    }
    if host == "api.anthropic.com" {
        return ProviderKind::Anthropic;
    }
    ProviderKind::Compatible
}

fn base_path(url: &Url) -> String {
    let trimmed = url.path().trim_end_matches('/');
    trailing_endpoint_re().replace(trimmed, "").into_owned()
}

pub fn chat_url(endpoint: &str, protocol: &str) -> String {
    let Some(mut url) = parse_endpoint(endpoint) else {
        return String::new();
    };
    url.set_fragment(None);
    let kind = provider_kind(&url);

    if protocol == "anthropic" || kind == ProviderKind::Anthropic {
        let lower = url.path().to_ascii_lowercase();
        if lower.ends_with("/messages") || lower.ends_with("/messages/") {
            let trimmed = url.path().trim_end_matches('/').to_string();
            url.set_path(&trimmed);
            return url.to_string();
        }
        let mut base = base_path(&url);
        if base.is_empty() {
            base = "/v1".to_string();
        }
        url.set_path(&format!("{base}/messages"));
        return url.to_string();
    }

    let lower = url.path().to_ascii_lowercase();
    if lower.ends_with("/chat/completions") || lower.ends_with("/chat/completions/") {
        let trimmed = url.path().trim_end_matches('/').to_string();
        url.set_path(&trimmed);
        return url.to_string();
    }

    let mut base = base_path(&url);
    if base.is_empty() {
        base = match kind {
            ProviderKind::Deepseek => String::new(),
            ProviderKind::Qwen => "/compatible-mode/v1".to_string(),
            ProviderKind::Zhipu => "/api/paas/v4".to_string(),
            _ => "/v1".to_string(),
        };
    } else if !version_suffix_re().is_match(&base) {
        base.push_str("/v1");
    }
    url.set_path(&format!("{base}/chat/completions"));
    url.to_string()
}

pub fn models_urls(endpoint: &str, protocol: &str) -> Vec<String> {
    let Some(mut url) = parse_endpoint(endpoint) else {
        return Vec::new();
    };
    url.set_fragment(None);
    url.set_query(None);
    let base = base_path(&url);
    let kind = provider_kind(&url);

    let paths: Vec<String> = if protocol == "anthropic" || kind == ProviderKind::Anthropic {
        vec![if base.is_empty() {
            "/v1/models".to_string()
        } else {
            format!("{base}/models")
        }]
    } else {
        match kind {
            ProviderKind::Deepseek => vec!["/models".to_string()],
            ProviderKind::Qwen => vec!["/api/v1/models".to_string()],
            ProviderKind::Zhipu => vec![if base.is_empty() {
                "/api/paas/v4/models".to_string()
            } else {
                format!("{base}/models")
            }],
            _ => {
                if version_suffix_re().is_match(&base) {
                    vec![format!("{base}/models")]
                } else {
                    vec![format!("{base}/v1/models"), format!("{base}/models")]
                }
            }
        }
    };

    paths
        .into_iter()
        .map(|p| {
            let mut next = url.clone();
            next.set_path(&p);
            next.to_string()
        })
        .collect()
}

pub fn known_vision(model_id: &str) -> Option<bool> {
    if known_vision_true_re().is_match(model_id) || flash_glm_re().is_match(model_id) {
        return Some(true);
    }
    if utility_model_re().is_match(model_id) || known_vision_false_re().is_match(model_id) {
        return Some(false);
    }
    None
}

pub fn vision_hint(model_id: &str) -> bool {
    vision_hint_re().is_match(model_id)
}

pub fn reasoning_hint(model_id: &str) -> bool {
    reasoning_hint_re().is_match(model_id)
}

pub fn vision_order(model_id: &str, supports_vision: Option<bool>) -> u8 {
    match supports_vision.or_else(|| known_vision(model_id)) {
        Some(true) => 0,
        Some(false) => 3,
        None => {
            if vision_hint(model_id) {
                1
            } else {
                2
            }
        }
    }
}

pub fn is_param_reject_error(status: u16, body: &str) -> bool {
    if status != 400 && status != 422 {
        return false;
    }
    param_reject_re().is_match(body)
}

pub fn is_high_reasoning_effort(effort: &str) -> bool {
    matches!(effort.trim().to_ascii_lowercase().as_str(), "high" | "xhigh")
}

pub fn normalize_effort(effort: &str) -> &'static str {
    match effort.trim().to_ascii_lowercase().as_str() {
        "none" => "none",
        "minimal" => "minimal",
        "low" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" => "xhigh",
        _ => "",
    }
}

pub fn normalize_image_detail(detail: &str) -> &'static str {
    match detail.trim().to_ascii_lowercase().as_str() {
        "low" => "low",
        "high" => "high",
        _ => "auto",
    }
}

pub fn reasoning_for(endpoint: &str, protocol: &str, model: &str, raw_effort: &str) -> ReasoningPlan {
    let effort = normalize_effort(raw_effort);
    let url = parse_endpoint(endpoint);
    let kind = url
        .as_ref()
        .map(provider_kind)
        .unwrap_or(ProviderKind::Compatible);
    let mapped_level = match effort {
        "minimal" | "low" => Some("low"),
        "medium" | "high" => Some("high"),
        "xhigh" => Some("max"),
        _ => None,
    };

    if protocol == "anthropic" || kind == ProviderKind::Anthropic {
        let mut params = Map::new();
        let active = match effort {
            "none" => false,
            "minimal" | "low" => {
                params.insert(
                    "thinking".to_string(),
                    json!({ "type": "enabled", "budget_tokens": 1024 }),
                );
                true
            }
            "medium" => {
                params.insert(
                    "thinking".to_string(),
                    json!({ "type": "enabled", "budget_tokens": 2048 }),
                );
                true
            }
            "high" => {
                params.insert(
                    "thinking".to_string(),
                    json!({ "type": "enabled", "budget_tokens": 4096 }),
                );
                true
            }
            "xhigh" => {
                params.insert(
                    "thinking".to_string(),
                    json!({ "type": "enabled", "budget_tokens": 8192 }),
                );
                true
            }
            _ => false,
        };
        return ReasoningPlan { active, params };
    }

    match kind {
        ProviderKind::Deepseek => {
            let mut params = Map::new();
            params.insert(
                "thinking".to_string(),
                json!({ "type": if effort == "none" { "disabled" } else { "enabled" } }),
            );
            if let Some(level) = mapped_level {
                params.insert("reasoning_effort".to_string(), json!(level));
            }
            ReasoningPlan {
                active: effort != "none",
                params,
            }
        }
        ProviderKind::Qwen => {
            static QWEN_SWITCH_RE: OnceLock<Regex> = OnceLock::new();
            static QWEN_INSTRUCT_RE: OnceLock<Regex> = OnceLock::new();
            static QWEN_THINKING_RE: OnceLock<Regex> = OnceLock::new();
            static QWEN_VL_RE: OnceLock<Regex> = OnceLock::new();

            let switch_re = QWEN_SWITCH_RE
                .get_or_init(|| Regex::new(r"(?i)^qwen(?:4|3(?:-vl|\.\d)|3-omni)").unwrap());
            let instruct_re =
                QWEN_INSTRUCT_RE.get_or_init(|| Regex::new(r"(?i)-instruct(?:-|$)").unwrap());
            let thinking_re =
                QWEN_THINKING_RE.get_or_init(|| Regex::new(r"(?i)-thinking(?:-|$)").unwrap());
            let vl_re = QWEN_VL_RE.get_or_init(|| Regex::new(r"(?i)^qwen3-vl").unwrap());

            let can_switch = switch_re.is_match(model) && !instruct_re.is_match(model);
            let is_thinking_variant = thinking_re.is_match(model);
            let active = is_thinking_variant
                || (can_switch
                    && (if !effort.is_empty() {
                        effort != "none"
                    } else {
                        !vl_re.is_match(model)
                    }));
            let mut params = Map::new();
            if can_switch && !effort.is_empty() && !is_thinking_variant {
                params.insert("enable_thinking".to_string(), json!(active));
            }
            ReasoningPlan { active, params }
        }
        ProviderKind::Zhipu => {
            static GLM_ALWAYS_RE: OnceLock<Regex> = OnceLock::new();
            static GLM_CAN_RE: OnceLock<Regex> = OnceLock::new();
            static GLM_52_RE: OnceLock<Regex> = OnceLock::new();

            let always_re =
                GLM_ALWAYS_RE.get_or_init(|| Regex::new(r"(?i)^glm-(?:5\.4|5\.3)(?:$|-)").unwrap());
            let can_re =
                GLM_CAN_RE.get_or_init(|| Regex::new(r"(?i)^glm-(?:4\.[5-9]|5)").unwrap());
            let glm52_re = GLM_52_RE.get_or_init(|| Regex::new(r"(?i)^glm-5\.2(?:$|-)").unwrap());

            if !can_re.is_match(model) {
                return ReasoningPlan {
                    active: false,
                    params: Map::new(),
                };
            }
            let always_on = always_re.is_match(model);
            let active = always_on || effort != "none";
            let mut params = Map::new();
            params.insert(
                "thinking".to_string(),
                json!({ "type": if active { "enabled" } else { "disabled" } }),
            );
            if always_on {
                let always_level = if effort == "none" {
                    Some("low")
                } else {
                    mapped_level
                };
                if let Some(level) = always_level {
                    params.insert("reasoning_effort".to_string(), json!(level));
                }
            } else if glm52_re.is_match(model) && !effort.is_empty() {
                params.insert("reasoning_effort".to_string(), json!(effort));
            }
            ReasoningPlan { active, params }
        }
        _ => {
            let mut params = Map::new();
            if !effort.is_empty() {
                params.insert("reasoning_effort".to_string(), json!(effort));
            }
            ReasoningPlan {
                active: (!effort.is_empty() && effort != "none") || reasoning_hint(model),
                params,
            }
        }
    }
}

pub fn match_pricing_preset(model_id: &str) -> Option<PricingPreset> {
    let lower = model_id.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    let presets: &[(&str, PricingPreset)] = &[
        (
            "qwen3-vl-plus",
            PricingPreset {
                label: "Qwen3-VL-Plus",
                currency: "CNY",
                input_price_per_m: 2.0,
                output_price_per_m: 6.0,
                cache_read_price_per_m: Some(0.2),
                cache_write_price_per_m: None,
            },
        ),
        (
            "qwen3-vl-flash",
            PricingPreset {
                label: "Qwen3-VL-Flash",
                currency: "CNY",
                input_price_per_m: 0.3,
                output_price_per_m: 1.2,
                cache_read_price_per_m: Some(0.03),
                cache_write_price_per_m: None,
            },
        ),
        (
            "deepseek-flash",
            PricingPreset {
                label: "DeepSeek Flash",
                currency: "CNY",
                input_price_per_m: 1.0,
                output_price_per_m: 4.0,
                cache_read_price_per_m: Some(0.1),
                cache_write_price_per_m: None,
            },
        ),
        (
            "deepseek-chat",
            PricingPreset {
                label: "DeepSeek Chat",
                currency: "CNY",
                input_price_per_m: 2.0,
                output_price_per_m: 8.0,
                cache_read_price_per_m: Some(0.2),
                cache_write_price_per_m: None,
            },
        ),
        (
            "glm-5.3-flash",
            PricingPreset {
                label: "GLM-5.3-Flash",
                currency: "CNY",
                input_price_per_m: 0.5,
                output_price_per_m: 2.0,
                cache_read_price_per_m: Some(0.05),
                cache_write_price_per_m: None,
            },
        ),
        (
            "gemini-2.5-flash",
            PricingPreset {
                label: "Gemini 2.5 Flash",
                currency: "USD",
                input_price_per_m: 0.3,
                output_price_per_m: 2.5,
                cache_read_price_per_m: Some(0.03),
                cache_write_price_per_m: None,
            },
        ),
        (
            "gemini-2.5-pro",
            PricingPreset {
                label: "Gemini 2.5 Pro",
                currency: "USD",
                input_price_per_m: 1.25,
                output_price_per_m: 10.0,
                cache_read_price_per_m: Some(0.125),
                cache_write_price_per_m: None,
            },
        ),
        (
            "gpt-4o-mini",
            PricingPreset {
                label: "GPT-4o mini",
                currency: "USD",
                input_price_per_m: 0.15,
                output_price_per_m: 0.6,
                cache_read_price_per_m: Some(0.075),
                cache_write_price_per_m: None,
            },
        ),
        (
            "gpt-4o",
            PricingPreset {
                label: "GPT-4o",
                currency: "USD",
                input_price_per_m: 2.5,
                output_price_per_m: 10.0,
                cache_read_price_per_m: Some(1.25),
                cache_write_price_per_m: None,
            },
        ),
        (
            "claude-sonnet-4",
            PricingPreset {
                label: "Claude Sonnet 4",
                currency: "USD",
                input_price_per_m: 3.0,
                output_price_per_m: 15.0,
                cache_read_price_per_m: Some(0.3),
                cache_write_price_per_m: Some(3.75),
            },
        ),
    ];

    for (prefix, preset) in presets {
        if lower.starts_with(prefix) {
            return Some(preset.clone());
        }
    }
    None
}

pub fn identify_vision_from_json(item: &Value) -> Option<bool> {
    let input_arrays = [
        item.get("input_modalities"),
        item.pointer("/inference_metadata/request_modality"),
        item.pointer("/architecture/input_modalities"),
        item.pointer("/modalities/input"),
    ];
    for candidate in input_arrays.into_iter().flatten() {
        if let Some(arr) = candidate.as_array() {
            if !arr.is_empty() {
                let has_image = arr.iter().any(|v| {
                    v.as_str()
                        .map(|s| s.eq_ignore_ascii_case("image") || s.eq_ignore_ascii_case("images"))
                        .unwrap_or(false)
                });
                return Some(has_image);
            }
        }
    }
    if let Some(v) = item.get("vision").and_then(Value::as_bool) {
        return Some(v);
    }
    if let Some(caps) = item.get("capabilities").and_then(Value::as_array) {
        if caps.iter().any(|v| v.as_str() == Some("VU")) {
            return Some(true);
        }
    }
    None
}

pub fn extract_model_entries(json: &Value) -> Vec<FetchedModelEntry> {
    let candidate_lists: Vec<&Vec<Value>> = [
        json.as_array(),
        json.get("data").and_then(Value::as_array),
        json.get("models").and_then(Value::as_array),
        json.get("list").and_then(Value::as_array),
        json.pointer("/data/data").and_then(Value::as_array),
        json.pointer("/data/models").and_then(Value::as_array),
        json.pointer("/data/list").and_then(Value::as_array),
        json.get("result").and_then(Value::as_array),
        json.pointer("/output/models").and_then(Value::as_array),
    ]
    .into_iter()
    .flatten()
    .collect();

    let mut map: HashMap<String, FetchedModelEntry> = HashMap::new();
    for list in candidate_lists {
        for item in list {
            let raw_id = if let Some(s) = item.as_str() {
                s.to_string()
            } else {
                item.get("id")
                    .or_else(|| item.get("model"))
                    .or_else(|| item.get("name"))
                    .or_else(|| item.get("model_name"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            };
            let cleaned = raw_id.trim().trim_start_matches("models/").trim().to_string();
            if cleaned.is_empty() {
                continue;
            }
            let identified_vision = identify_vision_from_json(item).or_else(|| known_vision(&cleaned));
            let ctx = item
                .get("context_length")
                .or_else(|| item.get("context_window"))
                .or_else(|| item.get("max_context_length"))
                .and_then(Value::as_i64);

            map.entry(cleaned.clone())
                .and_modify(|existing| {
                    if existing.supports_vision.is_none() {
                        existing.supports_vision = identified_vision;
                    }
                    if existing.context_window.is_none() {
                        existing.context_window = ctx;
                    }
                })
                .or_insert_with(|| FetchedModelEntry {
                    supports_vision: identified_vision,
                    supports_reasoning: reasoning_hint(&cleaned),
                    context_window: ctx,
                    id: cleaned,
                });
        }
    }

    let mut entries: Vec<FetchedModelEntry> = map.into_values().collect();
    entries.sort_by(|a, b| {
        vision_order(&a.id, a.supports_vision)
            .cmp(&vision_order(&b.id, b.supports_vision))
            .then_with(|| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()))
    });
    entries
}

pub fn build_auth_headers(
    protocol: &str,
    endpoint: &str,
    api_key: &str,
    extra_headers: &HashMap<String, String>,
) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    let is_anthropic = protocol == "anthropic"
        || parse_endpoint(endpoint)
            .map(|u| provider_kind(&u) == ProviderKind::Anthropic)
            .unwrap_or(false);

    if !api_key.trim().is_empty() {
        if is_anthropic {
            let val = HeaderValue::from_str(api_key.trim())
                .map_err(|_| "API Key 包含非法请求头字符".to_string())?;
            headers.insert(HeaderName::from_static("x-api-key"), val);
            headers.insert(
                HeaderName::from_static("anthropic-version"),
                HeaderValue::from_static("2023-06-01"),
            );
        } else {
            let val = HeaderValue::from_str(&format!("Bearer {}", api_key.trim()))
                .map_err(|_| "API Key 包含非法请求头字符".to_string())?;
            headers.insert(AUTHORIZATION, val);
        }
    }

    for (k, v) in extra_headers {
        let key_trim = k.trim();
        let val_trim = v.trim();
        if key_trim.is_empty() || val_trim.is_empty() {
            continue;
        }
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(key_trim.as_bytes()),
            HeaderValue::from_str(val_trim),
        ) {
            headers.insert(name, val);
        }
    }
    Ok(headers)
}

pub async fn fetch_remote_models(
    client: &reqwest::Client,
    endpoint: &str,
    protocol: &str,
    api_key: &str,
    extra_headers: &HashMap<String, String>,
) -> Result<(String, Vec<FetchedModelEntry>), String> {
    let candidates = models_urls(endpoint, protocol);
    if candidates.is_empty() {
        return Err("接口地址格式无效，无法构建模型列表地址".to_string());
    }
    let headers = build_auth_headers(protocol, endpoint, api_key, extra_headers)?;
    let mut last_error = "无法连接到模型列表接口".to_string();

    for candidate in candidates {
        let Ok(mut url) = Url::parse(&candidate) else {
            continue;
        };
        let is_qwen = provider_kind(&url) == ProviderKind::Qwen;
        if is_qwen {
            url.query_pairs_mut().append_pair("page_size", "100");
        }

        let mut aggregated: Vec<FetchedModelEntry> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut page_no = 1usize;
        let mut succeeded = false;

        loop {
            let mut req_url = url.clone();
            if is_qwen && page_no > 1 {
                req_url
                    .query_pairs_mut()
                    .append_pair("page_no", &page_no.to_string());
            }

            let resp = match client
                .get(req_url.as_str())
                .headers(headers.clone())
                .timeout(Duration::from_secs(15))
                .send()
                .await
            {
                Ok(r) => r,
                Err(err) => {
                    last_error = format!("请求 {candidate} 失败: {err}");
                    break;
                }
            };

            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if !status.is_success() {
                last_error = extract_error_message(&text, status.as_u16());
                break;
            }

            let parsed: Value = match serde_json::from_str(&text) {
                Ok(v) => v,
                Err(_) => {
                    last_error = format!("接口返回非 JSON 响应（HTTP {}）", status.as_u16());
                    break;
                }
            };

            let entries = extract_model_entries(&parsed);
            succeeded = true;
            for entry in entries {
                if seen.insert(entry.id.clone()) {
                    aggregated.push(entry);
                }
            }

            let has_more = is_qwen
                && page_no < 5
                && parsed
                    .pointer("/output/has_more")
                    .or_else(|| parsed.get("has_more"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
            if has_more {
                page_no += 1;
            } else {
                break;
            }
        }

        if succeeded && !aggregated.is_empty() {
            aggregated.sort_by(|a, b| {
                vision_order(&a.id, a.supports_vision)
                    .cmp(&vision_order(&b.id, b.supports_vision))
                    .then_with(|| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()))
            });
            return Ok((candidate, aggregated));
        }
        if succeeded {
            last_error = "接口返回成功，但模型列表为空".to_string();
        }
    }

    Err(last_error)
}

pub fn extract_error_message(body: &str, status: u16) -> String {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        let msg = json
            .pointer("/error/message")
            .or_else(|| json.pointer("/error/msg"))
            .or_else(|| json.get("message"))
            .or_else(|| json.get("msg"))
            .or_else(|| json.get("detail"))
            .or_else(|| json.get("error"))
            .and_then(Value::as_str);
        if let Some(m) = msg {
            let trimmed = m.trim();
            if !trimmed.is_empty() {
                return format!("HTTP {status}: {}", truncate_chars(trimmed, 220));
            }
        }
    }
    let clean = body.trim();
    if clean.is_empty() {
        format!("HTTP {status}")
    } else {
        format!("HTTP {status}: {}", truncate_chars(clean, 220))
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out: String = s.chars().take(max_chars).collect();
    if s.chars().count() > max_chars {
        out.push('…');
    }
    out
}
