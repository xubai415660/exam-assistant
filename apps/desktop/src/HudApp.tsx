import {
  AlertTriangle,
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
  Sparkles,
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
  type SolveMode,
  type SolveStatusEvent,
  type ThemeMode,
  type WatchNoticeEvent,
  type WatchStateSnapshot
} from "./lib/ipc";
import { applyDocumentTheme, DEFAULT_THEME_MODE, watchSystemTheme } from "./lib/theme";

const OPACITY_STEPS = [0.96, 0.82, 0.64, 0.45];
const FONT_SCALES = [
  { label: "标准", single: 30, multi: 20 },
  { label: "偏大", single: 38, multi: 24 },
  { label: "特大", single: 46, multi: 28 }
];

const SOLVE_MODE_META: Record<
  SolveMode,
  { short: string; label: string; bg: string; color: string }
> = {
  bank_only: {
    short: "仅题库",
    label: "仅题库模式（零消耗）",
    bg: "var(--semantic-success-soft)",
    color: "var(--semantic-success)"
  },
  hybrid: {
    short: "混合",
    label: "混合模式（题库优先）",
    bg: "var(--semantic-cache-soft)",
    color: "var(--semantic-cache)"
  },
  model_only: {
    short: "纯模型",
    label: "纯大模型模式",
    bg: "var(--accent-soft)",
    color: "var(--accent-primary)"
  }
};

