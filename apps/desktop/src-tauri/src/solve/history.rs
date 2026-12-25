use crate::capture::read_capture_as_data_url;
use crate::capture::resolve_safe_capture_path;
use crate::db::Database;
use crate::solve::layout::BankHitRecord;
use chrono::{DateTime, Local, Utc};
use rusqlite::{params, types::Value as SqlValue, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveRequestLogBrief {
    pub id: String,
    pub created_at: i64,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub reasoning_effort: String,
    pub is_backup: bool,
    pub status_code: Option<i64>,
    pub status: String,
    pub uncached_input_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub output_tokens: i64,
    pub reasoning_tokens: i64,
    pub total_tokens: i64,
    pub usage_source: String,
    pub cost_usd: Option<f64>,
    pub cost_cny: Option<f64>,
    pub ttft_ms: Option<i64>,
    pub reasoning_ms: Option<i64>,
    pub total_ms: i64,
    pub tokens_per_sec: Option<f64>,
    pub error_message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveRecordSummary {
    pub id: String,
    pub created_at: i64,
    pub trigger_source: String,
    pub layout: String,
    pub result_source: String,
    pub status: String,
    pub screenshot_path: Option<String>,
    pub thumb_path: Option<String>,
    pub qtype: String,
    pub question_text: String,
    pub options: Vec<String>,
    pub answer: String,
    pub reason: String,
    pub bank_hits: Vec<BankHitRecord>,
    pub display_model: String,
    pub used_backup: bool,
    pub total_duration_ms: i64,
    pub is_favorite: bool,
    pub is_wrong: bool,
    pub mastery_status: String,
    pub user_note: String,
    pub total_tokens: i64,
    pub cost_usd: Option<f64>,
    pub cost_cny: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveRecordDetail {
    #[serde(flatten)]
    pub summary: SolveRecordSummary,
    pub ocr_text: String,
    pub raw_output: String,
    pub image_dhash: Option<String>,
    pub screenshot_data_url: Option<String>,
    pub thumb_data_url: Option<String>,
    pub request_logs: Vec<SolveRequestLogBrief>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFilter {
    pub keyword: Option<String>,
    pub result_source: Option<String>,
    pub qtype: Option<String>,
    pub time_range: Option<String>, // "today" | "7d" | "30d" | "all"
    pub favorite_only: Option<bool>,
    pub wrong_only: Option<bool>,
    pub mastery_status: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPageResult {
    pub items: Vec<SolveRecordSummary>,
    pub total: i64,
    pub page: usize,
    pub page_size: usize,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPatch {
    pub is_favorite: Option<bool>,
    pub is_wrong: Option<bool>,
    pub mastery_status: Option<String>,
    pub user_note: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingSolveInsert {
    pub id: String,
    pub trigger_source: String,
    pub layout: String,
    pub screenshot_path: Option<String>,
    pub thumb_path: Option<String>,
    pub image_dhash: Option<String>,
    pub ocr_text: String,
}

#[derive(Debug, Clone)]
pub struct FinalizeSolveUpdate {
    pub id: String,
    pub layout: String,
    pub result_source: String,
    pub status: String,
    pub ocr_text: String,
    pub qtype: String,
    pub question_text: String,
    pub options: Vec<String>,
    pub answer: String,
    pub reason: String,
    pub raw_output: String,
    pub bank_hits: Vec<BankHitRecord>,
    pub display_model: String,
    pub used_backup: bool,
    pub total_duration_ms: i64,
}

pub fn insert_pending_solve_record(db: &Database, input: &PendingSolveInsert) -> Result<(), String> {
    let now = Utc::now().timestamp_millis();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO solve_records (
                id, created_at, trigger_source, layout, result_source, status,
                screenshot_path, thumb_path, image_dhash, ocr_text
             ) VALUES (?1, ?2, ?3, ?4, 'model', 'loading', ?5, ?6, ?7, ?8)",
            params![
                input.id,
                now,
                input.trigger_source,
                input.layout,
                input.screenshot_path,
                input.thumb_path,
                input.image_dhash,
                input.ocr_text,
            ],
        )
        .map_err(|e| format!("创建识题记录失败: {e}"))?;
        Ok(())
    })
}

pub fn finalize_solve_record(db: &Database, upd: &FinalizeSolveUpdate) -> Result<(), String> {
    let options_json = serde_json::to_string(&upd.options).unwrap_or_else(|_| "[]".into());
    let bank_hits_json = serde_json::to_string(&upd.bank_hits).unwrap_or_else(|_| "[]".into());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE solve_records
             SET layout = ?2,
                 result_source = ?3,
                 status = ?4,
                 ocr_text = ?5,
                 qtype = ?6,
                 question_text = ?7,
                 options_json = ?8,
                 answer = ?9,
                 reason = ?10,
                 raw_output = ?11,
                 bank_hits_json = ?12,
                 display_model = ?13,
                 used_backup = ?14,
                 total_duration_ms = ?15
             WHERE id = ?1",
            params![
                upd.id,
                upd.layout,
                upd.result_source,
                upd.status,
                upd.ocr_text,
                upd.qtype,
                upd.question_text,
                options_json,
                upd.answer,
                upd.reason,
                upd.raw_output,
                bank_hits_json,
                upd.display_model,
                if upd.used_backup { 1 } else { 0 },
                upd.total_duration_ms,
            ],
        )
        .map_err(|e| format!("更新识题记录终态失败: {e}"))?;
        Ok(())
    })
}

/// 混合识题合并后局部更新答案与题库命中，保留既有 `ocr_text`（及 FTS 索引）与 `raw_output`。
#[allow(clippy::too_many_arguments)]
pub fn patch_solve_record_hybrid_merge(
    db: &Database,
    id: &str,
    layout: &str,
    result_source: &str,
    qtype: &str,
    answer: &str,
    reason: &str,
    bank_hits: &[BankHitRecord],
    display_model: &str,
) -> Result<(), String> {
    let bank_hits_json = serde_json::to_string(bank_hits).unwrap_or_else(|_| "[]".into());
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE solve_records
             SET layout = ?2,
                 result_source = ?3,
                 qtype = ?4,
                 answer = ?5,
                 reason = ?6,
                 bank_hits_json = ?7,
                 display_model = ?8
             WHERE id = ?1",
            params![
                id,
                layout,
                result_source,
                qtype,
                answer,
                reason,
                bank_hits_json,
                display_model,
            ],
        )
        .map_err(|e| format!("更新混合合并识题记录失败: {e}"))?;
        Ok(())
    })
}

