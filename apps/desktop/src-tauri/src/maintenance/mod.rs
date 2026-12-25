use crate::banks::{create_empty_bank, list_banks, upsert_question, BankService, BankSummary, UpsertQuestionPayload};
use crate::db::Database;
use crate::models::store::{
    get_active_route, get_provider, set_active_route, upsert_model, upsert_provider,
    ModelUpsertPayload, ProviderUpsertPayload, RouteSlot, SecretStore,
};
use crate::solve::history::cleanup_old_captures;
use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const BACKUP_FORMAT: &str = "lucidbackup";
const BACKUP_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceSettings {
    pub capture_retention_days: i64, // -1=永久, 0=不保留, 7=7天, 30=30天(默认)
    pub onboarding_completed: bool,
    pub capture_file_count: usize,
    pub capture_total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeCapturesResult {
    pub removed_files: usize,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyConfigImportResult {
    pub imported_primary: bool,
    pub imported_backup: bool,
    pub primary_model: String,
    pub backup_model: String,
    pub provider_ids: Vec<String>,
    pub syllabus_imported: bool,
    pub config_version: i64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: String,
    pub schema_version: u32,
    pub app_version: String,
    pub exported_at: i64,
    pub db_sha256: String,
    pub includes_secrets: bool,
    pub includes_captures: bool,
    pub capture_files: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupExportResult {
    pub output_path: String,
    pub total_bytes: u64,
    pub manifest: BackupManifest,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRestoreResult {
    pub ok: bool,
    pub restored_captures: usize,
    pub pre_restore_backup_path: String,
    pub manifest: BackupManifest,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsExportResult {
    pub output_path: String,
    pub log_count_24h: usize,
    pub total_bytes: u64,
}

fn sha256_bytes_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

pub fn get_capture_retention_days(db: &Database) -> i64 {
    db.get_setting("capture_retention_days")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<i64>(&s).ok())
        .unwrap_or(30)
}

pub fn set_capture_retention_days(db: &Database, days: i64) -> Result<i64, String> {
    if !(-1..=3650).contains(&days) {
        return Err("原图保留天数超出允许范围（-1 表示永久，0 表示不保留，1–3650 天）。".into());
    }
    db.set_setting("capture_retention_days", &days.to_string())?;
    Ok(days)
}

pub fn get_onboarding_completed(db: &Database) -> bool {
    db.get_setting("onboarding_completed")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<bool>(&s).ok())
        .unwrap_or(false)
}

pub fn set_onboarding_completed(db: &Database, completed: bool) -> Result<bool, String> {
    db.set_setting(
        "onboarding_completed",
        if completed { "true" } else { "false" },
    )?;
    Ok(completed)
}

pub fn capture_storage_stats(app_data_dir: &Path) -> (usize, u64) {
    let root = app_data_dir.join("captures");
    if !root.exists() {
        return (0, 0);
    }
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut stack = vec![root];
    while let Some(dir) = stack.pop() {
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.is_file() {
                    files += 1;
                    bytes = bytes.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
                }
            }
        }
    }
    (files, bytes)
}

pub fn get_maintenance_settings(db: &Database, app_data_dir: &Path) -> MaintenanceSettings {
    let (capture_file_count, capture_total_bytes) = capture_storage_stats(app_data_dir);
    MaintenanceSettings {
        capture_retention_days: get_capture_retention_days(db),
        onboarding_completed: get_onboarding_completed(db),
        capture_file_count,
        capture_total_bytes,
    }
}

/// 按保留天数策略执行一次自动过期清理（-1 永久保留则跳过）
pub fn run_retention_cleanup(db: &Database, app_data_dir: &Path) -> Result<usize, String> {
    let days = get_capture_retention_days(db);
    if days < 0 {
        return Ok(0);
    }
    cleanup_old_captures(db, app_data_dir, days)
}

/// 一键清空所有历史识题截图与缩略图并解除数据库路径引用
pub fn purge_all_captures(db: &Database, app_data_dir: &Path) -> Result<PurgeCapturesResult, String> {
    let (files_before, bytes_before) = capture_storage_stats(app_data_dir);
    let _ = cleanup_old_captures(db, app_data_dir, 0)?;
    let root = app_data_dir.join("captures");
    if root.exists() {
        let _ = std::fs::remove_dir_all(&root);
    }
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE solve_records SET screenshot_path = '', thumb_path = '' WHERE screenshot_path != '' OR thumb_path != ''",
            [],
        )
        .map_err(|e| format!("清空截图路径引用失败: {e}"))?;
        Ok(())
    })?;
    Ok(PurgeCapturesResult {
        removed_files: files_before,
        freed_bytes: bytes_before,
    })
}