function normalizeSolveMode(raw?: string | null): SolveMode {
  if (raw === "bank_only" || raw === "model_only") return raw;
  return "hybrid";
}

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
  triggerSource: string;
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
  const [solveMode, setSolveMode] = useState<SolveMode>("hybrid");
  const [history, setHistory] = useState<HudDisplayPayload[]>([]);
  const [viewIndex, setViewIndex] = useState<number>(0);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [liveStream, setLiveStream] = useState<LiveStreamState | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [scaleIdx, setScaleIdx] = useState(0);
  const [opacityIdx, setOpacityIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const [notice, setNotice] = useState<WatchNoticeEvent | null>(null);
  const [activeModelHint, setActiveModelHint] = useState<string>("");
  const [platformOs, setPlatformOs] = useState<string>("macos");

  const themeRef = useRef<ThemeMode>(DEFAULT_THEME_MODE);
  const latestRequestIdRef = useRef<number>(0);
  const viewIndexRef = useRef<number>(0);
  const pendingAutoEnableWatchRef = useRef<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    viewIndexRef.current = viewIndex;
    if (viewIndex === 0) {
      setUnreadCount(0);
    }
  }, [viewIndex]);

  const showTransientNotice = (ev: WatchNoticeEvent, durationMs = 4200) => {
    setNotice(ev);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, durationMs);
  };

  useEffect(() => {
    applyDocumentTheme(DEFAULT_THEME_MODE);
    const stopWatch = watchSystemTheme(() => themeRef.current);
    if (!isTauriRuntime()) return stopWatch;
    let disposed = false;

    void Promise.all([
      ipc.getDiagnostics(),
      ipc.getWatchState(),
      ipc.getActiveRoute(),
      ipc.getSolveMode().catch(() => "hybrid" as SolveMode)
    ]).then(([d, w, route, mode]) => {
      if (disposed) return;
      setPlatformOs(d.os);
      setHudState(d.hud);
      setWatchState(w);
      setSolveMode(normalizeSolveMode(mode));
      setActiveModelHint(route.primary.modelId);
      themeRef.current = d.hud.themeMode;
      applyDocumentTheme(d.hud.themeMode);
      const nearestIdx = OPACITY_STEPS.reduce(
        (best, val, idx) =>
          Math.abs(val - d.hud.alpha) < Math.abs(OPACITY_STEPS[best] - d.hud.alpha) ? idx : best,
        0
      );
      setOpacityIdx(nearestIdx);
    });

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
    bind(
      ipc.onWatchState((snap) => {
        setWatchState(snap);
        if (pendingAutoEnableWatchRef.current && snap.hasRegion && !snap.enabled) {
          pendingAutoEnableWatchRef.current = false;
          void ipc.setWatchEnabled(true).catch(() => {});
        }
        if (!snap.enabled) {
          // 关闭自动监测仅清理自动监测触发的残留流式态，绝不误杀用户手动框选/快捷识题（M11 BUG-020）
          setLiveStream((prev) =>
            prev && prev.triggerSource === "auto_watch" ? null : prev
          );
        }
      })
    );
    bind(
      ipc.onCropCancelled(() => {
        pendingAutoEnableWatchRef.current = false;
      })
    );
    bind(ipc.onHudToggleDetails(() => setExpanded((v) => !v)));
    bind(
      ipc.onSolveModeChanged((ev) => {
        setSolveMode(normalizeSolveMode(ev.solveMode));
      })
    );
    bind(
      ipc.onBridgeStatusChanged((snap) => {
        if (snap.solveMode) {
          setSolveMode(normalizeSolveMode(snap.solveMode));
        }
      })
    );
    bind(
      ipc.onThemeChanged((mode) => {
        themeRef.current = mode;
        applyDocumentTheme(mode);
      })
    );
    bind(
      ipc.onHudNotice((ev) => {
        setLiveStream(null);
        showTransientNotice(ev, ev.kind === "miss" ? 6500 : 4200);
      })
    );

    bind(
      ipc.onSolveStatus((ev: SolveStatusEvent) => {
        if (ev.requestId < latestRequestIdRef.current) return;
        latestRequestIdRef.current = ev.requestId;
        // 严禁在用户翻看历史（viewIndex > 0）时强行跳回最新条（M11 BUG-017）
        setLiveStream((prev) => ({
          requestId: ev.requestId,
          triggerSource: ev.triggerSource || prev?.triggerSource || "crop",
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
                  triggerSource: prev?.triggerSource || "crop",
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
        // 清屏事件重置队列与视图
        if (payload.status === "idle") {
          setHistory([]);
          setViewIndex(0);
          setUnreadCount(0);
          return;
        }
        setHistory((prev) => [payload, ...prev].slice(0, 200));
        // 阅读锁定防跳动（BUG-017）：翻看旧题时锁住当前条并累加 +N 未读角标，严格防 200 上限越界
        if (viewIndexRef.current > 0) {
          setViewIndex((i) => Math.min(199, i + 1));
          setUnreadCount((c) => c + 1);
        } else {
          setViewIndex(0);
          setUnreadCount(0);
        }
      })
    );

    return () => {
      disposed = true;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      stopWatch();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const safeViewIndex = history.length > 0 ? Math.min(viewIndex, history.length - 1) : 0;
  const showingLive = liveStream !== null && safeViewIndex === 0;
  const current = history[safeViewIndex] ?? IDLE_PAYLOAD;
  const isIdle = !showingLive && current.status === "idle";
  const isError = !showingLive && current.status === "error";
  const hasExtra = !showingLive && Boolean(current.reason || current.question);
  const modeMeta = SOLVE_MODE_META[solveMode];

  const sharingCode = hudState?.actualSharingType ?? 0;
  const sharingBadge =
    sharingCode === 0
      ? { label: "防录屏", bg: "var(--semantic-success-soft)", color: "var(--semantic-success)", ok: true }
      : sharingCode === 2
        ? { label: "兼容黑框", bg: "var(--semantic-warning-soft)", color: "var(--semantic-warning)", ok: false }
        : { label: "未排除录屏", bg: "var(--semantic-danger-soft)", color: "var(--semantic-danger)", ok: false };

  const scale = FONT_SCALES[scaleIdx];
  const answerFontSize = current.answer.length > 10 ? scale.multi : scale.single;

  const handleToggleAutoWatch = async () => {
    if (!isTauriRuntime() || watchBusy) return;
    setWatchBusy(true);
    try {
      if (!watchState?.hasRegion) {
        // 未划监控区时点击直接唤起框选并在框完后自动开启（BUG-020 / AC-M11-05）
        pendingAutoEnableWatchRef.current = true;
        showTransientNotice({
          kind: "info",
          message: "请框选题目固定监控区，松手后将自动开启监测",
          timestamp: Date.now()
        });
        await ipc.openCropOverlay("watch_region", false);
        return;
      }
      const next = !watchState.enabled;
      const snap = await ipc.setWatchEnabled(next);
      setWatchState(snap);
      showTransientNotice({
        kind: "info",
        message: next ? "已开启桌面固定监控区自动监测" : "已关闭自动监测（在途自动任务已中止）",
        timestamp: Date.now()
      }, 2400);
    } catch (err) {
      showTransientNotice({
        kind: "invalid",
        message: String(err),
        timestamp: Date.now()
      });
    } finally {
      setWatchBusy(false);
    }
  };

  const handleSwitchMode = async (next: SolveMode) => {
    if (next === solveMode || !isTauriRuntime()) return;
    const hadLive = liveStream !== null;
    try {
      setSolveMode(next);
      await ipc.setSolveMode(next);
      if (hadLive) {
        showTransientNotice({
          kind: "info",
          message: `已切换为「${SOLVE_MODE_META[next].short}」，将在下一题生效`,
          timestamp: Date.now()
        }, 3000);
      }
    } catch (err) {
      showTransientNotice({
        kind: "invalid",
        message: String(err),
        timestamp: Date.now()
      });
    }
  };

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
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1100);
    } catch {
      // 非激活浮窗在某些桌面策略下可能受限，忽略异常
    }
  };

  const handleQuickRetry = async (forceModel = true) => {
    if (!isTauriRuntime()) return;
    const rid = notice?.recordId || current.recordId;
    if (rid) {
      setNotice(null);
      await ipc.retrySolve(rid, {
        forceModel,
        solveModeOverride: forceModel ? "model_only" : undefined
      }).catch(() => {});
    } else {
      await ipc.triggerSolve("quick", {
        forceModel,
        solveModeOverride: forceModel ? "model_only" : undefined
      }).catch(() => {});
    }
  };

  const handleCancelActive = async () => {
    if (!isTauriRuntime() || !liveStream) return;
    await ipc.cancelSolve(liveStream.requestId).catch(() => {});
    setLiveStream(null);
  };

  const jumpToLatest = () => {
    setViewIndex(0);
    setUnreadCount(0);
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
      {/* 34px 顶部拖拽栏：防录屏盾牌 + 可点击自动开关 + 模式微标/切换 + 展开收起 + 隐藏 */}
      <div
        data-tauri-drag-region
        className="flex h-[34px] shrink-0 items-center justify-between gap-1 border-b px-2"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-1">
          <span
            className="flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
            style={{ background: sharingBadge.bg, color: sharingBadge.color }}
            title="系统防录屏共享保护状态（点击不抢前台焦点）"
          >
            {sharingBadge.ok ? <Shield size={10} /> : <ShieldAlert size={10} />}
            <span>{sharingBadge.label}</span>
          </span>

          {/* M11 Phase 2B：可点击自动监测开关（仅控制桌面固定监控区自动监测，零失焦） */}
          <button
            type="button"
            disabled={watchBusy}
            onClick={() => void handleToggleAutoWatch()}
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold transition-colors disabled:opacity-50"
            style={{
              background: watchState?.enabled
                ? "var(--semantic-success-soft)"
                : "var(--bg-surface-elevated)",
              borderColor: watchState?.enabled
                ? "var(--semantic-success)"
                : "var(--border-subtle)",
              color: watchState?.enabled ? "var(--semantic-success)" : "var(--text-secondary)"
            }}
            title="点击直接开/关「桌面固定监控区自动监测」（不影响浏览器插件独立开关）；未划区时将直接唤起框选"
          >
            <Radio size={9.5} className={watchState?.enabled ? "animate-pulse" : ""} />
            <span>
              {!watchState?.hasRegion
                ? "自动:先框区"
                : watchState.enabled
                  ? "自动:开"
                  : "自动:关"}
            </span>
          </button>

          {!expanded && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="flex h-[22px] shrink-0 items-center rounded-full px-1.5 text-[10px] font-semibold"
              style={{ background: modeMeta.bg, color: modeMeta.color }}
              title={`当前：${modeMeta.label}（点击展开切换模式）`}
            >
              {modeMeta.short}
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex h-6 items-center gap-0.5 rounded-md border px-1.5 text-[10px] font-medium"
            style={{
              background: expanded ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
              borderColor: expanded ? "transparent" : "var(--border-subtle)",
              color: expanded ? "var(--accent-primary)" : "var(--text-secondary)"
            }}
            title={expanded ? "收起至紧凑态（仅看答案）" : "展开解析、模式切换与字号透明度"}
          >
            <span>{expanded ? "收起" : "展开"}</span>
            {expanded ? <ChevronUp size={10.5} /> : <ChevronDown size={10.5} />}
          </button>
          <button
            type="button"
            onClick={() => void ipc.hideHud()}
            className="flex h-6 w-6 items-center justify-center rounded-md border"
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

      {/* 展开态专属辅控栏：三模式直切 + 字号 + 透明度 + 清屏（全程零 <input>） */}
      {expanded && (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1.5"
          style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface-elevated)" }}
        >
          <div className="flex items-center gap-1">
            {(["bank_only", "hybrid", "model_only"] as SolveMode[]).map((m) => {
              const active = solveMode === m;
              const meta = SOLVE_MODE_META[m];
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => void handleSwitchMode(m)}
                  className="h-6 rounded-md px-2 text-[10.5px] font-semibold transition-colors"
                  style={{
                    background: active ? meta.bg : "transparent",
                    color: active ? meta.color : "var(--text-muted)"
                  }}
                >
                  {meta.short}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1">
            <HudPill onClick={() => setScaleIdx((i) => (i + 1) % FONT_SCALES.length)}>
              字号:{scale.label}
            </HudPill>
            <HudPill onClick={() => void handleCycleOpacity()}>
              透明 {Math.round(OPACITY_STEPS[opacityIdx] * 100)}%
            </HudPill>
            <HudPill
              disabled={history.length === 0 && !liveStream}
              onClick={() => {
                setHistory([]);
                setViewIndex(0);
                setUnreadCount(0);
                setLiveStream(null);
                setNotice(null);
              }}
              title="清屏（仅清空浮窗队列）"
            >
              <Trash2 size={10.5} />
            </HudPill>
          </div>
        </div>
      )}

      {/* 柔和轻提示条（遮挡跳过 / 非考题跳过 / 仅题库未命中，绝不覆盖有效答案） */}
      {notice && (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-b px-2.5 py-1.5 text-[11px]"
          style={{
            background:
              notice.kind === "info"
                ? "var(--accent-soft)"
                : "var(--semantic-warning-soft)",
            borderColor: "var(--border-subtle)",
            color:
              notice.kind === "info"
                ? "var(--accent-primary)"
                : "var(--semantic-warning)"
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle size={11.5} className="shrink-0" />
            <span className="truncate">{notice.message}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {notice.kind === "miss" && (
              <button
                type="button"
                onClick={() => void handleQuickRetry(true)}
                className="flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--text-primary)"
                }}
              >
                <Sparkles size={10} />
                <span>模型补答</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="opacity-70 hover:opacity-100"
              title="关闭提示"
            >
              <X size={11} />
            </button>
          </div>
        </div>
      )}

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
            ) : liveStream.thinkingText && expanded ? (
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
              <div className="py-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
                正在等待首字响应…
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {current.sourceLabel || current.qtype}
                  {current.qtype && current.sourceLabel ? ` · ${current.qtype}` : ""}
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
                {!isError && current.latencyMs > 0 ? `${current.latencyMs}ms` : activeModelHint || "0失焦"}
              </span>
            </div>

            {isError ? (
              <div
                className="space-y-1.5 rounded-lg border p-2.5"
                style={{
                  background: "var(--semantic-danger-soft)",
                  borderColor: "rgba(255, 123, 123, 0.25)"
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--semantic-danger)" }}>
                    本次识题未完成
                  </span>
                  <HudPill active onClick={() => void handleQuickRetry(true)}>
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
                className="font-mono-num select-text break-words font-bold leading-tight"
                style={{
                  fontSize: `${isIdle ? 19 : answerFontSize}px`,
                  color: isIdle ? "var(--text-muted)" : "var(--semantic-success)"
                }}
              >
                {current.answer}
              </div>
            )}

            {/* 展开态：展示可滚动考点解析与题干核对 */}
            {!isError && expanded && hasExtra && (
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
                      考点解析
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

      {/* 32px 紧凑底栏：历史翻页 + [最新 +N] 锁定恢复 + 复制 + 重识/中止 */}
      <div
        className="flex h-[32px] shrink-0 items-center justify-between gap-1 border-t px-2"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-1">
          <HudPill
            disabled={viewIndex + 1 >= history.length}
            onClick={() => setViewIndex((i) => Math.min(history.length - 1, i + 1))}
            title="上一条历史"
          >
            <ChevronLeft size={11} />
          </HudPill>
          <span className="min-w-[34px] text-center font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
            {history.length > 0 ? `${viewIndex + 1}/${history.length}` : "0/0"}
          </span>
          <HudPill
            disabled={viewIndex <= 0}
            onClick={() => setViewIndex((i) => Math.max(0, i - 1))}
            title="下一条历史"
          >
            <ChevronRight size={11} />
          </HudPill>

          {unreadCount > 0 ? (
            <HudPill active tone="success" onClick={jumpToLatest} title="有新结果到达，点击回到最新">
              <span>最新 +{unreadCount}</span>
            </HudPill>
          ) : viewIndex > 0 ? (
            <HudPill active onClick={jumpToLatest}>
              <span>{liveStream ? "识别中…" : "回最新"}</span>
            </HudPill>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          <HudPill
            active={copied}
            tone="success"
            disabled={isIdle || isError}
            onClick={() => void handleCopy()}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </HudPill>
          {liveStream ? (
            <HudPill tone="danger" active onClick={() => void handleCancelActive()}>
              <X size={11} />
              <span>中止</span>
            </HudPill>
          ) : (
            <HudPill onClick={() => void handleQuickRetry(false)} title="重新识题">
              <RotateCcw size={11} />
              <span>重识</span>
            </HudPill>
          )}
        </div>
      </div>
    </div>
  );
}

function HudPill({
  children,
  onClick,
  active,
  disabled,
  title,
  tone = "accent"
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  tone?: "accent" | "success" | "danger";
}) {
  const activeBg =
    tone === "success"
      ? "var(--semantic-success-soft)"
      : tone === "danger"
        ? "var(--semantic-danger-soft)"
        : "var(--accent-soft)";
  const activeColor =
    tone === "success"
      ? "var(--semantic-success)"
      : tone === "danger"
        ? "var(--semantic-danger)"
        : "var(--accent-primary)";
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-opacity disabled:opacity-40"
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
