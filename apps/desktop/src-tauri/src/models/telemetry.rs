use crate::db::Database;
use crate::models::store::ModelPricingRow;
use chrono::{Local, Utc};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawUsage {
    pub prompt_tokens: Option<i64>,
    pub input_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub prompt_cache_hit_tokens: Option<i64>,
    pub cache_read_input_tokens: Option<i64>,
    pub cache_creation_input_tokens: Option<i64>,
    pub cached_tokens: Option<i64>,
    pub cache_creation_tokens: Option<i64>,
    pub reasoning_tokens: Option<i64>,
}

impl RawUsage {
    pub fn from_json(v: &Value) -> Option<Self> {
        if !v.is_object() {
            return None;
        }
        let u = Self {
            prompt_tokens: v.get("prompt_tokens").and_then(Value::as_i64),
            input_tokens: v.get("input_tokens").and_then(Value::as_i64),
            completion_tokens: v.get("completion_tokens").and_then(Value::as_i64),
            output_tokens: v.get("output_tokens").and_then(Value::as_i64),
            prompt_cache_hit_tokens: v.get("prompt_cache_hit_tokens").and_then(Value::as_i64),
            cache_read_input_tokens: v.get("cache_read_input_tokens").and_then(Value::as_i64),
            cache_creation_input_tokens: v
                .get("cache_creation_input_tokens")
                .and_then(Value::as_i64),
            cached_tokens: v
                .pointer("/prompt_tokens_details/cached_tokens")
                .and_then(Value::as_i64),
            cache_creation_tokens: v
                .pointer("/prompt_tokens_details/cache_creation_tokens")
                .and_then(Value::as_i64),
            reasoning_tokens: v
                .pointer("/completion_tokens_details/reasoning_tokens")
                .or_else(|| v.get("reasoning_tokens"))
                .and_then(Value::as_i64),
        };
        if u.prompt_tokens.is_some()
            || u.input_tokens.is_some()
            || u.completion_tokens.is_some()
            || u.output_tokens.is_some()
        {
            Some(u)
        } else {
            None
        }
    }