fn infer_provider_preset(endpoint: &str) -> (&'static str, &'static str, &'static str) {
    let lower = endpoint.trim().to_ascii_lowercase();
    if lower.contains("deepseek.com") {
        ("deepseek", "DeepSeek", "openai_compatible")
    } else if lower.contains("dashscope") || lower.contains("aliyuncs") {
        ("qwen", "阿里云百炼", "openai_compatible")
    } else if lower.contains("bigmodel.cn") {
        ("zhipu", "智谱 BigModel", "openai_compatible")
    } else if lower.contains("generativelanguage.googleapis.com") {
        ("gemini", "Google Gemini", "openai_compatible")
    } else if lower.contains("api.openai.com") {
        ("openai", "OpenAI", "openai_compatible")
    } else if lower.contains("anthropic.com") {
        ("anthropic", "Anthropic Claude", "anthropic")
    } else {
        ("relay", "中转 / 自定义兼容", "openai_compatible")
    }
}

fn normalize_detail(raw: Option<&str>) -> String {
    match raw.unwrap_or("auto").trim().to_ascii_lowercase().as_str() {
        "low" => "low".to_string(),
        "high" => "high".to_string(),
        _ => "auto".to_string(),
    }
}

fn normalize_effort(raw: Option<&str>) -> String {
    let s = raw.unwrap_or("").trim().to_ascii_lowercase();
    if matches!(
        s.as_str(),
        "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
    ) {
        s
    } else {
        String::new()
    }
}

