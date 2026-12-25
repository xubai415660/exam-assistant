import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  EyeOff,
  Loader2,
  Radio,
  RotateCcw,
  Shield,
  ShieldAlert,
  Trash2,
  X
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type HudDisplayPayload,
  type HudStateSnapshot,
  type SolveChunkEvent,
  type SolveStatusEvent,
  type ThemeMode,
  type WatchStateSnapshot
} from "./lib/ipc";
import { applyDocumentTheme, DEFAULT_THEME_MODE, watchSystemTheme } from "./lib/theme";

const OPACITY_STEPS = [0.96, 0.82, 0.64, 0.45];
const FONT_SCALES = [
  { label: "标准", single: 30, multi: 20 },
  { label: "偏大", single: 38, multi: 24 },
  { label: "特大", single: 46, multi: 28 }
];

const IDLE_PAYLOAD: HudDisplayPayload = {
  status: "idle",
  answer: "等待识题",
  qtype: "已就绪",
  sourceLabel: "⌥⇧1 识题 · ⌥⇧2 框选",
  model: "",
  reason: "",
  question: "",
  latencyMs: 0,
  timestamp: 0
};

interface LiveStreamState {
  requestId: number;
  stage: string;
  message: string;
  model: string;
  isBackup: boolean;
  thinkingText: string;
  contentText: string;
}

