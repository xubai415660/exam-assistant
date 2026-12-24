use crate::db::Database;
use crate::models::store::{get_fx_rate, ModelPricingRow};
use crate::models::telemetry::{compute_cost, NormalizedUsage};
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone};
use rusqlite::{params, types::Value as SqlValue, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::Instant;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageQuery {
    pub range: Option<String>, // "today" | "7d" | "30d" | "this_month" | "this_year" | "all" | "custom"
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub exact_date: Option<String>,
    pub scenario: Option<String>,
    pub provider_ids: Option<Vec<String>>,
    pub model_id: Option<String>,
    pub status_group: Option<String>, // "all" | "2xx" | "4xx" | "5xx" | "timeout"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsagePreferences {
    pub fx_rate_usd_cny: f64,
    pub display_currency: String, // "CNY" | "USD"
    pub heatmap_palette: String,  // "amethyst" | "aurora" | "emerald" | "amber"
    pub monthly_budget_cny: Option<f64>,
}

impl Default for UsagePreferences {
    fn default() -> Self {
        Self {
            fx_rate_usd_cny: 7.2,
            display_currency: "CNY".to_string(),
            heatmap_palette: "amethyst".to_string(),
            monthly_budget_cny: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsagePoint {
    pub date: String,
    pub request_count: i64,
    pub success_count: i64,
    pub uncached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub total_tokens: i64,
    pub cost_usd: f64,
    pub cost_cny: f64,
    pub level: u8, // 0..=4
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeakDayInsight {
    pub date: String,
    pub tokens: i64,
    pub share_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConcentrationWindow {
    pub start_date: String,
    pub end_date: String,
    pub days: usize,
    pub tokens: i64,
    pub share_pct: f64,
    pub peak_date: String,
    pub peak_tokens: i64,
    pub peak_share_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaleRulerInfo {
    pub total_tokens: i64,
    pub log_position: f64, // 0.0..=1.0 across 100K..1B
    pub tier_label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUsageChip {
    pub provider_id: String,
    pub provider_name: String,
    pub request_count: i64,
    pub total_tokens: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsageOption {
    pub provider_id: String,
    pub model_id: String,
    pub request_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageOverview {
    pub start_date: String,
    pub end_date: String,
    pub natural_days: i64,
    pub active_days: i64,
    pub first_use_date: Option<String>,
    pub preferences: UsagePreferences,

    pub total_cost_usd: f64,
    pub total_cost_cny: f64,
    pub daily_avg_cost_usd: f64,
    pub daily_avg_cost_cny: f64,
    pub active_daily_avg_cost_usd: f64,
    pub active_daily_avg_cost_cny: f64,

    pub total_requests: i64,
    pub success_requests: i64,
    pub failed_requests: i64,
    pub backup_requests: i64,
    pub estimated_requests: i64,
    pub bank_saved_count: i64,
    pub bank_saved_est_cny: f64,

    pub uncached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub total_input_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub total_tokens: i64,
    pub cache_hit_rate: f64,

    pub today_tokens: i64,
    pub month_tokens: i64,
    pub year_tokens: i64,
    pub month_cost_cny: f64,

    pub daily: Vec<DailyUsagePoint>,
    pub top_peaks: Vec<PeakDayInsight>,
    pub concentration: Option<ConcentrationWindow>,
    pub scale_ruler: ScaleRulerInfo,
    pub available_providers: Vec<ProviderUsageChip>,
    pub available_models: Vec<ModelUsageOption>,
    pub query_elapsed_ms: u128,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBreakdownRow {
    pub key: String,
    pub label: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: Option<String>,
    pub request_count: i64,
    pub success_count: i64,
    pub failed_count: i64,
    pub backup_count: i64,
    pub success_rate: f64,
    pub uncached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub total_tokens: i64,
    pub token_share_pct: f64,
    pub cache_hit_rate: f64,
    pub cost_usd: f64,
    pub cost_cny: f64,
    pub cost_share_pct: f64,
    pub has_unpriced_logs: bool,
    pub avg_ttft_ms: Option<i64>,
    pub avg_total_ms: i64,
    pub avg_tokens_per_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogCursor {
    pub created_at: i64,
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestLogRow {
    pub id: String,
    pub solve_record_id: Option<String>,
    pub created_at: i64,
    pub local_date: String,
    pub scenario: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub reasoning_effort: String,
    pub image_detail: String,
    pub is_backup: bool,
    pub status_code: Option<i64>,
    pub status: String,
    pub uncached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub total_tokens: i64,
    pub cache_hit_rate: f64,
    pub usage_source: String,
    pub cost_usd: Option<f64>,
    pub cost_cny: Option<f64>,
    pub ttft_ms: Option<i64>,
    pub reasoning_ms: Option<i64>,
    pub total_ms: i64,
    pub tokens_per_sec: Option<f64>,
    pub error_message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLogsPage {
    pub items: Vec<ApiRequestLogRow>,
    pub total: i64,
    pub next_cursor: Option<LogCursor>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecalculateCostResult {
    pub updated_logs: usize,
    pub updated_rollups: usize,
    pub elapsed_ms: u128,
}

pub fn get_usage_preferences(db: &Database) -> UsagePreferences {
    let fx = get_fx_rate(db);
    let display_currency = db
        .get_setting("usage_display_currency")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<String>(&s).ok())
        .filter(|s| s == "USD" || s == "CNY")
        .unwrap_or_else(|| "CNY".to_string());
    let heatmap_palette = db
        .get_setting("usage_heatmap_palette")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<String>(&s).ok())
        .filter(|s| matches!(s.as_str(), "amethyst" | "aurora" | "emerald" | "amber"))
        .unwrap_or_else(|| "amethyst".to_string());
    let monthly_budget_cny = db
        .get_setting("usage_monthly_budget_cny")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Option<f64>>(&s).ok().flatten())
        .filter(|v| v.is_finite() && *v > 0.0);

    UsagePreferences {
        fx_rate_usd_cny: fx,
        display_currency,
        heatmap_palette,
        monthly_budget_cny,
    }
}

pub fn set_usage_preferences(db: &Database, prefs: &UsagePreferences) -> Result<UsagePreferences, String> {
    let fx = if prefs.fx_rate_usd_cny.is_finite() && prefs.fx_rate_usd_cny > 0.0 {
        prefs.fx_rate_usd_cny
    } else {
        7.2
    };
    let currency = if prefs.display_currency == "USD" { "USD" } else { "CNY" };
    let palette = match prefs.heatmap_palette.as_str() {
        "aurora" | "emerald" | "amber" => prefs.heatmap_palette.as_str(),
        _ => "amethyst",
    };
    let budget = prefs
        .monthly_budget_cny
        .filter(|v| v.is_finite() && *v > 0.0);

    db.set_setting("fx_rate_usd_cny", &fx.to_string())?;
    db.set_setting("usage_display_currency", &serde_json::to_string(currency).unwrap())?;
    db.set_setting("usage_heatmap_palette", &serde_json::to_string(palette).unwrap())?;
    db.set_setting("usage_monthly_budget_cny", &serde_json::to_string(&budget).unwrap())?;

    Ok(UsagePreferences {
        fx_rate_usd_cny: fx,
        display_currency: currency.to_string(),
        heatmap_palette: palette.to_string(),
        monthly_budget_cny: budget,
    })
}

fn resolve_date_bounds(
    conn: &rusqlite::Connection,
    query: &UsageQuery,
) -> (NaiveDate, NaiveDate, Option<String>) {
    let today = Local::now().date_naive();
    let first_use: Option<String> = conn
        .query_row("SELECT MIN(local_date) FROM daily_usage_rollups", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();

    let parse_d = |s: &Option<String>| {
        s.as_deref()
            .and_then(|raw| NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d").ok())
    };

    let range = query.range.as_deref().unwrap_or("30d");
    let (mut start, mut end) = match range {
        "today" => (today, today),
        "7d" => (today - Duration::days(6), today),
        "30d" => (today - Duration::days(29), today),
        "this_month" => (
            NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap_or(today),
            today,
        ),
        "this_year" => (
            NaiveDate::from_ymd_opt(today.year(), 1, 1).unwrap_or(today),
            today,
        ),
        "all" => {
            let earliest = first_use
                .as_deref()
                .and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok())
                .unwrap_or(today - Duration::days(29));
            (earliest.min(today), today)
        }
        "custom" => {
            let s = parse_d(&query.start_date).unwrap_or(today - Duration::days(29));
            let e = parse_d(&query.end_date).unwrap_or(today);
            (s, e)
        }
        _ => (today - Duration::days(29), today),
    };

    if start > end {
        std::mem::swap(&mut start, &mut end);
    }
    (start, end, first_use)
}

fn build_rollup_where(
    query: &UsageQuery,
    start_str: &str,
    end_str: &str,
) -> (String, Vec<SqlValue>) {
    let mut clauses = vec!["local_date >= ?".to_string(), "local_date <= ?".to_string()];
    let mut vals = vec![
        SqlValue::Text(start_str.to_string()),
        SqlValue::Text(end_str.to_string()),
    ];

    if let Some(sc) = query
        .scenario
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        clauses.push("scenario = ?".to_string());
        vals.push(SqlValue::Text(sc.to_string()));
    }
    if let Some(ref pids) = query.provider_ids {
        let valid: Vec<&String> = pids.iter().filter(|s| !s.trim().is_empty()).collect();
        if !valid.is_empty() {
            let placeholders = vec!["?"; valid.len()].join(", ");
            clauses.push(format!("provider_id IN ({placeholders})"));
            for p in valid {
                vals.push(SqlValue::Text(p.clone()));
            }
        }
    }
    if let Some(mid) = query
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        clauses.push("model_id = ?".to_string());
        vals.push(SqlValue::Text(mid.to_string()));
    }
    (format!("WHERE {}", clauses.join(" AND ")), vals)
}

fn build_log_where(
    query: &UsageQuery,
    start_str: &str,
    end_str: &str,
) -> (String, Vec<SqlValue>) {
    let mut clauses = Vec::new();
    let mut vals = Vec::new();

    if let Some(exact) = query
        .exact_date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        clauses.push("local_date = ?".to_string());
        vals.push(SqlValue::Text(exact.to_string()));
    } else {
        clauses.push("local_date >= ?".to_string());
        clauses.push("local_date <= ?".to_string());
        vals.push(SqlValue::Text(start_str.to_string()));
        vals.push(SqlValue::Text(end_str.to_string()));
    }

    if let Some(sc) = query
        .scenario
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        clauses.push("scenario = ?".to_string());
        vals.push(SqlValue::Text(sc.to_string()));
    }
    if let Some(ref pids) = query.provider_ids {
        let valid: Vec<&String> = pids.iter().filter(|s| !s.trim().is_empty()).collect();
        if !valid.is_empty() {
            let placeholders = vec!["?"; valid.len()].join(", ");
            clauses.push(format!("provider_id IN ({placeholders})"));
            for p in valid {
                vals.push(SqlValue::Text(p.clone()));
            }
        }
    }
    if let Some(mid) = query
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        clauses.push("model_id = ?".to_string());
        vals.push(SqlValue::Text(mid.to_string()));
    }
    if let Some(sg) = query.status_group.as_deref() {
        match sg {
            "2xx" => clauses.push("(status = 'ok' OR (status_code >= 200 AND status_code < 300))".to_string()),
            "4xx" => clauses.push("(status_code >= 400 AND status_code < 500)".to_string()),
            "5xx" => clauses.push("(status_code >= 500 AND status_code < 600)".to_string()),
            "timeout" => clauses.push("(status IN ('timeout', 'aborted') OR status_code = 0)".to_string()),
            _ => {}
        }
    }
    (format!("WHERE {}", clauses.join(" AND ")), vals)
}

/// 计算 50% 用量集中度窗口：在按日期排序的序列中寻找累计用量 >= 50% 的最短连续区间
pub fn compute_concentration_window(
    daily: &[DailyUsagePoint],
    total_tokens: i64,
) -> Option<ConcentrationWindow> {
    if total_tokens <= 0 || daily.is_empty() {
        return None;
    }
    let target = ((total_tokens as f64) * 0.5).ceil() as i64;
    let mut best: Option<(usize, usize, i64)> = None;
    let mut left = 0usize;
    let mut window_sum: i64 = 0;

    for right in 0..daily.len() {
        window_sum += daily[right].total_tokens;
        while window_sum >= target && left <= right {
            let span = right - left + 1;
            let replace = match best {
                None => true,
                Some((bl, br, bsum)) => {
                    let bspan = br - bl + 1;
                    span < bspan || (span == bspan && window_sum > bsum)
                }
            };
            if replace {
                best = Some((left, right, window_sum));
            }
            window_sum -= daily[left].total_tokens;
            left += 1;
        }
    }

    let (l, r, sum) = best?;
    let peak = daily
        .iter()
        .max_by_key(|d| d.total_tokens)
        .unwrap_or(&daily[l]);
    let share_pct = (((sum as f64) / (total_tokens as f64)) * 1000.0).round() / 10.0;
    let peak_share_pct = (((peak.total_tokens as f64) / (total_tokens as f64)) * 1000.0).round() / 10.0;

    Some(ConcentrationWindow {
        start_date: daily[l].date.clone(),
        end_date: daily[r].date.clone(),
        days: r - l + 1,
        tokens: sum,
        share_pct,
        peak_date: peak.date.clone(),
        peak_tokens: peak.total_tokens,
        peak_share_pct,
    })
}

pub fn compute_top_peaks(daily: &[DailyUsagePoint], total_tokens: i64) -> Vec<PeakDayInsight> {
    if total_tokens <= 0 {
        return Vec::new();
    }
    let mut active: Vec<&DailyUsagePoint> = daily.iter().filter(|d| d.total_tokens > 0).collect();
    active.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens).then_with(|| a.date.cmp(&b.date)));
    active
        .into_iter()
        .take(3)
        .map(|d| PeakDayInsight {
            date: d.date.clone(),
            tokens: d.total_tokens,
            share_pct: (((d.total_tokens as f64) / (total_tokens as f64)) * 1000.0).round() / 10.0,
        })
        .collect()
}

pub fn compute_scale_ruler(total_tokens: i64) -> ScaleRulerInfo {
    // 对数标尺覆盖 100K (10^5) .. 1B (10^9)
    let log_pos = if total_tokens <= 0 {
        0.0
    } else {
        let lv = (total_tokens as f64).log10();
        ((lv - 5.0) / 4.0).clamp(0.0, 1.0)
    };
    let tier = if total_tokens >= 1_000_000_000 {
        "1B+"
    } else if total_tokens >= 100_000_000 {
        "100M–1B"
    } else if total_tokens >= 10_000_000 {
        "10M–100M"
    } else if total_tokens >= 1_000_000 {
        "1M–10M"
    } else if total_tokens >= 100_000 {
        "100K–1M"
    } else {
        "< 100K"
    };
    ScaleRulerInfo {
        total_tokens,
        log_position: (log_pos * 1000.0).round() / 1000.0,
        tier_label: tier.to_string(),
    }
}

fn assign_heatmap_levels(points: &mut [DailyUsagePoint]) {
    let max_tok = points.iter().map(|p| p.total_tokens).max().unwrap_or(0);
    if max_tok <= 0 {
        return;
    }
    for p in points.iter_mut() {
        if p.total_tokens <= 0 {
            p.level = 0;
        } else {
            let ratio = (p.total_tokens as f64) / (max_tok as f64);
            p.level = if ratio >= 0.75 {
                4
            } else if ratio >= 0.45 {
                3
            } else if ratio >= 0.20 {
                2
            } else {
                1
            };
        }
    }
}

fn date_range_ms(start: NaiveDate, end: NaiveDate) -> (i64, i64) {
    let start_ts = Local
        .from_local_datetime(&start.and_hms_opt(0, 0, 0).unwrap())
        .single()
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    let end_ts = Local
        .from_local_datetime(&end.and_hms_opt(23, 59, 59).unwrap())
        .single()
        .map(|dt| dt.timestamp_millis() + 999)
        .unwrap_or(i64::MAX);
    (start_ts, end_ts)
}

pub fn get_usage_overview(db: &Database, query: &UsageQuery) -> Result<UsageOverview, String> {
    let t0 = Instant::now();
    let prefs = get_usage_preferences(db);

    db.with_conn(|conn| {
        let (start_d, end_d, first_use_date) = resolve_date_bounds(conn, query);
        let start_str = start_d.format("%Y-%m-%d").to_string();
        let end_str = end_d.format("%Y-%m-%d").to_string();
        let (rollup_where, rollup_params) = build_rollup_where(query, &start_str, &end_str);

        // 1. 从预聚合表 daily_usage_rollups 按日拉取（10万+日志下 <5ms）
        let daily_sql = format!(
            "SELECT local_date,
                    SUM(request_count), SUM(success_count),
                    SUM(uncached_input_tokens), SUM(cache_read_tokens), SUM(cache_write_tokens),
                    SUM(output_tokens), SUM(total_tokens),
                    SUM(cost_usd), SUM(cost_cny)
             FROM daily_usage_rollups
             {rollup_where}
             GROUP BY local_date
             ORDER BY local_date ASC"
        );
        let mut by_date: HashMap<String, DailyUsagePoint> = HashMap::new();
        {
            let mut stmt = conn
                .prepare(&daily_sql)
                .map_err(|e| format!("查询日汇总失败: {e}"))?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(rollup_params.iter()), |r| {
                    Ok(DailyUsagePoint {
                        date: r.get(0)?,
                        request_count: r.get(1)?,
                        success_count: r.get(2)?,
                        uncached_input_tokens: r.get(3)?,
                        cache_read_tokens: r.get(4)?,
                        cache_write_tokens: r.get(5)?,
                        output_tokens: r.get(6)?,
                        total_tokens: r.get(7)?,
                        cost_usd: r.get(8)?,
                        cost_cny: r.get(9)?,
                        level: 0,
                    })
                })
                .map_err(|e| format!("读取日汇总失败: {e}"))?;
            for item in rows {
                let pt = item.map_err(|e| e.to_string())?;
                by_date.insert(pt.date.clone(), pt);
            }
        }

        // 构造连续自然日序列（超过 400 天时仅保留有记录日+近90天以防过大，但默认区间全量补齐 0 用量日）
        let natural_days = (end_d - start_d).num_days().max(0) + 1;
        let mut daily: Vec<DailyUsagePoint> = Vec::new();
        if natural_days <= 400 {
            let mut cur = start_d;
            while cur <= end_d {
                let ds = cur.format("%Y-%m-%d").to_string();
                if let Some(pt) = by_date.remove(&ds) {
                    daily.push(pt);
                } else {
                    daily.push(DailyUsagePoint {
                        date: ds,
                        request_count: 0,
                        success_count: 0,
                        uncached_input_tokens: 0,
                        cache_read_tokens: 0,
                        cache_write_tokens: 0,
                        output_tokens: 0,
                        total_tokens: 0,
                        cost_usd: 0.0,
                        cost_cny: 0.0,
                        level: 0,
                    });
                }
                cur += Duration::days(1);
            }
        } else {
            let mut ordered: BTreeMap<String, DailyUsagePoint> = by_date.into_iter().collect();
            daily.extend(ordered.values().cloned());
            ordered.clear();
        }
        assign_heatmap_levels(&mut daily);

        let mut total_requests = 0i64;
        let mut success_requests = 0i64;
        let mut uncached_input_tokens = 0i64;
        let mut cache_read_tokens = 0i64;
        let mut cache_write_tokens = 0i64;
        let mut output_tokens = 0i64;
        let mut total_tokens = 0i64;
        let mut total_cost_usd = 0.0f64;
        let mut total_cost_cny = 0.0f64;
        let mut active_days = 0i64;

        for pt in &daily {
            if pt.request_count > 0 {
                active_days += 1;
            }
            total_requests += pt.request_count;
            success_requests += pt.success_count;
            uncached_input_tokens += pt.uncached_input_tokens;
            cache_read_tokens += pt.cache_read_tokens;
            cache_write_tokens += pt.cache_write_tokens;
            output_tokens += pt.output_tokens;
            total_tokens += pt.total_tokens;
            total_cost_usd += pt.cost_usd;
            total_cost_cny += pt.cost_cny;
        }
        let failed_requests = (total_requests - success_requests).max(0);
        let total_input_tokens = uncached_input_tokens + cache_read_tokens + cache_write_tokens;
        let cache_hit_rate = if total_input_tokens > 0 {
            (((cache_read_tokens as f64) / (total_input_tokens as f64)) * 1000.0).round() / 10.0
        } else {
            0.0
        };

        // 2. 补充统计备线数、估算数与思考推理 Token（走 local_date 索引）
        let (log_where, log_params) = build_log_where(
            &UsageQuery {
                exact_date: None,
                status_group: None,
                ..query.clone()
            },
            &start_str,
            &end_str,
        );
        let aux_sql = format!(
            "SELECT COALESCE(SUM(CASE WHEN is_backup = 1 THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN usage_source = 'estimated' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(reasoning_tokens), 0)
             FROM api_request_logs
             {log_where}"
        );
        let (backup_requests, estimated_requests, reasoning_tokens): (i64, i64, i64) = conn
            .query_row(
                &aux_sql,
                rusqlite::params_from_iter(log_params.iter()),
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0));

        // 3. 本地题库省流拦截次数（solve_records result_source IN ('bank', 'hybrid')）
        let (start_ms, end_ms) = date_range_ms(start_d, end_d);
        let bank_saved_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM solve_records
                 WHERE result_source IN ('bank', 'hybrid') AND status = 'done'
                   AND created_at >= ?1 AND created_at <= ?2",
                params![start_ms, end_ms],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let avg_cost_per_req_cny = if success_requests > 0 && total_cost_cny > 0.0 {
            total_cost_cny / (success_requests as f64)
        } else {
            0.008 // 保守估算每次识图约 0.8 分钱
        };
        let bank_saved_est_cny = ((bank_saved_count as f64) * avg_cost_per_req_cny * 10000.0).round() / 10000.0;

        // 4. 今日 / 本月 / 今年同比摘要（全库汇总表极速读取）
        let today = Local::now().date_naive();
        let today_str = today.format("%Y-%m-%d").to_string();
        let month_prefix = format!("{:04}-{:02}-%", today.year(), today.month());
        let year_prefix = format!("{:04}-%", today.year());

        let today_tokens: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(total_tokens), 0) FROM daily_usage_rollups WHERE local_date = ?1",
                params![today_str],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let (month_tokens, month_cost_cny): (i64, f64) = conn
            .query_row(
                "SELECT COALESCE(SUM(total_tokens), 0), COALESCE(SUM(cost_cny), 0.0)
                 FROM daily_usage_rollups WHERE local_date LIKE ?1",
                params![month_prefix],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0.0));
        let year_tokens: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(total_tokens), 0) FROM daily_usage_rollups WHERE local_date LIKE ?1",
                params![year_prefix],
                |r| r.get(0),
            )
            .unwrap_or(0);

        // 5. 可选供应商与模型胶囊列表（基于 rollup 表全周期）
        let mut provider_names: HashMap<String, String> = HashMap::new();
        {
            if let Ok(mut stmt) = conn.prepare("SELECT id, name FROM providers") {
                if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                    for row in rows.flatten() {
                        provider_names.insert(row.0, row.1);
                    }
                }
            }
        }
        let mut available_providers = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT provider_id, SUM(request_count), SUM(total_tokens)
                     FROM daily_usage_rollups
                     GROUP BY provider_id
                     ORDER BY SUM(total_tokens) DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let pid: String = r.get(0)?;
                    let name = provider_names
                        .get(&pid)
                        .cloned()
                        .unwrap_or_else(|| pid.clone());
                    Ok(ProviderUsageChip {
                        provider_id: pid,
                        provider_name: name,
                        request_count: r.get(1)?,
                        total_tokens: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                available_providers.push(item);
            }
        }

        let mut available_models = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT provider_id, model_id, SUM(request_count)
                     FROM daily_usage_rollups
                     GROUP BY provider_id, model_id
                     ORDER BY SUM(request_count) DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(ModelUsageOption {
                        provider_id: r.get(0)?,
                        model_id: r.get(1)?,
                        request_count: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                available_models.push(item);
            }
        }

        let top_peaks = compute_top_peaks(&daily, total_tokens);
        let concentration = compute_concentration_window(&daily, total_tokens);
        let scale_ruler = compute_scale_ruler(total_tokens);

        let nat_f = natural_days.max(1) as f64;
        let act_f = active_days.max(1) as f64;

        Ok(UsageOverview {
            start_date: start_str,
            end_date: end_str,
            natural_days,
            active_days,
            first_use_date,
            preferences: prefs,
            total_cost_usd: (total_cost_usd * 1_000_000.0).round() / 1_000_000.0,
            total_cost_cny: (total_cost_cny * 1_000_000.0).round() / 1_000_000.0,
            daily_avg_cost_usd: ((total_cost_usd / nat_f) * 1_000_000.0).round() / 1_000_000.0,
            daily_avg_cost_cny: ((total_cost_cny / nat_f) * 1_000_000.0).round() / 1_000_000.0,
            active_daily_avg_cost_usd: if active_days > 0 {
                ((total_cost_usd / act_f) * 1_000_000.0).round() / 1_000_000.0
            } else {
                0.0
            },
            active_daily_avg_cost_cny: if active_days > 0 {
                ((total_cost_cny / act_f) * 1_000_000.0).round() / 1_000_000.0
            } else {
                0.0
            },
            total_requests,
            success_requests,
            failed_requests,
            backup_requests,
            estimated_requests,
            bank_saved_count,
            bank_saved_est_cny,
            uncached_input_tokens,
            cache_read_tokens,
            cache_write_tokens,
            total_input_tokens,
            output_tokens,
            reasoning_tokens,
            total_tokens,
            cache_hit_rate,
            today_tokens,
            month_tokens,
            year_tokens,
            month_cost_cny: (month_cost_cny * 1_000_000.0).round() / 1_000_000.0,
            daily,
            top_peaks,
            concentration,
            scale_ruler,
            available_providers,
            available_models,
            query_elapsed_ms: t0.elapsed().as_millis(),
        })
    })
}

