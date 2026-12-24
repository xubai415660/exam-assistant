import {
  AlertTriangle,
  BookPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  Database,
  Eye,
  Flag,
  History,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Pin,
  PinOff,
  Play,
  Radio,
  RotateCcw,
  ScanText,
  Shield,
  Sparkles,
  Star,
  X,
  Zap
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BankSummary,
  type DbSelfTestResult,
  type HudDisplayPayload,
  type SolveRecordDetail,
  type SolveRecordSummary,
  type SystemDiagnostics,
  type VaultRoundtripResult,
  type WatchStateSnapshot
} from "../../lib/ipc";
import { AddToBankModal } from "../history/AddToBankModal";

export interface LiveSolveViewState {
  requestId: number;
  stage: string;
  message: string;
  model: string;
  isBackup: boolean;
  thinkingText: string;
  contentText: string;
}

function formatRelTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function sourceBadgeStyle(source: string, usedBackup: boolean) {
  if (source === "bank") {
    return { label: "本地题库 · 0 Token", bg: "var(--semantic-success-soft)", color: "var(--semantic-success)" };
  }
  if (source === "hybrid") {
    return { label: "题库 + 模型混合", bg: "var(--semantic-cache-soft)", color: "var(--semantic-cache)" };
  }
  if (source === "error") {
    return { label: "识题失败", bg: "var(--semantic-danger-soft)", color: "var(--semantic-danger)" };
  }
  if (usedBackup) {
    return { label: "备线容灾作答", bg: "var(--semantic-warning-soft)", color: "var(--semantic-warning)" };
  }
  return { label: "视觉模型作答", bg: "var(--accent-soft)", color: "var(--accent-primary)" };
}

