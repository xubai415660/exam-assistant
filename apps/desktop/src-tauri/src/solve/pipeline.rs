use crate::banks::BankService;
use crate::capture::{
    calibrate_region, capture_region_png, compute_dhash_from_bytes, dhash_distance, list_monitors,
    monitor_to_full_region, preprocess_and_save_capture, resolve_safe_capture_path, CaptureRegion,
    ProcessedCapture,
};
use crate::commands::HudDisplayPayload;
use crate::db::Database;
use crate::matcher::MatchOptions;
use crate::models::router::{execute_with_failover, FailoverPolicy, ModelCallInput, StreamDeltaEvent};
use crate::models::store::{
    get_active_route, get_config_version, resolve_route_target, KeyringSecretStore, RouteSlot,
    SecretStore,
};
use crate::models::ModelService;
use crate::ocr::{recognize_image_bytes, run_sample_ocr_probe, OcrLine};
use crate::solve::history::{
    finalize_solve_record, get_solve_record_detail, insert_pending_solve_record,
    FinalizeSolveUpdate, PendingSolveInsert, SolveRecordSummary,
};
use crate::bridge::normalize_solve_mode;
use crate::solve::layout::{
    build_solve_prompts, extract_questions_from_ocr, has_exam_question_signal,
    is_invalid_or_non_question_answer, merge_partial_bank_and_model, normalize_stem_prefix_40,
    normalize_truncated_answer, parse_answer_summary, stem_prefix_similarity, BankHitRecord,
};
use crate::window::{show_hud, WindowController};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveStatusEvent {
    pub request_id: u64,
    pub stage: String,
    pub message: String,
    pub trigger_source: String,
    pub model: String,
    pub is_backup: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveChunkEvent {
    pub request_id: u64,
    pub phase: String,
    pub delta: String,
    pub accumulated: String,
    pub is_backup: bool,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveDoneEvent {
    pub request_id: u64,
    pub record: SolveRecordSummary,
    pub hud_payload: HudDisplayPayload,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveErrorEvent {
    pub request_id: u64,
    pub error: String,
    pub record_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchStateSnapshot {
    pub enabled: bool,
    pub has_region: bool,
    pub region: Option<CaptureRegion>,
    pub paused_by_boss: bool,
}

/// 64-bit dHash 自动监测稳定帧状态机（800ms 采样 + 连续 2 帧稳定 + ≥6 汉明距离变化 + 1.5s 冷却）
#[derive(Debug, Clone)]
pub struct AutoWatchTracker {
    pub last_solved_dhash: Option<String>,
    pub prev_sample_dhash: Option<String>,
    pub stable_streak: u8,
    pub last_trigger_at_ms: i64,
    pub stable_max_dist: u32,
    pub change_min_dist: u32,
    pub required_streak: u8,
    pub cooldown_ms: i64,
}

impl Default for AutoWatchTracker {
    fn default() -> Self {
        Self {
            last_solved_dhash: None,
            prev_sample_dhash: None,
            stable_streak: 0,
            last_trigger_at_ms: -10_000,
            stable_max_dist: 2,
            change_min_dist: 6,
            required_streak: 2,
            cooldown_ms: 1500,
        }
    }
}

impl AutoWatchTracker {
    /// 输入一帧新 dHash 与当前单调时间（ms），返回是否应立即触发一次自动识题。
    pub fn observe(&mut self, dhash: &str, now_ms: i64) -> bool {
        if let Some(ref prev) = self.prev_sample_dhash {
            if dhash_distance(prev, dhash) <= self.stable_max_dist {
                self.stable_streak = self.stable_streak.saturating_add(1);
            } else {
                self.stable_streak = 0;
            }
        } else {
            self.stable_streak = 1;
        }
        self.prev_sample_dhash = Some(dhash.to_string());

        let changed_from_solved = self
            .last_solved_dhash
            .as_deref()
            .map(|h| dhash_distance(h, dhash) >= self.change_min_dist)
            .unwrap_or(true);

        if changed_from_solved
            && self.stable_streak >= self.required_streak
            && (now_ms - self.last_trigger_at_ms) >= self.cooldown_ms
        {
            self.last_solved_dhash = Some(dhash.to_string());
            self.last_trigger_at_ms = now_ms;
            self.stable_streak = 0;
            return true;
        }
        false
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// 在统一全局物理像素坐标系下计算监控区与客户端遮挡窗口的最大交集占比（0.0..=1.0），避免混合 DPI 偏移（BUG-016）
pub fn compute_overlap_ratio(watch_rect: &ScreenRect, blocker_rects: &[ScreenRect]) -> f64 {
    let area = watch_rect.width.max(0.0) * watch_rect.height.max(0.0);
    if area <= 1.0 {
        return 0.0;
    }
    let wx2 = watch_rect.x + watch_rect.width;
    let wy2 = watch_rect.y + watch_rect.height;
    let mut max_ratio = 0.0_f64;
    for b in blocker_rects {
        let bx2 = b.x + b.width;
        let by2 = b.y + b.height;
        let ix = (wx2.min(bx2) - watch_rect.x.max(b.x)).max(0.0);
        let iy = (wy2.min(by2) - watch_rect.y.max(b.y)).max(0.0);
        let ratio = (ix * iy) / area;
        if ratio > max_ratio {
            max_ratio = ratio;
        }
    }
    max_ratio
}

fn collect_app_window_rects(app: &AppHandle) -> Vec<ScreenRect> {
    let mut rects = Vec::new();
    for label in ["main", "hud"] {
        if let Some(win) = app.get_webview_window(label) {
            let visible = win.is_visible().unwrap_or(false);
            let minimized = win.is_minimized().unwrap_or(false);
            if !visible || minimized {
                continue;
            }
            if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
                rects.push(ScreenRect {
                    x: pos.x as f64,
                    y: pos.y as f64,
                    width: size.width as f64,
                    height: size.height as f64,
                });
            }
        }
    }
    rects
}

#[derive(Debug, Clone)]
pub struct SolveRunOptions {
    pub trigger_source: String,
    pub solve_mode: String,
    pub force_model: bool,
    pub is_auto: bool,
    pub provider_id_override: Option<String>,
    pub model_id_override: Option<String>,
    pub effort_override: Option<String>,
}

impl Default for SolveRunOptions {
    fn default() -> Self {
        Self {
            trigger_source: "crop".to_string(),
            solve_mode: "hybrid".to_string(),
            force_model: false,
            is_auto: false,
            provider_id_override: None,
            model_id_override: None,
            effort_override: None,
        }
    }
}

impl SolveRunOptions {
    pub fn effective_solve_mode(&self) -> &'static str {
        if self.force_model {
            return "model_only";
        }
        normalize_solve_mode(&self.solve_mode)
    }
}

#[derive(Debug, Clone)]
pub enum PipelineEvent {
    Status(SolveStatusEvent),
    Chunk(SolveChunkEvent),
    Done(Box<SolveDoneEvent>),
    Error(SolveErrorEvent),
    Skipped { request_id: u64, reason: String },
}

struct ActiveTaskHandle {
    request_id: u64,
    cancel_tx: watch::Sender<bool>,
    is_auto: bool,
}

const SESSION_CACHE_CAPACITY: usize = 20;
const SESSION_CACHE_TTL_MS: i64 = 5 * 60 * 1000;

#[derive(Clone)]
pub struct SessionCacheEntry {
    pub dhash: String,
    pub stem_prefix_40: String,
    pub config_version: i64,
    pub banks_version: i64,
    pub bank_question_count: usize,
    pub solve_mode: String,
    pub created_at_ms: i64,
    pub record: SolveRecordSummary,
    pub hud_payload: HudDisplayPayload,
}

pub struct SolveService {
    pub app_data_dir: PathBuf,
    active_request_id: AtomicU64,
    active_task: Mutex<Option<ActiveTaskHandle>>,
    watch_enabled: AtomicBool,
    watch_paused_by_boss: AtomicBool,
    watch_region: Mutex<Option<CaptureRegion>>,
    watch_stop_tx: Mutex<Option<watch::Sender<bool>>>,
    session_cache: Mutex<VecDeque<SessionCacheEntry>>,
}

impl SolveService {
    pub fn new(db: &Database, app_data_dir: PathBuf) -> Self {
        let saved_region = db
            .get_setting("watch_region")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<CaptureRegion>(&raw).ok());

        Self {
            app_data_dir,
            active_request_id: AtomicU64::new(0),
            active_task: Mutex::new(None),
            watch_enabled: AtomicBool::new(false),
            watch_paused_by_boss: AtomicBool::new(false),
            watch_region: Mutex::new(saved_region),
            watch_stop_tx: Mutex::new(None),
            session_cache: Mutex::new(VecDeque::with_capacity(SESSION_CACHE_CAPACITY)),
        }
    }

    pub fn has_active_task(&self) -> bool {
        self.active_task.lock().unwrap().is_some()
    }

    pub fn next_request_id(&self) -> u64 {
        self.active_request_id.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn current_request_id(&self) -> u64 {
        self.active_request_id.load(Ordering::SeqCst)
    }

    pub fn is_latest(&self, request_id: u64) -> bool {
        self.active_request_id.load(Ordering::SeqCst) == request_id
    }

    /// 注册新的在途任务并自动取消上一条未完成的识题任务
    pub fn begin_task(&self, is_auto: bool) -> (u64, watch::Receiver<bool>) {
        let req_id = self.next_request_id();
        let (tx, rx) = watch::channel(false);
        let mut guard = self.active_task.lock().unwrap();
        if let Some(prev) = guard.take() {
            let _ = prev.cancel_tx.send(true);
        }
        *guard = Some(ActiveTaskHandle {
            request_id: req_id,
            cancel_tx: tx,
            is_auto,
        });
        (req_id, rx)
    }

    pub fn clear_task_if_matches(&self, request_id: u64) {
        let mut guard = self.active_task.lock().unwrap();
        if guard.as_ref().map(|t| t.request_id) == Some(request_id) {
            *guard = None;
        }
    }

    pub fn cancel_active(&self, target_id: Option<u64>, only_auto: bool) -> bool {
        let mut guard = self.active_task.lock().unwrap();
        let should_cancel = match guard.as_ref() {
            None => false,
            Some(t) => {
                let id_ok = target_id.map(|id| id == t.request_id).unwrap_or(true);
                let auto_ok = !only_auto || t.is_auto;
                id_ok && auto_ok
            }
        };
        if should_cancel {
            if let Some(t) = guard.take() {
                let _ = t.cancel_tx.send(true);
                return true;
            }
        }
        false
    }

    pub fn get_watch_state(&self) -> WatchStateSnapshot {
        let region = self.watch_region.lock().unwrap().clone();
        WatchStateSnapshot {
            enabled: self.watch_enabled.load(Ordering::SeqCst),
            has_region: region.is_some(),
            region,
            paused_by_boss: self.watch_paused_by_boss.load(Ordering::SeqCst),
        }
    }

    /// 老板键隐身时联动暂停自动监测并立即中止在途自动识题任务。
    pub fn pause_watch_for_boss(&self, app: &AppHandle) {
        if self.watch_enabled.load(Ordering::SeqCst) {
            self.watch_paused_by_boss.store(true, Ordering::SeqCst);
            let _ = self.set_watch_enabled_internal(app, false, true);
        } else {
            let _ = self.cancel_active(None, true);
        }
    }

    pub fn set_watch_region(
        &self,
        app: &AppHandle,
        db: &Database,
        region: Option<CaptureRegion>,
    ) -> Result<WatchStateSnapshot, String> {
        if let Some(ref reg) = region {
            let json = serde_json::to_string(reg).map_err(|e| format!("序列化监控区失败: {e}"))?;
            db.set_setting("watch_region", &json)?;
        } else {
            db.set_setting("watch_region", "null")?;
            // 清除监控区时同步关闭自动监测
            let _ = self.set_watch_enabled(app, false);
        }
        *self.watch_region.lock().unwrap() = region;
        self.session_cache.lock().unwrap().clear();
        let snap = self.get_watch_state();
        let _ = app.emit("watch:state", &snap);
        Ok(snap)
    }

    pub fn set_watch_enabled(
        &self,
        app: &AppHandle,
        enabled: bool,
    ) -> Result<WatchStateSnapshot, String> {
        self.set_watch_enabled_internal(app, enabled, false)
    }

    fn set_watch_enabled_internal(
        &self,
        app: &AppHandle,
        enabled: bool,
        from_boss_pause: bool,
    ) -> Result<WatchStateSnapshot, String> {
        if enabled && self.watch_region.lock().unwrap().is_none() {
            return Err("请先划定固定监控区后再开启自动监测".into());
        }

        // 先停止旧循环
        if let Some(stop_tx) = self.watch_stop_tx.lock().unwrap().take() {
            let _ = stop_tx.send(true);
        }

        self.watch_enabled.store(enabled, Ordering::SeqCst);
        if !from_boss_pause {
            self.watch_paused_by_boss.store(false, Ordering::SeqCst);
        }
        if !enabled {
            // 关闭自动监测立即取消在途自动任务
            let _ = self.cancel_active(None, true);
        } else {
            let (stop_tx, mut stop_rx) = watch::channel(false);
            *self.watch_stop_tx.lock().unwrap() = Some(stop_tx);
            let app_clone = app.clone();

            tauri::async_runtime::spawn(async move {
                let mut tracker = AutoWatchTracker::default();
                let started_at = Instant::now();
                let mut last_occluded_notice_ms: i64 = -10_000;

                loop {
                    tokio::select! {
                        _ = stop_rx.changed() => {
                            if *stop_rx.borrow() {
                                break;
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_millis(800)) => {}
                    }

                    let solve_svc = app_clone.state::<SolveService>();
                    if !solve_svc.watch_enabled.load(Ordering::SeqCst) {
                        break;
                    }
                    let Some(raw_region) = solve_svc.watch_region.lock().unwrap().clone() else {
                        break;
                    };
                    let monitors = list_monitors(&app_clone).unwrap_or_default();
                    let region = calibrate_region(&raw_region, &monitors);

                    // M11 BUG-016 自窗遮挡守卫：统一使用全局物理像素坐标，主窗或浮窗重叠监控区 > 15% 时跳过抓取，0 模型调用
                    let watch_rect = ScreenRect {
                        x: region.physical_rect.x as f64,
                        y: region.physical_rect.y as f64,
                        width: region.physical_rect.width as f64,
                        height: region.physical_rect.height as f64,
                    };
                    let blockers = collect_app_window_rects(&app_clone);
                    let overlap = compute_overlap_ratio(&watch_rect, &blockers);
                    let now_ms = started_at.elapsed().as_millis() as i64;
                    if overlap > 0.15 {
                        if now_ms - last_occluded_notice_ms >= 4000 {
                            last_occluded_notice_ms = now_ms;
                            let msg = "监控区被客户端窗口遮挡，已暂停抓取";
                            let _ = app_clone.emit(
                                "watch:notice",
                                serde_json::json!({
                                    "kind": "occluded",
                                    "message": msg,
                                    "timestamp": Utc::now().timestamp_millis(),
                                }),
                            );
                            let _ = app_clone.emit(
                                "lucid:hud-notice",
                                serde_json::json!({
                                    "kind": "occluded",
                                    "message": msg,
                                    "timestamp": Utc::now().timestamp_millis(),
                                }),
                            );
                        }
                        continue;
                    }

                    let cap_res = tokio::task::spawn_blocking(move || {
                        capture_region_png(&region)
                            .and_then(|bytes| compute_dhash_from_bytes(&bytes).map(|h| (bytes, h)))
                    })
                    .await;

                    let Ok(Ok((raw_png, dhash))) = cap_res else {
                        continue;
                    };

                    // 截屏耗时期间若已关闭自动监测或触发老板键隐身，必须立即终止，严禁重新弹出浮窗
                    if !solve_svc.watch_enabled.load(Ordering::SeqCst) || *stop_rx.borrow() {
                        break;
                    }

                    let now_ms = started_at.elapsed().as_millis() as i64;
                    if tracker.observe(&dhash, now_ms) {
                        let _ = trigger_solve_with_bytes(
                            &app_clone,
                            raw_png,
                            "auto_watch",
                            false,
                            None,
                            None,
                            None,
                            None,
                            true,
                        );
                    }
                }
            });
        }

        let snap = self.get_watch_state();
        let _ = app.emit("watch:state", &snap);
        Ok(snap)
    }

    pub fn try_session_cache(
        &self,
        dhash: &str,
        config_version: i64,
        banks_version: i64,
        bank_question_count: usize,
        solve_mode: &str,
    ) -> Option<(SolveRecordSummary, HudDisplayPayload)> {
        self.try_session_cache_at(
            dhash,
            "",
            config_version,
            banks_version,
            bank_question_count,
            solve_mode,
            Utc::now().timestamp_millis(),
        )
    }

    /// 20 槽 LRU 滑动窗口查询：支持像素 dHash（<=4）或归一化题干前 40 字语义相似度（>=0.90）
    #[allow(clippy::too_many_arguments)]
    pub fn try_session_cache_at(
        &self,
        dhash: &str,
        stem_text: &str,
        config_version: i64,
        banks_version: i64,
        bank_question_count: usize,
        solve_mode: &str,
        now_ms: i64,
    ) -> Option<(SolveRecordSummary, HudDisplayPayload)> {
        let normalized_mode = normalize_solve_mode(solve_mode);
        let stem_prefix = normalize_stem_prefix_40(stem_text);
        let has_stem = stem_prefix.chars().count() >= 8;
        let mut guard = self.session_cache.lock().unwrap();
        // 清理 5 分钟过期条目
        guard.retain(|e| now_ms.saturating_sub(e.created_at_ms) <= SESSION_CACHE_TTL_MS);

        let found_idx = guard.iter().position(|entry| {
            if entry.config_version != config_version
                || entry.banks_version != banks_version
                || entry.bank_question_count != bank_question_count
                || entry.solve_mode != normalized_mode
            {
                return false;
            }
            if !dhash.is_empty() && dhash_distance(&entry.dhash, dhash) <= 4 {
                return true;
            }
            if has_stem
                && entry.stem_prefix_40.chars().count() >= 8
                && stem_prefix_similarity(&entry.stem_prefix_40, &stem_prefix) >= 0.90
            {
                return true;
            }
            false
        })?;

        let entry = guard.remove(found_idx)?;
        let mut hud = entry.hud_payload.clone();
        if !hud.source_label.contains("复用近期") {
            hud.source_label = "复用近期 · 0 Token".to_string();
        }
        let rec = entry.record.clone();
        guard.push_front(entry);
        Some((rec, hud))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_session_cache(
        &self,
        dhash: String,
        config_version: i64,
        banks_version: i64,
        bank_question_count: usize,
        solve_mode: &str,
        record: SolveRecordSummary,
        hud_payload: HudDisplayPayload,
    ) {
        // 无效/失败/未命中结果不进入复用缓存
        if matches!(
            record.result_source.as_str(),
            "error" | "miss" | "invalid"
        ) || record.status != "done"
        {
            return;
        }
        let stem_prefix_40 = normalize_stem_prefix_40(&record.question_text);
        let entry = SessionCacheEntry {
            dhash,
            stem_prefix_40,
            config_version,
            banks_version,
            bank_question_count,
            solve_mode: normalize_solve_mode(solve_mode).to_string(),
            created_at_ms: Utc::now().timestamp_millis(),
            record,
            hud_payload,
        };
        let mut guard = self.session_cache.lock().unwrap();
        guard.push_front(entry);
        while guard.len() > SESSION_CACHE_CAPACITY {
            guard.pop_back();
        }
    }
}

pub fn build_hud_payload_from_summary(
    request_id: u64,
    summary: &SolveRecordSummary,
) -> HudDisplayPayload {
    let source_label = match summary.result_source.as_str() {
        "bank" => "本地题库 · 0 Token".to_string(),
        "hybrid" => format!("题库+模型 · {}", summary.display_model),
        "miss" => "仅题库未命中 · 0 Token".to_string(),
        "invalid" => "无有效考题".to_string(),
        "error" => "识题失败".to_string(),
        _ => {
            if summary.used_backup {
                format!("备线 · {}", summary.display_model)
            } else {
                format!("模型 · {}", summary.display_model)
            }
        }
    };
    HudDisplayPayload {
        request_id: Some(request_id),
        record_id: Some(summary.id.clone()),
        status: if matches!(summary.result_source.as_str(), "error" | "miss" | "invalid")
            || summary.status == "error"
        {
            "error".to_string()
        } else {
            "done".to_string()
        },
        answer: if summary.answer.is_empty() {
            "未识别出有效答案".to_string()
        } else {
            summary.answer.clone()
        },
        qtype: if summary.qtype.is_empty() {
            "题目".to_string()
        } else {
            summary.qtype.clone()
        },
        source_label,
        model: summary.display_model.clone(),
        reason: summary.reason.clone(),
        question: summary.question_text.clone(),
        latency_ms: summary.total_duration_ms.max(0) as u64,
        timestamp: summary.created_at,
        used_backup: Some(summary.used_backup),
    }
}

fn format_question_block(prompt: &str, options: &[String]) -> String {
    let mut out = prompt.trim().to_string();
    for (idx, opt) in options.iter().enumerate() {
        let letter = char::from(b'A' + (idx as u8).min(25));
        out.push_str(&format!("\n{letter}. {}", opt.trim()));
    }
    out
}

/// 三级混合识题核心编排器（截屏结果 → 本地 OCR → 本地题库 → M3 VLM 流式容灾）
/// 支持注入 `ocr_override` 与 `SecretStore`，便于 100% 离线确定性单元测试。
#[allow(clippy::too_many_arguments)]
pub async fn execute_pipeline_core<F>(
    request_id: u64,
    db: &Database,
    bank_svc: &BankService,
    http_client: &reqwest::Client,
    secrets: &dyn SecretStore,
    policy: &FailoverPolicy,
    app_data_dir: &Path,
    captured: ProcessedCapture,
    ocr_override: Option<Vec<OcrLine>>,
    opts: SolveRunOptions,
    cancel_rx: &mut watch::Receiver<bool>,
    mut emit: F,
) -> Result<SolveDoneEvent, String>
where
    F: FnMut(PipelineEvent),
{
    let started_at = Instant::now();
    let effective_mode = opts.effective_solve_mode();
    let is_bank_only = effective_mode == "bank_only";
    let is_model_only = effective_mode == "model_only";
    let record_id = uuid::Uuid::new_v4().to_string();

    if *cancel_rx.borrow() {
        if !opts.is_auto {
            insert_pending_solve_record(
                db,
                &PendingSolveInsert {
                    id: record_id.clone(),
                    trigger_source: opts.trigger_source.clone(),
                    layout: "single".to_string(),
                    screenshot_path: Some(captured.screenshot_rel_path.clone()),
                    thumb_path: Some(captured.thumb_rel_path.clone()),
                    image_dhash: Some(captured.dhash.clone()),
                    ocr_text: String::new(),
                },
            )?;
            mark_cancelled(db, &record_id, started_at.elapsed().as_millis() as i64);
        }
        return Err("识题已取消".into());
    }

    let mut ocr_text = String::new();
    let mut bank_hits: Vec<BankHitRecord> = Vec::new();
    let mut missed_numbers: Vec<i32> = Vec::new();
    let mut conflict_notes: Vec<String> = Vec::new();
    let mut fallback_prompt = String::new();
    let mut fallback_options: Vec<String> = Vec::new();

    // 是否需要先跑本地 OCR：非纯模型（且有题库或 bank_only）或自动监测低信息量门禁
    let need_ocr = (!is_model_only && (is_bank_only || bank_svc.indexed_question_count() > 0))
        || opts.is_auto;

    let mut ocr_lines: Vec<OcrLine> = Vec::new();
    if need_ocr {
        emit(PipelineEvent::Status(SolveStatusEvent {
            request_id,
            stage: "ocr_bank".to_string(),
            message: if is_bank_only {
                "仅题库模式 · 本地 OCR 拆题与严检匹配…".to_string()
            } else if opts.is_auto && is_model_only {
                "自动监测 · 校验监控区考题特征…".to_string()
            } else {
                "本地 OCR 拆题并检索启用题库…".to_string()
            },
            trigger_source: opts.trigger_source.clone(),
            model: "本地题库".to_string(),
            is_backup: false,
        }));

        ocr_lines = if let Some(lines) = ocr_override {
            lines
        } else {
            let png_for_ocr = captured.raw_png_bytes.clone();
            tokio::task::spawn_blocking(move || recognize_image_bytes(&png_for_ocr))
                .await
                .map(|r| r.lines)
                .unwrap_or_default()
        };

        if *cancel_rx.borrow() {
            return Err("识题已取消".into());
        }

        ocr_text = ocr_lines
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
    }

    let questions = if !ocr_lines.is_empty() {
        extract_questions_from_ocr(&ocr_lines)
    } else {
        Vec::new()
    };
    let extracted_count = questions.len();
    if let Some(first_q) = questions.first() {
        fallback_prompt = first_q.stem.clone();
        fallback_options = first_q.options.iter().map(|o| o.text.clone()).collect();
    }

    // M11 BUG-016 自动监测非考题低信息量门禁：无考题特征直接静默跳过（0 Token、不写脏历史）
    let extracted_with_options = questions.iter().filter(|q| q.options.len() >= 2).count();
    if opts.is_auto && !has_exam_question_signal(&ocr_text, extracted_with_options) {
        purge_capture_files_only(app_data_dir, &captured);
        emit(PipelineEvent::Skipped {
            request_id,
            reason: "监控区未检测到有效考题内容，已跳过本次自动识别".to_string(),
        });
        return Err("auto_watch_skipped_non_question".into());
    }

    insert_pending_solve_record(
        db,
        &PendingSolveInsert {
            id: record_id.clone(),
            trigger_source: opts.trigger_source.clone(),
            layout: "single".to_string(),
            screenshot_path: Some(captured.screenshot_rel_path.clone()),
            thumb_path: Some(captured.thumb_rel_path.clone()),
            image_dhash: Some(captured.dhash.clone()),
            ocr_text: ocr_text.clone(),
        },
    )?;

    if *cancel_rx.borrow() {
        mark_cancelled(db, &record_id, started_at.elapsed().as_millis() as i64);
        return Err("识题已取消".into());
    }

    // ========== Stage 2: 本地题库高速严格匹配 ==========
    if !is_model_only && bank_svc.indexed_question_count() > 0 {
        for (idx, q) in questions.iter().enumerate() {
            let page_no = q.page_number.unwrap_or((idx + 1) as i32);
            match bank_svc.match_live(
                db,
                q,
                &MatchOptions {
                    ocr_tolerance: true,
                    resolve_conflict_by_priority: false,
                },
            ) {
                Ok(res) if res.status == "hit" => {
                    if let Some(mapped) = res.mapped {
                        let bq = res.bank_question;
                        let qtype = res
                            .qtype
                            .or_else(|| q.qtype.clone())
                            .unwrap_or_else(|| "单选题".to_string());
                        bank_hits.push(BankHitRecord {
                            page_number: page_no,
                            bank_id: res.bank_id.unwrap_or_default(),
                            bank_name: res.bank_name.unwrap_or_else(|| "本地题库".to_string()),
                            question_id: bq.as_ref().and_then(|x| x.id),
                            reordered: mapped.reordered,
                            mapped_options: mapped.mapped_options,
                            qtype,
                            answer_display: mapped.answer_display,
                            multi_token: mapped.multi_token,
                            single_answer_only: mapped.single_answer_only,
                            qa_answer: mapped.qa_answer,
                            explanation: bq.as_ref().map(|x| x.explanation.clone()).unwrap_or_default(),
                            prompt: q.stem.clone(),
                            options: q.options.iter().map(|o| o.text.clone()).collect(),
                        });
                    } else {
                        missed_numbers.push(page_no);
                    }
                }
                Ok(res) if res.status == "conflict" => {
                    missed_numbers.push(page_no);
                    let banks_str = res
                        .candidates
                        .iter()
                        .map(|c| format!("{}({})", c.bank_name, c.answer))
                        .collect::<Vec<_>>()
                        .join(" vs ");
                    conflict_notes.push(format!(
                        "第{page_no}题存在多题库答案冲突（{banks_str}）{}",
                        if is_bank_only {
                            "，仅题库模式已拒绝盲猜"
                        } else {
                            "，已自动交由视觉模型复核"
                        }
                    ));
                }
                _ => {
                    missed_numbers.push(page_no);
                }
            }
        }

        // 全部题目均精确命中本地题库：0 Token 秒出
        if extracted_count > 0 && bank_hits.len() == extracted_count {
            let is_multi = bank_hits.len() > 1;
            let (answer, qtype, reason, question_text, options) = if is_multi {
                let ans = bank_hits
                    .iter()
                    .map(|h| format!("{}:{}", h.page_number, h.multi_token))
                    .collect::<Vec<_>>()
                    .join("  ");
                let rsn = bank_hits
                    .iter()
                    .map(|h| {
                        format!(
                            "{}: 命中「{}」{}{}",
                            h.page_number,
                            h.bank_name,
                            if h.reordered { "（选项换序已重映射）" } else { "" },
                            if h.explanation.is_empty() {
                                String::new()
                            } else {
                                format!(" · {}", h.explanation)
                            }
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let qt_text = bank_hits
                    .iter()
                    .map(|h| format!("{}. {}", h.page_number, h.prompt))
                    .collect::<Vec<_>>()
                    .join("\n");
                (
                    ans,
                    format!("同屏多题({}道)", bank_hits.len()),
                    rsn,
                    qt_text,
                    Vec::new(),
                )
            } else {
                let hit = &bank_hits[0];
                let mut rsn = format!(
                    "命中本地题库「{}」{}",
                    hit.bank_name,
                    if hit.reordered { "（选项已按屏面顺序重映射）" } else { "" }
                );
                if !hit.explanation.is_empty() {
                    rsn.push('\n');
                    rsn.push_str(&hit.explanation);
                }
                (
                    hit.single_answer_only.clone(),
                    hit.qtype.clone(),
                    rsn,
                    format_question_block(&hit.prompt, &hit.options),
                    hit.options.clone(),
                )
            };

            let total_ms = started_at.elapsed().as_millis() as i64;
            finalize_solve_record(
                db,
                &FinalizeSolveUpdate {
                    id: record_id.clone(),
                    layout: if is_multi { "multi" } else { "single" }.to_string(),
                    result_source: "bank".to_string(),
                    status: "done".to_string(),
                    ocr_text,
                    qtype,
                    question_text,
                    options,
                    answer,
                    reason,
                    raw_output: String::new(),
                    bank_hits,
                    display_model: "本地题库".to_string(),
                    used_backup: false,
                    total_duration_ms: total_ms,
                },
            )?;

            if crate::maintenance::get_capture_retention_days(db) == 0 {
                purge_single_record_capture(db, app_data_dir, &record_id, &captured);
            }

            let detail = get_solve_record_detail(db, app_data_dir, &record_id)?;
            let hud_payload = build_hud_payload_from_summary(request_id, &detail.summary);
            let done = SolveDoneEvent {
                request_id,
                record: detail.summary,
                hud_payload,
            };
            emit(PipelineEvent::Done(Box::new(done.clone())));
            return Ok(done);
        }
    }

    // M11 BUG-018：bank_only 模式严禁发起任何外部大模型请求，直接返回结构化未命中诊断（0 Token）
    if is_bank_only {
        let total_ms = started_at.elapsed().as_millis() as i64;
        let has_enabled_banks = bank_svc.indexed_question_count() > 0;
        let miss_reason = if !has_enabled_banks {
            "当前处于「仅题库模式」，尚未启用任何本地题库。请先在题库中心启用题库，或点击「本次改用模型补答」。".to_string()
        } else if ocr_text.trim().is_empty() {
            "仅题库模式未命中：未能从当前截图中提取到清晰文字，请调整选区或点击「本次改用模型补答」。".to_string()
        } else if !conflict_notes.is_empty() {
            conflict_notes.join("\n")
        } else if !bank_hits.is_empty() {
            format!(
                "仅题库模式部分命中（命中 {}/{} 题，其余未在题库中找到）；已按策略拦截模型调用，可点击「本次改用模型补答」。",
                bank_hits.len(),
                extracted_count
            )
        } else {
            "仅题库模式未命中：启用题库中未找到严格匹配的题干与选项（0 次模型调用）。可点击「本次改用模型补答」。".to_string()
        };
        let q_text = if !fallback_prompt.is_empty() {
            format_question_block(&fallback_prompt, &fallback_options)
        } else {
            ocr_text.clone()
        };
        finalize_solve_record(
            db,
            &FinalizeSolveUpdate {
                id: record_id.clone(),
                layout: if extracted_count > 1 { "multi" } else { "single" }.to_string(),
                result_source: "miss".to_string(),
                status: "done".to_string(),
                ocr_text,
                qtype: "仅题库未命中".to_string(),
                question_text: q_text,
                options: fallback_options,
                answer: String::new(),
                reason: miss_reason,
                raw_output: String::new(),
                bank_hits,
                display_model: "本地题库".to_string(),
                used_backup: false,
                total_duration_ms: total_ms,
            },
        )?;
        let detail = get_solve_record_detail(db, app_data_dir, &record_id)?;
        let hud_payload = build_hud_payload_from_summary(request_id, &detail.summary);
        let done = SolveDoneEvent {
            request_id,
            record: detail.summary,
            hud_payload,
        };
        emit(PipelineEvent::Done(Box::new(done.clone())));
        return Ok(done);
    }

    // ========== Stage 3: VLM 流式识图兜底 / 多题混合补齐 ==========
    let active_route = get_active_route(db)?;
    let mut primary_slot: RouteSlot = active_route.primary.clone();
    let has_override = opts.provider_id_override.is_some() || opts.model_id_override.is_some();
    if let Some(pid) = opts.provider_id_override {
        primary_slot.provider_id = pid;
    }
    if let Some(mid) = opts.model_id_override {
        primary_slot.model_id = mid;
    }
    if let Some(eff) = opts.effort_override {
        primary_slot.reasoning_effort = eff;
    }

    let primary_target = match resolve_route_target(db, secrets, &primary_slot) {
        Ok(t) => t,
        Err(err) => {
            let total_ms = started_at.elapsed().as_millis() as i64;
            let _ = finalize_solve_record(
                db,
                &FinalizeSolveUpdate {
                    id: record_id.clone(),
                    layout: "single".to_string(),
                    result_source: "error".to_string(),
                    status: "error".to_string(),
                    ocr_text,
                    qtype: String::new(),
                    question_text: fallback_prompt,
                    options: fallback_options,
                    answer: String::new(),
                    reason: err.clone(),
                    raw_output: String::new(),
                    bank_hits,
                    display_model: primary_slot.model_id,
                    used_backup: false,
                    total_duration_ms: total_ms,
                },
            );
            emit(PipelineEvent::Error(SolveErrorEvent {
                request_id,
                error: err.clone(),
                record_id: Some(record_id),
            }));
            return Err(err);
        }
    };

    let backup_target = if !has_override && active_route.backup_enabled {
        active_route
            .backup
            .as_ref()
            .and_then(|slot| resolve_route_target(db, secrets, slot).ok())
    } else {
        None
    };

    let is_partial_hybrid = extracted_count > 1 && !bank_hits.is_empty() && !missed_numbers.is_empty();
    let is_multi_layout = extracted_count > 1;

    emit(PipelineEvent::Status(SolveStatusEvent {
        request_id,
        stage: "model".to_string(),
        message: if is_partial_hybrid {
            format!(
                "已命中 {} 题，剩余交由 {} 补齐…",
                bank_hits.len(),
                primary_target.model_id
            )
        } else {
            format!("视觉识题中 · {}…", primary_target.model_id)
        },
        trigger_source: opts.trigger_source.clone(),
        model: primary_target.model_id.clone(),
        is_backup: false,
    }));

    let custom_syllabus = db
        .get_setting("custom_syllabus_prompt")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<String>(&raw).ok());

    let (sys_prompt, user_prompt) = build_solve_prompts(
        custom_syllabus.as_deref(),
        is_multi_layout,
        if is_partial_hybrid {
            &missed_numbers
        } else {
            &[]
        },
    );

    let call_input = ModelCallInput {
        scenario: opts.trigger_source.clone(),
        solve_record_id: Some(record_id.clone()),
        system_prompt: Some(sys_prompt),
        user_text: user_prompt,
        image_data_url: Some(captured.image_data_url.clone()),
        max_tokens: Some(1024),
        temperature: Some(0.05),
        stream: true,
    };

    let mut accumulated = String::new();
    let model_fut = execute_with_failover(
        http_client,
        db,
        &primary_target,
        backup_target.as_ref(),
        &call_input,
        policy,
        |ev: StreamDeltaEvent| {
            if ev.phase == "content" {
                accumulated.push_str(&ev.delta);
            }
            if ev.phase == "failover" {
                emit(PipelineEvent::Status(SolveStatusEvent {
                    request_id,
                    stage: "failover".to_string(),
                    message: ev.delta.clone(),
                    trigger_source: opts.trigger_source.clone(),
                    model: ev.model_id.clone(),
                    is_backup: true,
                }));
            }
            emit(PipelineEvent::Chunk(SolveChunkEvent {
                request_id,
                phase: ev.phase,
                delta: ev.delta,
                accumulated: accumulated.clone(),
                is_backup: ev.is_backup,
                model: ev.model_id,
            }));
        },
    );

    let call_res = tokio::select! {
        res = model_fut => Some(res),
        _ = async {
            while !*cancel_rx.borrow() {
                if cancel_rx.changed().await.is_err() {
                    break;
                }
            }
        } => None,
    };

    let Some(call_res) = call_res else {
        mark_cancelled(db, &record_id, started_at.elapsed().as_millis() as i64);
        return Err("识题已取消".into());
    };

    match call_res {
        Ok(model_res) => {
            let parsed = parse_answer_summary(&model_res.content);
            let final_summary = if is_partial_hybrid {
                merge_partial_bank_and_model(&bank_hits, &parsed)
            } else {
                parsed
            };

            let mut final_reason = final_summary.reason;
            if !conflict_notes.is_empty() {
                let prefix = conflict_notes.join("\n");
                final_reason = if final_reason.is_empty() {
                    prefix
                } else {
                    format!("{prefix}\n{final_reason}")
                };
            }

            let final_question = if !final_summary.question.trim().is_empty() {
                final_summary.question
            } else if !fallback_prompt.is_empty() {
                format_question_block(&fallback_prompt, &fallback_options)
            } else {
                ocr_text.clone()
            };

            let normalized_answer = normalize_truncated_answer(&final_summary.answer);
            let is_invalid = !is_partial_hybrid
                && is_invalid_or_non_question_answer(&normalized_answer, &final_reason);
            let result_source = if is_invalid {
                "invalid"
            } else if is_partial_hybrid {
                "hybrid"
            } else {
                "model"
            };
            if is_invalid && final_reason.trim().is_empty() {
                final_reason = normalized_answer.clone();
            }
            let display_model = if is_partial_hybrid {
                format!("题库+{}", model_res.model_id)
            } else {
                model_res.model_id.clone()
            };
            let layout = if is_multi_layout || final_summary.qtype.contains("多题") {
                "multi"
            } else {
                "single"
            };
            let total_ms = started_at.elapsed().as_millis() as i64;

            finalize_solve_record(
                db,
                &FinalizeSolveUpdate {
                    id: record_id.clone(),
                    layout: layout.to_string(),
                    result_source: result_source.to_string(),
                    status: "done".to_string(),
                    ocr_text,
                    qtype: if is_invalid {
                        "无有效考题".to_string()
                    } else {
                        final_summary.qtype
                    },
                    question_text: final_question,
                    options: fallback_options,
                    answer: normalized_answer,
                    reason: final_reason,
                    raw_output: model_res.content,
                    bank_hits,
                    display_model,
                    used_backup: model_res.used_backup,
                    total_duration_ms: total_ms,
                },
            )?;

            if crate::maintenance::get_capture_retention_days(db) == 0 {
                purge_single_record_capture(db, app_data_dir, &record_id, &captured);
            }

            let detail = get_solve_record_detail(db, app_data_dir, &record_id)?;
            let hud_payload = build_hud_payload_from_summary(request_id, &detail.summary);
            let done = SolveDoneEvent {
                request_id,
                record: detail.summary,
                hud_payload,
            };
            emit(PipelineEvent::Done(Box::new(done.clone())));
            Ok(done)
        }
        Err(err_msg) => {
            let total_ms = started_at.elapsed().as_millis() as i64;
            let _ = finalize_solve_record(
                db,
                &FinalizeSolveUpdate {
                    id: record_id.clone(),
                    layout: if is_multi_layout { "multi" } else { "single" }.to_string(),
                    result_source: "error".to_string(),
                    status: "error".to_string(),
                    ocr_text,
                    qtype: String::new(),
                    question_text: fallback_prompt,
                    options: fallback_options,
                    answer: String::new(),
                    reason: err_msg.clone(),
                    raw_output: String::new(),
                    bank_hits,
                    display_model: primary_target.model_id,
                    used_backup: false,
                    total_duration_ms: total_ms,
                },
            );
            emit(PipelineEvent::Error(SolveErrorEvent {
                request_id,
                error: err_msg.clone(),
                record_id: Some(record_id),
            }));
            Err(err_msg)
        }
    }
}

fn purge_capture_files_only(app_data_dir: &Path, captured: &ProcessedCapture) {
    if !captured.screenshot_rel_path.is_empty() {
        if let Ok(p) = resolve_safe_capture_path(app_data_dir, &captured.screenshot_rel_path) {
            let _ = std::fs::remove_file(p);
        }
    }
    if !captured.thumb_rel_path.is_empty() {
        if let Ok(p) = resolve_safe_capture_path(app_data_dir, &captured.thumb_rel_path) {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn purge_single_record_capture(
    db: &Database,
    app_data_dir: &Path,
    record_id: &str,
    captured: &ProcessedCapture,
) {
    if !captured.screenshot_rel_path.is_empty() {
        if let Ok(p) = resolve_safe_capture_path(app_data_dir, &captured.screenshot_rel_path) {
            let _ = std::fs::remove_file(p);
        }
    }
    if !captured.thumb_rel_path.is_empty() {
        if let Ok(p) = resolve_safe_capture_path(app_data_dir, &captured.thumb_rel_path) {
            let _ = std::fs::remove_file(p);
        }
    }
    let _ = db.with_conn(|conn| {
        conn.execute(
            "UPDATE solve_records SET screenshot_path = '', thumb_path = '' WHERE id = ?1",
            rusqlite::params![record_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    });
}

fn mark_cancelled(db: &Database, record_id: &str, total_ms: i64) {
    let _ = finalize_solve_record(
        db,
        &FinalizeSolveUpdate {
            id: record_id.to_string(),
            layout: "single".to_string(),
            result_source: "error".to_string(),
            status: "cancelled".to_string(),
            ocr_text: String::new(),
            qtype: String::new(),
            question_text: String::new(),
            options: Vec::new(),
            answer: String::new(),
            reason: "已取消".to_string(),
            raw_output: String::new(),
            bank_hits: Vec::new(),
            display_model: String::new(),
            used_backup: false,
            total_duration_ms: total_ms,
        },
    );
}

fn emit_pipeline_event_to_app(app: &AppHandle, solve_svc: &SolveService, ev: PipelineEvent) {
    match ev {
        PipelineEvent::Status(s) => {
            if !solve_svc.is_latest(s.request_id) {
                return;
            }
            let _ = app.emit("solve:status", &s);
            if matches!(s.stage.as_str(), "capturing" | "model") {
                if let Some(receiver) =
                    app.try_state::<std::sync::Arc<crate::receiver::ReceiverService>>()
                {
                    receiver.publish_answer(crate::receiver::IncomingAnswerPayload {
                        status: Some("loading".to_string()),
                        answer: Some("···".to_string()),
                        qtype: Some(s.message.clone()),
                        model: Some(s.model.clone()),
                        request_id: Some(format!("desk-{}", s.request_id)),
                        timestamp: Some(Utc::now().timestamp_millis()),
                        ..Default::default()
                    });
                }
            }
        }
        PipelineEvent::Chunk(c) => {
            if !solve_svc.is_latest(c.request_id) {
                return;
            }
            let _ = app.emit("solve:chunk", &c);
        }
        PipelineEvent::Done(d) => {
            if !solve_svc.is_latest(d.request_id) {
                return;
            }
            let is_non_valid = matches!(
                d.record.result_source.as_str(),
                "miss" | "invalid" | "error"
            );
            let _ = app.emit("solve:done", d.as_ref());
            if is_non_valid {
                // 无效/未命中结果绝不覆写防录屏浮窗已有有效答案，仅发轻提示（BUG-022 / BUG-023）
                let hint = if !d.record.reason.trim().is_empty() {
                    d.record.reason.clone()
                } else {
                    d.hud_payload.answer.clone()
                };
                let _ = app.emit(
                    "lucid:hud-notice",
                    serde_json::json!({
                        "kind": d.record.result_source,
                        "recordId": d.record.id,
                        "message": hint,
                        "timestamp": d.record.created_at,
                    }),
                );
                return;
            }
            let _ = app.emit("lucid:hud-payload", &d.hud_payload);
            if let Some(bridge) = app.try_state::<crate::bridge::BridgeService>() {
                let rec = &d.record;
                let reordered = rec.bank_hits.iter().any(|h| h.reordered);
                let mapped_options = rec
                    .bank_hits
                    .iter()
                    .flat_map(|h| h.mapped_options.clone())
                    .collect();
                bridge.notify_solve_synced(&crate::bridge::BridgeSolveSyncedEvent {
                    record_id: rec.id.clone(),
                    origin_client_id: None,
                    trigger_source: rec.trigger_source.clone(),
                    result_source: rec.result_source.clone(),
                    status: rec.status.clone(),
                    qtype: rec.qtype.clone(),
                    question_text: rec.question_text.clone(),
                    options: rec.options.clone(),
                    answer: rec.answer.clone(),
                    reason: rec.reason.clone(),
                    display_model: rec.display_model.clone(),
                    used_backup: rec.used_backup,
                    duration_ms: rec.total_duration_ms,
                    reordered,
                    mapped_options,
                    timestamp: rec.created_at,
                });
            }
            if let Some(receiver) =
                app.try_state::<std::sync::Arc<crate::receiver::ReceiverService>>()
            {
                let h = &d.hud_payload;
                receiver.publish_answer(crate::receiver::IncomingAnswerPayload {
                    status: Some("done".to_string()),
                    answer: Some(h.answer.clone()),
                    qtype: Some(h.qtype.clone()),
                    reason: Some(h.reason.clone()),
                    question: Some(h.question.clone()),
                    label: Some(h.source_label.clone()),
                    model: Some(h.model.clone()),
                    timestamp: Some(h.timestamp),
                    request_id: Some(format!("desk-{}", d.request_id)),
                    ..Default::default()
                });
            }
        }
        PipelineEvent::Skipped { request_id, reason } => {
            if !solve_svc.is_latest(request_id) {
                return;
            }
            let _ = app.emit(
                "watch:notice",
                serde_json::json!({
                    "kind": "skipped",
                    "message": reason,
                    "timestamp": Utc::now().timestamp_millis(),
                }),
            );
            let _ = app.emit(
                "lucid:hud-notice",
                serde_json::json!({
                    "kind": "skipped",
                    "message": reason,
                    "timestamp": Utc::now().timestamp_millis(),
                }),
            );
        }
        PipelineEvent::Error(e) => {
            if !solve_svc.is_latest(e.request_id) {
                return;
            }
            let _ = app.emit("solve:error", &e);
            // 与无效/未命中记录保持一致：错误事件绝不覆写防录屏浮窗已有有效答案或冲刷手机端，仅发轻提示（BUG-022 / BUG-023）
            let _ = app.emit(
                "lucid:hud-notice",
                serde_json::json!({
                    "kind": "error",
                    "recordId": e.record_id,
                    "message": e.error,
                    "timestamp": Utc::now().timestamp_millis(),
                }),
            );
        }
    }
}

fn resolve_effective_solve_mode(
    app: &AppHandle,
    force_model: bool,
    solve_mode_override: Option<&str>,
) -> String {
    if force_model {
        return "model_only".to_string();
    }
    if let Some(ov) = solve_mode_override {
        if !ov.trim().is_empty() {
            return normalize_solve_mode(ov).to_string();
        }
    }
    if let Some(bridge) = app.try_state::<crate::bridge::BridgeService>() {
        return normalize_solve_mode(&bridge.get_solve_mode()).to_string();
    }
    "hybrid".to_string()
}

/// 公共触发入口：支持 crop / region / fullscreen / sample
pub fn trigger_solve_async(
    app: &AppHandle,
    mode: &str,
    explicit_region: Option<CaptureRegion>,
    force_model: bool,
    sample_text: Option<String>,
    solve_mode_override: Option<String>,
) -> Result<u64, String> {
    let solve_svc = app.state::<SolveService>();
    let is_auto = mode == "auto_watch";
    let effective_solve_mode =
        resolve_effective_solve_mode(app, force_model, solve_mode_override.as_deref());

    // 若为演示题图模式，直接生成离屏 PNG 跳过系统录屏权限
    if mode == "sample" {
        let probe = run_sample_ocr_probe(sample_text);
        if !probe.ok {
            return Err(probe.error.unwrap_or_else(|| "生成演示题图失败".into()));
        }
        let data_url = probe
            .image_data_url
            .ok_or_else(|| "演示题图为空".to_string())?;
        let b64 = data_url
            .split_once(',')
            .map(|(_, d)| d)
            .unwrap_or(&data_url);
        let raw_png = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("解码演示题图失败: {e}"))?;
        return trigger_solve_with_bytes(
            app,
            raw_png,
            "crop",
            force_model,
            Some(effective_solve_mode),
            None,
            None,
            None,
            false,
        );
    }

    // 决定截屏区域（框选显式传入 / 已锁定监控区 / 当前主显示器全屏）
    let monitors = list_monitors(app)?;
    let (region, effective_source) = if let Some(reg) = explicit_region {
        (calibrate_region(&reg, &monitors), mode.to_string())
    } else if mode == "region" || mode == "quick" {
        if let Some(saved) = solve_svc.watch_region.lock().unwrap().clone() {
            (calibrate_region(&saved, &monitors), "region".to_string())
        } else {
            let primary = monitors
                .iter()
                .find(|m| m.is_primary)
                .or_else(|| monitors.first())
                .ok_or_else(|| "未检测到可用显示器".to_string())?;
            (monitor_to_full_region(primary), "fullscreen".to_string())
        }
    } else {
        let primary = monitors
            .iter()
            .find(|m| m.is_primary)
            .or_else(|| monitors.first())
            .ok_or_else(|| "未检测到可用显示器".to_string())?;
        (monitor_to_full_region(primary), "fullscreen".to_string())
    };

    let (request_id, mut cancel_rx) = solve_svc.begin_task(is_auto);
    let win_ctrl = app.state::<WindowController>();
    let _ = show_hud(app, &win_ctrl);

    let _ = app.emit(
        "solve:status",
        &SolveStatusEvent {
            request_id,
            stage: "capture".to_string(),
            message: "截屏预处理中…".to_string(),
            trigger_source: effective_source.clone(),
            model: String::new(),
            is_backup: false,
        },
    );

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let solve_svc = app_clone.state::<SolveService>();
        let db = app_clone.state::<Database>();
        let bank_svc = app_clone.state::<BankService>();
        let model_svc = app_clone.state::<ModelService>();

        let capture_mode = if effective_source == "fullscreen" {
            "fullscreen"
        } else {
            "crop"
        };
        let image_detail = get_active_route(&db)
            .map(|r| r.primary.image_detail)
            .unwrap_or_else(|_| "auto".to_string());
        let app_dir = solve_svc.app_data_dir.clone();

        let cap_res = tokio::task::spawn_blocking(move || {
            let raw_png = capture_region_png(&region)?;
            preprocess_and_save_capture(&app_dir, &raw_png, capture_mode, &image_detail)
        })
        .await;

        let captured = match cap_res {
            Ok(Ok(c)) => c,
            Ok(Err(err)) => {
                emit_pipeline_event_to_app(
                    &app_clone,
                    &solve_svc,
                    PipelineEvent::Error(SolveErrorEvent {
                        request_id,
                        error: err,
                        record_id: None,
                    }),
                );
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
            Err(err) => {
                emit_pipeline_event_to_app(
                    &app_clone,
                    &solve_svc,
                    PipelineEvent::Error(SolveErrorEvent {
                        request_id,
                        error: format!("截屏任务异常: {err}"),
                        record_id: None,
                    }),
                );
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
        };

        // 截屏完成后再次确认在途任务未被取消，避免取消后仍弹出缓存结果
        if *cancel_rx.borrow() {
            solve_svc.clear_task_if_matches(request_id);
            return;
        }

        // 命中 20 槽滑动窗口会话缓存（像素 dHash <= 4 且配置/题库版本/题目数/模式未变化）
        let cfg_ver = get_config_version(&db);
        let banks_ver = crate::bridge::get_banks_version(&db);
        let bank_cnt = bank_svc.indexed_question_count();
        if let Some((cached_rec, mut cached_hud)) = solve_svc.try_session_cache(
            &captured.dhash,
            cfg_ver,
            banks_ver,
            bank_cnt,
            &effective_solve_mode,
        ) {
            purge_capture_files_only(&solve_svc.app_data_dir, &captured);
            cached_hud.request_id = Some(request_id);
            emit_pipeline_event_to_app(
                &app_clone,
                &solve_svc,
                PipelineEvent::Done(Box::new(SolveDoneEvent {
                    request_id,
                    record: cached_rec,
                    hud_payload: cached_hud,
                })),
            );
            solve_svc.clear_task_if_matches(request_id);
            return;
        }

        let dhash_for_cache = captured.dhash.clone();
        let res = execute_pipeline_core(
            request_id,
            &db,
            &bank_svc,
            &model_svc.client,
            &KeyringSecretStore,
            &model_svc.policy,
            &solve_svc.app_data_dir,
            captured,
            None,
            SolveRunOptions {
                trigger_source: effective_source,
                solve_mode: effective_solve_mode.clone(),
                force_model,
                is_auto,
                provider_id_override: None,
                model_id_override: None,
                effort_override: None,
            },
            &mut cancel_rx,
            |ev| emit_pipeline_event_to_app(&app_clone, &solve_svc, ev),
        )
        .await;

        if let Ok(done) = res {
            solve_svc.save_session_cache(
                dhash_for_cache,
                cfg_ver,
                banks_ver,
                bank_cnt,
                &effective_solve_mode,
                done.record,
                done.hud_payload,
            );
        }
        solve_svc.clear_task_if_matches(request_id);
    });

    Ok(request_id)
}

#[allow(clippy::too_many_arguments)]
pub fn trigger_solve_with_bytes(
    app: &AppHandle,
    raw_bytes: Vec<u8>,
    trigger_source: &str,
    force_model: bool,
    solve_mode_override: Option<String>,
    provider_id_override: Option<String>,
    model_id_override: Option<String>,
    effort_override: Option<String>,
    is_auto: bool,
) -> Result<u64, String> {
    let solve_svc = app.state::<SolveService>();
    let effective_solve_mode =
        resolve_effective_solve_mode(app, force_model, solve_mode_override.as_deref());
    let (request_id, mut cancel_rx) = solve_svc.begin_task(is_auto);
    let win_ctrl = app.state::<WindowController>();
    let _ = show_hud(app, &win_ctrl);

    let src = trigger_source.to_string();
    let _ = app.emit(
        "solve:status",
        &SolveStatusEvent {
            request_id,
            stage: "capture".to_string(),
            message: "预处理题目图像中…".to_string(),
            trigger_source: src.clone(),
            model: String::new(),
            is_backup: false,
        },
    );

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let solve_svc = app_clone.state::<SolveService>();
        let db = app_clone.state::<Database>();
        let bank_svc = app_clone.state::<BankService>();
        let model_svc = app_clone.state::<ModelService>();

        let image_detail = get_active_route(&db)
            .map(|r| r.primary.image_detail)
            .unwrap_or_else(|_| "auto".to_string());
        let app_dir = solve_svc.app_data_dir.clone();
        let cap_mode = if src == "fullscreen" { "fullscreen" } else { "crop" };

        let cap_res = tokio::task::spawn_blocking(move || {
            preprocess_and_save_capture(&app_dir, &raw_bytes, cap_mode, &image_detail)
        })
        .await;

        let captured = match cap_res {
            Ok(Ok(c)) => c,
            Ok(Err(err)) => {
                emit_pipeline_event_to_app(
                    &app_clone,
                    &solve_svc,
                    PipelineEvent::Error(SolveErrorEvent {
                        request_id,
                        error: err,
                        record_id: None,
                    }),
                );
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
            Err(err) => {
                emit_pipeline_event_to_app(
                    &app_clone,
                    &solve_svc,
                    PipelineEvent::Error(SolveErrorEvent {
                        request_id,
                        error: format!("图像预处理异常: {err}"),
                        record_id: None,
                    }),
                );
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
        };

        if *cancel_rx.borrow() {
            purge_capture_files_only(&solve_svc.app_data_dir, &captured);
            solve_svc.clear_task_if_matches(request_id);
            return;
        }

        // 自动监测与常规字节流同样接入 20 槽像素 + 题干语义去重缓存（BUG-016）
        let cfg_ver = get_config_version(&db);
        let banks_ver = crate::bridge::get_banks_version(&db);
        let bank_cnt = bank_svc.indexed_question_count();
        let allow_cache = src != "retry"
            && provider_id_override.is_none()
            && model_id_override.is_none()
            && effort_override.is_none();

        if allow_cache {
            if let Some((cached_rec, mut cached_hud)) = solve_svc.try_session_cache(
                &captured.dhash,
                cfg_ver,
                banks_ver,
                bank_cnt,
                &effective_solve_mode,
            ) {
                purge_capture_files_only(&solve_svc.app_data_dir, &captured);
                cached_hud.request_id = Some(request_id);
                emit_pipeline_event_to_app(
                    &app_clone,
                    &solve_svc,
                    PipelineEvent::Done(Box::new(SolveDoneEvent {
                        request_id,
                        record: cached_rec,
                        hud_payload: cached_hud,
                    })),
                );
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
        }

        // 自动监测通道先跑轻量 OCR，同时做题干语义去重与低信息量检查，命中缓存直接 0 Token 复用
        let mut pre_ocr: Option<Vec<OcrLine>> = None;
        if is_auto && allow_cache {
            let png_for_ocr = captured.raw_png_bytes.clone();
            let lines = tokio::task::spawn_blocking(move || recognize_image_bytes(&png_for_ocr))
                .await
                .map(|r| r.lines)
                .unwrap_or_default();
            if *cancel_rx.borrow() {
                purge_capture_files_only(&solve_svc.app_data_dir, &captured);
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
            let ocr_joined = lines
                .iter()
                .map(|l| l.text.as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let extracted = extract_questions_from_ocr(&lines);
            let stem_probe = extracted
                .first()
                .map(|q| q.stem.as_str())
                .unwrap_or(ocr_joined.as_str());
            if let Some((cached_rec, mut cached_hud)) = solve_svc.try_session_cache_at(
                &captured.dhash,
                stem_probe,
                cfg_ver,
                banks_ver,
                bank_cnt,
                &effective_solve_mode,
                Utc::now().timestamp_millis(),
            ) {
                purge_capture_files_only(&solve_svc.app_data_dir, &captured);
                cached_hud.request_id = Some(request_id);
                emit_pipeline_event_to_app(
                    &app_clone,
                    &solve_svc,
                    PipelineEvent::Done(Box::new(SolveDoneEvent {
                        request_id,
                        record: cached_rec,
                        hud_payload: cached_hud,
                    })),
                );
                solve_svc.clear_task_if_matches(request_id);
                return;
            }
            pre_ocr = Some(lines);
        }

        let dhash_for_cache = captured.dhash.clone();
        let res = execute_pipeline_core(
            request_id,
            &db,
            &bank_svc,
            &model_svc.client,
            &KeyringSecretStore,
            &model_svc.policy,
            &solve_svc.app_data_dir,
            captured,
            pre_ocr,
            SolveRunOptions {
                trigger_source: src,
                solve_mode: effective_solve_mode.clone(),
                force_model,
                is_auto,
                provider_id_override,
                model_id_override,
                effort_override,
            },
            &mut cancel_rx,
            |ev| emit_pipeline_event_to_app(&app_clone, &solve_svc, ev),
        )
        .await;

        if let Ok(done) = res {
            if allow_cache {
                solve_svc.save_session_cache(
                    dhash_for_cache,
                    cfg_ver,
                    banks_ver,
                    bank_cnt,
                    &effective_solve_mode,
                    done.record,
                    done.hud_payload,
                );
            }
        }

        solve_svc.clear_task_if_matches(request_id);
    });

    Ok(request_id)
}

/// 基于已存原图换模型或调整思考档位重识（无需重新截屏）
pub fn retry_solve_record(
    app: &AppHandle,
    record_id: &str,
    provider_id_override: Option<String>,
    model_id_override: Option<String>,
    effort_override: Option<String>,
    force_model: bool,
    solve_mode_override: Option<String>,
) -> Result<u64, String> {
    let db = app.state::<Database>();
    let solve_svc = app.state::<SolveService>();
    let detail = get_solve_record_detail(&db, &solve_svc.app_data_dir, record_id)?;
    let rel_path = detail
        .summary
        .screenshot_path
        .ok_or_else(|| "该记录的原图已被清理或不存在，无法直接重识".to_string())?;
    let abs = resolve_safe_capture_path(&solve_svc.app_data_dir, &rel_path)?;
    let bytes = std::fs::read(&abs).map_err(|e| format!("读取原图失败: {e}"))?;

    trigger_solve_with_bytes(
        app,
        bytes,
        "retry",
        force_model,
        solve_mode_override,
        provider_id_override,
        model_id_override,
        effort_override,
        false,
    )
}

use base64::Engine;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::banks::{create_empty_bank, upsert_question, UpsertQuestionPayload};
    use crate::models::router::build_http_client;
    use crate::models::store::{set_active_route, upsert_model, upsert_provider, ModelUpsertPayload, ProviderUpsertPayload};
    use crate::solve::history::{export_solve_records, list_solve_records, update_solve_review, HistoryFilter, ReviewPatch};
    use image::{DynamicImage, ImageBuffer, Rgba};
    use std::collections::HashMap;
    use std::io::Cursor;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct TestSecrets(Mutex<HashMap<String, String>>);
    impl TestSecrets {
        fn with(entries: &[(&str, &str)]) -> Self {
            let mut m = HashMap::new();
            for (k, v) in entries {
                m.insert((*k).to_string(), (*v).to_string());
            }
            Self(Mutex::new(m))
        }
    }
    impl SecretStore for TestSecrets {
        fn get_secret(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(account).cloned())
        }
        fn set_secret(&self, account: &str, secret: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(account.to_string(), secret.to_string());
            Ok(())
        }
        fn delete_secret(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    fn synthetic_png() -> Vec<u8> {
        let img = ImageBuffer::from_pixel(320, 180, Rgba([255, 255, 255, 255]));
        let mut buf = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(img)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        buf.into_inner()
    }

    async fn spawn_sse_mock(sse_body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut tmp = [0u8; 4096];
                let _ = sock.read(&mut tmp).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse_body.len(),
                    sse_body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn three_tier_pipeline_bank_hit_hybrid_merge_history_fts_and_export() {
        let tmp = std::env::temp_dir().join(format!("lucid_m4_pipe_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp.join("lucid.db")).unwrap();
        let bank_svc = BankService::new(&db).unwrap();

        // 准备一份启用题库并录入 1 道题
        let bank = create_empty_bank(&db, "M4 前端测试库", "单测用").unwrap();
        upsert_question(
            &db,
            &bank_svc,
            &UpsertQuestionPayload {
                id: None,
                bank_id: bank.id.clone(),
                seq_no: Some("1".into()),
                qtype: "单选题".into(),
                category: Some("CSS".into()),
                prompt: "以下关于 CSS 中 flex: 1 说法正确的是（）".into(),
                options: vec![
                    "等价于 flex: 1 1 0%".into(),
                    "等价于 flex-grow: 1".into(),
                    "等价于 flex: 1 0 auto".into(),
                    "无法用于弹性子项".into(),
                ],
                answer: "A".into(),
                explanation: Some("flex: 1 简写展开为 1 1 0%".into()),
            },
        )
        .unwrap();

        // 1) 全题库命中路径：0 Token，result_source = 'bank'
        let cap1 = preprocess_and_save_capture(&tmp, &synthetic_png(), "crop", "auto").unwrap();
        let ocr_hit = vec![
            OcrLine { text: "1. [单选题] 以下关于 CSS 中 flex: 1 说法正确的是（）".into(), confidence: 0.99, x: 0.05, y: 0.1, width: 0.8, height: 0.03 },
            OcrLine { text: "A. 等价于 flex-grow: 1".into(), confidence: 0.99, x: 0.05, y: 0.2, width: 0.5, height: 0.03 },
            OcrLine { text: "B. 等价于 flex: 1 1 0%".into(), confidence: 0.99, x: 0.05, y: 0.3, width: 0.5, height: 0.03 },
            OcrLine { text: "C. 等价于 flex: 1 0 auto".into(), confidence: 0.99, x: 0.05, y: 0.4, width: 0.5, height: 0.03 },
            OcrLine { text: "D. 无法用于弹性子项".into(), confidence: 0.99, x: 0.05, y: 0.5, width: 0.5, height: 0.03 },
        ];
        let (_tx1, mut rx1) = watch::channel(false);
        let secrets = TestSecrets::with(&[]);
        let done_bank = execute_pipeline_core(
            1,
            &db,
            &bank_svc,
            &build_http_client(),
            &secrets,
            &FailoverPolicy::default(),
            &tmp,
            cap1,
            Some(ocr_hit),
            SolveRunOptions::default(),
            &mut rx1,
            |_| {},
        )
        .await
        .expect("题库命中应 0 Token 秒出");

        assert_eq!(done_bank.record.result_source, "bank");
        assert_eq!(done_bank.record.total_tokens, 0);
        // 选项换序后应重映射为 B
        assert!(done_bank.record.answer.starts_with("B"));

        // 2) 同屏多题部分命中 -> hybrid 合并路径（第 1 题题库命中强采 B，第 2 题交由模拟 VLM 补齐 C）
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"【答案】1:D  2:C\\n【题型】同屏多题(2道)\\n【解析】2: 暂时性死区选C\\n【题目】2道前端题\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":600,\"completion_tokens\":80,\"prompt_tokens_details\":{\"cached_tokens\":200}}}\n\n",
            "data: [DONE]\n\n"
        );
        let mock_url = spawn_sse_mock(sse).await;
        let secrets = TestSecrets::with(&[("provider:mock-vlm", "sk-mock-m4")]);
        let (prov, _) = upsert_provider(
            &db,
            &secrets,
            ProviderUpsertPayload {
                id: Some("mock-vlm".into()),
                name: "Mock VLM".into(),
                preset_type: Some("compatible".into()),
                protocol: "openai_compatible".into(),
                endpoint: mock_url,
                icon_key: None,
                extra_headers: None,
                enabled: Some(true),
                sort_order: Some(1),
            },
            Some("sk-mock-m4".into()),
        )
        .unwrap();
        upsert_model(
            &db,
            ModelUpsertPayload {
                id: None,
                provider_id: prov.id.clone(),
                model_id: "mock-vl-pro".into(),
                display_name: Some("Mock VL Pro".into()),
                supports_vision: Some(true),
                supports_reasoning: Some(false),
                context_window: None,
                price_currency: Some("CNY".into()),
                input_price_per_m: Some(2.0),
                output_price_per_m: Some(6.0),
                cache_read_price_per_m: Some(0.2),
                cache_write_price_per_m: None,
                is_custom: Some(true),
                enabled: Some(true),
            },
        )
        .unwrap();
        set_active_route(
            &db,
            RouteSlot {
                provider_id: prov.id.clone(),
                model_id: "mock-vl-pro".into(),
                reasoning_effort: "".into(),
                image_detail: "auto".into(),
            },
            false,
            None,
        )
        .unwrap();

        let cap2 = preprocess_and_save_capture(&tmp, &synthetic_png(), "crop", "auto").unwrap();
        let ocr_hybrid = vec![
            OcrLine { text: "1. [单选题] 以下关于 CSS 中 flex: 1 说法正确的是（）".into(), confidence: 0.99, x: 0.05, y: 0.1, width: 0.8, height: 0.03 },
            OcrLine { text: "A. 等价于 flex-grow: 1".into(), confidence: 0.99, x: 0.05, y: 0.16, width: 0.5, height: 0.03 },
            OcrLine { text: "B. 等价于 flex: 1 1 0%".into(), confidence: 0.99, x: 0.05, y: 0.22, width: 0.5, height: 0.03 },
            OcrLine { text: "C. 等价于 flex: 1 0 auto".into(), confidence: 0.99, x: 0.05, y: 0.28, width: 0.5, height: 0.03 },
            OcrLine { text: "D. 无法用于弹性子项".into(), confidence: 0.99, x: 0.05, y: 0.34, width: 0.5, height: 0.03 },
            OcrLine { text: "2. [单选题] 关于 ES6 let 暂时性死区的说法正确的是（）".into(), confidence: 0.99, x: 0.05, y: 0.5, width: 0.8, height: 0.03 },
            OcrLine { text: "A. 不会提升".into(), confidence: 0.99, x: 0.05, y: 0.56, width: 0.4, height: 0.03 },
            OcrLine { text: "B. 初始化为undefined".into(), confidence: 0.99, x: 0.05, y: 0.62, width: 0.4, height: 0.03 },
            OcrLine { text: "C. 声明前访问抛 ReferenceError".into(), confidence: 0.99, x: 0.05, y: 0.68, width: 0.5, height: 0.03 },
            OcrLine { text: "D. 与 var 相同".into(), confidence: 0.99, x: 0.05, y: 0.74, width: 0.4, height: 0.03 },
        ];
        let (_tx2, mut rx2) = watch::channel(false);
        let done_hybrid = execute_pipeline_core(
            2,
            &db,
            &bank_svc,
            &build_http_client(),
            &secrets,
            &FailoverPolicy::default(),
            &tmp,
            cap2,
            Some(ocr_hybrid),
            SolveRunOptions::default(),
            &mut rx2,
            |_| {},
        )
        .await
        .expect("混合识题应成功合并");

        assert_eq!(done_hybrid.record.result_source, "hybrid");
        // 第1题必须强采题库 B，覆盖模型误答的 D；第2题采用模型 C
        assert_eq!(done_hybrid.record.answer, "1:B  2:C");
        assert_eq!(done_hybrid.record.total_tokens, 680);
        assert!(done_hybrid.record.cost_cny.is_some());

        // 校验详情关联了 api_request_logs 与原图
        let detail = get_solve_record_detail(&db, &tmp, &done_hybrid.record.id).unwrap();
        assert_eq!(detail.request_logs.len(), 1);
        assert!(detail.screenshot_data_url.is_some());

        // 校验复盘标记 + FTS5 全文搜索 + 短词检索 + 三格式导出
        let updated = update_solve_review(
            &db,
            &done_hybrid.record.id,
            &ReviewPatch {
                is_favorite: Some(true),
                is_wrong: Some(true),
                mastery_status: Some("reviewing".into()),
                user_note: Some("重点记忆暂时性死区".into()),
            },
        )
        .unwrap();
        assert!(updated.is_favorite && updated.is_wrong);
        assert_eq!(updated.mastery_status, "reviewing");

        let fts_res = list_solve_records(
            &db,
            &HistoryFilter {
                keyword: Some("暂时性死区".into()),
                wrong_only: Some(true),
                ..Default::default()
            },
            0,
            20,
        )
        .unwrap();
        assert_eq!(fts_res.total, 1);

        let short_res = list_solve_records(
            &db,
            &HistoryFilter {
                keyword: Some("死区".into()),
                ..Default::default()
            },
            0,
            20,
        )
        .unwrap();
        assert_eq!(short_res.total, 1);

        let md_path = tmp.join("export.md");
        let json_path = tmp.join("export.json");
        let csv_path = tmp.join("export.csv");
        assert_eq!(export_solve_records(&db, &HistoryFilter::default(), "md", &md_path).unwrap(), 2);
        assert_eq!(export_solve_records(&db, &HistoryFilter::default(), "json", &json_path).unwrap(), 2);
        assert_eq!(export_solve_records(&db, &HistoryFilter::default(), "csv", &csv_path).unwrap(), 2);
        assert!(std::fs::read_to_string(&md_path).unwrap().contains("1:B  2:C"));
        assert!(std::fs::read(&csv_path).unwrap().starts_with(&[0xEF, 0xBB, 0xBF]));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn cancelled_pipeline_marks_cancelled_and_add_to_bank_plus_cleanup_work() {
        use crate::solve::history::cleanup_old_captures;

        let tmp = std::env::temp_dir().join(format!("lucid_m4_cancel_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp.join("lucid.db")).unwrap();
        let bank_svc = BankService::new(&db).unwrap();
        let secrets = TestSecrets::with(&[]);

        // 预取消信号应立刻终止流水线并将记录标记为 cancelled
        let cap = preprocess_and_save_capture(&tmp, &synthetic_png(), "crop", "low").unwrap();
        let shot_path = tmp.join(&cap.screenshot_rel_path);
        assert!(shot_path.exists());

        let (tx, mut rx) = watch::channel(true);
        let _ = tx;
        let err = execute_pipeline_core(
            99,
            &db,
            &bank_svc,
            &build_http_client(),
            &secrets,
            &FailoverPolicy::default(),
            &tmp,
            cap,
            None,
            SolveRunOptions::default(),
            &mut rx,
            |_| {},
        )
        .await
        .expect_err("预取消任务应返回取消错误");
        assert!(err.contains("取消"));

        let status: String = db
            .with_conn(|conn| {
                conn.query_row("SELECT status FROM solve_records LIMIT 1", [], |r| r.get(0))
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(status, "cancelled");

        // 一键收录至本地题库后，内存匹配索引立即生效
        let bank = create_empty_bank(&db, "错题收录库", "").unwrap();
        let qid = upsert_question(
            &db,
            &bank_svc,
            &UpsertQuestionPayload {
                id: None,
                bank_id: bank.id,
                seq_no: None,
                qtype: "判断题".into(),
                category: Some("JS".into()),
                prompt: "const 声明的对象属性不能被修改".into(),
                options: vec!["正确".into(), "错误".into()],
                answer: "错误".into(),
                explanation: Some("const 仅保证绑定引用不变".into()),
            },
        )
        .unwrap();
        assert!(qid > 0);
        assert_eq!(bank_svc.indexed_question_count(), 1);

        // 清理原图（older_than_days = 0 立即清理所有测试图）
        let cleaned = cleanup_old_captures(&db, &tmp, 0).unwrap();
        assert!(cleaned >= 2);
        assert!(!shot_path.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn auto_watch_tracker_debounces_motion_and_triggers_on_stable_new_question() {
        let mut tracker = AutoWatchTracker::default();
        let frame_a = "0000000000000000";
        let frame_anim = "0000ffff0000ffff";
        let frame_b = "ffffffffffffffff";

        // 第 1 帧仅采样不触发，连续 2 帧稳定才触发
        assert!(!tracker.observe(frame_a, 800));
        assert!(tracker.observe(frame_a, 1600));
        // 同一画面保持静止不得重复触发
        assert!(!tracker.observe(frame_a, 2400));
        assert!(!tracker.observe(frame_a, 3200));
        // 翻页抖动动画单帧变化不误触
        assert!(!tracker.observe(frame_anim, 4000));
        // 新题 B 到来第 1 帧尚未稳定，第 2 帧（≥1500ms 冷却）触发
        assert!(!tracker.observe(frame_b, 4800));
        assert!(!tracker.observe(frame_b, 5600));
        assert!(tracker.observe(frame_b, 6400));
        // 刚触发后新画面若在 1500ms 冷却期内不重复触发
        assert!(!tracker.observe(frame_a, 6800));
        assert!(!tracker.observe(frame_a, 7200));
        assert!(!tracker.observe(frame_a, 7600));
        // 超过冷却期（>= 6400 + 1500 = 7900）且稳定后再次触发
        assert!(tracker.observe(frame_a, 8000));
    }

    #[tokio::test]
    async fn m11_bank_only_never_calls_model_and_emits_miss_diagnosis() {
        let tmp = std::env::temp_dir().join(format!("lucid_m11_bank_only_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let db = Database::open(&tmp.join("lucid.db")).unwrap();
        let bank_svc = BankService::new(&db).unwrap();
        let secrets = TestSecrets::with(&[("provider:prov_openai", "sk-test-bank-only")]);

        let cap = preprocess_and_save_capture(&tmp, &synthetic_png(), "crop", "low").unwrap();
        let (_tx, mut rx) = watch::channel(false);

        let done = execute_pipeline_core(
            101,
            &db,
            &bank_svc,
            &build_http_client(),
            &secrets,
            &FailoverPolicy::default(),
            &tmp,
            cap,
            Some(vec![OcrLine {
                text: "1. 这是一道不在任何本地题库中的全新题目？".into(),
                x: 0.0,
                y: 0.1,
                width: 0.9,
                height: 0.06,
                confidence: 0.98,
            }]),
            SolveRunOptions {
                trigger_source: "crop".into(),
                solve_mode: "bank_only".into(),
                force_model: false,
                is_auto: false,
                ..Default::default()
            },
            &mut rx,
            |_| {},
        )
        .await
        .expect("bank_only 未命中应返回结构化 miss 而非崩溃");

        assert_eq!(done.record.result_source, "miss");
        assert!(done.record.reason.contains("仅题库模式"));

        let api_logs: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM api_request_logs", [], |r| r.get(0))
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(api_logs, 0, "bank_only 模式绝对不能产生任何外部模型调用");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn m11_semantic_dedup_20_slots_and_occlusion_guard_and_non_question_gate() {
        // 验证统一全局物理像素坐标系（含跨屏混合 DPI 场景：主屏 2x 0..2880，副屏 1x 2880..4800）
        let watch = ScreenRect { x: 2980.0, y: 100.0, width: 400.0, height: 300.0 };
        let non_overlap_primary = ScreenRect { x: 200.0, y: 100.0, width: 1200.0, height: 800.0 };
        let partial_25_secondary = ScreenRect { x: 2980.0, y: 100.0, width: 200.0, height: 150.0 };
        assert_eq!(compute_overlap_ratio(&watch, &[non_overlap_primary]), 0.0);
        assert!((compute_overlap_ratio(&watch, &[partial_25_secondary]) - 0.25).abs() < 1e-6);
        assert!(compute_overlap_ratio(&watch, &[partial_25_secondary]) > 0.15);

        assert_eq!(
            normalize_truncated_answer("滚屏重识"),
            "题目不完整或被遮挡，请滚动页面后重识"
        );
        assert!(is_invalid_or_non_question_answer("滚屏重识", ""));
        assert!(is_invalid_or_non_question_answer("无题目可答（截图为手机桌面）", ""));
        assert!(!is_invalid_or_non_question_answer("A", "命中本地题库"));
        assert!(!is_invalid_or_non_question_answer("ACD", "多选解析"));

        let tmp = std::env::temp_dir().join(format!("lucid_m11_dedup_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let db = Database::open(&tmp.join("lucid.db")).unwrap();
        let bank_svc = BankService::new(&db).unwrap();
        let solve_svc = SolveService::new(&db, tmp.clone());

        let make_rec = |id: &str, stem: &str| SolveRecordSummary {
            id: id.to_string(),
            created_at: 1_700_000_000_000,
            trigger_source: "auto_watch".into(),
            layout: "single".into(),
            result_source: "bank".into(),
            status: "done".into(),
            qtype: "单选题".into(),
            question_text: stem.to_string(),
            options: vec!["A. 1".into(), "B. 2".into()],
            answer: "A".into(),
            reason: "解析".into(),
            display_model: "本地题库".into(),
            used_backup: false,
            total_duration_ms: 42,
            screenshot_path: None,
            thumb_path: None,
            is_favorite: false,
            is_wrong: false,
            mastery_status: "unreviewed".into(),
            user_note: String::new(),
            total_tokens: 0,
            cost_usd: None,
            cost_cny: None,
            bank_hits: Vec::new(),
        };

        let q1_stem = "1. 在安全开发生命周期模型中，哪一项最适合大型成熟研发团队落地？";
        let rec1 = make_rec("rec-1", q1_stem);
        let hud1 = build_hud_payload_from_summary(1, &rec1);
        solve_svc.save_session_cache("0000000000000000".into(), 1, 3, 10, "hybrid", rec1, hud1);

        let hit = solve_svc.try_session_cache_at(
            "ffffffffffffffff",
            "1. 在安全开发生命周期模型中，哪一项最适合大型成熟研发团队落地",
            1,
            3,
            10,
            "hybrid",
            Utc::now().timestamp_millis(),
        );
        assert!(hit.is_some(), "题干相似度 >= 0.90 应命中 20 槽语义去重缓存");
        let (cached_rec, cached_hud) = hit.unwrap();
        assert_eq!(cached_rec.id, "rec-1");
        assert!(cached_hud.source_label.contains("复用近期"));

        // 题库内容修改（banks_version 递增，但总题数与 config_version 不变）必须立即失效缓存，防止返回过时答案
        assert!(
            solve_svc
                .try_session_cache_at(
                    "0000000000000000",
                    q1_stem,
                    1,
                    4,
                    10,
                    "hybrid",
                    Utc::now().timestamp_millis(),
                )
                .is_none(),
            "banks_version 变更后缓存必须立即失效"
        );

        // 切换识题模式也必须立即失效缓存
        assert!(
            solve_svc
                .try_session_cache_at(
                    "0000000000000000",
                    q1_stem,
                    1,
                    3,
                    10,
                    "bank_only",
                    Utc::now().timestamp_millis(),
                )
                .is_none(),
            "solve_mode 切换后缓存必须立即失效"
        );

        for i in 2..=21 {
            let s = format!("{i}. 完全不同的独立测试题目编号{i}用于验证二十槽缓存上限淘汰逻辑？");
            let r = make_rec(&format!("rec-{i}"), &s);
            let h = build_hud_payload_from_summary(i as u64, &r);
            let spread = (i as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) | 0x0f0f_0f0f_0f0f_0f0f;
            solve_svc.save_session_cache(format!("{spread:016x}"), 1, 3, 10, "hybrid", r, h);
        }
        assert!(
            solve_svc
                .try_session_cache_at("0000000000000000", q1_stem, 1, 3, 10, "hybrid", Utc::now().timestamp_millis())
                .is_none(),
            "超过 20 槽后最旧条目应被 LRU 淘汰"
        );

        let cap = preprocess_and_save_capture(&tmp, &synthetic_png(), "crop", "low").unwrap();
        let (_tx, mut rx) = watch::channel(false);
        let mut skipped_seen = false;
        let err = execute_pipeline_core(
            202,
            &db,
            &bank_svc,
            &build_http_client(),
            &TestSecrets::with(&[]),
            &FailoverPolicy::default(),
            &tmp,
            cap,
            Some(vec![OcrLine {
                text: "微信 设置".into(),
                x: 0.0,
                y: 0.1,
                width: 0.3,
                height: 0.05,
                confidence: 0.9,
            }]),
            SolveRunOptions {
                trigger_source: "auto_watch".into(),
                solve_mode: "hybrid".into(),
                force_model: false,
                is_auto: true,
                ..Default::default()
            },
            &mut rx,
            |ev| {
                if matches!(ev, PipelineEvent::Skipped { .. }) {
                    skipped_seen = true;
                }
            },
        )
        .await;
        assert!(err.is_err());
        assert!(skipped_seen, "自动监测低信息量画面应触发 Skipped 门禁");
        let rec_cnt: i64 = db
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM solve_records", [], |r| r.get(0))
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(rec_cnt, 0, "自动监测跳过的非考题画面不得落入 solve_records");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