pub fn get_usage_breakdown(
    db: &Database,
    query: &UsageQuery,
    group_by: &str,
) -> Result<Vec<UsageBreakdownRow>, String> {
    let by_model = group_by == "model";

    db.with_conn(|conn| {
        let (start_d, end_d, _) = resolve_date_bounds(conn, query);
        let start_str = start_d.format("%Y-%m-%d").to_string();
        let end_str = end_d.format("%Y-%m-%d").to_string();
        let (log_where, log_params) = build_log_where(query, &start_str, &end_str);

        let sql = if by_model {
            format!(
                "SELECT provider_id, MAX(provider_name), model_id,
                        COUNT(*),
                        SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END),
                        SUM(CASE WHEN is_backup = 1 THEN 1 ELSE 0 END),
                        SUM(uncached_input_tokens),
                        SUM(cache_read_tokens),
                        SUM(cache_write_tokens),
                        SUM(output_tokens),
                        SUM(total_tokens),
                        COALESCE(SUM(cost_usd), 0.0),
                        COALESCE(SUM(cost_cny), 0.0),
                        SUM(CASE WHEN status = 'ok' AND cost_usd IS NULL THEN 1 ELSE 0 END),
                        AVG(ttft_ms),
                        CAST(AVG(total_ms) AS INTEGER),
                        AVG(tokens_per_sec)
                 FROM api_request_logs
                 {log_where}
                 GROUP BY provider_id, model_id
                 ORDER BY SUM(total_tokens) DESC, COUNT(*) DESC"
            )
        } else {
            format!(
                "SELECT provider_id, MAX(provider_name), '',
                        COUNT(*),
                        SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END),
                        SUM(CASE WHEN is_backup = 1 THEN 1 ELSE 0 END),
                        SUM(uncached_input_tokens),
                        SUM(cache_read_tokens),
                        SUM(cache_write_tokens),
                        SUM(output_tokens),
                        SUM(total_tokens),
                        COALESCE(SUM(cost_usd), 0.0),
                        COALESCE(SUM(cost_cny), 0.0),
                        SUM(CASE WHEN status = 'ok' AND cost_usd IS NULL THEN 1 ELSE 0 END),
                        AVG(ttft_ms),
                        CAST(AVG(total_ms) AS INTEGER),
                        AVG(tokens_per_sec)
                 FROM api_request_logs
                 {log_where}
                 GROUP BY provider_id
                 ORDER BY SUM(total_tokens) DESC, COUNT(*) DESC"
            )
        };

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("查询聚合排行失败: {e}"))?;
        let mut rows: Vec<UsageBreakdownRow> = stmt
            .query_map(rusqlite::params_from_iter(log_params.iter()), |r| {
                let provider_id: String = r.get(0)?;
                let provider_name: String = r.get::<_, Option<String>>(1)?.unwrap_or_else(|| provider_id.clone());
                let model_str: String = r.get(2)?;
                let req_cnt: i64 = r.get(3)?;
                let ok_cnt: i64 = r.get(4)?;
                let backup_cnt: i64 = r.get(5)?;
                let uncached: i64 = r.get(6)?;
                let cr: i64 = r.get(7)?;
                let cw: i64 = r.get(8)?;
                let out_tok: i64 = r.get(9)?;
                let tot_tok: i64 = r.get(10)?;
                let cost_usd: f64 = r.get(11)?;
                let cost_cny: f64 = r.get(12)?;
                let unpriced_cnt: i64 = r.get(13)?;
                let avg_ttft: Option<f64> = r.get(14)?;
                let avg_total: Option<i64> = r.get(15)?;
                let avg_tps: Option<f64> = r.get(16)?;

                let tot_in = uncached + cr + cw;
                let hit_rate = if tot_in > 0 {
                    (((cr as f64) / (tot_in as f64)) * 1000.0).round() / 10.0
                } else {
                    0.0
                };
                let succ_rate = if req_cnt > 0 {
                    (((ok_cnt as f64) / (req_cnt as f64)) * 1000.0).round() / 10.0
                } else {
                    0.0
                };

                Ok(UsageBreakdownRow {
                    key: if by_model {
                        format!("{provider_id}:{model_str}")
                    } else {
                        provider_id.clone()
                    },
                    label: if by_model {
                        model_str.clone()
                    } else {
                        provider_name.clone()
                    },
                    provider_id,
                    provider_name,
                    model_id: if by_model { Some(model_str) } else { None },
                    request_count: req_cnt,
                    success_count: ok_cnt,
                    failed_count: (req_cnt - ok_cnt).max(0),
                    backup_count: backup_cnt,
                    success_rate: succ_rate,
                    uncached_input_tokens: uncached,
                    cache_read_tokens: cr,
                    cache_write_tokens: cw,
                    output_tokens: out_tok,
                    total_tokens: tot_tok,
                    token_share_pct: 0.0,
                    cache_hit_rate: hit_rate,
                    cost_usd: (cost_usd * 1_000_000.0).round() / 1_000_000.0,
                    cost_cny: (cost_cny * 1_000_000.0).round() / 1_000_000.0,
                    cost_share_pct: 0.0,
                    has_unpriced_logs: unpriced_cnt > 0,
                    avg_ttft_ms: avg_ttft.map(|v| v.round() as i64),
                    avg_total_ms: avg_total.unwrap_or(0),
                    avg_tokens_per_sec: avg_tps.map(|v| (v * 10.0).round() / 10.0),
                })
            })
            .map_err(|e| format!("读取聚合排行失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("解析聚合排行失败: {e}"))?;

        let grand_tokens: i64 = rows.iter().map(|r| r.total_tokens).sum();
        let grand_cost: f64 = rows.iter().map(|r| r.cost_cny).sum();
        for row in &mut rows {
            if grand_tokens > 0 {
                row.token_share_pct =
                    (((row.total_tokens as f64) / (grand_tokens as f64)) * 1000.0).round() / 10.0;
            }
            if grand_cost > 0.0 {
                row.cost_share_pct = ((row.cost_cny / grand_cost) * 1000.0).round() / 10.0;
            }
        }
        Ok(rows)
    })
}