/// 导入旧版浏览器扩展导出的配置 JSON（exam-assistant-v9-config.json）
pub fn import_legacy_extension_config(
    db: &Database,
    secrets: &dyn SecretStore,
    raw_json: &str,
) -> Result<LegacyConfigImportResult, String> {
    let root: serde_json::Value =
        serde_json::from_str(raw_json).map_err(|e| format!("配置 JSON 格式无效: {e}"))?;
    let Some(root_obj) = root.as_object() else {
        return Err("配置 JSON 顶层必须为对象。".into());
    };

    let api_cfg = root_obj
        .get("apiConfig")
        .and_then(|v| v.as_object())
        .unwrap_or(root_obj);

    let endpoint = api_cfg
        .get("endpoint")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let api_key = api_cfg
        .get("apiKey")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let model = api_cfg
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let effort = normalize_effort(api_cfg.get("reasoningEffort").and_then(|v| v.as_str()));
    let detail = normalize_detail(api_cfg.get("imageDetail").and_then(|v| v.as_str()));

    let backup_enabled = api_cfg
        .get("backupEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let backup_endpoint = api_cfg
        .get("backupEndpoint")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let backup_key = api_cfg
        .get("backupApiKey")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let backup_model = api_cfg
        .get("backupModel")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let backup_effort = normalize_effort(api_cfg.get("backupEffort").and_then(|v| v.as_str()));

    let mut warnings = Vec::new();
    let mut provider_ids = Vec::new();
    let mut imported_primary = false;
    let mut imported_backup = false;

    let current_route = get_active_route(db)?;
    let mut next_primary = current_route.primary.clone();
    let mut next_backup = current_route.backup.clone();
    let mut next_backup_enabled = current_route.backup_enabled;

    if !endpoint.is_empty() || !model.is_empty() {
        let (pid, pname, proto) = infer_provider_preset(&endpoint);
        let existing = get_provider(db, secrets, pid).ok();
        let final_endpoint = if !endpoint.is_empty() {
            endpoint.clone()
        } else {
            existing
                .as_ref()
                .map(|p| p.endpoint.clone())
                .unwrap_or_default()
        };
        let (_, _) = upsert_provider(
            db,
            secrets,
            ProviderUpsertPayload {
                id: Some(pid.to_string()),
                name: existing
                    .as_ref()
                    .map(|p| p.name.clone())
                    .unwrap_or_else(|| pname.to_string()),
                preset_type: Some(pid.to_string()),
                protocol: proto.to_string(),
                endpoint: final_endpoint,
                icon_key: Some(pid.to_string()),
                extra_headers: existing.as_ref().map(|p| p.extra_headers.clone()),
                enabled: Some(true),
                sort_order: existing.as_ref().map(|p| p.sort_order),
            },
            if api_key.is_empty() {
                None
            } else {
                Some(api_key.clone())
            },
        )?;
        provider_ids.push(pid.to_string());

        if !model.is_empty() {
            let _ = upsert_model(
                db,
                ModelUpsertPayload {
                    id: None,
                    provider_id: pid.to_string(),
                    model_id: model.clone(),
                    display_name: Some(model.clone()),
                    supports_vision: Some(true),
                    supports_reasoning: Some(!effort.is_empty()),
                    context_window: None,
                    price_currency: Some("USD".to_string()),
                    input_price_per_m: None,
                    output_price_per_m: None,
                    cache_read_price_per_m: None,
                    cache_write_price_per_m: None,
                    is_custom: Some(true),
                    enabled: Some(true),
                },
            )?;
            next_primary = RouteSlot {
                provider_id: pid.to_string(),
                model_id: model.clone(),
                reasoning_effort: effort,
                image_detail: detail.clone(),
            };
            imported_primary = true;
        } else {
            warnings.push("旧配置未包含主力模型名称，仅导入了供应商链接与密钥。".into());
        }
    }

    if !backup_model.is_empty() {
        let eff_ep = if !backup_endpoint.is_empty() {
            backup_endpoint.as_str()
        } else {
            endpoint.as_str()
        };
        let (bpid, bpname, bproto) = infer_provider_preset(eff_ep);
        let existing = get_provider(db, secrets, bpid).ok();
        let final_ep = if !eff_ep.is_empty() {
            eff_ep.to_string()
        } else {
            existing
                .as_ref()
                .map(|p| p.endpoint.clone())
                .unwrap_or_default()
        };
        let bkey_opt = if !backup_key.is_empty() {
            Some(backup_key.clone())
        } else if bpid == next_primary.provider_id || api_key.is_empty() {
            None
        } else {
            Some(api_key.clone())
        };
        let (_, _) = upsert_provider(
            db,
            secrets,
            ProviderUpsertPayload {
                id: Some(bpid.to_string()),
                name: existing
                    .as_ref()
                    .map(|p| p.name.clone())
                    .unwrap_or_else(|| bpname.to_string()),
                preset_type: Some(bpid.to_string()),
                protocol: bproto.to_string(),
                endpoint: final_ep,
                icon_key: Some(bpid.to_string()),
                extra_headers: existing.as_ref().map(|p| p.extra_headers.clone()),
                enabled: Some(true),
                sort_order: existing.as_ref().map(|p| p.sort_order),
            },
            bkey_opt,
        )?;
        if !provider_ids.iter().any(|id| id == bpid) {
            provider_ids.push(bpid.to_string());
        }
        let _ = upsert_model(
            db,
            ModelUpsertPayload {
                id: None,
                provider_id: bpid.to_string(),
                model_id: backup_model.clone(),
                display_name: Some(backup_model.clone()),
                supports_vision: Some(true),
                supports_reasoning: Some(!backup_effort.is_empty()),
                context_window: None,
                price_currency: Some("USD".to_string()),
                input_price_per_m: None,
                output_price_per_m: None,
                cache_read_price_per_m: None,
                cache_write_price_per_m: None,
                is_custom: Some(true),
                enabled: Some(true),
            },
        )?;
        next_backup = Some(RouteSlot {
            provider_id: bpid.to_string(),
            model_id: backup_model.clone(),
            reasoning_effort: backup_effort,
            image_detail: detail,
        });
        next_backup_enabled = backup_enabled;
        imported_backup = true;
    }

    let mut syllabus_imported = false;
    if let Some(syl) = root_obj.get("syllabusMode").and_then(|v| v.as_str()) {
        if matches!(syl, "frontend" | "general" | "custom") {
            let _ = db.set_setting("syllabus_mode", &serde_json::to_string(syl).unwrap_or_default());
            syllabus_imported = true;
        }
    }
    if let Some(cp) = root_obj.get("customPrompt").and_then(|v| v.as_str()) {
        let _ = db.set_setting(
            "custom_syllabus_prompt",
            &serde_json::to_string(cp).unwrap_or_default(),
        );
    }

    let active = set_active_route(db, next_primary, next_backup_enabled, next_backup)?;
    if !imported_primary && !imported_backup && !syllabus_imported {
        return Err("未在 JSON 中找到有效的模型、端点或考纲配置字段。".into());
    }

    Ok(LegacyConfigImportResult {
        imported_primary,
        imported_backup,
        primary_model: model,
        backup_model,
        provider_ids,
        syllabus_imported,
        config_version: active.config_version,
        warnings,
    })
}

/// 一键写入内置模拟考场配套示例题库（4 题与 mock-exam.html 前 4 题对应，便于零 Key 体验 0 Token 命中）
pub fn seed_mock_exam_bank(db: &Database, bank_svc: &BankService) -> Result<BankSummary, String> {
    const BANK_NAME: &str = "模拟考场演练示例题库";
    let existing = list_banks(db)?
        .into_iter()
        .find(|b| b.name == BANK_NAME);
    let bank = if let Some(b) = existing {
        b
    } else {
        create_empty_bank(
            db,
            BANK_NAME,
            "配合「模拟考场演练沙盒」使用，可零 Token 秒出验证本地题库匹配与自动监测闭环",
        )?
    };

    let sample_questions = vec![
        UpsertQuestionPayload {
            id: None,
            bank_id: bank.id.clone(),
            seq_no: Some("1".into()),
            qtype: "单选题".into(),
            category: Some("操作系统与数据库".into()),
            prompt: "在 SQLite 数据库开启 WAL（Write-Ahead Logging）模式后，下列哪项特性最符合其并发读写行为？".into(),
            options: vec![
                "读操作与写操作可以并发执行，互不阻塞".into(),
                "任何时候都只能允许单一读连接访问数据库".into(),
                "写入操作不再需要落盘，进程崩溃后会丢失已提交事务".into(),
                "开启 WAL 模式会自动禁用外键约束检查".into(),
            ],
            answer: "A".into(),
            explanation: Some("WAL 模式将修改顺序写入预写日志，使并发读操作与单一写操作互不阻塞，同时保障 ACID 事务持久化。".into()),
        },
        UpsertQuestionPayload {
            id: None,
            bank_id: bank.id.clone(),
            seq_no: Some("2".into()),
            qtype: "多选题".into(),
            category: Some("网络安全".into()),
            prompt: "本地 127.0.0.1 桥接服务为防止任意网页跨站窃取敏感配置，应当同时落实以下哪些防护措施？".into(),
            options: vec![
                "严格校验 Host 白名单并拒绝一切代理转发头".into(),
                "校验 Origin 仅放行受信任的浏览器扩展协议前缀".into(),
                "使用一次性配对码换取持久令牌且仅落盘令牌哈希".into(),
                "在所有接口响应头设置 Access-Control-Allow-Origin: * 并附带明文密钥".into(),
            ],
            answer: "ABC".into(),
            explanation: Some("A、B、C 共同构成四重防跨站安全模型；D 会导致任意网页读取明文密钥，属于严重安全漏洞。".into()),
        },
        UpsertQuestionPayload {
            id: None,
            bank_id: bank.id.clone(),
            seq_no: Some("3".into()),
            qtype: "判断题".into(),
            category: Some("前端工程".into()),
            prompt: "在 JavaScript 中，使用 const 声明对象引用后，该对象内部的属性值绝对无法被修改。".into(),
            options: vec!["正确".into(), "错误".into()],
            answer: "错误".into(),
            explanation: Some("const 仅保证变量绑定的内存引用不可重新赋值，对象本身属性依然可变（除非调用 Object.freeze）。".into()),
        },
        UpsertQuestionPayload {
            id: None,
            bank_id: bank.id.clone(),
            seq_no: Some("4".into()),
            qtype: "单选题".into(),
            category: Some("计算机网络".into()),
            prompt: "在 HTTP/2 协议中，实现单条 TCP 连接上多请求并发传输、消除应用层队头阻塞的核心机制是？".into(),
            options: vec![
                "短连接轮询（Short Polling）".into(),
                "二进制分帧与多路复用（Multiplexing）".into(),
                "明文分块传输编码（Chunked Transfer）".into(),
                "强制为每个静态资源新建独立 TCP 握手".into(),
            ],
            answer: "B".into(),
            explanation: Some("HTTP/2 将报文拆分为二进制帧并附带 Stream ID，在同一 TCP 连接中交错复用传输。".into()),
        },
    ];

    // 若题库尚未填充题目则写入
    if bank.total_count < sample_questions.len() as i64 {
        for q in sample_questions {
            let _ = upsert_question(db, bank_svc, &q)?;
        }
    }

    list_banks(db)?
        .into_iter()
        .find(|b| b.id == bank.id)
        .ok_or_else(|| "示例题库写入后未能查询".into())
}

/// 导出一致性 `.lucidbackup` ZIP 快照（默认严格脱敏，不含系统钥匙串中的明文密钥）
pub fn export_lucid_backup(
    db: &Database,
    app_data_dir: &Path,
    app_version: &str,
    output_path: &Path,
    include_captures: bool,
) -> Result<BackupExportResult, String> {
    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
    }

    let tmp_dir =
        std::env::temp_dir().join(format!("lucid_backup_export_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时备份目录失败: {e}"))?;
    let snapshot_db_path = tmp_dir.join("lucid.db");

    let result = (|| {
        db.backup_to_file(&snapshot_db_path)?;

        // 脱敏处理快照副本：启用 secure_delete + 删除敏感表行 + VACUUM 彻底清空空闲页中的明文残留
        {
            let snap_conn = rusqlite::Connection::open(&snapshot_db_path)
                .map_err(|e| format!("打开快照副本脱敏失败: {e}"))?;
            snap_conn
                .execute_batch("PRAGMA secure_delete = ON;")
                .map_err(|e| format!("启用快照安全擦除失败: {e}"))?;
            snap_conn
                .execute("DELETE FROM app_settings WHERE key = 'receiver_token'", [])
                .map_err(|e| format!("脱敏清除 receiver_token 失败: {e}"))?;
            snap_conn
                .execute("DELETE FROM paired_clients", [])
                .map_err(|e| format!("脱敏清除 paired_clients 失败: {e}"))?;
            snap_conn
                .execute_batch("VACUUM;")
                .map_err(|e| format!("整理脱敏快照数据库失败: {e}"))?;
        }

        let db_bytes = std::fs::read(&snapshot_db_path)
            .map_err(|e| format!("读取快照数据库失败: {e}"))?;
        let db_sha256 = sha256_bytes_hex(&db_bytes);

        let zip_file = std::fs::File::create(output_path)
            .map_err(|e| format!("创建备份包失败: {e}"))?;
        let mut zip = ZipWriter::new(zip_file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);

        zip.start_file("lucid.db", options)
            .map_err(|e| format!("写入 lucid.db 至压缩包失败: {e}"))?;
        zip.write_all(&db_bytes)
            .map_err(|e| format!("写入 lucid.db 内容失败: {e}"))?;

        let mut capture_files = 0usize;
        if include_captures {
            let cap_root = app_data_dir.join("captures");
            if cap_root.exists() {
                let mut stack = vec![cap_root.clone()];
                while let Some(dir) = stack.pop() {
                    if let Ok(rd) = std::fs::read_dir(&dir) {
                        for entry in rd.flatten() {
                            let p = entry.path();
                            if p.is_dir() {
                                stack.push(p);
                            } else if p.is_file() {
                                if let Ok(rel) = p.strip_prefix(&cap_root) {
                                    let entry_name = format!(
                                        "captures/{}",
                                        rel.to_string_lossy().replace('\\', "/")
                                    );
                                    if let Ok(bytes) = std::fs::read(&p) {
                                        zip.start_file(&entry_name, options)
                                            .map_err(|e| format!("写入截图失败: {e}"))?;
                                        zip.write_all(&bytes)
                                            .map_err(|e| format!("写入截图字节失败: {e}"))?;
                                        capture_files += 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let manifest = BackupManifest {
            format: BACKUP_FORMAT.to_string(),
            schema_version: BACKUP_SCHEMA_VERSION,
            app_version: app_version.to_string(),
            exported_at: Utc::now().timestamp_millis(),
            db_sha256,
            includes_secrets: false,
            includes_captures: include_captures,
            capture_files,
        };
        let manifest_json = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| format!("序列化备份清单失败: {e}"))?;
        zip.start_file("manifest.json", options)
            .map_err(|e| format!("写入 manifest.json 失败: {e}"))?;
        zip.write_all(&manifest_json)
            .map_err(|e| format!("写入 manifest.json 内容失败: {e}"))?;

        zip.finish().map_err(|e| format!("封包 .lucidbackup 失败: {e}"))?;
        let total_bytes = std::fs::metadata(output_path).map(|m| m.len()).unwrap_or(0);

        Ok(BackupExportResult {
            output_path: output_path.to_string_lossy().into_owned(),
            total_bytes,
            manifest,
        })
    })();

    let _ = std::fs::remove_dir_all(&tmp_dir);
    result
}

/// 校验并原子恢复 `.lucidbackup` 快照，自动留存恢复前数据库副本并重建内存题库索引
pub fn restore_lucid_backup(
    db: &Database,
    bank_svc: &BankService,
    app_data_dir: &Path,
    backup_path: &Path,
) -> Result<BackupRestoreResult, String> {
    let file = std::fs::File::open(backup_path)
        .map_err(|e| format!("无法打开备份文件: {e}"))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("不是有效的 .lucidbackup ZIP 压缩包: {e}"))?;

    let manifest: BackupManifest = {
        let mut mf = archive
            .by_name("manifest.json")
            .map_err(|_| "备份包缺少 manifest.json 清单文件，拒绝恢复。".to_string())?;
        let mut raw = String::new();
        mf.read_to_string(&mut raw)
            .map_err(|e| format!("读取 manifest.json 失败: {e}"))?;
        serde_json::from_str(&raw).map_err(|e| format!("解析 manifest.json 失败: {e}"))?
    };

    if manifest.format != BACKUP_FORMAT {
        return Err(format!("不支持的备份格式: {}", manifest.format));
    }
    if manifest.schema_version > BACKUP_SCHEMA_VERSION {
        return Err(format!(
            "备份包 Schema 版本（v{}）高于当前客户端支持版本（v{}），请升级后再恢复。",
            manifest.schema_version, BACKUP_SCHEMA_VERSION
        ));
    }

    let tmp_dir =
        std::env::temp_dir().join(format!("lucid_backup_restore_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建恢复临时目录失败: {e}"))?;
    let extracted_db = tmp_dir.join("lucid.db");

    let result = (|| {
        {
            let mut db_entry = archive
                .by_name("lucid.db")
                .map_err(|_| "备份包缺少 lucid.db 数据库文件。".to_string())?;
            let mut bytes = Vec::new();
            db_entry
                .read_to_end(&mut bytes)
                .map_err(|e| format!("读取备份数据库失败: {e}"))?;
            let actual_sha = sha256_bytes_hex(&bytes);
            if actual_sha != manifest.db_sha256 {
                return Err("备份包 lucid.db SHA-256 校验不匹配，文件可能已损坏。".into());
            }
            std::fs::write(&extracted_db, &bytes)
                .map_err(|e| format!("写入临时快照数据库失败: {e}"))?;
        }

        // 先对当前数据库留存一份恢复前安全快照
        let pre_restore_path = app_data_dir.join("lucid.db.pre-restore");
        db.backup_to_file(&pre_restore_path)?;

        // 使用 SQLite Online Backup API 原子替换当前数据库
        db.restore_from_file(&extracted_db)?;

        // 恢复可选截图目录（严格防范跨平台 Zip Slip、Windows 盘符前缀与超大条目炸弹）
        const MAX_CAPTURE_ENTRY_BYTES: u64 = 20 * 1024 * 1024;
        let mut restored_captures = 0usize;
        let cap_root = app_data_dir.join("captures");
        for i in 0..archive.len() {
            if let Ok(entry) = archive.by_index(i) {
                if entry.is_dir() {
                    continue;
                }
                let name = entry.name().map(|c| c.into_owned()).unwrap_or_default();
                if let Some(rel) = name.strip_prefix("captures/") {
                    if rel.is_empty() || rel.contains(':') || rel.contains('\\') {
                        continue;
                    }
                    let rel_path = Path::new(rel);
                    let mut safe_parts = Vec::new();
                    let mut valid = true;
                    for comp in rel_path.components() {
                        match comp {
                            std::path::Component::Normal(part) => safe_parts.push(part),
                            _ => {
                                valid = false;
                                break;
                            }
                        }
                    }
                    if !valid || safe_parts.is_empty() {
                        continue;
                    }
                    let mut dst = cap_root.clone();
                    for part in safe_parts {
                        dst.push(part);
                    }
                    if let Some(parent) = dst.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    let mut buf = Vec::new();
                    let limited = entry.take(MAX_CAPTURE_ENTRY_BYTES + 1);
                    let mut reader = limited;
                    if reader.read_to_end(&mut buf).is_ok()
                        && (buf.len() as u64) <= MAX_CAPTURE_ENTRY_BYTES
                        && std::fs::write(&dst, &buf).is_ok()
                    {
                        restored_captures += 1;
                    }
                }
            }
        }

        // 立即重建题库内存倒排索引
        let _ = bank_svc.rebuild_index(db)?;

        Ok(BackupRestoreResult {
            ok: true,
            restored_captures,
            pre_restore_backup_path: pre_restore_path.to_string_lossy().into_owned(),
            manifest,
        })
    })();

    let _ = std::fs::remove_dir_all(&tmp_dir);
    result
}

/// 严格脱敏文本中的 API Key、Bearer Token、口令与密钥字段
pub fn redact_sensitive_text(input: &str) -> String {
    let patterns = [
        (r"(?i)Bearer\s+[A-Za-z0-9._\-+/=]{8,}", "Bearer [REDACTED]"),
        (r"sk-[A-Za-z0-9_\-]{8,}", "sk-[REDACTED]"),
        (
            r#"(?i)(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*[^\s,;"'&]+"#,
            "$1=[REDACTED]",
        ),
    ];
    let mut out = input.to_string();
    for (pat, rep) in patterns {
        if let Ok(re) = Regex::new(pat) {
            out = re.replace_all(&out, rep).into_owned();
        }
    }
    out
}

/// 导出最近 24h 脱敏诊断日志包（绝不含任何明文 API Key / Token / AppSecret）
pub fn export_diagnostics_bundle(
    db: &Database,
    output_path: &Path,
    meta_summary: serde_json::Value,
) -> Result<DiagnosticsExportResult, String> {
    if let Some(parent) = output_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建诊断导出目录失败: {e}"))?;
    }
    let since_ms = Utc::now().timestamp_millis() - 24 * 3600 * 1000;

    let logs: Vec<serde_json::Value> = db.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, created_at, scenario, provider_id, model_id, is_backup, status_code,
                        status, total_tokens, usage_source, ttft_ms, total_ms, error_message
                 FROM api_request_logs
                 WHERE created_at >= ?1
                 ORDER BY created_at DESC
                 LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([since_ms], |r| {
                let err_msg: String = r.get::<_, Option<String>>(12)?.unwrap_or_default();
                Ok(serde_json::json!({
                    "id": r.get::<_, String>(0)?,
                    "createdAt": r.get::<_, i64>(1)?,
                    "scenario": r.get::<_, String>(2)?,
                    "providerId": r.get::<_, String>(3)?,
                    "modelId": r.get::<_, String>(4)?,
                    "isBackup": r.get::<_, i64>(5)? != 0,
                    "httpStatus": r.get::<_, Option<i64>>(6)?,
                    "status": r.get::<_, String>(7)?,
                    "totalTokens": r.get::<_, i64>(8)?,
                    "usageSource": r.get::<_, String>(9)?,
                    "ttftMs": r.get::<_, Option<i64>>(10)?,
                    "totalMs": r.get::<_, i64>(11)?,
                    "errorMessage": redact_sensitive_text(&err_msg),
                }))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    })?;

    let payload = serde_json::json!({
        "format": "lucid-diagnostics-24h",
        "exportedAt": Utc::now().timestamp_millis(),
        "sanitized": true,
        "system": meta_summary,
        "db": db.diagnostics()?,
        "requestLogs24h": logs,
    });
    let raw_json = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("序列化诊断日志包失败: {e}"))?;
    let redacted = redact_sensitive_text(&raw_json);
    std::fs::write(output_path, redacted.as_bytes())
        .map_err(|e| format!("写入诊断日志包失败: {e}"))?;

    Ok(DiagnosticsExportResult {
        output_path: output_path.to_string_lossy().into_owned(),
        log_count_24h: logs.len(),
        total_bytes: redacted.len() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::Mutex;

    #[derive(Default)]
    struct TestSecretStore {
        map: Mutex<HashMap<String, String>>,
    }

    impl SecretStore for TestSecretStore {
        fn get_secret(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.map.lock().unwrap().get(account).cloned())
        }
        fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {
            self.map
                .lock()
                .unwrap()
                .insert(account.to_string(), secret.to_string());
            Ok(())
        }
        fn delete_secret(&self, account: &str) -> Result<(), String> {
            self.map.lock().unwrap().remove(account);
            Ok(())
        }
    }

    fn temp_workspace() -> (Database, BankService, PathBuf) {
        let dir = std::env::temp_dir().join(format!("lucid_m7_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("lucid.db")).unwrap();
        let bank_svc = BankService::new(&db).unwrap();
        (db, bank_svc, dir)
    }

    #[test]
    fn imports_legacy_extension_config_and_stores_keys_only_in_secret_store() {
        let (db, _bank_svc, dir) = temp_workspace();
        let secrets = TestSecretStore::default();
        let sample = serde_json::json!({
            "apiConfig": {
                "endpoint": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "apiKey": "sk-legacy-qwen-secret-999",
                "model": "qwen3-vl-plus",
                "reasoningEffort": "low",
                "imageDetail": "high",
                "backupEnabled": true,
                "backupEndpoint": "https://api.deepseek.com",
                "backupApiKey": "sk-legacy-ds-secret-888",
                "backupModel": "deepseek-chat",
                "backupEffort": "minimal"
            },
            "syllabusMode": "general",
            "customPrompt": "优先输出简短结论"
        })
        .to_string();

        let res = import_legacy_extension_config(&db, &secrets, &sample).unwrap();
        assert!(res.imported_primary);
        assert!(res.imported_backup);
        assert!(res.syllabus_imported);
        assert_eq!(res.primary_model, "qwen3-vl-plus");
        assert_eq!(res.backup_model, "deepseek-chat");
        assert_eq!(
            secrets.get_secret("provider:qwen").unwrap().as_deref(),
            Some("sk-legacy-qwen-secret-999")
        );
        assert_eq!(
            secrets.get_secret("provider:deepseek").unwrap().as_deref(),
            Some("sk-legacy-ds-secret-888")
        );

        let route = get_active_route(&db).unwrap();
        assert_eq!(route.primary.provider_id, "qwen");
        assert_eq!(route.primary.model_id, "qwen3-vl-plus");
        assert!(route.backup_enabled);
        assert_eq!(route.backup.unwrap().model_id, "deepseek-chat");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_restore_roundtrip_is_consistent_and_redacts_secrets() {
        let (db, bank_svc, dir) = temp_workspace();
        let seeded = seed_mock_exam_bank(&db, &bank_svc).unwrap();
        assert_eq!(seeded.total_count, 4);

        // 写入模拟 receiver_token 与原图，验证导出后 SQLite 原始二进制页中零明文残留
        let secret_receiver_tok = "tok_ultra_secret_receiver_9988776655";
        db.set_setting(
            "receiver_token",
            &serde_json::to_string(secret_receiver_tok).unwrap(),
        )
        .unwrap();

        let cap_file = dir.join("captures").join("2026-12").join("sample.jpg");
        std::fs::create_dir_all(cap_file.parent().unwrap()).unwrap();
        std::fs::write(&cap_file, b"FAKE_JPEG_DATA").unwrap();

        let backup_file = dir.join("export.lucidbackup");
        let exp = export_lucid_backup(&db, &dir, "3.0.3", &backup_file, true).unwrap();
        assert!(!exp.manifest.includes_secrets);
        assert_eq!(exp.manifest.capture_files, 1);

        // 严格断言：导出包内的 lucid.db 原始字节中不可包含明文 receiver_token（secure_delete + VACUUM）
        {
            let mut zip_check = ZipArchive::new(std::fs::File::open(&backup_file).unwrap()).unwrap();
            let mut db_entry = zip_check.by_name("lucid.db").unwrap();
            let mut raw_db = Vec::new();
            db_entry.read_to_end(&mut raw_db).unwrap();
            let needle = secret_receiver_tok.as_bytes();
            assert!(
                !raw_db.windows(needle.len()).any(|w| w == needle),
                "导出备份的 SQLite 二进制页中严禁残留明文 receiver_token"
            );
        }

        // 清空本地原图并删库内题库，模拟新机器或误删后恢复
        let purged = purge_all_captures(&db, &dir).unwrap();
        assert_eq!(purged.removed_files, 1);
        assert!(!cap_file.exists());
        db.with_conn(|conn| {
            conn.execute("DELETE FROM question_banks", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
        let _ = bank_svc.rebuild_index(&db).unwrap();
        assert_eq!(bank_svc.indexed_question_count(), 0);

        // 恢复 .lucidbackup 并验证题库内存索引与截图均完整归位
        let restored = restore_lucid_backup(&db, &bank_svc, &dir, &backup_file).unwrap();
        assert!(restored.ok);
        assert_eq!(restored.restored_captures, 1);
        assert_eq!(bank_svc.indexed_question_count(), 4);
        assert!(cap_file.exists());

        // 验证 24h 诊断包严格脱敏敏感信息
        let diag_path = dir.join("diag.json");
        let diag = export_diagnostics_bundle(
            &db,
            &diag_path,
            serde_json::json!({
                "note": "Authorization: Bearer sk-secret-token-1234567890 token=abc123456"
            }),
        )
        .unwrap();
        assert!(diag.total_bytes > 0);
        let content = std::fs::read_to_string(&diag_path).unwrap();
        assert!(!content.contains("sk-secret-token-1234567890"));
        assert!(!content.contains("abc123456"));
        assert!(content.contains("[REDACTED]"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_restore_rejects_zip_slip_and_windows_drive_prefix() {
        let (db, bank_svc, dir) = temp_workspace();
        let backup_file = dir.join("base.lucidbackup");
        export_lucid_backup(&db, &dir, "3.0.3", &backup_file, false).unwrap();

        // 复制基础备份并注入恶意路径条目（../ 穿越、Windows 盘符前缀 C:/ 与反斜杠）
        let evil_zip_path = dir.join("evil.lucidbackup");
        {
            let mut src_zip = ZipArchive::new(std::fs::File::open(&backup_file).unwrap()).unwrap();
            let mut dst_zip = ZipWriter::new(std::fs::File::create(&evil_zip_path).unwrap());
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for i in 0..src_zip.len() {
                let mut entry = src_zip.by_index(i).unwrap();
                let name = entry.name().unwrap().to_string();
                let mut data = Vec::new();
                entry.read_to_end(&mut data).unwrap();
                dst_zip.start_file(name, opts).unwrap();
                dst_zip.write_all(&data).unwrap();
            }
            for bad in [
                "captures/../escape.txt",
                "captures/C:/Windows/evil.txt",
                "captures/2026-12\\evil.txt",
            ] {
                dst_zip.start_file(bad, opts).unwrap();
                dst_zip.write_all(b"EVIL").unwrap();
            }
            dst_zip.start_file("captures/2026-12/safe.jpg", opts).unwrap();
            dst_zip.write_all(b"SAFE").unwrap();
            dst_zip.finish().unwrap();
        }

        let res = restore_lucid_backup(&db, &bank_svc, &dir, &evil_zip_path).unwrap();
        assert!(res.ok);
        assert_eq!(res.restored_captures, 1);
        assert!(dir.join("captures/2026-12/safe.jpg").exists());
        assert!(!dir.join("escape.txt").exists());
        assert!(!dir.join("captures/C:/Windows/evil.txt").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