fn sanitize_fts_query(raw: &str) -> String {
    let cleaned = raw.replace('"', "").trim().to_string();
    if cleaned.is_empty() {
        String::new()
    } else {
        format!("\"{cleaned}\"")
    }
}

fn map_summary_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SolveRecordSummary> {
    let options_raw: String = row.get::<_, Option<String>>(9)?.unwrap_or_else(|| "[]".into());
    let hits_raw: String = row.get::<_, Option<String>>(12)?.unwrap_or_else(|| "[]".into());
    let options: Vec<String> = serde_json::from_str(&options_raw).unwrap_or_default();
    let bank_hits: Vec<BankHitRecord> = serde_json::from_str(&hits_raw).unwrap_or_default();

    Ok(SolveRecordSummary {
        id: row.get(0)?,
        created_at: row.get(1)?,
        trigger_source: row.get(2)?,
        layout: row.get(3)?,
        result_source: row.get(4)?,
        status: row.get(5)?,
        screenshot_path: row.get(6)?,
        thumb_path: row.get(7)?,
        qtype: row.get::<_, Option<String>>(8)?.unwrap_or_default(),
        question_text: row.get::<_, Option<String>>(10)?.unwrap_or_default(),
        options,
        answer: row.get::<_, Option<String>>(11)?.unwrap_or_default(),
        reason: row.get::<_, Option<String>>(13)?.unwrap_or_default(),
        bank_hits,
        display_model: row.get::<_, Option<String>>(14)?.unwrap_or_default(),
        used_backup: row.get::<_, i32>(15)? != 0,
        total_duration_ms: row.get(16)?,
        is_favorite: row.get::<_, i32>(17)? != 0,
        is_wrong: row.get::<_, i32>(18)? != 0,
        mastery_status: row.get::<_, Option<String>>(19)?.unwrap_or_else(|| "unreviewed".into()),
        user_note: row.get::<_, Option<String>>(20)?.unwrap_or_default(),
        total_tokens: row.get::<_, Option<i64>>(21)?.unwrap_or(0),
        cost_usd: row.get(22)?,
        cost_cny: row.get(23)?,
    })
}