pub fn list_usage_logs(
    db: &Database,
    query: &UsageQuery,
    cursor: Option<LogCursor>,
    limit: usize,
) -> Result<UsageLogsPage, String> {
    let page_limit = limit.clamp(1, 500);

    db.with_conn(|conn| {
        let (start_d, end_d, _) = resolve_date_bounds(conn, query);
        let start_str = start_d.format("%Y-%m-%d").to_string();
        let end_str = end_d.format("%Y-%m-%d").to_string();
        let (base_where, base_params) = build_log_where(query, &start_str, &end_str);

        let count_sql = format!("SELECT COUNT(*) FROM api_request_logs {base_where}");
        let total: i64 = conn
            .query_row(
                &count_sql,
                rusqlite::params_from_iter(base_params.iter()),
                |r| r.get(0),
            )
            .map_err(|e| format!("统计日志总数失败: {e}"))?;

        let mut list_params = base_params.clone();
        let cursor_clause = if let Some(ref cur) = cursor {
            list_params.push(SqlValue::Integer(cur.created_at));
            list_params.push(SqlValue::Integer(cur.created_at));
            list_params.push(SqlValue::Text(cur.id.clone()));
            " AND (created_at < ? OR (created_at = ? AND id < ?))"
        } else {
            ""
        };
        list_params.push(SqlValue::Integer((page_limit + 1) as i64));

        let sql = format!(
            "SELECT id, solve_record_id, created_at, local_date, scenario,
                    provider_id, provider_name, model_id, reasoning_effort, image_detail,
                    is_backup, status_code, status,
                    uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                    output_tokens, reasoning_tokens, total_tokens, usage_source,
                    cost_usd, cost_cny, ttft_ms, reasoning_ms, total_ms,
                    tokens_per_sec, error_message
             FROM api_request_logs
             {base_where}{cursor_clause}
             ORDER BY created_at DESC, id DESC
             LIMIT ?"
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("准备请求日志查询失败: {e}"))?;
        let mut items: Vec<ApiRequestLogRow> = stmt
            .query_map(rusqlite::params_from_iter(list_params.iter()), |r| {
                let uncached: i64 = r.get(13)?;
                let cr: i64 = r.get(14)?;
                let cw: i64 = r.get(15)?;
                let tot_in = uncached + cr + cw;
                let hit_rate = if tot_in > 0 {
                    (((cr as f64) / (tot_in as f64)) * 1000.0).round() / 10.0
                } else {
                    0.0
                };
                Ok(ApiRequestLogRow {
                    id: r.get(0)?,
                    solve_record_id: r.get(1)?,
                    created_at: r.get(2)?,
                    local_date: r.get(3)?,
                    scenario: r.get(4)?,
                    provider_id: r.get(5)?,
                    provider_name: r.get(6)?,
                    model_id: r.get(7)?,
                    reasoning_effort: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    image_detail: r.get::<_, Option<String>>(9)?.unwrap_or_else(|| "auto".into()),
                    is_backup: r.get::<_, i32>(10)? != 0,
                    status_code: r.get(11)?,
                    status: r.get(12)?,
                    uncached_input_tokens: uncached,
                    cache_read_tokens: cr,
                    cache_write_tokens: cw,
                    output_tokens: r.get(16)?,
                    reasoning_tokens: r.get(17)?,
                    total_tokens: r.get(18)?,
                    cache_hit_rate: hit_rate,
                    usage_source: r.get(19)?,
                    cost_usd: r.get(20)?,
                    cost_cny: r.get(21)?,
                    ttft_ms: r.get(22)?,
                    reasoning_ms: r.get(23)?,
                    total_ms: r.get(24)?,
                    tokens_per_sec: r.get(25)?,
                    error_message: r.get::<_, Option<String>>(26)?.unwrap_or_default(),
                })
            })
            .map_err(|e| format!("查询请求日志失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("解析请求日志失败: {e}"))?;

        let has_more = items.len() > page_limit;
        if has_more {
            items.truncate(page_limit);
        }
        let next_cursor = if has_more {
            items.last().map(|last| LogCursor {
                created_at: last.created_at,
                id: last.id.clone(),
            })
        } else {
            None
        };

        Ok(UsageLogsPage {
            items,
            total,
            next_cursor,
            has_more,
        })
    })
}

/// 补录或修改模型单价后，按历史汇率快照精准回算 api_request_logs 并原子重建对应 daily_usage_rollups
pub fn recalculate_usage_cost(
    db: &Database,
    provider_id: Option<&str>,
    model_id: Option<&str>,
) -> Result<RecalculateCostResult, String> {
    let start = Instant::now();

    db.with_conn(|conn| {
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启成本回算事务失败: {e}"))?;

        // 加载目标模型最新单价映射
        let mut pricing_map: HashMap<(String, String), ModelPricingRow> = HashMap::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT provider_id, model_id, price_currency,
                            input_price_per_m, output_price_per_m,
                            cache_read_price_per_m, cache_write_price_per_m
                     FROM models",
                )
                .map_err(|e| format!("读取模型单价表失败: {e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        ModelPricingRow {
                            currency: r.get(2)?,
                            input_price_per_m: r.get(3)?,
                            output_price_per_m: r.get(4)?,
                            cache_read_price_per_m: r.get(5)?,
                            cache_write_price_per_m: r.get(6)?,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                pricing_map.insert((item.0, item.1), item.2);
            }
        }

        // 筛选需要回算的日志记录
        let mut clauses: Vec<String> = vec!["status = 'ok'".to_string()];
        let mut filter_params: Vec<SqlValue> = Vec::new();
        if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("provider_id = ?".to_string());
            filter_params.push(SqlValue::Text(pid.to_string()));
        }
        if let Some(mid) = model_id.map(str::trim).filter(|s| !s.is_empty()) {
            clauses.push("model_id = ?".to_string());
            filter_params.push(SqlValue::Text(mid.to_string()));
        }
        let where_sql = format!("WHERE {}", clauses.join(" AND "));

        type RecalcLogRow = (String, String, String, i64, i64, i64, i64, f64);
        let rows_to_update: Vec<RecalcLogRow> = {
            let select_sql = format!(
                "SELECT id, provider_id, model_id,
                        uncached_input_tokens, cache_read_tokens, cache_write_tokens, output_tokens,
                        fx_rate_usd_cny
                 FROM api_request_logs
                 {where_sql}"
            );
            let mut stmt = tx
                .prepare(&select_sql)
                .map_err(|e| format!("扫描待回算日志失败: {e}"))?;
            let mapped = stmt
                .query_map(rusqlite::params_from_iter(filter_params.iter()), |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            mapped
        };

        let mut updated_logs = 0usize;
        {
            let mut upd_stmt = tx
                .prepare("UPDATE api_request_logs SET cost_usd = ?2, cost_cny = ?3 WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            for (id, pid, mid, uncached, cr, cw, out_tok, fx) in rows_to_update {
                let pricing = pricing_map.get(&(pid, mid));
                let usage = NormalizedUsage {
                    uncached_input_tokens: uncached,
                    cache_read_tokens: cr,
                    cache_write_tokens: cw,
                    total_input_tokens: uncached + cr + cw,
                    output_tokens: out_tok,
                    reasoning_tokens: 0,
                    total_tokens: uncached + cr + cw + out_tok,
                    cache_hit_rate: 0.0,
                };
                let cost = compute_cost(&usage, pricing, fx);
                upd_stmt
                    .execute(params![id, cost.cost_usd, cost.cost_cny])
                    .map_err(|e| format!("更新日志成本失败: {e}"))?;
                updated_logs += 1;
            }
        }

        // 重建受影响范围的 daily_usage_rollups（保证 100% 与明细一致）
        let mut rollup_clauses: Vec<String> = Vec::new();
        let mut rollup_params: Vec<SqlValue> = Vec::new();
        if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
            rollup_clauses.push("provider_id = ?".to_string());
            rollup_params.push(SqlValue::Text(pid.to_string()));
        }
        if let Some(mid) = model_id.map(str::trim).filter(|s| !s.is_empty()) {
            rollup_clauses.push("model_id = ?".to_string());
            rollup_params.push(SqlValue::Text(mid.to_string()));
        }
        let rollup_where = if rollup_clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", rollup_clauses.join(" AND "))
        };

        let del_sql = format!("DELETE FROM daily_usage_rollups {rollup_where}");
        tx.execute(&del_sql, rusqlite::params_from_iter(rollup_params.iter()))
            .map_err(|e| format!("清理旧日汇总失败: {e}"))?;

        let rebuild_sql = format!(
            "INSERT INTO daily_usage_rollups (
                local_date, provider_id, model_id, scenario,
                request_count, success_count,
                uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                output_tokens, total_tokens, cost_usd, cost_cny
             )
             SELECT local_date, provider_id, model_id, scenario,
                    COUNT(*),
                    SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END),
                    SUM(uncached_input_tokens),
                    SUM(cache_read_tokens),
                    SUM(cache_write_tokens),
                    SUM(output_tokens),
                    SUM(total_tokens),
                    COALESCE(SUM(cost_usd), 0.0),
                    COALESCE(SUM(cost_cny), 0.0)
             FROM api_request_logs
             {rollup_where}
             GROUP BY local_date, provider_id, model_id, scenario"
        );
        let updated_rollups = tx
            .execute(&rebuild_sql, rusqlite::params_from_iter(rollup_params.iter()))
            .map_err(|e| format!("重建日汇总表失败: {e}"))?;

        tx.commit().map_err(|e| format!("提交成本回算事务失败: {e}"))?;

        Ok(RecalculateCostResult {
            updated_logs,
            updated_rollups,
            elapsed_ms: start.elapsed().as_millis(),
        })
    })
}

