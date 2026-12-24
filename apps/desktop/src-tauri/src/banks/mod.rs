use crate::db::Database;
use crate::matcher::{
    build_core_key, build_question_bank_index, match_single_question, normalize_match_text,
    normalize_question_type, parse_judge_verdict, resolve_bank_judge_verdict, BankQuestion,
    MatchOptions, MatchResult, PageQuestion, QuestionBankIndex, QuestionBankInput, LETTERS,
};
use calamine::{open_workbook_auto, Data, Reader, SheetVisible};
use chrono::Utc;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, RwLock};
use unicode_normalization::UnicodeNormalization;

const CORE_REQUIRED_FIELDS: [&str; 5] = ["题型", "题目", "选项A", "选项B", "答案"];
const ALL_OPTION_FIELDS: [&str; 8] = ["选项A", "选项B", "选项C", "选项D", "选项E", "选项F", "选项G", "选项H"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub source_file: String,
    pub enabled: bool,
    pub priority: i32,
    pub total_count: i64,
    pub single_count: i64,
    pub multi_count: i64,
    pub judge_count: i64,
    pub hit_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionRow {
    pub id: i64,
    pub bank_id: String,
    pub bank_name: String,
    pub seq_no: String,
    pub qtype: String,
    pub category: String,
    pub prompt: String,
    pub options: Vec<String>,
    pub answer: String,
    pub judge_value: Option<String>,
    pub explanation: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionQueryFilter {
    pub bank_id: Option<String>,
    pub qtype: Option<String>,
    pub keyword: Option<String>,
    pub page: Option<usize>,
    pub page_size: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionPageResult {
    pub items: Vec<QuestionRow>,
    pub total: i64,
    pub page: usize,
    pub page_size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertQuestionPayload {
    pub id: Option<i64>,
    pub bank_id: String,
    pub seq_no: Option<String>,
    pub qtype: String,
    pub category: Option<String>,
    pub prompt: String,
    pub options: Vec<String>,
    pub answer: String,
    pub explanation: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportIssue {
    pub sheet: String,
    pub row: usize,
    pub field: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCounts {
    pub single: usize,
    pub multi: usize,
    pub judge: usize,
    pub other: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewResponse {
    pub draft_id: String,
    pub fingerprint: String,
    pub suggested_name: String,
    pub source_file: String,
    pub duplicate: bool,
    pub total_valid: usize,
    pub counts: ImportCounts,
    pub invalid_rows: usize,
    pub invalid_sheets: usize,
    pub issues: Vec<ImportIssue>,
    pub sample_questions: Vec<BankQuestion>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuizLensImportSummary {
    pub imported_banks: usize,
    pub skipped_duplicates: usize,
    pub imported_questions: usize,
    pub bank_names: Vec<String>,
}

struct PreparedBankImport {
    fingerprint: String,
    suggested_name: String,
    source_file: String,
    questions: Vec<BankQuestion>,
}

pub struct BankService {
    index: RwLock<QuestionBankIndex>,
    drafts: Mutex<HashMap<String, PreparedBankImport>>,
}

impl BankService {
    pub fn new(db: &Database) -> Result<Self, String> {
        let svc = Self {
            index: RwLock::new(QuestionBankIndex::default()),
            drafts: Mutex::new(HashMap::new()),
        };
        svc.rebuild_index(db)?;
        Ok(svc)
    }

    pub fn rebuild_index(&self, db: &Database) -> Result<usize, String> {
        let inputs = load_enabled_banks_for_index(db)?;
        let built = build_question_bank_index(&inputs);
        let total = built.total();
        let mut guard = self.index.write().map_err(|e| format!("匹配索引写锁异常: {e}"))?;
        *guard = built;
        Ok(total)
    }

    pub fn indexed_question_count(&self) -> usize {
        self.index.read().map(|g| g.total()).unwrap_or(0)
    }

    pub fn match_live(
        &self,
        db: &Database,
        page_question: &PageQuestion,
        options: &MatchOptions,
    ) -> Result<MatchResult, String> {
        let res = {
            let guard = self.index.read().map_err(|e| format!("匹配索引读锁异常: {e}"))?;
            match_single_question(&guard, page_question, options)
        };
        if res.status == "hit" {
            if let Some(bank_id) = &res.bank_id {
                let _ = db.with_conn(|conn| {
                    conn.execute(
                        "UPDATE question_banks SET hit_count = hit_count + 1 WHERE id = ?1",
                        params![bank_id],
                    )
                    .map_err(|e| e.to_string())?;
                    Ok(())
                });
            }
        }
        Ok(res)
    }

    pub fn preview_import(&self, db: &Database, file_path: &str) -> Result<ImportPreviewResponse, String> {
        let path = Path::new(file_path);
        if !path.exists() {
            return Err("所选文件不存在，请重新选择。".into());
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase();
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名题库")
            .to_string();
        let stem_name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名题库")
            .trim()
            .to_string();

        let (questions, issues, invalid_rows, invalid_sheets, json_name) = match ext.as_str() {
            "xlsx" | "xls" | "ods" => parse_excel_workbook(path)?,
            "csv" => parse_csv_file(path)?,
            "json" => parse_json_file(path)?,
            _ => return Err("仅支持导入 .xlsx / .xls / .csv / .json 格式题库。".into()),
        };

        let suggested_name = json_name.filter(|s| !s.trim().is_empty()).unwrap_or(stem_name);
        let counts = count_question_types(&questions);
        let fingerprint = compute_bank_fingerprint(&questions);

        let duplicate = db.with_conn(|conn| {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM question_banks WHERE id = ?1",
                    params![fingerprint],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            Ok(exists > 0)
        })?;

        let sample_questions = questions.iter().take(15).cloned().collect();
        let total_valid = questions.len();
        let draft_id = uuid::Uuid::new_v4().to_string();

        if total_valid > 0 && !duplicate {
            let mut drafts = self.drafts.lock().map_err(|e| e.to_string())?;
            if drafts.len() > 8 {
                drafts.clear();
            }
            drafts.insert(
                draft_id.clone(),
                PreparedBankImport {
                    fingerprint: fingerprint.clone(),
                    suggested_name: suggested_name.clone(),
                    source_file: file_name.clone(),
                    questions,
                },
            );
        }

        Ok(ImportPreviewResponse {
            draft_id,
            fingerprint,
            suggested_name,
            source_file: file_name,
            duplicate,
            total_valid,
            counts,
            invalid_rows,
            invalid_sheets,
            issues,
            sample_questions,
        })
    }

    pub fn commit_import(
        &self,
        db: &Database,
        draft_id: &str,
        custom_name: Option<String>,
        description: Option<String>,
    ) -> Result<BankSummary, String> {
        let prepared = {
            let mut drafts = self.drafts.lock().map_err(|e| e.to_string())?;
            drafts
                .remove(draft_id)
                .ok_or_else(|| "导入预览已过期或不存在，请重新选择文件。".to_string())?
        };

        let name = custom_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(prepared.suggested_name);
        let desc = description.unwrap_or_default().trim().to_string();

        let summary = insert_bank_transaction(
            db,
            &prepared.fingerprint,
            &name,
            &desc,
            &prepared.source_file,
            &prepared.questions,
        )?;
        self.rebuild_index(db)?;
        Ok(summary)
    }

    pub fn discard_draft(&self, draft_id: &str) {
        if let Ok(mut drafts) = self.drafts.lock() {
            drafts.remove(draft_id);
        }
    }

    pub fn import_quizlens_db(&self, db: &Database, external_db_path: &str) -> Result<QuizLensImportSummary, String> {
        let path = Path::new(external_db_path);
        if !path.exists() {
            return Err("未找到指定的 QuizLens 数据库文件（qbank.db）。".into());
        }
        let ext_conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("无法只读打开 QuizLens 数据库: {e}"))?;

        let mut bank_stmt = ext_conn
            .prepare("SELECT id, name, COALESCE(source, '') FROM banks ORDER BY id ASC")
            .map_err(|e| format!("不是有效的 QuizLens qbank.db 结构（缺少 banks 表）: {e}"))?;

        let raw_banks: Vec<(i64, String, String)> = bank_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut imported_banks = 0usize;
        let mut skipped_duplicates = 0usize;
        let mut imported_questions = 0usize;
        let mut bank_names = Vec::new();

        for (ext_bank_id, bank_name, source) in raw_banks {
            let mut q_stmt = ext_conn
                .prepare(
                    "SELECT COALESCE(qtype, ''), COALESCE(category, ''), COALESCE(stem, ''),
                            COALESCE(options, '[]'), COALESCE(answer_letters, ''), COALESCE(answer_raw, ''),
                            COALESCE(answer_display, ''), COALESCE(explanation, ''), COALESCE(row_no, 0)
                     FROM questions WHERE bank_id = ?1 ORDER BY id ASC",
                )
                .map_err(|e| format!("读取 QuizLens 题目表失败: {e}"))?;

            let rows = q_stmt
                .query_map(params![ext_bank_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, i64>(8)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut questions = Vec::new();
            for (idx, row) in rows.enumerate() {
                let (raw_type, category, stem, options_raw, ans_letters, ans_raw, ans_display, explanation, row_no) =
                    row.map_err(|e| e.to_string())?;
                if stem.trim().is_empty() {
                    continue;
                }
                let qtype = normalize_question_type(&raw_type);
                let qtype = if qtype.is_empty() {
                    if !raw_type.trim().is_empty() {
                        raw_type.trim().to_string()
                    } else {
                        "单选题".to_string()
                    }
                } else {
                    qtype
                };
                let options = parse_quizlens_options(&options_raw);
                let answer_candidate = if !ans_letters.trim().is_empty() {
                    ans_letters.trim().to_string()
                } else if !ans_raw.trim().is_empty() {
                    ans_raw.trim().to_string()
                } else {
                    ans_display.trim().to_string()
                };
                if answer_candidate.is_empty() {
                    continue;
                }
                let judge_value = if qtype == "判断题" {
                    parse_judge_verdict(&answer_candidate).or_else(|| {
                        let up = answer_candidate.to_uppercase();
                        LETTERS
                            .iter()
                            .position(|&l| l == up)
                            .and_then(|i| options.get(i))
                            .and_then(|opt| parse_judge_verdict(opt))
                    })
                } else {
                    None
                };

                questions.push(BankQuestion {
                    id: None,
                    number: if row_no > 0 { row_no.to_string() } else { (idx + 1).to_string() },
                    qtype,
                    prompt: stem,
                    options,
                    answer: answer_candidate,
                    judge_value,
                    explanation,
                    category,
                });
            }

            if questions.is_empty() {
                continue;
            }
            let fp = compute_bank_fingerprint(&questions);
            let exists = db.with_conn(|conn| {
                let c: i64 = conn
                    .query_row("SELECT COUNT(*) FROM question_banks WHERE id = ?1", params![fp], |r| r.get(0))
                    .unwrap_or(0);
                Ok(c > 0)
            })?;
            if exists {
                skipped_duplicates += 1;
                continue;
            }
            let src_label = if source.trim().is_empty() {
                "QuizLens qbank.db".to_string()
            } else {
                format!("QuizLens ({})", source.trim())
            };
            insert_bank_transaction(db, &fp, &bank_name, "从题镜 QuizLens 导入", &src_label, &questions)?;
            imported_banks += 1;
            imported_questions += questions.len();
            bank_names.push(bank_name);
        }

        if imported_banks > 0 {
            self.rebuild_index(db)?;
        }

        Ok(QuizLensImportSummary {
            imported_banks,
            skipped_duplicates,
            imported_questions,
            bank_names,
        })
    }
}

fn parse_quizlens_options(raw: &str) -> Vec<String> {
    if let Ok(arr) = serde_json::from_str::<Vec<String>>(raw) {
        return arr;
    }
    if let Ok(map) = serde_json::from_str::<HashMap<String, String>>(raw) {
        let mut out = Vec::new();
        for l in LETTERS {
            if let Some(v) = map.get(l) {
                out.push(v.clone());
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    vec![]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedBankItem {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub priority: i32,
    pub total_count: usize,
    pub updated_at: i64,
    pub questions: Vec<BankQuestion>,
}

/// 导出全部已启用题库（含完整题目、选项、答案、解析），供 18766 插件全量/增量同步写入 IndexedDB
pub fn load_enabled_banks_for_sync(db: &Database) -> Result<Vec<SyncedBankItem>, String> {
    db.with_conn(|conn| {
        let mut bank_stmt = conn
            .prepare(
                "SELECT id, name, description, priority, updated_at
                 FROM question_banks
                 WHERE enabled = 1
                 ORDER BY priority ASC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let banks: Vec<(String, String, String, i32, i64)> = bank_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut out = Vec::with_capacity(banks.len());
        let mut q_stmt = conn
            .prepare(
                "SELECT id, seq_no, qtype, category, prompt, options_json, answer, judge_value, explanation
                 FROM questions WHERE bank_id = ?1 ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;

        for (id, name, description, priority, updated_at) in banks {
            let questions = q_stmt
                .query_map(params![id], |r| {
                    let options_json: String = r.get(5)?;
                    let options = serde_json::from_str::<Vec<String>>(&options_json).unwrap_or_default();
                    Ok(BankQuestion {
                        id: Some(r.get(0)?),
                        number: r.get(1)?,
                        qtype: r.get(2)?,
                        category: r.get(3)?,
                        prompt: r.get(4)?,
                        options,
                        answer: r.get(6)?,
                        judge_value: r.get(7)?,
                        explanation: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            let total_count = questions.len();
            out.push(SyncedBankItem {
                id,
                name,
                description,
                enabled: true,
                priority,
                total_count,
                updated_at,
                questions,
            });
        }
        Ok(out)
    })
}

/// 接收插件端推送的本地题库并合入桌面端 SQLite（按指纹幂等去重，自动重建内存索引）
pub fn import_pushed_bank(
    db: &Database,
    svc: &BankService,
    bank_id: Option<&str>,
    name: &str,
    description: &str,
    raw_questions: Vec<BankQuestion>,
) -> Result<(BankSummary, bool), String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("题库名称不能为空".into());
    }
    let mut cleaned = Vec::new();
    for (idx, mut q) in raw_questions.into_iter().enumerate() {
        let qtype = normalize_question_type(&q.qtype);
        let prompt = q.prompt.trim().to_string();
        let answer = q.answer.trim().to_string();
        if qtype.is_empty() || prompt.is_empty() || answer.is_empty() {
            continue;
        }
        q.qtype = qtype.clone();
        q.prompt = prompt;
        q.answer = answer;
        if q.number.trim().is_empty() {
            q.number = (idx + 1).to_string();
        }
        q.options = q
            .options
            .into_iter()
            .map(|o| o.trim().to_string())
            .filter(|o| !o.is_empty())
            .collect();
        if qtype == "判断题" && q.judge_value.is_none() {
            q.judge_value = resolve_bank_judge_verdict(&q);
        }
        cleaned.push(q);
    }
    if cleaned.is_empty() {
        return Err("推送的题库中没有有效题目".into());
    }

    let fp = bank_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| compute_bank_fingerprint(&cleaned));

    if let Some(existing) = list_banks(db)?.into_iter().find(|b| b.id == fp) {
        return Ok((existing, false));
    }

    let summary = insert_bank_transaction(
        db,
        &fp,
        trimmed_name,
        description.trim(),
        "浏览器插件同步",
        &cleaned,
    )?;
    let _ = svc.rebuild_index(db)?;
    Ok((summary, true))
}

fn load_enabled_banks_for_index(db: &Database) -> Result<Vec<QuestionBankInput>, String> {
    db.with_conn(|conn| {
        let mut bank_stmt = conn
            .prepare("SELECT id, name, priority FROM question_banks WHERE enabled = 1 ORDER BY priority ASC, updated_at DESC")
            .map_err(|e| e.to_string())?;
        let banks: Vec<(String, String, i32)> = bank_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut out = Vec::with_capacity(banks.len());
        let mut q_stmt = conn
            .prepare(
                "SELECT id, seq_no, qtype, category, prompt, options_json, answer, judge_value, explanation
                 FROM questions WHERE bank_id = ?1 ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;

        for (id, name, priority) in banks {
            let questions = q_stmt
                .query_map(params![id], |r| {
                    let options_json: String = r.get(5)?;
                    let options = serde_json::from_str::<Vec<String>>(&options_json).unwrap_or_default();
                    Ok(BankQuestion {
                        id: Some(r.get(0)?),
                        number: r.get(1)?,
                        qtype: r.get(2)?,
                        category: r.get(3)?,
                        prompt: r.get(4)?,
                        options,
                        answer: r.get(6)?,
                        judge_value: r.get(7)?,
                        explanation: r.get(8)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;

            out.push(QuestionBankInput {
                id,
                name,
                enabled: true,
                priority,
                questions,
            });
        }
        Ok(out)
    })
}

pub fn list_banks(db: &Database) -> Result<Vec<BankSummary>, String> {
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, name, description, tags_json, source_file, enabled, priority,
                        total_count, single_count, multi_count, judge_count, hit_count, created_at, updated_at
                 FROM question_banks ORDER BY priority ASC, updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let tags_json: String = r.get(3)?;
                let tags = serde_json::from_str::<Vec<String>>(&tags_json).unwrap_or_default();
                Ok(BankSummary {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    description: r.get(2)?,
                    tags,
                    source_file: r.get(4)?,
                    enabled: r.get::<_, i64>(5)? != 0,
                    priority: r.get(6)?,
                    total_count: r.get(7)?,
                    single_count: r.get(8)?,
                    multi_count: r.get(9)?,
                    judge_count: r.get(10)?,
                    hit_count: r.get(11)?,
                    created_at: r.get(12)?,
                    updated_at: r.get(13)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    })
}

pub fn create_empty_bank(db: &Database, name: &str, description: &str) -> Result<BankSummary, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("题库名称不能为空。".into());
    }
    let id = format!("custom-{}", uuid::Uuid::new_v4());
    insert_bank_transaction(db, &id, trimmed, description.trim(), "手动新建", &[])
}

pub fn toggle_bank_enabled(db: &Database, svc: &BankService, id: &str, enabled: bool) -> Result<(), String> {
    let now = Utc::now().timestamp_millis();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE question_banks SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![i64::from(enabled), now, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })?;
    svc.rebuild_index(db)?;
    Ok(())
}

pub fn update_bank_meta(
    db: &Database,
    svc: &BankService,
    id: &str,
    name: &str,
    description: &str,
    priority: i32,
) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("题库名称不能为空。".into());
    }
    let now = Utc::now().timestamp_millis();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE question_banks SET name = ?1, description = ?2, priority = ?3, updated_at = ?4 WHERE id = ?5",
            params![trimmed, description.trim(), priority, now, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })?;
    svc.rebuild_index(db)?;
    Ok(())
}

pub fn delete_bank(db: &Database, svc: &BankService, id: &str) -> Result<(), String> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM question_banks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })?;
    svc.rebuild_index(db)?;
    Ok(())
}

pub fn query_questions(db: &Database, filter: &QuestionQueryFilter) -> Result<QuestionPageResult, String> {
    let page = filter.page.unwrap_or(0);
    let page_size = filter.page_size.unwrap_or(30).clamp(1, 200);
    let offset = (page * page_size) as i64;
    let kw = filter.keyword.as_deref().unwrap_or("").trim().to_string();
    let use_fts = kw.chars().count() >= 3 && !kw.contains('"');

    db.with_conn(|conn| {
        let mut where_clauses = Vec::new();
        let mut bind_values: Vec<rusqlite::types::Value> = Vec::new();

        if let Some(bank_id) = filter.bank_id.as_deref().filter(|s| !s.is_empty()) {
            where_clauses.push("q.bank_id = ?".to_string());
            bind_values.push(bank_id.to_string().into());
        }
        if let Some(qtype) = filter.qtype.as_deref().filter(|s| !s.is_empty()) {
            where_clauses.push("q.qtype = ?".to_string());
            bind_values.push(qtype.to_string().into());
        }

        let from_clause = if use_fts {
            where_clauses.push("questions_fts MATCH ?".to_string());
            bind_values.push(format!("\"{}\"", kw.replace('"', "")).into());
            "FROM questions q JOIN questions_fts f ON q.id = f.rowid JOIN question_banks b ON b.id = q.bank_id"
        } else {
            if !kw.is_empty() {
                where_clauses.push("(q.prompt LIKE ? OR q.options_json LIKE ? OR q.explanation LIKE ?)".to_string());
                let pattern = format!("%{kw}%");
                bind_values.push(pattern.clone().into());
                bind_values.push(pattern.clone().into());
                bind_values.push(pattern.into());
            }
            "FROM questions q JOIN question_banks b ON b.id = q.bank_id"
        };

        let where_sql = if where_clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", where_clauses.join(" AND "))
        };

        let count_sql = format!("SELECT COUNT(*) {from_clause} {where_sql}");
        let total: i64 = conn
            .query_row(&count_sql, rusqlite::params_from_iter(bind_values.iter()), |r| r.get(0))
            .map_err(|e| format!("统计题目总数失败: {e}"))?;

        let list_sql = format!(
            "SELECT q.id, q.bank_id, b.name, q.seq_no, q.qtype, q.category, q.prompt, q.options_json,
                    q.answer, q.judge_value, q.explanation, q.updated_at
             {from_clause} {where_sql}
             ORDER BY q.id DESC LIMIT ? OFFSET ?"
        );
        let mut list_params = bind_values;
        list_params.push((page_size as i64).into());
        list_params.push(offset.into());

        let mut stmt = conn.prepare(&list_sql).map_err(|e| e.to_string())?;
        let items = stmt
            .query_map(rusqlite::params_from_iter(list_params.iter()), |r| {
                let opts_json: String = r.get(7)?;
                let options = serde_json::from_str::<Vec<String>>(&opts_json).unwrap_or_default();
                Ok(QuestionRow {
                    id: r.get(0)?,
                    bank_id: r.get(1)?,
                    bank_name: r.get(2)?,
                    seq_no: r.get(3)?,
                    qtype: r.get(4)?,
                    category: r.get(5)?,
                    prompt: r.get(6)?,
                    options,
                    answer: r.get(8)?,
                    judge_value: r.get(9)?,
                    explanation: r.get(10)?,
                    updated_at: r.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok(QuestionPageResult {
            items,
            total,
            page,
            page_size,
        })
    })
}

pub fn upsert_question(db: &Database, svc: &BankService, payload: &UpsertQuestionPayload) -> Result<i64, String> {
    let prompt = payload.prompt.trim();
    if prompt.is_empty() {
        return Err("题干内容不能为空。".into());
    }
    let qtype = normalize_question_type(&payload.qtype);
    if qtype.is_empty() {
        return Err("题型应为单选题、多选题、判断题、填空题或简答题。".into());
    }
    let answer = payload.answer.trim();
    if answer.is_empty() {
        return Err("正确答案不能为空。".into());
    }

    let stem_norm = normalize_match_text(prompt, true);
    let stem_core = build_core_key(&stem_norm);
    let options_json = serde_json::to_string(&payload.options).map_err(|e| e.to_string())?;
    let judge_value = if qtype == "判断题" {
        parse_judge_verdict(answer).or_else(|| {
            let up = answer.to_uppercase();
            LETTERS
                .iter()
                .position(|&l| l == up)
                .and_then(|i| payload.options.get(i))
                .and_then(|opt| parse_judge_verdict(opt))
        })
    } else {
        None
    };

    let now = Utc::now().timestamp_millis();
    let seq_no = payload.seq_no.as_deref().unwrap_or("").trim().to_string();
    let category = payload.category.as_deref().unwrap_or("").trim().to_string();
    let explanation = payload.explanation.as_deref().unwrap_or("").trim().to_string();

    let row_id = db.with_conn(|conn| {
        let id = if let Some(existing_id) = payload.id {
            conn.execute(
                "UPDATE questions
                 SET seq_no = ?1, qtype = ?2, category = ?3, prompt = ?4, stem_norm = ?5, stem_core = ?6,
                     options_json = ?7, answer = ?8, judge_value = ?9, explanation = ?10, updated_at = ?11
                 WHERE id = ?12 AND bank_id = ?13",
                params![
                    seq_no,
                    qtype,
                    category,
                    prompt,
                    stem_norm,
                    stem_core,
                    options_json,
                    answer,
                    judge_value,
                    explanation,
                    now,
                    existing_id,
                    payload.bank_id
                ],
            )
            .map_err(|e| format!("更新题目失败: {e}"))?;
            existing_id
        } else {
            conn.execute(
                "INSERT INTO questions (bank_id, seq_no, qtype, category, prompt, stem_norm, stem_core, options_json, answer, judge_value, explanation, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                params![
                    payload.bank_id,
                    seq_no,
                    qtype,
                    category,
                    prompt,
                    stem_norm,
                    stem_core,
                    options_json,
                    answer,
                    judge_value,
                    explanation,
                    now
                ],
            )
            .map_err(|e| format!("新增题目失败: {e}"))?;
            conn.last_insert_rowid()
        };
        recompute_bank_counts(conn, &payload.bank_id, now)?;
        Ok(id)
    })?;

    svc.rebuild_index(db)?;
    Ok(row_id)
}

pub fn delete_question(db: &Database, svc: &BankService, question_id: i64) -> Result<(), String> {
    let now = Utc::now().timestamp_millis();
    db.with_conn(|conn| {
        let bank_id: Option<String> = conn
            .query_row("SELECT bank_id FROM questions WHERE id = ?1", params![question_id], |r| r.get(0))
            .ok();
        conn.execute("DELETE FROM questions WHERE id = ?1", params![question_id])
            .map_err(|e| e.to_string())?;
        if let Some(bid) = bank_id {
            recompute_bank_counts(conn, &bid, now)?;
        }
        Ok(())
    })?;
    svc.rebuild_index(db)?;
    Ok(())
}

pub fn export_bank_json(db: &Database, bank_id: &str, output_path: &str) -> Result<usize, String> {
    let (name, description, questions) = db.with_conn(|conn| {
        let (name, description): (String, String) = conn
            .query_row(
                "SELECT name, description FROM question_banks WHERE id = ?1",
                params![bank_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| "未找到指定题库".to_string())?;

        let mut stmt = conn
            .prepare(
                "SELECT id, seq_no, qtype, category, prompt, options_json, answer, judge_value, explanation
                 FROM questions WHERE bank_id = ?1 ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;
        let qs = stmt
            .query_map(params![bank_id], |r| {
                let opts_json: String = r.get(5)?;
                let options = serde_json::from_str::<Vec<String>>(&opts_json).unwrap_or_default();
                Ok(BankQuestion {
                    id: Some(r.get(0)?),
                    number: r.get(1)?,
                    qtype: r.get(2)?,
                    category: r.get(3)?,
                    prompt: r.get(4)?,
                    options,
                    answer: r.get(6)?,
                    judge_value: r.get(7)?,
                    explanation: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok((name, description, qs))
    })?;

    let payload = serde_json::json!({
        "format": "lucid-question-bank-v1",
        "exportedAt": Utc::now().timestamp_millis(),
        "name": name,
        "description": description,
        "questions": questions
    });
    let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(output_path, text).map_err(|e| format!("写入导出文件失败: {e}"))?;
    Ok(questions.len())
}

pub fn export_import_template(output_path: &str) -> Result<(), String> {
    // 带 UTF-8 BOM 的标准 CSV，macOS Numbers 与 Windows Excel 双击直开不乱码
    let content = "\u{FEFF}序号,题型,题目,选项A,选项B,选项C,选项D,答案,解析,分类\n\
1,单选题,以下关于 CSS 中 flex: 1 说法正确的是（）,等价于 flex: 1 1 0%,等价于 flex-grow: 1,等价于 flex: 1 0 auto,无法用于弹性子项,A,flex: 1 展开为 flex-grow:1 / flex-shrink:1 / flex-basis:0%,CSS基础\n\
2,多选题,下列属于 ES6 (ES2015) 新增特性的有,Symbol,BigInt,Set,Map,ACD,BigInt 属于 ES2020，Symbol/Set/Map 为 ES2015,JavaScript\n\
3,判断题,let 和 const 声明的变量存在暂时性死区（TDZ）。,,,,,正确,判断题既支持选项留空填正确/错误，也支持选项A/B填对/错且答案填A/B,JavaScript\n";
    std::fs::write(output_path, content).map_err(|e| format!("保存模板失败: {e}"))
}

fn insert_bank_transaction(
    db: &Database,
    bank_id: &str,
    name: &str,
    description: &str,
    source_file: &str,
    questions: &[BankQuestion],
) -> Result<BankSummary, String> {
    let counts = count_question_types(questions);
    let now = Utc::now().timestamp_millis();

    db.with_conn(|conn| {
        let tx = conn.transaction().map_err(|e| format!("开启事务失败: {e}"))?;
        tx.execute(
            "INSERT INTO question_banks (id, name, description, tags_json, source_file, enabled, priority,
                                         total_count, single_count, multi_count, judge_count, hit_count, created_at, updated_at)
             VALUES (?1, ?2, ?3, '[]', ?4, 1, 100, ?5, ?6, ?7, ?8, 0, ?9, ?9)",
            params![
                bank_id,
                name,
                description,
                source_file,
                questions.len() as i64,
                counts.single as i64,
                counts.multi as i64,
                counts.judge as i64,
                now
            ],
        )
        .map_err(|e| format!("写入题库主表失败: {e}"))?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO questions (bank_id, seq_no, qtype, category, prompt, stem_norm, stem_core,
                                            options_json, answer, judge_value, explanation, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                )
                .map_err(|e| e.to_string())?;

            for q in questions {
                let stem_norm = normalize_match_text(&q.prompt, true);
                let stem_core = build_core_key(&stem_norm);
                let options_json = serde_json::to_string(&q.options).unwrap_or_else(|_| "[]".into());
                stmt.execute(params![
                    bank_id,
                    q.number,
                    q.qtype,
                    q.category,
                    q.prompt,
                    stem_norm,
                    stem_core,
                    options_json,
                    q.answer,
                    q.judge_value,
                    q.explanation,
                    now
                ])
                .map_err(|e| format!("写入题目行失败: {e}"))?;
            }
        }

        tx.commit().map_err(|e| format!("提交题库事务失败: {e}"))?;
        Ok(BankSummary {
            id: bank_id.to_string(),
            name: name.to_string(),
            description: description.to_string(),
            tags: vec![],
            source_file: source_file.to_string(),
            enabled: true,
            priority: 100,
            total_count: questions.len() as i64,
            single_count: counts.single as i64,
            multi_count: counts.multi as i64,
            judge_count: counts.judge as i64,
            hit_count: 0,
            created_at: now,
            updated_at: now,
        })
    })
}

fn recompute_bank_counts(conn: &Connection, bank_id: &str, now: i64) -> Result<(), String> {
    let (total, single, multi, judge): (i64, i64, i64, i64) = conn
        .query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN qtype = '单选题' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN qtype = '多选题' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN qtype = '判断题' THEN 1 ELSE 0 END), 0)
             FROM questions WHERE bank_id = ?1",
            params![bank_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE question_banks
         SET total_count = ?1, single_count = ?2, multi_count = ?3, judge_count = ?4, updated_at = ?5
         WHERE id = ?6",
        params![total, single, multi, judge, now, bank_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn count_question_types(questions: &[BankQuestion]) -> ImportCounts {
    let mut counts = ImportCounts {
        single: 0,
        multi: 0,
        judge: 0,
        other: 0,
    };
    for q in questions {
        match q.qtype.as_str() {
            "单选题" => counts.single += 1,
            "多选题" => counts.multi += 1,
            "判断题" => counts.judge += 1,
            _ => counts.other += 1,
        }
    }
    counts
}

fn compute_bank_fingerprint(questions: &[BankQuestion]) -> String {
    let canonical: Vec<(&str, &str, &str, &[String], &str)> = questions
        .iter()
        .map(|q| (q.number.as_str(), q.qtype.as_str(), q.prompt.as_str(), q.options.as_slice(), q.answer.as_str()))
        .collect();
    let payload = serde_json::to_vec(&canonical).unwrap_or_default();
    let digest = Sha256::digest(&payload);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn header_key(raw: &str) -> String {
    let cleaned: String = raw
        .nfkc()
        .collect::<String>()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '\u{FEFF}')
        .collect();
    // 剥离常见括号提示（如（必填）、(勿删)、(选填)）
    let mut out = String::with_capacity(cleaned.len());
    let mut depth = 0usize;
    for ch in cleaned.chars() {
        match ch {
            '(' | '（' | '[' | '【' => depth += 1,
            ')' | '）' | ']' | '】' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    let upper = out.to_uppercase();
    // 归一化常见考试宝 / 企业题库表头别名
    match upper.as_str() {
        "序号" | "题号" | "编号" | "ID" => "序号".into(),
        "题型" | "题目类型" | "试题类型" => "题型".into(),
        "题目" | "题干" | "问题" | "试题内容" | "题干内容" | "试题" => "题目".into(),
        "答案" | "正确答案" | "参考答案" | "标准答案" => "答案".into(),
        "解析" | "答案解析" | "考点解析" | "题目解析" | "试题解析" => "解析".into(),
        "分类" | "章节" | "科目" | "知识点" => "分类".into(),
        "A" | "选项A" => "选项A".into(),
        "B" | "选项B" => "选项B".into(),
        "C" | "选项C" => "选项C".into(),
        "D" | "选项D" => "选项D".into(),
        "E" | "选项E" => "选项E".into(),
        "F" | "选项F" => "选项F".into(),
        "G" | "选项G" => "选项G".into(),
        "H" | "选项H" => "选项H".into(),
        _ => upper,
    }
}

fn cell_to_text(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.replace("\r\n", "\n").replace('\r', "\n"),
        Data::Int(v) => v.to_string(),
        Data::Float(v) => {
            if v.fract() == 0.0 && *v >= (i64::MIN as f64) && *v <= (i64::MAX as f64) {
                (*v as i64).to_string()
            } else {
                v.to_string()
            }
        }
        Data::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Error(_) => String::new(),
    }
}

type ParsedQuestionsOutput = (Vec<BankQuestion>, Vec<ImportIssue>, usize, usize, Option<String>);

fn parse_tabular_sheets(
    sheets: Vec<(String, Vec<Vec<String>>)>,
) -> Result<ParsedQuestionsOutput, String> {
    let mut questions = Vec::new();
    let mut issues = Vec::new();
    let mut invalid_rows = 0usize;
    let mut invalid_sheets = 0usize;
    let mut non_empty_sheets = 0usize;

    for (sheet_name, rows) in sheets {
        let first_non_empty = rows.iter().position(|r| r.iter().any(|c| !c.trim().is_empty()));
        let Some(first_idx) = first_non_empty else {
            continue;
        };
        non_empty_sheets += 1;

        // 智能找表头：兼容标准模板与考试宝模板（允许表头前有标题或空行）
        let mut best_header_idx = first_idx;
        let mut best_matched = 0usize;
        for (idx, row) in rows.iter().enumerate() {
            let keys: Vec<String> = row.iter().map(|c| header_key(c)).collect();
            let matched = CORE_REQUIRED_FIELDS
                .iter()
                .filter(|&&req| keys.iter().any(|k| k == req))
                .count();
            if matched > best_matched && (best_matched > 0 || matched >= 2) {
                best_matched = matched;
                best_header_idx = idx;
            }
        }

        let header_keys: Vec<String> = rows[best_header_idx].iter().map(|c| header_key(c)).collect();
        let mut col_map: HashMap<String, usize> = HashMap::new();
        let mut missing_or_dup = false;

        for &req in &CORE_REQUIRED_FIELDS {
            let positions: Vec<usize> = header_keys
                .iter()
                .enumerate()
                .filter_map(|(i, k)| if k == req { Some(i) } else { None })
                .collect();
            if positions.is_empty() {
                issues.push(ImportIssue {
                    sheet: sheet_name.clone(),
                    row: best_header_idx + 1,
                    field: req.to_string(),
                    message: "缺少此列".into(),
                });
                missing_or_dup = true;
            } else if positions.len() > 1 {
                issues.push(ImportIssue {
                    sheet: sheet_name.clone(),
                    row: best_header_idx + 1,
                    field: req.to_string(),
                    message: "列名重复".into(),
                });
                missing_or_dup = true;
            } else {
                col_map.insert(req.to_string(), positions[0]);
            }
        }

        if missing_or_dup {
            invalid_sheets += 1;
            continue;
        }

        if let Some(pos) = header_keys.iter().position(|k| k == "序号") {
            col_map.insert("序号".to_string(), pos);
        }
        for &opt_h in &ALL_OPTION_FIELDS {
            if !col_map.contains_key(opt_h) {
                if let Some(pos) = header_keys.iter().position(|k| k == opt_h) {
                    col_map.insert(opt_h.to_string(), pos);
                }
            }
        }
        let explain_col = header_keys.iter().position(|k| k == "解析");
        let cat_col = header_keys.iter().position(|k| k == "分类");
        let mut auto_seq = 0usize;

        for (row_idx, row) in rows.iter().enumerate().skip(best_header_idx + 1) {
            if row.iter().all(|c| c.trim().is_empty()) {
                continue;
            }
            let get_val = |key: &str| -> String {
                col_map
                    .get(key)
                    .and_then(|&i| row.get(i))
                    .cloned()
                    .unwrap_or_default()
            };

            let prev_issues = issues.len();
            let mut push_issue = |field: &str, msg: &str| {
                issues.push(ImportIssue {
                    sheet: sheet_name.clone(),
                    row: row_idx + 1,
                    field: field.to_string(),
                    message: msg.to_string(),
                });
            };

            auto_seq += 1;
            let raw_number = get_val("序号").trim().to_string();
            let number = if raw_number.is_empty() {
                auto_seq.to_string()
            } else {
                raw_number
            };
            let qtype = normalize_question_type(&get_val("题型"));
            let prompt = get_val("题目");
            let mut options = Vec::new();
            let mut last_non_empty = 0usize;
            for (idx, &opt_h) in ALL_OPTION_FIELDS.iter().enumerate() {
                if col_map.contains_key(opt_h) {
                    let v = get_val(opt_h);
                    if !v.trim().is_empty() {
                        last_non_empty = idx + 1;
                    }
                    options.push(v);
                }
            }
            if last_non_empty == 0 {
                options.clear();
            } else {
                let keep = last_non_empty.max(4).min(options.len());
                options.truncate(keep);
            }

            let raw_answer = get_val("答案").nfkc().collect::<String>().trim().to_string();
            let compact_answer: String = raw_answer.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_uppercase();
            let mut stored_answer = String::new();
            let mut judge_value: Option<String> = None;

            if !matches!(qtype.as_str(), "单选题" | "多选题" | "判断题") {
                push_issue("题型", "应为单选题、多选题或判断题");
            }
            if prompt.trim().is_empty() {
                push_issue("题目", "不能为空");
            }

            if qtype == "判断题" {
                let has_any_opt = options.iter().any(|o| !o.trim().is_empty());
                if !has_any_opt {
                    if raw_answer.is_empty() {
                        push_issue("答案", "不能为空");
                    } else if let Some(v) = parse_judge_verdict(&raw_answer) {
                        stored_answer = if v == "true" { "正确".into() } else { "错误".into() };
                        judge_value = Some(v);
                    } else {
                        push_issue("答案", "选项为空时，判断题答案请填写「正确」或「错误」");
                    }
                } else {
                    for (i, letter) in LETTERS.iter().enumerate().take(2) {
                        if options.get(i).map(|s| s.trim().is_empty()).unwrap_or(true) {
                            push_issue(&format!("选项{letter}"), "不能为空");
                        }
                    }
                    if raw_answer.is_empty() {
                        push_issue("答案", "不能为空");
                    } else if matches!(compact_answer.as_str(), "A" | "B") {
                        let idx = if compact_answer == "A" { 0 } else { 1 };
                        if options.get(idx).map(|s| s.trim().is_empty()).unwrap_or(true) {
                            push_issue("答案", &format!("指向空白的选项{compact_answer}"));
                        } else {
                            stored_answer = compact_answer.clone();
                            judge_value = parse_judge_verdict(&options[idx]);
                        }
                    } else if let Some(v) = parse_judge_verdict(&raw_answer) {
                        stored_answer = if v == "true" { "正确".into() } else { "错误".into() };
                        judge_value = Some(v);
                    } else {
                        push_issue("答案", "判断题应填写 A/B 或「正确」/「错误」");
                    }
                }
            } else if matches!(qtype.as_str(), "单选题" | "多选题") {
                let max_letter = char::from(b'A' + (options.len().saturating_sub(1) as u8));
                let chars: Vec<char> = compact_answer.chars().collect();
                let uniq: HashSet<char> = chars.iter().copied().collect();
                if compact_answer.is_empty() {
                    push_issue("答案", "不能为空");
                } else if !chars.iter().all(|c| ('A'..=max_letter).contains(c)) || uniq.len() != chars.len() {
                    push_issue("答案", &format!("请填写不重复的选项字母（A–{max_letter}）"));
                } else {
                    if qtype == "单选题" && chars.len() != 1 {
                        push_issue("答案", "单选题应填写一个字母");
                    }
                    if qtype == "多选题" && chars.len() < 2 {
                        push_issue("答案", "多选题至少填写两个字母");
                    }
                    for &ch in &chars {
                        let idx = (ch as u8 - b'A') as usize;
                        if options.get(idx).map(|s| s.trim().is_empty()).unwrap_or(true) {
                            push_issue("答案", &format!("指向空白的选项{ch}"));
                        }
                    }
                    let mut sorted = chars;
                    sorted.sort();
                    stored_answer = sorted.into_iter().collect();
                }
                for (i, letter) in LETTERS.iter().enumerate().take(2) {
                    if options.get(i).map(|s| s.trim().is_empty()).unwrap_or(true) {
                        push_issue(&format!("选项{letter}"), "不能为空");
                    }
                }
            }

            if issues.len() != prev_issues {
                invalid_rows += 1;
                continue;
            }

            let explanation = explain_col.and_then(|i| row.get(i)).cloned().unwrap_or_default().trim().to_string();
            let category = cat_col.and_then(|i| row.get(i)).cloned().unwrap_or_default().trim().to_string();

            questions.push(BankQuestion {
                id: None,
                number,
                qtype,
                prompt,
                options,
                answer: stored_answer,
                judge_value,
                explanation,
                category,
            });
        }
    }

    if non_empty_sheets == 0 {
        return Err("文件没有有效数据，请检查表头和题目行。".into());
    }
    Ok((questions, issues, invalid_rows, invalid_sheets, None))
}

fn parse_excel_workbook(path: &Path) -> Result<ParsedQuestionsOutput, String> {
    let mut workbook = open_workbook_auto(path)
        .map_err(|_| "无法读取 Excel 工作簿。请确认文件能在 Excel 中打开且未加密后重试。".to_string())?;
    let visible_names: Vec<String> = workbook
        .sheets_metadata()
        .iter()
        .filter(|s| matches!(s.visible, SheetVisible::Visible))
        .map(|s| s.name.clone())
        .collect();
    let sheet_names = if visible_names.is_empty() {
        workbook.sheet_names().to_vec()
    } else {
        visible_names
    };
    let mut sheets = Vec::new();
    for name in sheet_names {
        if let Ok(range) = workbook.worksheet_range(&name) {
            let rows: Vec<Vec<String>> = range
                .rows()
                .map(|r| r.iter().map(cell_to_text).collect())
                .collect();
            sheets.push((name, rows));
        }
    }
    parse_tabular_sheets(sheets)
}

fn parse_csv_file(path: &Path) -> Result<ParsedQuestionsOutput, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取 CSV 文件失败（请确认使用 UTF-8 编码）: {e}"))?;
    let stripped = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_reader(stripped.as_bytes());
    let mut rows = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|e| format!("解析 CSV 行失败: {e}"))?;
        rows.push(rec.iter().map(|s| s.to_string()).collect());
    }
    parse_tabular_sheets(vec![("CSV".to_string(), rows)])
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsonBankFile {
    name: Option<String>,
    questions: Vec<BankQuestion>,
}

fn parse_json_file(path: &Path) -> Result<ParsedQuestionsOutput, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取 JSON 题库失败: {e}"))?;
    let parsed: JsonBankFile = serde_json::from_str(&raw).map_err(|e| format!("JSON 题库格式无效: {e}"))?;
    let mut valid = Vec::new();
    let mut issues = Vec::new();
    let mut invalid_rows = 0usize;

    for (i, mut q) in parsed.questions.into_iter().enumerate() {
        q.qtype = normalize_question_type(&q.qtype);
        if q.qtype.is_empty() || q.prompt.trim().is_empty() || q.answer.trim().is_empty() {
            invalid_rows += 1;
            issues.push(ImportIssue {
                sheet: "JSON".into(),
                row: i + 1,
                field: "题目/题型/答案".into(),
                message: "缺少必填字段".into(),
            });
            continue;
        }
        if q.qtype == "判断题" && q.judge_value.is_none() {
            q.judge_value = parse_judge_verdict(&q.answer);
        }
        valid.push(q);
    }

    Ok((valid, issues, invalid_rows, 0, parsed.name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::matcher::PageOption;

    #[test]
    fn csv_import_toggle_search_and_live_match_work_end_to_end() {
        let tmp_dir = std::env::temp_dir().join(format!("lucid_bank_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();
        let svc = BankService::new(&db).unwrap();

        let tpl_path = tmp_dir.join("template.csv");
        export_import_template(tpl_path.to_str().unwrap()).unwrap();

        let preview = svc.preview_import(&db, tpl_path.to_str().unwrap()).unwrap();
        assert_eq!(preview.total_valid, 3);
        assert_eq!(preview.invalid_rows, 0);
        assert!(!preview.duplicate);

        let bank = svc
            .commit_import(&db, &preview.draft_id, Some("M2模板测试库".into()), None)
            .unwrap();
        assert_eq!(bank.total_count, 3);
        assert_eq!(svc.indexed_question_count(), 3);

        // 重复导入同一内容应被 SHA-256 指纹识别为重复
        let dup_preview = svc.preview_import(&db, tpl_path.to_str().unwrap()).unwrap();
        assert!(dup_preview.duplicate);

        // 换序实时匹配命中
        let page_q = PageQuestion {
            page_number: Some(1),
            qtype: Some("单选题".into()),
            stem: "1. 以下关于 CSS 中 flex: 1 说法正确的是（）".into(),
            options: vec![
                PageOption { letter: "A".into(), text: "等价于 flex-grow: 1".into() },
                PageOption { letter: "B".into(), text: "等价于 flex: 1 1 0%".into() },
                PageOption { letter: "C".into(), text: "等价于 flex: 1 0 auto".into() },
                PageOption { letter: "D".into(), text: "无法用于弹性子项".into() },
            ],
            complete: Some(true),
        };
        let hit = svc.match_live(&db, &page_q, &MatchOptions::default()).unwrap();
        assert_eq!(hit.status, "hit");
        assert_eq!(hit.mapped.as_ref().unwrap().letters, "B");

        // 停用题库后应立刻从匹配索引剔除
        toggle_bank_enabled(&db, &svc, &bank.id, false).unwrap();
        assert_eq!(svc.indexed_question_count(), 0);
        let miss = svc.match_live(&db, &page_q, &MatchOptions::default()).unwrap();
        assert_eq!(miss.status, "miss");

        // 搜索（3字走 FTS5 trigram + 2字走 LIKE）
        let fts_res = query_questions(
            &db,
            &QuestionQueryFilter {
                bank_id: Some(bank.id.clone()),
                qtype: None,
                keyword: Some("暂时性死区".into()),
                page: Some(0),
                page_size: Some(20),
            },
        )
        .unwrap();
        assert_eq!(fts_res.total, 1);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn real_world_xlsx_and_quizlens_smoke_if_present() {
        let tmp_dir = std::env::temp_dir().join(format!("lucid_real_smoke_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = Database::open(&tmp_dir.join("lucid.db")).unwrap();
        let svc = BankService::new(&db).unwrap();

        // 若 fixtures/question-banks 或工作区根目录存在真实 .xlsx 文件，验证 calamine 解析与入库闭环
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let candidate_dirs = [repo_root.join("fixtures/question-banks"), repo_root.clone()];
        let mut seen_paths = std::collections::HashSet::new();
        for dir in candidate_dirs {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if !seen_paths.insert(p.clone()) {
                        continue;
                    }
                    if p.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("xlsx")).unwrap_or(false) {
                        let preview = svc.preview_import(&db, p.to_str().unwrap()).expect("real xlsx should preview");
                        assert!(preview.total_valid > 0, "real xlsx should parse valid questions");
                        let bank = svc.commit_import(&db, &preview.draft_id, None, None).expect("real xlsx should commit");
                        assert_eq!(bank.total_count as usize, preview.total_valid);
                    }
                }
            }
        }

        // 若本机安装了 QuizLens，验证只读导入 qbank.db 闭环
        let quizlens_db = Path::new("/Applications/题镜 QuizLens.app/Contents/Resources/data/qbank.db");
        if quizlens_db.exists() {
            let summary = svc
                .import_quizlens_db(&db, quizlens_db.to_str().unwrap())
                .expect("QuizLens qbank.db should import cleanly");
            assert!(summary.imported_questions > 0);
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