fn build_filter_clause(filter: &HistoryFilter) -> (String, String, Vec<SqlValue>) {
    let kw = filter
        .keyword
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let use_fts = kw.map(|k| k.chars().count() >= 3).unwrap_or(false);
    let join_sql = if use_fts {
        "JOIN solve_records_fts f ON r.rowid = f.rowid".to_string()
    } else {
        String::new()
    };

    let mut clauses: Vec<String> = vec!["r.status != 'loading'".to_string()];
    let mut bind_vals: Vec<SqlValue> = Vec::new();

    if let Some(k) = kw {
        if use_fts {
            clauses.push("solve_records_fts MATCH ?".to_string());
            bind_vals.push(SqlValue::Text(sanitize_fts_query(k)));
        } else {
            let pat = format!("%{k}%");
            clauses.push(
                "(r.question_text LIKE ? OR r.answer LIKE ? OR r.reason LIKE ? OR r.ocr_text LIKE ? OR r.user_note LIKE ?)"
                    .to_string(),
            );
            for _ in 0..5 {
                bind_vals.push(SqlValue::Text(pat.clone()));
            }
        }
    }

    if let Some(src) = filter
        .result_source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        clauses.push("r.result_source = ?".to_string());
        bind_vals.push(SqlValue::Text(src.to_string()));
    }

    if let Some(qt) = filter
        .qtype
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        if qt == "多题" {
            clauses.push("(r.layout = 'multi' OR r.qtype LIKE '%多题%')".to_string());
        } else {
            clauses.push("r.qtype = ?".to_string());
            bind_vals.push(SqlValue::Text(qt.to_string()));
        }
    }

    if let Some(range) = filter.time_range.as_deref() {
        let now = Utc::now().timestamp_millis();
        let cutoff = match range {
            "today" => {
                let local_now = Local::now();
                let start_of_day = local_now
                    .date_naive()
                    .and_hms_opt(0, 0, 0)
                    .and_then(|dt| dt.and_local_timezone(Local).single())
                    .map(|dt| dt.timestamp_millis())
                    .unwrap_or(now - 86_400_000);
                Some(start_of_day)
            }
            "7d" => Some(now - 7 * 86_400_000),
            "30d" => Some(now - 30 * 86_400_000),
            _ => None,
        };
        if let Some(ts) = cutoff {
            clauses.push("r.created_at >= ?".to_string());
            bind_vals.push(SqlValue::Integer(ts));
        }
    }

    if filter.favorite_only.unwrap_or(false) {
        clauses.push("r.is_favorite = 1".to_string());
    }
    if filter.wrong_only.unwrap_or(false) {
        clauses.push("r.is_wrong = 1".to_string());
    }
    if let Some(ms) = filter
        .mastery_status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        clauses.push("r.mastery_status = ?".to_string());
        bind_vals.push(SqlValue::Text(ms.to_string()));
    }

    let where_sql = format!("WHERE {}", clauses.join(" AND "));
    (join_sql, where_sql, bind_vals)
}