pub fn export_usage_report(
    db: &Database,
    query: &UsageQuery,
    format: &str,
    output_path: &Path,
) -> Result<usize, String> {
    let overview = get_usage_overview(db, query)?;
    let breakdown = get_usage_breakdown(db, query, "model")?;
    let logs = list_usage_logs(db, query, None, 5000)?.items;
    let count = logs.len();

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
    }

    if format.eq_ignore_ascii_case("json") {
        let payload = serde_json::json!({
            "overview": overview,
            "modelBreakdown": breakdown,
            "logs": logs,
        });
        let text = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("序列化报表 JSON 失败: {e}"))?;
        std::fs::write(output_path, text).map_err(|e| format!("写入 JSON 失败: {e}"))?;
        return Ok(count);
    }

    let mut wtr = csv::WriterBuilder::new().from_writer(Vec::new());
    wtr.write_record([
        "日期",
        "时间戳ms",
        "场景",
        "供应商",
        "模型",
        "思考档位",
        "备线",
        "状态",
        "状态码",
        "新增输入",
        "缓存读取",
        "缓存写入",
        "输出",
        "推理Tokens",
        "总Tokens",
        "命中率%",
        "来源",
        "成本USD",
        "成本CNY",
        "TTFT_ms",
        "总耗时ms",
        "速度tok_s",
    ])
    .map_err(|e| format!("写入 CSV 表头失败: {e}"))?;

    for row in &logs {
        wtr.write_record([
            row.local_date.clone(),
            row.created_at.to_string(),
            row.scenario.clone(),
            row.provider_name.clone(),
            row.model_id.clone(),
            row.reasoning_effort.clone(),
            if row.is_backup { "是" } else { "否" }.to_string(),
            row.status.clone(),
            row.status_code.map(|c| c.to_string()).unwrap_or_default(),
            row.uncached_input_tokens.to_string(),
            row.cache_read_tokens.to_string(),
            row.cache_write_tokens.to_string(),
            row.output_tokens.to_string(),
            row.reasoning_tokens.to_string(),
            row.total_tokens.to_string(),
            format!("{:.1}", row.cache_hit_rate),
            row.usage_source.clone(),
            row.cost_usd.map(|c| format!("{c:.6}")).unwrap_or_default(),
            row.cost_cny.map(|c| format!("{c:.6}")).unwrap_or_default(),
            row.ttft_ms.map(|v| v.to_string()).unwrap_or_default(),
            row.total_ms.to_string(),
            row.tokens_per_sec
                .map(|v| format!("{v:.1}"))
                .unwrap_or_default(),
        ])
        .map_err(|e| format!("写入 CSV 行失败: {e}"))?;
    }

    let bytes = wtr.into_inner().map_err(|e| format!("完成 CSV 失败: {e}"))?;
    let mut with_bom = vec![0xEF, 0xBB, 0xBF];
    with_bom.extend_from_slice(&bytes);
    std::fs::write(output_path, with_bom).map_err(|e| format!("保存 CSV 失败: {e}"))?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::store::{upsert_model, ModelUpsertPayload};
    use chrono::Utc;
    use std::collections::HashSet;

    fn make_day(date: &str, tokens: i64) -> DailyUsagePoint {
        DailyUsagePoint {
            date: date.to_string(),
            request_count: if tokens > 0 { 10 } else { 0 },
            success_count: if tokens > 0 { 10 } else { 0 },
            uncached_input_tokens: tokens / 4,
            cache_read_tokens: tokens / 2,
            cache_write_tokens: 0,
            output_tokens: tokens / 4,
            total_tokens: tokens,
            cost_usd: 0.0,
            cost_cny: 0.0,
            level: 0,
        }
    }

    #[test]
    fn concentration_window_and_top_peaks_match_spec() {
        let daily = vec![
            make_day("2026-12-01", 100),
            make_day("2026-12-02", 0),
            make_day("2026-12-03", 100),
            make_day("2026-12-04", 350),
            make_day("2026-12-05", 250),
            make_day("2026-12-06", 150),
            make_day("2026-12-07", 50),
        ];
        // 总量 1000；最短 >=500 的连续窗口是 12-04..12-05（2天，600 = 60.0%）
        let win = compute_concentration_window(&daily, 1000).unwrap();
        assert_eq!(win.start_date, "2026-12-04");
        assert_eq!(win.end_date, "2026-12-05");
        assert_eq!(win.days, 2);
        assert_eq!(win.tokens, 600);
        assert!((win.share_pct - 60.0).abs() < 0.01);
        assert_eq!(win.peak_date, "2026-12-04");
        assert!((win.peak_share_pct - 35.0).abs() < 0.01);

        let peaks = compute_top_peaks(&daily, 1000);
        assert_eq!(peaks.len(), 3);
        assert_eq!(peaks[0].date, "2026-12-04");
        assert_eq!(peaks[1].date, "2026-12-05");
        assert_eq!(peaks[2].date, "2026-12-06");

        let ruler = compute_scale_ruler(10_000_000);
        assert_eq!(ruler.tier_label, "10M–100M");
        assert!((ruler.log_position - 0.5).abs() < 0.01);
    }

    #[test]
    fn recalculate_cost_updates_logs_and_rollups_with_historical_fx() {
        let tmp = std::env::temp_dir().join(format!("lucid_m5_recalc_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp.join("lucid.db")).unwrap();
        let today = Local::now().format("%Y-%m-%d").to_string();
        let now = Utc::now().timestamp_millis();

        // 写入两条未定价日志，分别携带不同历史汇率快照 7.0 与 7.5
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO api_request_logs (
                    id, created_at, local_date, scenario, provider_id, provider_name, model_id,
                    status_code, status, uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                    output_tokens, total_tokens, usage_source, cost_usd, cost_cny, fx_rate_usd_cny, total_ms
                 ) VALUES
                 ('log-1', ?1, ?2, 'crop', 'relay', '自定义中转', 'custom-vl', 200, 'ok', 1000000, 1000000, 0, 500000, 2500000, 'exact', NULL, NULL, 7.0, 1200),
                 ('log-2', ?3, ?2, 'crop', 'relay', '自定义中转', 'custom-vl', 200, 'ok', 1000000, 0, 0, 500000, 1500000, 'exact', NULL, NULL, 7.5, 1100)",
                params![now - 1000, today, now],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();

        // 补录 USD 单价：输入 $2/1M, 输出 $8/1M, 缓存读留空(按 10% = $0.2/1M)
        upsert_model(
            &db,
            ModelUpsertPayload {
                id: None,
                provider_id: "relay".into(),
                model_id: "custom-vl".into(),
                display_name: Some("Custom VL".into()),
                supports_vision: Some(true),
                supports_reasoning: Some(false),
                context_window: None,
                price_currency: Some("USD".into()),
                input_price_per_m: Some(2.0),
                output_price_per_m: Some(8.0),
                cache_read_price_per_m: None,
                cache_write_price_per_m: None,
                is_custom: Some(true),
                enabled: Some(true),
            },
        )
        .unwrap();

        let res = recalculate_usage_cost(&db, Some("relay"), Some("custom-vl")).unwrap();
        assert_eq!(res.updated_logs, 2);
        assert_eq!(res.updated_rollups, 1);

        // log-1: (1M*2 + 1M*0.2 + 0.5M*8)/1M = $6.2 -> fx 7.0 => ¥43.4
        // log-2: (1M*2 + 0.5M*8)/1M = $6.0 -> fx 7.5 => ¥45.0
        // 合计: $12.2 / ¥88.4
        let ov = get_usage_overview(
            &db,
            &UsageQuery {
                range: Some("today".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!((ov.total_cost_usd - 12.2).abs() < 1e-4);
        assert!((ov.total_cost_cny - 88.4).abs() < 1e-4);

        // 导出 CSV & JSON 验证
        let csv_path = tmp.join("usage.csv");
        let json_path = tmp.join("usage.json");
        assert_eq!(export_usage_report(&db, &UsageQuery { range: Some("today".into()), ..Default::default() }, "csv", &csv_path).unwrap(), 2);
        assert_eq!(export_usage_report(&db, &UsageQuery { range: Some("today".into()), ..Default::default() }, "json", &json_path).unwrap(), 2);
        assert!(std::fs::read(&csv_path).unwrap().starts_with(&[0xEF, 0xBB, 0xBF]));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn benchmark_20k_logs_overview_breakdown_and_cursor_pagination() {
        let tmp = std::env::temp_dir().join(format!("lucid_m5_bench20k_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp.join("lucid.db")).unwrap();

        let today = Local::now().date_naive();
        let base_ts = Utc::now().timestamp_millis();
        let total_rows = 20_000usize;

        db.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO api_request_logs (
                            id, created_at, local_date, scenario, provider_id, provider_name, model_id,
                            reasoning_effort, is_backup, status_code, status,
                            uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                            output_tokens, reasoning_tokens, total_tokens, usage_source,
                            cost_usd, cost_cny, fx_rate_usd_cny, ttft_ms, total_ms, tokens_per_sec
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'low', ?8, ?9, ?10, ?11, ?12, 0, ?13, 0, ?14, 'exact', ?15, ?16, 7.2, 650, 1450, 72.5)",
                    )
                    .map_err(|e| e.to_string())?;

                for i in 0..total_rows {
                    let day_offset = (i % 30) as i64;
                    let date_str = (today - Duration::days(day_offset))
                        .format("%Y-%m-%d")
                        .to_string();
                    let (pid, pname, mid) = match i % 4 {
                        0 => ("qwen", "阿里云百炼", "qwen3-vl-plus"),
                        1 => ("deepseek", "DeepSeek", "deepseek-flash"),
                        2 => ("gemini", "Google Gemini", "gemini-2.5-flash"),
                        _ => ("openai", "OpenAI", "gpt-4o"),
                    };
                    let scenario = if i % 5 == 0 { "auto_watch" } else { "crop" };
                    let is_backup = if i % 20 == 0 { 1 } else { 0 };
                    let is_err = i % 50 == 0;
                    let (code, st, u_in, c_rd, out_t, cost_u, cost_c) = if is_err {
                        (429i64, "http_error", 0i64, 0i64, 0i64, 0.0f64, 0.0f64)
                    } else {
                        (200i64, "ok", 400i64, 1600i64, 200i64, 0.001f64, 0.0072f64)
                    };
                    let tot = u_in + c_rd + out_t;
                    stmt.execute(params![
                        format!("bench-{i:06}"),
                        base_ts - (i as i64) * 1000,
                        date_str,
                        scenario,
                        pid,
                        pname,
                        mid,
                        is_backup,
                        code,
                        st,
                        u_in,
                        c_rd,
                        out_t,
                        tot,
                        cost_u,
                        cost_c,
                    ])
                    .map_err(|e| e.to_string())?;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();

        // 重建 20,000 条日志的日汇总表
        let recalc = recalculate_usage_cost(&db, None, None).unwrap();
        assert_eq!(recalc.updated_logs, total_rows - total_rows / 50);

        // 1. 压测 Overview（预期远小于 300ms）
        let t_ov = Instant::now();
        let ov = get_usage_overview(
            &db,
            &UsageQuery {
                range: Some("30d".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let ov_ms = t_ov.elapsed().as_millis();
        assert_eq!(ov.total_requests, total_rows as i64);
        assert_eq!(ov.failed_requests, (total_rows / 50) as i64);
        assert_eq!(ov.success_requests, (total_rows - total_rows / 50) as i64);
        assert!((ov.cache_hit_rate - 80.0).abs() < 0.01);
        assert!(ov.concentration.is_some());
        let budget_ms: u128 = if std::env::var_os("CI").is_some() { 2500 } else { 500 };
        assert!(ov_ms < budget_ms, "20k 汇总查询耗时过长: {ov_ms}ms (budget={budget_ms}ms)");

        // 2. 压测按模型分组聚合
        let mb = get_usage_breakdown(
            &db,
            &UsageQuery {
                range: Some("30d".into()),
                ..Default::default()
            },
            "model",
        )
        .unwrap();
        assert_eq!(mb.len(), 4);
        assert_eq!(mb.iter().map(|r| r.request_count).sum::<i64>(), total_rows as i64);

        // 3. 压测游标分页连续翻页（无重复 ID、低延迟）
        let t_pg = Instant::now();
        let mut cursor = None;
        let mut seen = HashSet::new();
        for _ in 0..5 {
            let page = list_usage_logs(
                &db,
                &UsageQuery {
                    range: Some("30d".into()),
                    ..Default::default()
                },
                cursor,
                100,
            )
            .unwrap();
            assert_eq!(page.items.len(), 100);
            assert!(page.has_more);
            for row in &page.items {
                assert!(seen.insert(row.id.clone()), "游标分页出现重复行");
            }
            cursor = page.next_cursor;
        }
        assert_eq!(seen.len(), 500);
        let pg_ms = t_pg.elapsed().as_millis();
        assert!(pg_ms < budget_ms, "游标分页 5 页耗时过长: {pg_ms}ms (budget={budget_ms}ms)");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