    pub fn merge_from(&mut self, other: &RawUsage) {
        if other.prompt_tokens.is_some() {
            self.prompt_tokens = other.prompt_tokens;
        }
        if other.input_tokens.is_some() {
            self.input_tokens = other.input_tokens;
        }
        if other.completion_tokens.is_some() {
            self.completion_tokens = other.completion_tokens;
        }
        if other.output_tokens.is_some() {
            self.output_tokens = other.output_tokens;
        }
        if other.prompt_cache_hit_tokens.is_some() {
            self.prompt_cache_hit_tokens = other.prompt_cache_hit_tokens;
        }
        if other.cache_read_input_tokens.is_some() {
            self.cache_read_input_tokens = other.cache_read_input_tokens;
        }
        if other.cache_creation_input_tokens.is_some() {
            self.cache_creation_input_tokens = other.cache_creation_input_tokens;
        }
        if other.cached_tokens.is_some() {
            self.cached_tokens = other.cached_tokens;
        }
        if other.cache_creation_tokens.is_some() {
            self.cache_creation_tokens = other.cache_creation_tokens;
        }
        if other.reasoning_tokens.is_some() {
            self.reasoning_tokens = other.reasoning_tokens;
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedUsage {
    pub uncached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub total_input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub total_tokens: i64,
    pub cache_hit_rate: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ComputedCost {
    pub cost_usd: Option<f64>,
    pub cost_cny: Option<f64>,
}

/// 严格对齐 PRD 5.1 与 shared-core/src/usage-metrics.ts 的 Token 归一化口径
pub fn normalize_usage(raw: &RawUsage, is_anthropic: bool) -> NormalizedUsage {
    let raw_prompt = raw.prompt_tokens.or(raw.input_tokens).unwrap_or(0).max(0);
    let cache_read = raw
        .cached_tokens
        .or(raw.prompt_cache_hit_tokens)
        .or(raw.cache_read_input_tokens)
        .unwrap_or(0)
        .max(0);
    let cache_write = raw
        .cache_creation_input_tokens
        .or(raw.cache_creation_tokens)
        .unwrap_or(0)
        .max(0);
    let output_tokens = raw
        .completion_tokens
        .or(raw.output_tokens)
        .unwrap_or(0)
        .max(0);
    let reasoning_tokens = raw.reasoning_tokens.unwrap_or(0).max(0);

    let uncached_input = if is_anthropic {
        raw_prompt
    } else {
        (raw_prompt - cache_read - cache_write).max(0)
    };
    let total_input = uncached_input + cache_read + cache_write;
    let total_tokens = total_input + output_tokens;
    let cache_hit_rate = if total_input > 0 {
        (((cache_read as f64) / (total_input as f64)) * 1000.0).round() / 10.0
    } else {
        0.0
    };

    NormalizedUsage {
        uncached_input_tokens: uncached_input,
        cache_read_tokens: cache_read,
        cache_write_tokens: cache_write,
        total_input_tokens: total_input,
        output_tokens,
        reasoning_tokens,
        total_tokens,
        cache_hit_rate,
    }
}

/// 按 PRD 5.1 估算文本 Token（中文/非 ASCII 约 1.5 token/字，英文约 0.25 token/字符）
pub fn estimate_text_tokens(text: &str) -> i64 {
    if text.trim().is_empty() {
        return 0;
    }
    let mut cjk_or_non_ascii = 0usize;
    let mut ascii_chars = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_chars += 1;
        } else {
            cjk_or_non_ascii += 1;
        }
    }
    let est = (cjk_or_non_ascii as f64) * 1.5 + (ascii_chars as f64) * 0.25;
    (est.ceil() as i64).max(1)
}

/// 服务端未返回 usage 时的降级估算
pub fn estimate_usage(
    input_text: &str,
    has_image: bool,
    image_detail: &str,
    output_text: &str,
    reasoning_text: &str,
) -> NormalizedUsage {
    let image_tokens: i64 = if !has_image {
        0
    } else {
        match image_detail {
            "low" => 85,
            "high" => 765,
            _ => 255,
        }
    };
    let uncached_input = estimate_text_tokens(input_text) + image_tokens;
    let reasoning_tokens = estimate_text_tokens(reasoning_text);
    let content_tokens = estimate_text_tokens(output_text);
    let output_tokens = content_tokens + reasoning_tokens;
    let total_tokens = uncached_input + output_tokens;

    NormalizedUsage {
        uncached_input_tokens: uncached_input,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_input_tokens: uncached_input,
        output_tokens,
        reasoning_tokens,
        total_tokens,
        cache_hit_rate: 0.0,
    }
}

fn round6(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}

/// 双币种成本快照计算：缺少输入或输出单价时返回 (None, None)
pub fn compute_cost(
    usage: &NormalizedUsage,
    pricing: Option<&ModelPricingRow>,
    fx_rate_usd_cny: f64,
) -> ComputedCost {
    let Some(p) = pricing else {
        return ComputedCost {
            cost_usd: None,
            cost_cny: None,
        };
    };
    let (Some(p_in), Some(p_out)) = (p.input_price_per_m, p.output_price_per_m) else {
        return ComputedCost {
            cost_usd: None,
            cost_cny: None,
        };
    };
    let fx = if fx_rate_usd_cny.is_finite() && fx_rate_usd_cny > 0.0 {
        fx_rate_usd_cny
    } else {
        7.2
    };
    let p_cache_read = p.cache_read_price_per_m.unwrap_or(p_in * 0.1);
    let p_cache_write = p.cache_write_price_per_m.unwrap_or(p_in);

    let native = ((usage.uncached_input_tokens as f64) * p_in
        + (usage.cache_read_tokens as f64) * p_cache_read
        + (usage.cache_write_tokens as f64) * p_cache_write
        + (usage.output_tokens as f64) * p_out)
        / 1_000_000.0;

    if p.currency.eq_ignore_ascii_case("CNY") {
        ComputedCost {
            cost_cny: Some(round6(native)),
            cost_usd: Some(round6(native / fx)),
        }
    } else {
        ComputedCost {
            cost_usd: Some(round6(native)),
            cost_cny: Some(round6(native * fx)),
        }
    }
}

/// 生成速度 tok/s（仅当流式生成时长 >= 200ms 且 output_tokens >= 10 时计算）
pub fn compute_tokens_per_sec(output_tokens: i64, stream_gen_ms: i64) -> Option<f64> {
    if output_tokens < 10 || stream_gen_ms < 200 {
        return None;
    }
    let speed = (output_tokens as f64) / ((stream_gen_ms as f64) / 1000.0);
    Some((speed * 10.0).round() / 10.0)
}

#[derive(Debug, Clone)]
pub struct ApiRequestLogInput {
    pub solve_record_id: Option<String>,
    pub scenario: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub reasoning_effort: String,
    pub image_detail: String,
    pub is_backup: bool,
    pub status_code: Option<i64>,
    pub status: String,
    pub usage: NormalizedUsage,
    pub usage_source: String,
    pub cost_usd: Option<f64>,
    pub cost_cny: Option<f64>,
    pub fx_rate_usd_cny: f64,
    pub ttft_ms: Option<i64>,
    pub reasoning_ms: Option<i64>,
    pub total_ms: i64,
    pub tokens_per_sec: Option<f64>,
    pub error_message: String,
}

/// 事务同步写入 api_request_logs 与按日预聚合表 daily_usage_rollups
pub fn record_api_request_log(db: &Database, input: &ApiRequestLogInput) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = Utc::now().timestamp_millis();
    let local_date = Local::now().format("%Y-%m-%d").to_string();
    let is_ok = if input.status == "ok" { 1i64 } else { 0i64 };
    let rollup_usd = input.cost_usd.unwrap_or(0.0);
    let rollup_cny = input.cost_cny.unwrap_or(0.0);
    let safe_error_message = crate::maintenance::redact_sensitive_text(&input.error_message);

    db.with_conn(|conn| {
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启遥测日志事务失败: {e}"))?;

        tx.execute(
            "INSERT INTO api_request_logs (
                id, solve_record_id, created_at, local_date, scenario,
                provider_id, provider_name, model_id, reasoning_effort, image_detail,
                is_backup, status_code, status,
                uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                output_tokens, reasoning_tokens, total_tokens, usage_source,
                cost_usd, cost_cny, fx_rate_usd_cny,
                ttft_ms, reasoning_ms, total_ms, tokens_per_sec, error_message
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9, ?10,
                ?11, ?12, ?13,
                ?14, ?15, ?16,
                ?17, ?18, ?19, ?20,
                ?21, ?22, ?23,
                ?24, ?25, ?26, ?27, ?28
             )",
            params![
                id,
                input.solve_record_id,
                now,
                local_date,
                input.scenario,
                input.provider_id,
                input.provider_name,
                input.model_id,
                input.reasoning_effort,
                input.image_detail,
                if input.is_backup { 1 } else { 0 },
                input.status_code,
                input.status,
                input.usage.uncached_input_tokens,
                input.usage.cache_read_tokens,
                input.usage.cache_write_tokens,
                input.usage.output_tokens,
                input.usage.reasoning_tokens,
                input.usage.total_tokens,
                input.usage_source,
                input.cost_usd,
                input.cost_cny,
                input.fx_rate_usd_cny,
                input.ttft_ms,
                input.reasoning_ms,
                input.total_ms,
                input.tokens_per_sec,
                safe_error_message,
            ],
        )
        .map_err(|e| format!("写入 api_request_logs 失败: {e}"))?;

        tx.execute(
            "INSERT INTO daily_usage_rollups (
                local_date, provider_id, model_id, scenario,
                request_count, success_count,
                uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                output_tokens, total_tokens, cost_usd, cost_cny
             ) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(local_date, provider_id, model_id, scenario) DO UPDATE SET
                request_count = request_count + 1,
                success_count = success_count + excluded.success_count,
                uncached_input_tokens = uncached_input_tokens + excluded.uncached_input_tokens,
                cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
                cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
                output_tokens = output_tokens + excluded.output_tokens,
                total_tokens = total_tokens + excluded.total_tokens,
                cost_usd = cost_usd + excluded.cost_usd,
                cost_cny = cost_cny + excluded.cost_cny",
            params![
                local_date,
                input.provider_id,
                input.model_id,
                input.scenario,
                is_ok,
                input.usage.uncached_input_tokens,
                input.usage.cache_read_tokens,
                input.usage.cache_write_tokens,
                input.usage.output_tokens,
                input.usage.total_tokens,
                rollup_usd,
                rollup_cny,
            ],
        )
        .map_err(|e| format!("更新 daily_usage_rollups 失败: {e}"))?;

        tx.commit()
            .map_err(|e| format!("提交遥测日志事务失败: {e}"))?;
        Ok(())
    })?;

    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn openai_and_deepseek_usage_normalization_subtracts_cached_tokens() {
        let openai_raw = RawUsage::from_json(&json!({
            "prompt_tokens": 1000,
            "completion_tokens": 250,
            "prompt_tokens_details": { "cached_tokens": 600 },
            "completion_tokens_details": { "reasoning_tokens": 120 }
        }))
        .unwrap();
        let norm = normalize_usage(&openai_raw, false);
        assert_eq!(norm.uncached_input_tokens, 400);
        assert_eq!(norm.cache_read_tokens, 600);
        assert_eq!(norm.cache_write_tokens, 0);
        assert_eq!(norm.total_input_tokens, 1000);
        assert_eq!(norm.output_tokens, 250);
        assert_eq!(norm.reasoning_tokens, 120);
        assert_eq!(norm.total_tokens, 1250);
        assert!((norm.cache_hit_rate - 60.0).abs() < 0.01);

        let ds_raw = RawUsage::from_json(&json!({
            "prompt_tokens": 800,
            "completion_tokens": 100,
            "prompt_cache_hit_tokens": 500
        }))
        .unwrap();
        let ds_norm = normalize_usage(&ds_raw, false);
        assert_eq!(ds_norm.uncached_input_tokens, 300);
        assert_eq!(ds_norm.cache_read_tokens, 500);
        assert_eq!(ds_norm.total_tokens, 900);
    }

    #[test]
    fn anthropic_usage_normalization_keeps_raw_input_uncached() {
        let raw = RawUsage::from_json(&json!({
            "input_tokens": 300,
            "cache_read_input_tokens": 500,
            "cache_creation_input_tokens": 200,
            "output_tokens": 150
        }))
        .unwrap();
        let norm = normalize_usage(&raw, true);
        assert_eq!(norm.uncached_input_tokens, 300);
        assert_eq!(norm.cache_read_tokens, 500);
        assert_eq!(norm.cache_write_tokens, 200);
        assert_eq!(norm.total_input_tokens, 1000);
        assert_eq!(norm.output_tokens, 150);
        assert_eq!(norm.total_tokens, 1150);
        assert!((norm.cache_hit_rate - 50.0).abs() < 0.01);
    }

    #[test]
    fn dual_currency_cost_and_unpriced_null_semantics() {
        let usage = NormalizedUsage {
            uncached_input_tokens: 1_000_000,
            cache_read_tokens: 1_000_000,
            cache_write_tokens: 500_000,
            total_input_tokens: 2_500_000,
            output_tokens: 500_000,
            reasoning_tokens: 0,
            total_tokens: 3_000_000,
            cache_hit_rate: 40.0,
        };

        // USD 显式四项单价
        let usd_pricing = ModelPricingRow {
            currency: "USD".to_string(),
            input_price_per_m: Some(3.0),
            output_price_per_m: Some(15.0),
            cache_read_price_per_m: Some(0.3),
            cache_write_price_per_m: Some(3.75),
        };
        let usd_cost = compute_cost(&usage, Some(&usd_pricing), 7.2);
        // 3.0 + 0.3 + 1.875 + 7.5 = 12.675 USD
        assert_eq!(usd_cost.cost_usd, Some(12.675));
        assert_eq!(usd_cost.cost_cny, Some(91.26));

        // CNY 缺省缓存读/写按输入 10% / 100% 估算
        let cny_pricing = ModelPricingRow {
            currency: "CNY".to_string(),
            input_price_per_m: Some(2.0),
            output_price_per_m: Some(6.0),
            cache_read_price_per_m: None,
            cache_write_price_per_m: None,
        };
        let cny_cost = compute_cost(&usage, Some(&cny_pricing), 7.2);
        // 2.0 + 0.2 + 1.0 + 3.0 = 6.2 CNY
        assert_eq!(cny_cost.cost_cny, Some(6.2));
        assert_eq!(cny_cost.cost_usd, Some(0.861111));

        // 缺少单价时必须置 NULL
        let unpriced = ModelPricingRow {
            currency: "USD".to_string(),
            input_price_per_m: None,
            output_price_per_m: Some(10.0),
            cache_read_price_per_m: None,
            cache_write_price_per_m: None,
        };
        let null_cost = compute_cost(&usage, Some(&unpriced), 7.2);
        assert_eq!(null_cost.cost_usd, None);
        assert_eq!(null_cost.cost_cny, None);
        assert_eq!(compute_cost(&usage, None, 7.2).cost_usd, None);

        // 生成速度边界校验
        assert_eq!(compute_tokens_per_sec(9, 1000), None);
        assert_eq!(compute_tokens_per_sec(50, 150), None);
        assert_eq!(compute_tokens_per_sec(50, 1000), Some(50.0));
    }

    #[test]
    fn estimated_usage_fallback_when_server_omits_usage() {
        let est = estimate_usage("请回答这道选择题", true, "low", "答案是A", "");
        assert!(est.uncached_input_tokens >= 85 + 12);
        assert!(est.output_tokens >= 5);
        assert_eq!(est.total_tokens, est.uncached_input_tokens + est.output_tokens);
    }
}