pub fn list_solve_records(
    db: &Database,
    filter: &HistoryFilter,
    page: usize,
    page_size: usize,
) -> Result<HistoryPageResult, String> {
    let limit = page_size.clamp(1, 200);
    let offset = page * limit;
    let (join_sql, where_sql, bind_vals) = build_filter_clause(filter);

    db.with_conn(|conn| {
        let count_sql = format!("SELECT COUNT(*) FROM solve_records r {join_sql} {where_sql}");
        let total: i64 = conn
            .query_row(
                &count_sql,
                rusqlite::params_from_iter(bind_vals.iter()),
                |r| r.get(0),
            )
            .map_err(|e| format!("统计识题记录总数失败: {e}"))?;

        let list_sql = format!(
            "SELECT r.id, r.created_at, r.trigger_source, r.layout, r.result_source, r.status,
                    r.screenshot_path, r.thumb_path, r.qtype, r.options_json, r.question_text,
                    r.answer, r.bank_hits_json, r.reason, r.display_model, r.used_backup,
                    r.total_duration_ms, r.is_favorite, r.is_wrong, r.mastery_status, r.user_note,
                    COALESCE((SELECT SUM(l.total_tokens) FROM api_request_logs l WHERE l.solve_record_id = r.id), 0) AS total_tokens,
                    (SELECT SUM(l.cost_usd) FROM api_request_logs l WHERE l.solve_record_id = r.id AND l.cost_usd IS NOT NULL) AS cost_usd,
                    (SELECT SUM(l.cost_cny) FROM api_request_logs l WHERE l.solve_record_id = r.id AND l.cost_cny IS NOT NULL) AS cost_cny
             FROM solve_records r
             {join_sql}
             {where_sql}
             ORDER BY r.created_at DESC, r.rowid DESC
             LIMIT ? OFFSET ?"
        );

        let mut list_params = bind_vals.clone();
        list_params.push(SqlValue::Integer(limit as i64));
        list_params.push(SqlValue::Integer(offset as i64));

        let mut stmt = conn
            .prepare(&list_sql)
            .map_err(|e| format!("准备识题记录查询失败: {e}"))?;
        let items = stmt
            .query_map(rusqlite::params_from_iter(list_params.iter()), map_summary_row)
            .map_err(|e| format!("查询识题记录失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("解析识题记录失败: {e}"))?;

        Ok(HistoryPageResult {
            items,
            total,
            page,
            page_size: limit,
        })
    })
}

pub fn get_solve_record_detail(
    db: &Database,
    app_data_dir: &Path,
    id: &str,
) -> Result<SolveRecordDetail, String> {
    let (summary, ocr_text, raw_output, image_dhash, request_logs) = db.with_conn(|conn| {
        let row_opt = conn
            .query_row(
                "SELECT r.id, r.created_at, r.trigger_source, r.layout, r.result_source, r.status,
                        r.screenshot_path, r.thumb_path, r.qtype, r.options_json, r.question_text,
                        r.answer, r.bank_hits_json, r.reason, r.display_model, r.used_backup,
                        r.total_duration_ms, r.is_favorite, r.is_wrong, r.mastery_status, r.user_note,
                        COALESCE((SELECT SUM(l.total_tokens) FROM api_request_logs l WHERE l.solve_record_id = r.id), 0),
                        (SELECT SUM(l.cost_usd) FROM api_request_logs l WHERE l.solve_record_id = r.id AND l.cost_usd IS NOT NULL),
                        (SELECT SUM(l.cost_cny) FROM api_request_logs l WHERE l.solve_record_id = r.id AND l.cost_cny IS NOT NULL),
                        r.ocr_text, r.raw_output, r.image_dhash
                 FROM solve_records r
                 WHERE r.id = ?1",
                params![id],
                |row| {
                    let sum = map_summary_row(row)?;
                    let ocr: String = row.get::<_, Option<String>>(24)?.unwrap_or_default();
                    let raw: String = row.get::<_, Option<String>>(25)?.unwrap_or_default();
                    let dhash: Option<String> = row.get(26)?;
                    Ok((sum, ocr, raw, dhash))
                },
            )
            .optional()
            .map_err(|e| format!("读取识题详情失败: {e}"))?;

        let Some((summary, ocr_text, raw_output, image_dhash)) = row_opt else {
            return Err(format!("识题记录不存在: {id}"));
        };

        let mut stmt = conn
            .prepare(
                "SELECT id, created_at, provider_id, provider_name, model_id, reasoning_effort,
                        is_backup, status_code, status,
                        uncached_input_tokens, cache_read_tokens, cache_write_tokens,
                        output_tokens, reasoning_tokens, total_tokens, usage_source,
                        cost_usd, cost_cny, ttft_ms, reasoning_ms, total_ms,
                        tokens_per_sec, error_message
                 FROM api_request_logs
                 WHERE solve_record_id = ?1
                 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|e| format!("查询关联请求日志失败: {e}"))?;

        let logs = stmt
            .query_map(params![id], |r| {
                Ok(SolveRequestLogBrief {
                    id: r.get(0)?,
                    created_at: r.get(1)?,
                    provider_id: r.get(2)?,
                    provider_name: r.get(3)?,
                    model_id: r.get(4)?,
                    reasoning_effort: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    is_backup: r.get::<_, i32>(6)? != 0,
                    status_code: r.get(7)?,
                    status: r.get(8)?,
                    uncached_input_tokens: r.get(9)?,
                    cache_read_tokens: r.get(10)?,
                    cache_write_tokens: r.get(11)?,
                    output_tokens: r.get(12)?,
                    reasoning_tokens: r.get(13)?,
                    total_tokens: r.get(14)?,
                    usage_source: r.get(15)?,
                    cost_usd: r.get(16)?,
                    cost_cny: r.get(17)?,
                    ttft_ms: r.get(18)?,
                    reasoning_ms: r.get(19)?,
                    total_ms: r.get(20)?,
                    tokens_per_sec: r.get(21)?,
                    error_message: r.get::<_, Option<String>>(22)?.unwrap_or_default(),
                })
            })
            .map_err(|e| format!("读取关联日志失败: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("解析关联日志失败: {e}"))?;

        Ok((summary, ocr_text, raw_output, image_dhash, logs))
    })?;

    let screenshot_data_url = summary
        .screenshot_path
        .as_deref()
        .and_then(|p| read_capture_as_data_url(app_data_dir, p).ok());
    let thumb_data_url = summary
        .thumb_path
        .as_deref()
        .and_then(|p| read_capture_as_data_url(app_data_dir, p).ok());

    Ok(SolveRecordDetail {
        summary,
        ocr_text,
        raw_output,
        image_dhash,
        screenshot_data_url,
        thumb_data_url,
        request_logs,
    })
}

pub fn update_solve_review(db: &Database, id: &str, patch: &ReviewPatch) -> Result<SolveRecordSummary, String> {
    let mastery = patch.mastery_status.as_deref().map(|s| match s {
        "reviewing" => "reviewing",
        "mastered" => "mastered",
        _ => "unreviewed",
    });

    db.with_conn(|conn| {
        let affected = conn
            .execute(
                "UPDATE solve_records
                 SET is_favorite = COALESCE(?2, is_favorite),
                     is_wrong = COALESCE(?3, is_wrong),
                     mastery_status = COALESCE(?4, mastery_status),
                     user_note = COALESCE(?5, user_note)
                 WHERE id = ?1",
                params![
                    id,
                    patch.is_favorite.map(|b| if b { 1 } else { 0 }),
                    patch.is_wrong.map(|b| if b { 1 } else { 0 }),
                    mastery,
                    patch.user_note,
                ],
            )
            .map_err(|e| format!("更新复盘属性失败: {e}"))?;
        if affected == 0 {
            return Err(format!("识题记录不存在: {id}"));
        }

        conn.query_row(
            "SELECT r.id, r.created_at, r.trigger_source, r.layout, r.result_source, r.status,
                    r.screenshot_path, r.thumb_path, r.qtype, r.options_json, r.question_text,
                    r.answer, r.bank_hits_json, r.reason, r.display_model, r.used_backup,
                    r.total_duration_ms, r.is_favorite, r.is_wrong, r.mastery_status, r.user_note,
                    COALESCE((SELECT SUM(l.total_tokens) FROM api_request_logs l WHERE l.solve_record_id = r.id), 0),
                    (SELECT SUM(l.cost_usd) FROM api_request_logs l WHERE l.solve_record_id = r.id AND l.cost_usd IS NOT NULL),
                    (SELECT SUM(l.cost_cny) FROM api_request_logs l WHERE l.solve_record_id = r.id AND l.cost_cny IS NOT NULL)
             FROM solve_records r WHERE r.id = ?1",
            params![id],
            map_summary_row,
        )
        .map_err(|e| format!("读回识题记录失败: {e}"))
    })
}

pub fn delete_solve_record(db: &Database, app_data_dir: &Path, id: &str) -> Result<(), String> {
    let paths: Option<(Option<String>, Option<String>)> = db.with_conn(|conn| {
        let p = conn
            .query_row(
                "SELECT screenshot_path, thumb_path FROM solve_records WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM solve_records WHERE id = ?1", params![id])
            .map_err(|e| format!("删除识题记录失败: {e}"))?;
        Ok(p)
    })?;

    if let Some((shot, thumb)) = paths {
        for rel in [shot, thumb].into_iter().flatten() {
            if let Ok(abs) = resolve_safe_capture_path(app_data_dir, &rel) {
                let _ = std::fs::remove_file(abs);
            }
        }
    }
    Ok(())
}

/// 清理超过指定天数的原图文件（保留结构化题目与答案记录）
pub fn cleanup_old_captures(
    db: &Database,
    app_data_dir: &Path,
    older_than_days: i64,
) -> Result<usize, String> {
    let cutoff = if older_than_days <= 0 {
        Utc::now().timestamp_millis() + 1000
    } else {
        Utc::now().timestamp_millis() - older_than_days * 86_400_000
    };

    let targets: Vec<(String, Option<String>, Option<String>)> = db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, screenshot_path, thumb_path FROM solve_records
                 WHERE created_at <= ?1 AND (screenshot_path IS NOT NULL OR thumb_path IS NOT NULL)",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![cutoff], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    })?;

    let mut removed = 0usize;
    for (id, shot, thumb) in &targets {
        for rel in [shot.as_deref(), thumb.as_deref()].into_iter().flatten() {
            if let Ok(abs) = resolve_safe_capture_path(app_data_dir, rel) {
                if std::fs::remove_file(abs).is_ok() {
                    removed += 1;
                }
            }
        }
        let _ = db.with_conn(|conn| {
            conn.execute(
                "UPDATE solve_records SET screenshot_path = NULL, thumb_path = NULL WHERE id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        });
    }
    Ok(removed)
}

fn format_local_time(ts_ms: i64) -> String {
    DateTime::from_timestamp_millis(ts_ms)
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_else(|| ts_ms.to_string())
}

/// 导出识题记录为 Markdown / JSON / CSV
pub fn export_solve_records(
    db: &Database,
    filter: &HistoryFilter,
    format: &str,
    output_path: &Path,
) -> Result<usize, String> {
    let page = list_solve_records(db, filter, 0, 2000)?;
    let items = page.items;
    let count = items.len();

    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
    }

    match format.trim().to_ascii_lowercase().as_str() {
        "json" => {
            let json = serde_json::to_string_pretty(&items)
                .map_err(|e| format!("序列化 JSON 失败: {e}"))?;
            std::fs::write(output_path, json).map_err(|e| format!("写入 JSON 失败: {e}"))?;
        }
        "csv" => {
            let mut wtr = csv::WriterBuilder::new().from_writer(Vec::new());
            wtr.write_record([
                "时间",
                "来源",
                "模型",
                "题型",
                "答案",
                "题目",
                "解析",
                "收藏",
                "错题",
                "掌握度",
                "笔记",
                "耗时ms",
                "Tokens",
                "成本CNY",
            ])
            .map_err(|e| format!("写入 CSV 表头失败: {e}"))?;
            for item in &items {
                wtr.write_record([
                    format_local_time(item.created_at),
                    item.result_source.clone(),
                    item.display_model.clone(),
                    item.qtype.clone(),
                    item.answer.clone(),
                    item.question_text.clone(),
                    item.reason.clone(),
                    if item.is_favorite { "是" } else { "否" }.to_string(),
                    if item.is_wrong { "是" } else { "否" }.to_string(),
                    item.mastery_status.clone(),
                    item.user_note.clone(),
                    item.total_duration_ms.to_string(),
                    item.total_tokens.to_string(),
                    item.cost_cny
                        .map(|c| format!("{c:.6}"))
                        .unwrap_or_default(),
                ])
                .map_err(|e| format!("写入 CSV 行失败: {e}"))?;
            }
            let bytes = wtr.into_inner().map_err(|e| format!("完成 CSV 写入失败: {e}"))?;
            let mut with_bom = vec![0xEF, 0xBB, 0xBF];
            with_bom.extend_from_slice(&bytes);
            std::fs::write(output_path, with_bom).map_err(|e| format!("保存 CSV 文件失败: {e}"))?;
        }
        _ => {
            let mut md = String::from("# 知微 · Lucid 识题复盘笔记\n\n");
            md.push_str(&format!(
                "> 导出时间：{} · 共 {} 条记录\n\n",
                Local::now().format("%Y-%m-%d %H:%M:%S"),
                count
            ));
            for (idx, item) in items.iter().enumerate() {
                let badges = [
                    if item.is_wrong { "[错题]" } else { "" },
                    if item.is_favorite { "[收藏]" } else { "" },
                ]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ");

                md.push_str(&format!(
                    "## {}. {} {}（{}）\n\n",
                    idx + 1,
                    if item.qtype.is_empty() { "题目" } else { &item.qtype },
                    badges,
                    format_local_time(item.created_at)
                ));
                md.push_str(&format!(
                    "- **答案**：`{}`\n- **来源**：{} · {} · {}ms · {} Tokens\n",
                    item.answer,
                    item.result_source,
                    item.display_model,
                    item.total_duration_ms,
                    item.total_tokens
                ));
                if !item.question_text.trim().is_empty() {
                    md.push_str(&format!("\n**题干**\n\n{}\n", item.question_text.trim()));
                }
                if !item.options.is_empty() {
                    md.push_str("\n**选项**\n\n");
                    for (oi, opt) in item.options.iter().enumerate() {
                        let letter = char::from(b'A' + (oi as u8).min(25));
                        md.push_str(&format!("- {letter}. {opt}\n"));
                    }
                }
                if !item.reason.trim().is_empty() {
                    md.push_str(&format!("\n**考点解析**\n\n{}\n", item.reason.trim()));
                }
                if !item.user_note.trim().is_empty() {
                    md.push_str(&format!("\n**个人笔记**\n\n{}\n", item.user_note.trim()));
                }
                md.push_str("\n---\n\n");
            }
            std::fs::write(output_path, md).map_err(|e| format!("写入 Markdown 失败: {e}"))?;
        }
    }

    Ok(count)
}
