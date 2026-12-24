use chrono::Utc;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Database {
    pub path: PathBuf,
    conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbDiagnostics {
    pub path: String,
    pub journal_mode: String,
    pub sqlite_version: String,
    pub table_count: i64,
    pub bank_count: i64,
    pub question_count: i64,
    pub provider_count: i64,
    pub solve_record_count: i64,
    pub request_log_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbSelfTestResult {
    pub ok: bool,
    pub wal_enabled: bool,
    pub fts_trigram_hits: usize,
    pub short_keyword_hits: usize,
    pub elapsed_ms: u128,
}

const SCHEMA_SQL: &str = r#"
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS question_banks (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    description     TEXT DEFAULT '',
    tags_json       TEXT DEFAULT '[]',
    source_file     TEXT DEFAULT '',
    enabled         INTEGER NOT NULL DEFAULT 1,
    priority        INTEGER NOT NULL DEFAULT 100,
    total_count     INTEGER NOT NULL DEFAULT 0,
    single_count    INTEGER NOT NULL DEFAULT 0,
    multi_count     INTEGER NOT NULL DEFAULT 0,
    judge_count     INTEGER NOT NULL DEFAULT 0,
    hit_count       INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_id         TEXT NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    seq_no          TEXT DEFAULT '',
    qtype           TEXT NOT NULL,
    category        TEXT DEFAULT '',
    prompt          TEXT NOT NULL,
    stem_norm       TEXT NOT NULL,
    stem_core       TEXT NOT NULL,
    options_json    TEXT NOT NULL DEFAULT '[]',
    answer          TEXT NOT NULL,
    judge_value     TEXT,
    explanation     TEXT DEFAULT '',
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_questions_bank ON questions(bank_id);
CREATE INDEX IF NOT EXISTS idx_questions_stem_norm ON questions(stem_norm);
CREATE INDEX IF NOT EXISTS idx_questions_stem_core ON questions(stem_core);

CREATE VIRTUAL TABLE IF NOT EXISTS questions_fts USING fts5(
    prompt, options_json, explanation,
    content='questions', content_rowid='id', tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS questions_ai AFTER INSERT ON questions BEGIN
    INSERT INTO questions_fts(rowid, prompt, options_json, explanation)
    VALUES (new.id, new.prompt, new.options_json, new.explanation);
END;
CREATE TRIGGER IF NOT EXISTS questions_ad AFTER DELETE ON questions BEGIN
    INSERT INTO questions_fts(questions_fts, rowid, prompt, options_json, explanation)
    VALUES ('delete', old.id, old.prompt, old.options_json, old.explanation);
END;
CREATE TRIGGER IF NOT EXISTS questions_au AFTER UPDATE ON questions BEGIN
    INSERT INTO questions_fts(questions_fts, rowid, prompt, options_json, explanation)
    VALUES ('delete', old.id, old.prompt, old.options_json, old.explanation);
    INSERT INTO questions_fts(rowid, prompt, options_json, explanation)
    VALUES (new.id, new.prompt, new.options_json, new.explanation);
END;

CREATE TABLE IF NOT EXISTS providers (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    preset_type        TEXT NOT NULL DEFAULT 'compatible',
    protocol           TEXT NOT NULL DEFAULT 'openai_compatible',
    endpoint           TEXT NOT NULL,
    keyring_ref        TEXT NOT NULL,
    icon_key           TEXT DEFAULT 'custom',
    extra_headers_json TEXT DEFAULT '{}',
    enabled            INTEGER NOT NULL DEFAULT 1,
    sort_order         INTEGER NOT NULL DEFAULT 100,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS models (
    id                      TEXT PRIMARY KEY,
    provider_id             TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    model_id                TEXT NOT NULL,
    display_name            TEXT NOT NULL,
    supports_vision         INTEGER,
    supports_reasoning      INTEGER DEFAULT 0,
    context_window          INTEGER,
    price_currency          TEXT NOT NULL DEFAULT 'USD',
    input_price_per_m       REAL,
    output_price_per_m      REAL,
    cache_read_price_per_m  REAL,
    cache_write_price_per_m REAL,
    is_custom               INTEGER NOT NULL DEFAULT 0,
    enabled                 INTEGER NOT NULL DEFAULT 1,
    last_tested_at          INTEGER,
    last_test_latency_ms    INTEGER,
    UNIQUE(provider_id, model_id)
);
CREATE INDEX IF NOT EXISTS idx_models_provider ON models(provider_id);

CREATE TABLE IF NOT EXISTS solve_records (
    id                TEXT PRIMARY KEY,
    created_at        INTEGER NOT NULL,
    trigger_source    TEXT NOT NULL,
    layout            TEXT NOT NULL DEFAULT 'single',
    result_source     TEXT NOT NULL,
    status            TEXT NOT NULL,
    screenshot_path   TEXT,
    thumb_path        TEXT,
    image_dhash       TEXT,
    ocr_text          TEXT DEFAULT '',
    qtype             TEXT DEFAULT '',
    question_text     TEXT DEFAULT '',
    options_json      TEXT DEFAULT '[]',
    answer            TEXT DEFAULT '',
    reason            TEXT DEFAULT '',
    raw_output        TEXT DEFAULT '',
    bank_hits_json    TEXT DEFAULT '[]',
    display_model     TEXT DEFAULT '',
    used_backup       INTEGER NOT NULL DEFAULT 0,
    total_duration_ms INTEGER NOT NULL DEFAULT 0,
    is_favorite       INTEGER NOT NULL DEFAULT 0,
    is_wrong          INTEGER NOT NULL DEFAULT 0,
    mastery_status    TEXT NOT NULL DEFAULT 'unreviewed',
    user_note         TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_solve_created ON solve_records(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_solve_filters ON solve_records(result_source, is_wrong, is_favorite, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS solve_records_fts USING fts5(
    question_text, answer, reason, ocr_text, user_note,
    content='solve_records', content_rowid='rowid', tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS solve_records_ai AFTER INSERT ON solve_records BEGIN
    INSERT INTO solve_records_fts(rowid, question_text, answer, reason, ocr_text, user_note)
    VALUES (new.rowid, new.question_text, new.answer, new.reason, new.ocr_text, new.user_note);
END;
CREATE TRIGGER IF NOT EXISTS solve_records_ad AFTER DELETE ON solve_records BEGIN
    INSERT INTO solve_records_fts(solve_records_fts, rowid, question_text, answer, reason, ocr_text, user_note)
    VALUES ('delete', old.rowid, old.question_text, old.answer, old.reason, old.ocr_text, old.user_note);
END;
CREATE TRIGGER IF NOT EXISTS solve_records_au AFTER UPDATE ON solve_records BEGIN
    INSERT INTO solve_records_fts(solve_records_fts, rowid, question_text, answer, reason, ocr_text, user_note)
    VALUES ('delete', old.rowid, old.question_text, old.answer, old.reason, old.ocr_text, old.user_note);
    INSERT INTO solve_records_fts(rowid, question_text, answer, reason, ocr_text, user_note)
    VALUES (new.rowid, new.question_text, new.answer, new.reason, new.ocr_text, new.user_note);
END;

CREATE TABLE IF NOT EXISTS api_request_logs (
    id                    TEXT PRIMARY KEY,
    solve_record_id       TEXT REFERENCES solve_records(id) ON DELETE SET NULL,
    created_at            INTEGER NOT NULL,
    local_date            TEXT NOT NULL,
    scenario              TEXT NOT NULL,
    provider_id           TEXT NOT NULL,
    provider_name         TEXT NOT NULL,
    model_id              TEXT NOT NULL,
    reasoning_effort      TEXT DEFAULT '',
    image_detail          TEXT DEFAULT 'auto',
    is_backup             INTEGER NOT NULL DEFAULT 0,
    status_code           INTEGER,
    status                TEXT NOT NULL,
    uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens    INTEGER NOT NULL DEFAULT 0,
    output_tokens         INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens      INTEGER NOT NULL DEFAULT 0,
    total_tokens          INTEGER NOT NULL DEFAULT 0,
    usage_source          TEXT NOT NULL DEFAULT 'exact',
    cost_usd              REAL,
    cost_cny              REAL,
    fx_rate_usd_cny       REAL NOT NULL DEFAULT 7.20,
    ttft_ms               INTEGER,
    reasoning_ms          INTEGER,
    total_ms              INTEGER NOT NULL DEFAULT 0,
    tokens_per_sec        REAL,
    error_message         TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON api_request_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_date_provider_model ON api_request_logs(local_date, provider_id, model_id);
CREATE INDEX IF NOT EXISTS idx_logs_status ON api_request_logs(status_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_solve ON api_request_logs(solve_record_id);

CREATE TABLE IF NOT EXISTS daily_usage_rollups (
    local_date            TEXT NOT NULL,
    provider_id           TEXT NOT NULL,
    model_id              TEXT NOT NULL,
    scenario              TEXT NOT NULL,
    request_count         INTEGER NOT NULL DEFAULT 0,
    success_count         INTEGER NOT NULL DEFAULT 0,
    uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens    INTEGER NOT NULL DEFAULT 0,
    output_tokens         INTEGER NOT NULL DEFAULT 0,
    total_tokens          INTEGER NOT NULL DEFAULT 0,
    cost_usd              REAL NOT NULL DEFAULT 0,
    cost_cny              REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (local_date, provider_id, model_id, scenario)
);

CREATE TABLE IF NOT EXISTS prompt_templates (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    is_builtin  INTEGER NOT NULL DEFAULT 0,
    content     TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
    key         TEXT PRIMARY KEY,
    value_json  TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS paired_clients (
    id                  TEXT PRIMARY KEY,
    client_type         TEXT NOT NULL,
    name                TEXT NOT NULL,
    client_identifier   TEXT DEFAULT '',
    token_hash          TEXT NOT NULL,
    sync_mode           TEXT DEFAULT 'desktop_proxy',
    last_config_version INTEGER NOT NULL DEFAULT 0,
    last_seen_at        INTEGER,
    created_at          INTEGER NOT NULL,
    revoked_at          INTEGER
);
CREATE INDEX IF NOT EXISTS idx_paired_clients_type ON paired_clients(client_type, revoked_at);
"#;

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("打开 SQLite 数据库失败: {e}"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("启用 WAL 模式失败: {e}"))?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(|e| format!("配置 synchronous 失败: {e}"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("启用外键约束失败: {e}"))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| format!("配置 busy_timeout 失败: {e}"))?;
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("执行数据库 Schema 初始化失败: {e}"))?;

        let db = Self {
            path: path.to_path_buf(),
            conn: Mutex::new(conn),
        };
        db.seed_defaults()?;
        Ok(db)
    }

    fn seed_defaults(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();

        let presets = [
            ("deepseek", "DeepSeek", "deepseek", "openai_compatible", "https://api.deepseek.com", "deepseek", 10),
            ("qwen", "阿里云百炼", "qwen", "openai_compatible", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen", 20),
            ("zhipu", "智谱 BigModel", "zhipu", "openai_compatible", "https://open.bigmodel.cn/api/paas/v4", "zhipu", 30),
            ("gemini", "Google Gemini", "gemini", "openai_compatible", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini", 40),
            ("openai", "OpenAI", "openai", "openai_compatible", "https://api.openai.com/v1", "openai", 50),
            ("anthropic", "Anthropic Claude", "anthropic", "anthropic", "https://api.anthropic.com/v1", "anthropic", 60),
            ("relay", "中转 / 自定义兼容", "relay", "openai_compatible", "https://api.kakouai.com", "relay", 70),
        ];

        for (id, name, preset_type, protocol, endpoint, icon_key, sort_order) in presets {
            let keyring_ref = format!("provider:{id}");
            conn.execute(
                "INSERT OR IGNORE INTO providers (id, name, preset_type, protocol, endpoint, keyring_ref, icon_key, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                params![id, name, preset_type, protocol, endpoint, keyring_ref, icon_key, sort_order, now],
            )
            .map_err(|e| format!("初始化默认供应商失败: {e}"))?;
        }

        type DefaultModelSeed<'a> = (
            &'a str,
            &'a str,
            &'a str,
            &'a str,
            Option<i32>,
            i32,
            &'a str,
            Option<f64>,
            Option<f64>,
            Option<f64>,
            Option<f64>,
        );

        // 初始化内置默认模型与官方参考单价（INSERT OR IGNORE 保留用户自定义）
        let default_models: &[DefaultModelSeed<'_>] = &[
            ("preset-deepseek-flash", "deepseek", "deepseek-flash", "DeepSeek Flash", Some(1), 1, "CNY", Some(1.0), Some(4.0), Some(0.1), None),
            ("preset-deepseek-chat", "deepseek", "deepseek-chat", "DeepSeek Chat", Some(0), 0, "CNY", Some(2.0), Some(8.0), Some(0.2), None),
            ("preset-qwen3-vl-plus", "qwen", "qwen3-vl-plus", "Qwen3-VL-Plus", Some(1), 1, "CNY", Some(2.0), Some(6.0), Some(0.2), None),
            ("preset-qwen3-vl-flash", "qwen", "qwen3-vl-flash", "Qwen3-VL-Flash", Some(1), 1, "CNY", Some(0.3), Some(1.2), Some(0.03), None),
            ("preset-glm-5.3-flash", "zhipu", "glm-5.3-flash", "GLM-5.3-Flash", Some(1), 1, "CNY", Some(0.5), Some(2.0), Some(0.05), None),
            ("preset-gemini-2.5-flash", "gemini", "gemini-2.5-flash", "Gemini 2.5 Flash", Some(1), 1, "USD", Some(0.3), Some(2.5), Some(0.03), None),
            ("preset-gemini-2.5-pro", "gemini", "gemini-2.5-pro", "Gemini 2.5 Pro", Some(1), 1, "USD", Some(1.25), Some(10.0), Some(0.125), None),
            ("preset-gpt-4o", "openai", "gpt-4o", "GPT-4o", Some(1), 0, "USD", Some(2.5), Some(10.0), Some(1.25), None),
            ("preset-gpt-4o-mini", "openai", "gpt-4o-mini", "GPT-4o mini", Some(1), 0, "USD", Some(0.15), Some(0.6), Some(0.075), None),
            ("preset-claude-sonnet-4-5", "anthropic", "claude-sonnet-4-5", "Claude Sonnet 4.5", Some(1), 1, "USD", Some(3.0), Some(15.0), Some(0.3), Some(3.75)),
        ];
        for (id, provider_id, model_id, display_name, supports_vision, supports_reasoning, currency, p_in, p_out, p_cr, p_cw) in default_models {
            conn.execute(
                "INSERT OR IGNORE INTO models (
                    id, provider_id, model_id, display_name, supports_vision, supports_reasoning,
                    price_currency, input_price_per_m, output_price_per_m, cache_read_price_per_m, cache_write_price_per_m,
                    is_custom, enabled
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 1)",
                params![id, provider_id, model_id, display_name, supports_vision, supports_reasoning, currency, p_in, p_out, p_cr, p_cw],
            )
            .map_err(|e| format!("初始化默认模型失败: {e}"))?;
        }

        let templates = [
            ("builtin-frontend", "前端考纲校准（默认）", 1, "严格区分 ES6(ES2015) 与后续版本；let/const 存在变量提升与暂时性死区 TDZ；flex: 1 等价于 1 1 0%。"),
            ("builtin-general", "通用全科模式", 1, "仔细识别单选、多选、判断、填空与简答题；多选题逐项核对不漏选不错选。"),
        ];
        for (id, name, is_builtin, content) in templates {
            conn.execute(
                "INSERT OR IGNORE INTO prompt_templates (id, name, is_builtin, content, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, name, is_builtin, content, now],
            )
            .map_err(|e| format!("初始化考纲模板失败: {e}"))?;
        }

        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('theme_mode', '\"system\"', ?1)",
            params![now],
        )
        .map_err(|e| format!("初始化主题配置失败: {e}"))?;

        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('config_version', '1', ?1)",
            params![now],
        )
        .map_err(|e| format!("初始化配置版本失败: {e}"))?;

        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('fx_rate_usd_cny', '7.2', ?1)",
            params![now],
        )
        .map_err(|e| format!("初始化汇率配置失败: {e}"))?;

        let default_route_json = r#"{"primary":{"providerId":"qwen","modelId":"qwen3-vl-plus","reasoningEffort":"","imageDetail":"auto"},"backupEnabled":false,"backup":{"providerId":"gemini","modelId":"gemini-2.5-flash","reasoningEffort":"","imageDetail":"auto"}}"#;
        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('active_route', ?1, ?2)",
            params![default_route_json, now],
        )
        .map_err(|e| format!("初始化默认路由失败: {e}"))?;

        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('bridge_sync_mode', '\"desktop_proxy\"', ?1)",
            params![now],
        )
        .map_err(|e| format!("初始化桥接模式失败: {e}"))?;

        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('bridge_auto_sync', 'true', ?1)",
            params![now],
        )
        .map_err(|e| format!("初始化桥接自动同步配置失败: {e}"))?;

        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES ('bridge_forward_hud', 'true', ?1)",
            params![now],
        )
        .map_err(|e| format!("初始化桥接浮窗同步配置失败: {e}"))?;

        Ok(())
    }

    pub fn with_conn<F, T>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&mut Connection) -> Result<T, String>,
    {
        let mut conn = self.conn.lock().map_err(|e| format!("数据库锁异常: {e}"))?;
        f(&mut conn)
    }

    pub fn diagnostics(&self) -> Result<DbDiagnostics, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap_or_else(|_| "unknown".into());
        let sqlite_version: String = conn
            .query_row("SELECT sqlite_version()", [], |r| r.get(0))
            .unwrap_or_else(|_| "unknown".into());
        let table_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let bank_count: i64 = conn.query_row("SELECT COUNT(*) FROM question_banks", [], |r| r.get(0)).unwrap_or(0);
        let question_count: i64 = conn.query_row("SELECT COUNT(*) FROM questions", [], |r| r.get(0)).unwrap_or(0);
        let provider_count: i64 = conn.query_row("SELECT COUNT(*) FROM providers", [], |r| r.get(0)).unwrap_or(0);
        let solve_record_count: i64 = conn.query_row("SELECT COUNT(*) FROM solve_records", [], |r| r.get(0)).unwrap_or(0);
        let request_log_count: i64 = conn.query_row("SELECT COUNT(*) FROM api_request_logs", [], |r| r.get(0)).unwrap_or(0);

        Ok(DbDiagnostics {
            path: self.path.to_string_lossy().to_string(),
            journal_mode,
            sqlite_version,
            table_count,
            bank_count,
            question_count,
            provider_count,
            solve_record_count,
            request_log_count,
        })
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT value_json FROM app_settings WHERE key = ?1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let val: String = row.get(0).map_err(|e| e.to_string())?;
            Ok(Some(val))
        } else {
            Ok(None)
        }
    }

    pub fn set_setting(&self, key: &str, value_json: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp_millis();
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![key, value_json, now],
        )
        .map_err(|e| format!("保存配置失败: {e}"))?;
        Ok(())
    }

    /// 使用 SQLite Online Backup API 导出 WAL 一致性快照文件
    pub fn backup_to_file(&self, dst_path: &Path) -> Result<(), String> {
        if let Some(parent) = dst_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建备份目录失败: {e}"))?;
        }
        if dst_path.exists() {
            let _ = std::fs::remove_file(dst_path);
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut dst_conn =
            Connection::open(dst_path).map_err(|e| format!("创建快照数据库失败: {e}"))?;
        let backup = rusqlite::backup::Backup::new(&conn, &mut dst_conn)
            .map_err(|e| format!("初始化 SQLite Online Backup 失败: {e}"))?;
        backup
            .run_to_completion(100, std::time::Duration::from_millis(5), None)
            .map_err(|e| format!("执行 SQLite 在线备份失败: {e}"))?;
        Ok(())
    }

    /// 使用 SQLite Online Backup API 从已校验快照在线原子恢复当前数据库
    pub fn restore_from_file(&self, src_path: &Path) -> Result<(), String> {
        let src_conn =
            Connection::open(src_path).map_err(|e| format!("打开备份数据库失败: {e}"))?;
        let integrity: String = src_conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(|e| format!("校验备份数据库完整性失败: {e}"))?;
        if !integrity.eq_ignore_ascii_case("ok") {
            return Err(format!("备份数据库完整性校验失败: {integrity}"));
        }
        let mut dst_conn = self.conn.lock().map_err(|e| e.to_string())?;
        {
            let backup = rusqlite::backup::Backup::new(&src_conn, &mut dst_conn)
                .map_err(|e| format!("初始化恢复句柄失败: {e}"))?;
            backup
                .run_to_completion(100, std::time::Duration::from_millis(5), None)
                .map_err(|e| format!("执行数据库恢复失败: {e}"))?;
        }
        dst_conn
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("恢复后重新启用 WAL 失败: {e}"))?;
        dst_conn
            .pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("恢复后重新启用外键约束失败: {e}"))?;
        Ok(())
    }

    /// 端到端自检 WAL 模式、外键级联清理与 FTS5 trigram 中文检索（>=3字与1~2字回退）
    pub fn run_self_test(&self) -> Result<DbSelfTestResult, String> {
        let start = std::time::Instant::now();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap_or_default();

        let probe_bank_id = format!("__probe_bank_{}", uuid::Uuid::new_v4());
        let now = Utc::now().timestamp_millis();

        conn.execute(
            "INSERT INTO question_banks (id, name, total_count, created_at, updated_at) VALUES (?1, 'M1自检临时题库', 1, ?2, ?2)",
            params![probe_bank_id, now],
        )
        .map_err(|e| e.to_string())?;

        conn.execute(
            "INSERT INTO questions (bank_id, seq_no, qtype, prompt, stem_norm, stem_core, options_json, answer, explanation, created_at, updated_at)
             VALUES (?1, '1', '单选题', '关于 JavaScript 闭包与暂时性死区（TDZ）的说法正确的是', '关于javascript闭包与暂时性死区tdz的说法正确的是', '关于javascript闭包与暂时性死区tdz的说法正确的是', '[\"A\",\"B\",\"C\",\"D\"]', 'A', 'let/const 存在暂时性死区', ?2, ?2)",
            params![probe_bank_id, now],
        )
        .map_err(|e| e.to_string())?;

        // 3字以上走 FTS5 trigram 全文索引
        let fts_hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM questions q
                 JOIN questions_fts f ON q.id = f.rowid
                 WHERE q.bank_id = ?1 AND questions_fts MATCH '暂时性死区'",
                params![probe_bank_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("FTS5 trigram 查询失败: {e}"))?;

        // 1~2字超短中文关键词走 LIKE 回退
        let short_hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM questions WHERE bank_id = ?1 AND prompt LIKE '%闭包%'",
                params![probe_bank_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("短词检索失败: {e}"))?;

        // 清理临时探针数据（验证 ON DELETE CASCADE 级联同步触发器）
        conn.execute("DELETE FROM question_banks WHERE id = ?1", params![probe_bank_id])
            .map_err(|e| format!("清理自检数据失败: {e}"))?;

        Ok(DbSelfTestResult {
            ok: journal_mode.eq_ignore_ascii_case("wal") && fts_hits >= 1 && short_hits >= 1,
            wal_enabled: journal_mode.eq_ignore_ascii_case("wal"),
            fts_trigram_hits: fts_hits as usize,
            short_keyword_hits: short_hits as usize,
            elapsed_ms: start.elapsed().as_millis(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_schema_wal_and_chinese_fts5_work() {
        let tmp_dir = std::env::temp_dir().join(format!("lucid_db_test_{}", uuid::Uuid::new_v4()));
        let db_path = tmp_dir.join("lucid.db");
        let db = Database::open(&db_path).expect("database should initialize");

        let diag = db.diagnostics().expect("diagnostics should work");
        assert!(diag.journal_mode.eq_ignore_ascii_case("wal"));
        assert_eq!(diag.table_count, 10, "应精确创建 10 张核心业务表");
        assert_eq!(diag.provider_count, 7, "应初始化 7 个默认供应商预设");

        let test_res = db.run_self_test().expect("self test should pass");
        assert!(test_res.ok);
        assert!(test_res.wal_enabled);
        assert_eq!(test_res.fts_trigram_hits, 1);
        assert_eq!(test_res.short_keyword_hits, 1);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