export function WorkspacePage({
  diag,
  banks,
  watchState,
  recentRecords,
  totalHistoryCount,
  liveSolve,
  onTriggerCrop,
  onTriggerQuickSolve,
  onCancelSolve,
  onToggleWatch,
  onClearWatchRegion,
  onGoHistory,
  onRecordsChanged
}: {
  diag: SystemDiagnostics | null;
  banks: BankSummary[];
  watchState: WatchStateSnapshot | null;
  recentRecords: SolveRecordSummary[];
  totalHistoryCount: number;
  liveSolve: LiveSolveViewState | null;
  onTriggerCrop: (purpose: "solve" | "watch_region", forceModel?: boolean) => Promise<void>;
  onTriggerQuickSolve: (forceModel?: boolean) => Promise<void>;
  onCancelSolve: () => Promise<void>;
  onToggleWatch: () => Promise<void>;
  onClearWatchRegion: () => Promise<void>;
  onGoHistory: () => void;
  onRecordsChanged: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<SolveRecordDetail | null>(null);
  const [detailTab, setDetailTab] = useState<"explain" | "ocr" | "image">("explain");
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [addBankOpen, setAddBankOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [banner, setBanner] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);

  // M1 底座探针折叠区
  const [probesOpen, setProbesOpen] = useState(false);
  const [dbTest, setDbTest] = useState<DbSelfTestResult | null>(null);
  const [vaultTest, setVaultTest] = useState<VaultRoundtripResult | null>(null);

  const isMac = diag?.os === "macos";

  // 默认跟踪最新一条识题记录
  useEffect(() => {
    if (recentRecords.length === 0) {
      setSelectedId("");
      setDetail(null);
      return;
    }
    const stillExists = recentRecords.some((r) => r.id === selectedId);
    if (!stillExists) {
      setSelectedId(recentRecords[0].id);
    }
  }, [recentRecords, selectedId]);

  useEffect(() => {
    if (!selectedId || !isTauriRuntime()) return;
    let alive = true;
    void ipc
      .getHistoryDetail(selectedId)
      .then((d) => {
        if (alive) setDetail(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [selectedId, recentRecords]);

  const handleSampleSolve = async (forceModel = false) => {
    if (!isTauriRuntime()) return;
    setBanner(null);
    try {
      await ipc.triggerSolve("sample", { forceModel });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleCopyAnswer = async () => {
    const text = detail?.answer || "";
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1100);
  };

  const handleToggleReview = async (field: "isFavorite" | "isWrong") => {
    if (!detail || !isTauriRuntime()) return;
    try {
      await ipc.updateHistoryReview(detail.id, {
        [field]: !detail[field]
      });
      await onRecordsChanged();
      const refreshed = await ipc.getHistoryDetail(detail.id);
      setDetail(refreshed);
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleRetryCurrent = async () => {
    if (!detail || !isTauriRuntime()) return;
    try {
      await ipc.retrySolve(detail.id, { forceModel: true });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handlePushSampleHud = async () => {
    if (!isTauriRuntime()) return;
    const payload: HudDisplayPayload = {
      status: "done",
      answer: "1:A  2:ABD  3:A对",
      qtype: "同屏多题(3道)",
      sourceLabel: "题库 + 模型混合",
      model: "题库+qwen3-vl-plus",
      reason: "1: 命中本地题库\n2: 命中本地题库\n3: 模型补齐（let/const 存在 TDZ）",
      question: "同屏多题混合演示",
      latencyMs: 680,
      timestamp: Date.now(),
      usedBackup: false
    };
    await ipc.pushHudPayload(payload, true);
  };

  const badge = detail ? sourceBadgeStyle(detail.resultSource, detail.usedBackup) : null;
  const multiTokens =
    detail && detail.layout === "multi"
      ? detail.answer.split(/\s{2,}/).filter(Boolean)
      : [];

  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-4">
      {/* 顶部操作条 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[19px] font-semibold tracking-tight">识题工作台</h1>
          <p className="mt-0.5 text-[12px]" style={{ color: "var(--text-secondary)" }}>
            截屏 → 系统原生 OCR → 本地题库 0 Token 秒出 → M3 多模态流式容灾，实时同步防录屏浮窗。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onTriggerCrop("solve", false)}
            className="flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold text-white transition-opacity hover:opacity-95"
            style={{ background: "var(--accent-primary)" }}
          >
            <Crosshair size={14} />
            <span>框选识题 ({isMac ? "⌥⇧2" : "Alt+Shift+2"})</span>
          </button>

          <button
            type="button"
            onClick={() => void onTriggerQuickSolve(false)}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            <Zap size={13} style={{ color: "var(--accent-primary)" }} />
            <span>{watchState?.hasRegion ? "识别监控区" : "全屏识题"} ({isMac ? "⌥⇧1" : "Alt+Shift+1"})</span>
          </button>

          <button
            type="button"
            onClick={() => void onTriggerCrop("solve", true)}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
            title="跳过本地题库，框选后直连视觉模型"
          >
            <Sparkles size={13} />
            <span>强制模型框选</span>
          </button>

          <button
            type="button"
            onClick={() => void handleSampleSolve(false)}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
            title="无需录屏权限，使用离屏渲染中文考题验证完整三级流水线"
          >
            <Play size={12} />
            <span>演示题图演练</span>
          </button>

          {liveSolve && (
            <button
              type="button"
              onClick={() => void onCancelSolve()}
              className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold"
              style={{
                background: "var(--semantic-danger-soft)",
                color: "var(--semantic-danger)"
              }}
            >
              <X size={13} />
              <span>中止</span>
            </button>
          )}
        </div>
      </div>

      {/* macOS 录屏权限告警横幅 */}
      {isMac && diag && !diag.screenPermission.granted && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[12px]"
          style={{
            background: "var(--semantic-warning-soft)",
            borderColor: "var(--semantic-warning)",
            color: "var(--semantic-warning)"
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={15} />
            <span>
              尚未授予 macOS 屏幕录制权限，无法截取外部窗口；授权重启前可先点右上角「演示题图演练」体验三级流水线。
            </span>
          </div>
          <button
            type="button"
            onClick={() => void ipc.openScreenCaptureSettings()}
            className="rounded-lg px-2.5 py-1 text-[11.5px] font-semibold text-white"
            style={{ background: "var(--semantic-warning)" }}
          >
            前往系统设置授权 ↗
          </button>
        </div>
      )}

      {banner && (
        <div
          className="flex items-center justify-between rounded-xl border px-3.5 py-2 text-[12px]"
          style={{
            background:
              banner.tone === "ok"
                ? "var(--semantic-success-soft)"
                : banner.tone === "err"
                  ? "var(--semantic-danger-soft)"
                  : "var(--accent-soft)",
            borderColor:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)",
            color:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)"
          }}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* 主体 60% / 40% 双栏 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* 左栏：当前识题焦点区 */}
        <section className="codex-card flex min-h-[460px] flex-col gap-4 p-5">
          {liveSolve ? (
            <div className="flex flex-1 flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[12px] font-semibold"
                  style={{
                    background: liveSolve.isBackup
                      ? "var(--semantic-warning-soft)"
                      : "var(--accent-soft)",
                    color: liveSolve.isBackup ? "var(--semantic-warning)" : "var(--accent-primary)"
                  }}
                >
                  <Loader2 size={13} className="animate-spin" />
                  <span>{liveSolve.message}</span>
                </span>
                <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
                  req #{liveSolve.requestId}
                </span>
              </div>

              {liveSolve.thinkingText && (
                <div
                  className="rounded-xl border p-3 text-[12px] leading-relaxed"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)"
                  }}
                >
                  <div className="mb-1 text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                    模型思考过程
                  </div>
                  <div className="max-h-36 overflow-y-auto whitespace-pre-wrap">
                    {liveSolve.thinkingText}
                  </div>
                </div>
              )}

              <div
                className="flex-1 rounded-xl border p-4 font-mono-num text-[13px] leading-relaxed whitespace-pre-wrap"
                style={{
                  background: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)"
                }}
              >
                {liveSolve.contentText || "正在等待首字响应…"}
              </div>
            </div>
          ) : detail && badge ? (
            <>
              {/* 顶部元信息与快捷动作 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold"
                    style={{ background: badge.bg, color: badge.color }}
                  >
                    {badge.label}
                  </span>
                  {detail.qtype && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-surface-elevated)",
                        color: "var(--text-secondary)"
                      }}
                    >
                      {detail.qtype}
                    </span>
                  )}
                  <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                    {detail.displayModel} · {detail.totalDurationMs}ms
                    {detail.totalTokens > 0 ? ` · ${detail.totalTokens} tok` : ""}
                    {detail.costCny != null ? ` · ¥${detail.costCny.toFixed(4)}` : ""}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <IconPill active={copied} onClick={() => void handleCopyAnswer()} title="复制答案">
                    {copied ? <Check size={12.5} /> : <Copy size={12.5} />}
                    <span>{copied ? "已复制" : "复制"}</span>
                  </IconPill>
                  <IconPill
                    active={detail.isFavorite}
                    tone="warning"
                    onClick={() => void handleToggleReview("isFavorite")}
                    title="收藏本题"
                  >
                    <Star size={12.5} fill={detail.isFavorite ? "currentColor" : "none"} />
                  </IconPill>
                  <IconPill
                    active={detail.isWrong}
                    tone="danger"
                    onClick={() => void handleToggleReview("isWrong")}
                    title="标为错题"
                  >
                    <Flag size={12.5} />
                  </IconPill>
                  <IconPill onClick={() => setAddBankOpen(true)} title="收录到本地题库">
                    <BookPlus size={12.5} />
                    <span>收录</span>
                  </IconPill>
                  <IconPill onClick={() => void handleRetryCurrent()} title="基于原图强制模型重识">
                    <RotateCcw size={12.5} />
                    <span>重识</span>
                  </IconPill>
                </div>
              </div>

              {/* 答案大卡 */}
              <div
                className="rounded-xl border p-4"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                  最终答案
                </div>
                {multiTokens.length >= 2 ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {multiTokens.map((tok, i) => (
                      <span
                        key={i}
                        className="rounded-lg border px-3 py-1.5 font-mono-num text-[22px] font-bold"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-strong)",
                          color: "var(--semantic-success)"
                        }}
                      >
                        {tok}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div
                    className="mt-1 select-text font-mono-num text-[32px] font-bold leading-tight break-words"
                    style={{
                      color:
                        detail.resultSource === "error"
                          ? "var(--semantic-danger)"
                          : "var(--semantic-success)"
                    }}
                  >
                    {detail.answer || "未识别出有效答案"}
                  </div>
                )}
              </div>

              {/* 详情内容切换（解析与题干 / OCR 原文 / 原图） */}
              <div className="flex items-center justify-between border-b pb-2" style={{ borderColor: "var(--border-subtle)" }}>
                <div className="flex items-center gap-1">
                  {(
                    [
                      ["explain", "考点解析与题干"],
                      ["ocr", "OCR 原文"],
                      ["image", "原题截图"]
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setDetailTab(key)}
                      className="rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors"
                      style={{
                        background: detailTab === key ? "var(--accent-soft)" : "transparent",
                        color: detailTab === key ? "var(--accent-primary)" : "var(--text-secondary)"
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {detail.screenshotDataUrl && (
                  <button
                    type="button"
                    onClick={() => setLightboxOpen(true)}
                    className="flex items-center gap-1 text-[11.5px]"
                    style={{ color: "var(--accent-primary)" }}
                  >
                    <Eye size={12} />
                    <span>灯箱看高清原图</span>
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto text-[13px] leading-relaxed">
                {detailTab === "explain" && (
                  <div className="space-y-3 select-text">
                    {detail.reason && (
                      <div>
                        <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                          考点解析
                        </div>
                        <p className="mt-1 whitespace-pre-wrap">{detail.reason}</p>
                      </div>
                    )}
                    {detail.questionText && (
                      <div>
                        <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                          识别题干与选项
                        </div>
                        <p
                          className="mt-1 whitespace-pre-wrap rounded-lg border p-3 text-[12.5px]"
                          style={{
                            background: "var(--bg-canvas)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-secondary)"
                          }}
                        >
                          {detail.questionText}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {detailTab === "ocr" && (
                  <pre
                    className="select-text whitespace-pre-wrap rounded-lg border p-3 font-mono-num text-[12px]"
                    style={{
                      background: "var(--bg-canvas)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)"
                    }}
                  >
                    {detail.ocrText || "（本次识题跳过了本地 OCR 或未提取到文本）"}
                  </pre>
                )}

                {detailTab === "image" && (
                  <div className="flex flex-col items-center gap-2">
                    {detail.screenshotDataUrl ? (
                      <img
                        src={detail.screenshotDataUrl}
                        alt="原题截图"
                        onClick={() => setLightboxOpen(true)}
                        className="max-h-[260px] cursor-zoom-in rounded-xl border object-contain"
                        style={{ borderColor: "var(--border-strong)" }}
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1 py-10 text-[12px]" style={{ color: "var(--text-muted)" }}>
                        <ImageIcon size={20} />
                        <span>原图已被清理或不存在</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
              <div
                className="flex h-12 w-12 items-center justify-center rounded-2xl"
                style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
              >
                <Crosshair size={22} />
              </div>
              <div className="text-[15px] font-semibold">按下 {isMac ? "⌥⇧2" : "Alt+Shift+2"} 框选屏幕任意题目</div>
              <p className="max-w-[380px] text-[12.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                启用本地题库时自动走「截屏 → 系统原生 OCR → 本地题库 0 Token 秒出」，未命中或冲突时无感切换 M3 视觉模型流式容灾。
              </p>
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onTriggerCrop("solve", false)}
                  className="rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-white"
                  style={{ background: "var(--accent-primary)" }}
                >
                  立即框选识题
                </button>
                <button
                  type="button"
                  onClick={() => void handleSampleSolve(false)}
                  className="rounded-lg border px-3.5 py-1.5 text-[12.5px] font-medium"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                >
                  演示题图演练
                </button>
              </div>
            </div>
          )}
        </section>

        {/* 右栏：固定监控区 + 最近 10 条流水 */}
        <div className="flex flex-col gap-4">
          {/* 固定监控区卡片 */}
          <section className="codex-card flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Pin size={15} style={{ color: "var(--accent-primary)" }} />
                <h2 className="text-[13.5px] font-semibold">固定监控区与自动监测</h2>
              </div>
              <button
                type="button"
                disabled={!watchState?.hasRegion}
                onClick={() => void onToggleWatch()}
                className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-45"
                style={{
                  background: watchState?.enabled
                    ? "var(--semantic-success-soft)"
                    : "var(--bg-surface-elevated)",
                  borderColor: watchState?.enabled ? "var(--semantic-success)" : "var(--border-strong)",
                  color: watchState?.enabled ? "var(--semantic-success)" : "var(--text-secondary)"
                }}
              >
                <Radio size={11} className={watchState?.enabled ? "animate-pulse" : ""} />
                <span>{watchState?.enabled ? "自动监测中" : "开启自动监测"}</span>
              </button>
            </div>

            {watchState?.region ? (
              <div
                className="rounded-lg border p-2.5 font-mono-num text-[11.5px]"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)"
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                    {watchState.region.monitorName}
                  </span>
                  <span>DPI {watchState.region.scaleFactor.toFixed(1)}×</span>
                </div>
                <div className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                  逻辑 {Math.round(watchState.region.logicalRect.width)}×
                  {Math.round(watchState.region.logicalRect.height)} @ (
                  {Math.round(watchState.region.logicalRect.x)},{" "}
                  {Math.round(watchState.region.logicalRect.y)}) · 物理{" "}
                  {watchState.region.physicalRect.width}×{watchState.region.physicalRect.height}px
                </div>
              </div>
            ) : (
              <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                尚未锁定监控区。划定考题固定区域后，按 {isMac ? "⌥⇧1" : "Alt+Shift+1"} 可极速复刷，或开启 800ms dHash 稳定自动监测。
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void onTriggerCrop("watch_region", false)}
                className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                <Crosshair size={12.5} />
                <span>{watchState?.hasRegion ? "重新划定监控区" : "框选固定监控区"}</span>
              </button>

              {watchState?.hasRegion && (
                <button
                  type="button"
                  onClick={() => void onClearWatchRegion()}
                  className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px]"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)"
                  }}
                >
                  <PinOff size={12} />
                  <span>清除锁定</span>
                </button>
              )}
            </div>
          </section>

          {/* 最近 10 条识题流水 */}
          <section className="codex-card flex flex-1 flex-col gap-2.5 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <History size={14} style={{ color: "var(--text-secondary)" }} />
                <h2 className="text-[13.5px] font-semibold">最近识题流水</h2>
              </div>
              <button
                type="button"
                onClick={onGoHistory}
                className="text-[11.5px] font-medium"
                style={{ color: "var(--accent-primary)" }}
              >
                全部记录 ({totalHistoryCount}) →
              </button>
            </div>

            <div className="flex max-h-[310px] flex-col gap-1.5 overflow-y-auto pr-0.5">
              {recentRecords.length === 0 ? (
                <div className="py-10 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                  完成首次识题后将在此实时滚动展示
                </div>
              ) : (
                recentRecords.slice(0, 10).map((item) => {
                  const active = item.id === selectedId;
                  const b = sourceBadgeStyle(item.resultSource, item.usedBackup);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className="flex flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors"
                      style={{
                        background: active ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                        borderColor: active ? "var(--accent-primary)" : "transparent"
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono-num text-[12.5px] font-bold" style={{ color: item.resultSource === "error" ? "var(--semantic-danger)" : "var(--semantic-success)" }}>
                          {item.answer || "异常"}
                        </span>
                        <span className="shrink-0 font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                          {formatRelTime(item.createdAt)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate" style={{ color: "var(--text-secondary)" }}>
                          {item.questionText || item.displayModel || "未提取题干"}
                        </span>
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{ background: b.bg, color: b.color }}
                        >
                          {item.resultSource === "bank" ? "题库" : item.resultSource === "hybrid" ? "混合" : item.usedBackup ? "备线" : "模型"}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>

      {/* 底部折叠式底层探针（保留 M1 诊断能力） */}
      <section className="codex-card px-4 py-3">
        <button
          type="button"
          onClick={() => setProbesOpen((v) => !v)}
          className="flex w-full items-center justify-between text-[12px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          <span className="flex items-center gap-2">
            <Shield size={13} style={{ color: "var(--semantic-success)" }} />
            <span>
              系统底座诊断（SQLite {diag?.db.journalMode.toUpperCase() || "WAL"} · 快捷键{" "}
              {diag?.hud.registeredShortcuts.length ?? 0} 组 · 浮窗 sharingType=
              {diag?.hud.actualSharingType ?? 0}）
            </span>
          </span>
          {probesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>

        {probesOpen && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <button
              type="button"
              onClick={() => void handlePushSampleHud()}
              className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)" }}
            >
              <ScanText size={12} />
              <span>推送多题演示至浮窗</span>
            </button>
            <button
              type="button"
              onClick={() => void ipc.runDbSelfTest().then(setDbTest)}
              className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)" }}
            >
              <Database size={12} />
              <span>
                {dbTest ? `SQLite WAL/FTS5 通过 (${dbTest.elapsedMs}ms)` : "运行 SQLite FTS5 自检"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void ipc.testVaultRoundtrip().then(setVaultTest)}
              className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)" }}
            >
              <KeyRound size={12} />
              <span>
                {vaultTest
                  ? vaultTest.ok
                    ? `Keyring 通过 (${vaultTest.maskedPreview})`
                    : `Keyring 失败`
                  : "测试 Keyring 钥匙串"}
              </span>
            </button>
          </div>
        )}
      </section>

      {/* 高清原图灯箱 */}
      {lightboxOpen && detail?.screenshotDataUrl && (
        <div
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: "rgba(8, 10, 16, 0.78)", backdropFilter: "blur(8px)" }}
        >
          <img
            src={detail.screenshotDataUrl}
            alt="原题高清大图"
            className="max-h-[90vh] max-w-[92vw] rounded-xl border shadow-2xl"
            style={{ borderColor: "rgba(255,255,255,0.2)" }}
          />
        </div>
      )}

      <AddToBankModal
        open={addBankOpen}
        record={detail}
        banks={banks}
        onClose={() => setAddBankOpen(false)}
        onAdded={async (bankName) => {
          await onRecordsChanged();
          setBanner({ tone: "ok", text: `已成功收录本题至「${bankName}」，Rust 题库索引已实时刷新。` });
        }}
      />
    </div>
  );
}

function IconPill({
  children,
  onClick,
  active,
  tone = "accent",
  title
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  tone?: "accent" | "warning" | "danger";
  title?: string;
}) {
  const styles = {
    accent: { bg: "var(--accent-soft)", color: "var(--accent-primary)" },
    warning: { bg: "var(--semantic-warning-soft)", color: "var(--semantic-warning)" },
    danger: { bg: "var(--semantic-danger-soft)", color: "var(--semantic-danger)" }
  }[tone];

  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors"
      style={{
        background: active ? styles.bg : "var(--bg-surface-elevated)",
        borderColor: active ? "transparent" : "var(--border-subtle)",
        color: active ? styles.color : "var(--text-secondary)"
      }}
    >
      {children}
    </button>
  );
}