// 严格遵守安全红线：浮窗内绝不放置任何 <input> 或 <textarea>，所有交互仅使用点击/滚动/拖拽且不抢前台焦点
export default function HudApp() {
  const [hudState, setHudState] = useState<HudStateSnapshot | null>(null);
  const [watchState, setWatchState] = useState<WatchStateSnapshot | null>(null);
  const [history, setHistory] = useState<HudDisplayPayload[]>([]);
  const [viewIndex, setViewIndex] = useState<number>(0);
  const [liveStream, setLiveStream] = useState<LiveStreamState | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [peekOpen, setPeekOpen] = useState(false);
  const [scaleIdx, setScaleIdx] = useState(0);
  const [opacityIdx, setOpacityIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const [activeModelHint, setActiveModelHint] = useState<string>("");
  const [platformOs, setPlatformOs] = useState<string>("macos");
  const themeRef = useRef<ThemeMode>(DEFAULT_THEME_MODE);
  const latestRequestIdRef = useRef<number>(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    applyDocumentTheme(DEFAULT_THEME_MODE);
    const stopWatch = watchSystemTheme(() => themeRef.current);
    if (!isTauriRuntime()) return stopWatch;
    let disposed = false;

    void Promise.all([ipc.getDiagnostics(), ipc.getWatchState(), ipc.getActiveRoute()]).then(
      ([d, w, route]) => {
        if (disposed) return;
        setPlatformOs(d.os);
        setHudState(d.hud);
        setWatchState(w);
        setActiveModelHint(route.primary.modelId);
        themeRef.current = d.hud.themeMode;
        applyDocumentTheme(d.hud.themeMode);
        const nearestIdx = OPACITY_STEPS.reduce((best, val, idx) =>
          Math.abs(val - d.hud.alpha) < Math.abs(OPACITY_STEPS[best] - d.hud.alpha) ? idx : best,
          0
        );
        setOpacityIdx(nearestIdx);
      }
    );

    const unsubs: Array<() => void> = [];
    const bind = (p: Promise<() => void>) => {
      void p.then((fn) => {
        if (disposed) {
          fn();
        } else {
          unsubs.push(fn);
        }
      });
    };

    bind(ipc.onHudState((snap) => setHudState(snap)));
    bind(ipc.onWatchState((snap) => setWatchState(snap)));
    bind(ipc.onHudToggleDetails(() => setShowDetails((v) => !v)));
    bind(
      ipc.onThemeChanged((mode) => {
        themeRef.current = mode;
        applyDocumentTheme(mode);
      })
    );

    bind(
      ipc.onSolveStatus((ev: SolveStatusEvent) => {
        if (ev.requestId < latestRequestIdRef.current) return;
        latestRequestIdRef.current = ev.requestId;
        setViewIndex(0);
        setLiveStream((prev) => ({
          requestId: ev.requestId,
          stage: ev.stage,
          message: ev.message,
          model: ev.model || prev?.model || "",
          isBackup: ev.isBackup,
          thinkingText: prev?.requestId === ev.requestId ? prev.thinkingText : "",
          contentText: prev?.requestId === ev.requestId ? prev.contentText : ""
        }));
      })
    );

    bind(
      ipc.onSolveChunk((ev: SolveChunkEvent) => {
        if (ev.requestId < latestRequestIdRef.current) return;
        latestRequestIdRef.current = ev.requestId;
        setLiveStream((prev) => {
          const base =
            prev && prev.requestId === ev.requestId
              ? prev
              : {
                  requestId: ev.requestId,
                  stage: "model",
                  message: "生成中…",
                  model: ev.model,
                  isBackup: ev.isBackup,
                  thinkingText: "",
                  contentText: ""
                };
          if (ev.phase === "thinking") {
            return {
              ...base,
              stage: "thinking",
              message: `深度思考中 · ${ev.model}`,
              model: ev.model,
              isBackup: ev.isBackup,
              thinkingText: base.thinkingText + ev.delta
            };
          }
          if (ev.phase === "content") {
            return {
              ...base,
              stage: "streaming",
              message: ev.isBackup ? `备线流式输出 · ${ev.model}` : `流式输出 · ${ev.model}`,
              model: ev.model,
              isBackup: ev.isBackup,
              contentText: ev.accumulated
            };
          }
          if (ev.phase === "failover") {
            return {
              ...base,
              stage: "failover",
              message: ev.delta,
              model: ev.model,
              isBackup: true,
              thinkingText: "",
              contentText: ""
            };
          }
          return base;
        });
      })
    );

    bind(
      ipc.onHudPayload((payload) => {
        if (payload.requestId && payload.requestId < latestRequestIdRef.current) return;
        if (payload.requestId) latestRequestIdRef.current = payload.requestId;
        setLiveStream(null);
        setHistory((prev) => [payload, ...prev].slice(0, 200));
        setViewIndex(0);
        setPeekOpen(false);
      })
    );

    return () => {
      disposed = true;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      stopWatch();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const showingLive = liveStream !== null && viewIndex === 0;
  const current = history[viewIndex] ?? IDLE_PAYLOAD;
  const isIdle = !showingLive && current.status === "idle";
  const isError = !showingLive && current.status === "error";
  const hasExtra = !showingLive && Boolean(current.reason || current.question);
  const showDetailBox = hasExtra && (showDetails || peekOpen);

  // 防录屏状态三态（0=完全隐藏，2=Windows低版本兼容黑框，1/-1=未排除）
  const sharingCode = hudState?.actualSharingType ?? 0;
  const sharingBadge =
    sharingCode === 0
      ? { label: "防录屏", bg: "var(--semantic-success-soft)", color: "var(--semantic-success)", ok: true }
      : sharingCode === 2
        ? { label: "兼容黑框", bg: "var(--semantic-warning-soft)", color: "var(--semantic-warning)", ok: false }
        : { label: "未排除录屏", bg: "var(--semantic-danger-soft)", color: "var(--semantic-danger)", ok: false };

  const scale = FONT_SCALES[scaleIdx];
  const answerFontSize = current.answer.length > 10 ? scale.multi : scale.single;

  const handleCycleOpacity = async () => {
    const nextIdx = (opacityIdx + 1) % OPACITY_STEPS.length;
    setOpacityIdx(nextIdx);
    if (isTauriRuntime()) {
      await ipc.setHudOpacity(OPACITY_STEPS[nextIdx]).catch(() => {});
    }
  };

  const handleCopy = async () => {
    const text = showingLive ? liveStream?.contentText : current.answer;
    if (isIdle || isError || !text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1100);
    } catch {
      // 非激活浮窗在某些桌面策略下可能受限，忽略异常避免未捕获 Rejection
    }
  };

  const handleQuickRetry = async () => {
    if (!isTauriRuntime()) return;
    if (current.recordId) {
      await ipc.retrySolve(current.recordId, { forceModel: true }).catch(() => {});
    } else {
      await ipc.triggerSolve("quick").catch(() => {});
    }
  };

  const handleCancelActive = async () => {
    if (!isTauriRuntime() || !liveStream) return;
    await ipc.cancelSolve(liveStream.requestId).catch(() => {});
    setLiveStream(null);
  };

  return (
    <div
      className="glass-hud flex h-full w-full flex-col overflow-hidden rounded-[14px]"
      style={
        platformOs !== "macos"
          ? { opacity: hudState?.alpha ?? OPACITY_STEPS[opacityIdx] }
          : undefined
      }
    >
      {/* 36px 顶部拖拽栏 */}
      <div
        data-tauri-drag-region
        className="flex h-[36px] shrink-0 items-center justify-between border-b px-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-[12px] font-semibold">知微浮窗</span>
          <span
            className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
            style={{ background: sharingBadge.bg, color: sharingBadge.color }}
          >
            {sharingBadge.ok ? <Shield size={10} /> : <ShieldAlert size={10} />}
            <span>{sharingBadge.label}</span>
          </span>
          <span
            className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
            style={{
              background: watchState?.enabled
                ? "var(--semantic-success-soft)"
                : "var(--bg-surface-elevated)",
              color: watchState?.enabled ? "var(--semantic-success)" : "var(--text-muted)"
            }}
          >
            <Radio size={9} className={watchState?.enabled ? "animate-pulse" : ""} />
            <span>自动:{watchState?.enabled ? "开" : "关"}</span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {showingLive ? (
            <button
              type="button"
              onClick={() => void handleCancelActive()}
              className="flex h-6 items-center gap-0.5 rounded-md border px-1.5 text-[10.5px] font-medium"
              style={{
                background: "var(--semantic-danger-soft)",
                borderColor: "transparent",
                color: "var(--semantic-danger)"
              }}
              title="中止当前识题"
            >
              <X size={11} />
              <span>中止</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleQuickRetry()}
              className="flex h-6 w-6 items-center justify-center rounded-md border"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)"
              }}
              title="重新识题"
            >
              <RotateCcw size={11} />
            </button>
          )}
          <button
            type="button"
            onClick={() => void ipc.hideHud()}
            className="flex h-6 items-center gap-1 rounded-md border px-1.5 text-[10.5px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
            title="隐藏浮窗 (⌥⇧6)"
          >
            <EyeOff size={11} />
          </button>
        </div>
      </div>

      {/* 34px 紧凑控制条（点击不抢焦点） */}
      <div
        className="flex h-[34px] shrink-0 items-center gap-1.5 border-b px-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <HudPill active={showDetails} onClick={() => setShowDetails((v) => !v)}>
          {showDetails ? "含解析" : "纯答案"}
        </HudPill>
        <HudPill onClick={() => setScaleIdx((i) => (i + 1) % FONT_SCALES.length)}>
          字号:{scale.label}
        </HudPill>
        <HudPill onClick={() => void handleCycleOpacity()}>
          透明 {Math.round(OPACITY_STEPS[opacityIdx] * 100)}%
        </HudPill>
        <HudPill active={copied} tone="success" disabled={isIdle || isError} onClick={() => void handleCopy()}>
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? "已复制" : "复制"}</span>
        </HudPill>
      </div>

      {/* 主展示区 */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5">
        {showingLive && liveStream ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span
                className="flex items-center gap-1.5 font-semibold"
                style={{
                  color: liveStream.isBackup ? "var(--semantic-warning)" : "var(--accent-primary)"
                }}
              >
                <Loader2 size={12} className="animate-spin" />
                <span>{liveStream.message}</span>
              </span>
              {liveStream.isBackup && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  style={{
                    background: "var(--semantic-warning-soft)",
                    color: "var(--semantic-warning)"
                  }}
                >
                  备线容灾
                </span>
              )}
            </div>

            {liveStream.contentText ? (
              <div
                className="select-text whitespace-pre-wrap rounded-lg border p-2.5 font-mono-num text-[12.5px] leading-relaxed"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)"
                }}
              >
                {liveStream.contentText}
              </div>
            ) : liveStream.thinkingText ? (
              <div
                className="select-text whitespace-pre-wrap rounded-lg border p-2 text-[11.5px] leading-relaxed"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)"
                }}
              >
                {liveStream.thinkingText.slice(-260)}
              </div>
            ) : (
              <div className="py-3 text-[12px]" style={{ color: "var(--text-muted)" }}>
                正在等待首字响应…
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {current.qtype}
                  {current.sourceLabel ? ` · ${current.sourceLabel}` : ""}
                </span>
                {current.usedBackup && (
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold"
                    style={{
                      background: "var(--semantic-warning-soft)",
                      color: "var(--semantic-warning)"
                    }}
                  >
                    备线
                  </span>
                )}
              </div>
              <span className="shrink-0 font-mono-num" style={{ color: "var(--text-muted)" }}>
                {!isError && current.latencyMs > 0 ? `${current.latencyMs}ms` : "不抢焦点"}
              </span>
            </div>

            {isError ? (
              <div
                className="space-y-2 rounded-lg border p-2.5"
                style={{
                  background: "var(--semantic-danger-soft)",
                  borderColor: "rgba(255, 123, 123, 0.25)"
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold" style={{ color: "var(--semantic-danger)" }}>
                    本次识题未完成
                  </span>
                  <HudPill active onClick={() => void handleQuickRetry()}>
                    <RotateCcw size={11} />
                    <span>重试</span>
                  </HudPill>
                </div>
                <div className="select-text text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {current.reason || current.answer || "请前往主窗检查模型 API Key 或系统录屏权限。"}
                </div>
              </div>
            ) : (
              <div
                className="font-mono-num select-text leading-tight font-bold break-words"
                style={{
                  fontSize: `${isIdle ? 20 : answerFontSize}px`,
                  color: isIdle ? "var(--text-muted)" : "var(--semantic-success)"
                }}
              >
                {current.answer}
              </div>
            )}

            {!isError && hasExtra && !showDetails && (
              <button
                type="button"
                onClick={() => setPeekOpen((v) => !v)}
                className="flex items-center justify-between rounded-lg border px-2.5 py-1 text-[11px]"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)"
                }}
              >
                <span>{isError ? "查看错误详情" : "包含考点解析与题干"}</span>
                <span className="flex items-center gap-0.5 font-medium" style={{ color: "var(--accent-primary)" }}>
                  {peekOpen ? "收起" : "展开"}
                  {peekOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </span>
              </button>
            )}

            {!isError && showDetailBox && (
              <div
                className="select-text space-y-2 rounded-lg border p-2.5 text-[12px] leading-relaxed"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                {current.reason && (
                  <div>
                    <div className="text-[10.5px] font-semibold" style={{ color: "var(--text-muted)" }}>
                      {isError ? "错误说明" : "考点解析"}
                    </div>
                    <div className="mt-0.5 whitespace-pre-wrap">{current.reason}</div>
                  </div>
                )}
                {current.question && (
                  <div>
                    <div className="text-[10.5px] font-semibold" style={{ color: "var(--text-muted)" }}>
                      题干核对
                    </div>
                    <div className="mt-0.5 whitespace-pre-wrap" style={{ color: "var(--text-secondary)" }}>
                      {current.question}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 34px 底部历史导航条 */}
      <div
        className="flex h-[34px] shrink-0 items-center justify-between border-t px-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-1">
          <HudPill disabled={viewIndex + 1 >= history.length} onClick={() => setViewIndex((i) => i + 1)}>
            <ChevronLeft size={11} />
          </HudPill>
          <HudPill disabled={viewIndex <= 0} onClick={() => setViewIndex((i) => Math.max(0, i - 1))}>
            <ChevronRight size={11} />
          </HudPill>
          <HudPill
            active={viewIndex === 0 && history.length > 0}
            disabled={viewIndex === 0}
            onClick={() => setViewIndex(0)}
          >
            最新
          </HudPill>
          <HudPill
            disabled={history.length === 0 && !liveStream}
            onClick={() => {
              setHistory([]);
              setViewIndex(0);
              setLiveStream(null);
            }}
          >
            <Trash2 size={10.5} />
          </HudPill>
        </div>

        <span className="truncate font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
          {history.length > 0
            ? `历史 ${viewIndex + 1}/${history.length}`
            : activeModelHint || "待机"}
        </span>
      </div>
    </div>
  );
}

function HudPill({
  children,
  onClick,
  active,
  disabled,
  tone = "accent"
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  tone?: "accent" | "success";
}) {
  const activeBg = tone === "success" ? "var(--semantic-success-soft)" : "var(--accent-soft)";
  const activeColor = tone === "success" ? "var(--semantic-success)" : "var(--accent-primary)";
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-opacity disabled:opacity-40"
      style={{
        background: active ? activeBg : "var(--bg-surface-elevated)",
        borderColor: active ? "transparent" : "var(--border-subtle)",
        color: active ? activeColor : "var(--text-secondary)"
      }}
    >
      {children}
    </button>
  );
}
