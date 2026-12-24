import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, EyeOff, Shield, ShieldAlert, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ipc, isTauriRuntime, type HudDisplayPayload, type HudStateSnapshot, type ThemeMode } from "./lib/ipc";
import { applyDocumentTheme, watchSystemTheme } from "./lib/theme";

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
  sourceLabel: "待机",
  model: "",
  reason: "",
  question: "",
  latencyMs: 0,
  timestamp: 0
};

export default function HudApp() {
  const [hudState, setHudState] = useState<HudStateSnapshot | null>(null);
  const [history, setHistory] = useState<HudDisplayPayload[]>([]);
  const [viewIndex, setViewIndex] = useState<number>(0);
  const [showDetails, setShowDetails] = useState(false);
  const [peekOpen, setPeekOpen] = useState(false);
  const [scaleIdx, setScaleIdx] = useState(0);
  const [opacityIdx, setOpacityIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const themeRef = useRef<ThemeMode>("system");

  useEffect(() => {
    applyDocumentTheme("system");
    const stopWatch = watchSystemTheme(() => themeRef.current);
    if (!isTauriRuntime()) return stopWatch;

    void ipc.getDiagnostics().then((d) => {
      setHudState(d.hud);
      themeRef.current = d.hud.themeMode;
      applyDocumentTheme(d.hud.themeMode);
    });

    let unState: (() => void) | undefined;
    let unPayload: (() => void) | undefined;
    let unTheme: (() => void) | undefined;

    void ipc.onHudState((snap) => setHudState(snap)).then((fn) => {
      unState = fn;
    });
    void ipc.onHudPayload((payload) => {
      setHistory((prev) => [payload, ...prev].slice(0, 200));
      setViewIndex(0);
      setPeekOpen(false);
    }).then((fn) => {
      unPayload = fn;
    });
    void ipc.onThemeChanged((mode) => {
      themeRef.current = mode;
      applyDocumentTheme(mode);
    }).then((fn) => {
      unTheme = fn;
    });

    return () => {
      stopWatch();
      unState?.();
      unPayload?.();
      unTheme?.();
    };
  }, []);

  const current = history[viewIndex] ?? IDLE_PAYLOAD;
  const isIdle = current.status === "idle";
  const hasExtra = Boolean(current.reason || current.question);
  const showDetailBox = hasExtra && (showDetails || peekOpen);
  const isProtected = hudState ? hudState.actualSharingType === 0 : true;
  const scale = FONT_SCALES[scaleIdx];
  const answerFontSize = current.answer.length > 10 ? scale.multi : scale.single;

  const handleCycleOpacity = async () => {
    const nextIdx = (opacityIdx + 1) % OPACITY_STEPS.length;
    setOpacityIdx(nextIdx);
    if (isTauriRuntime()) {
      await ipc.setHudOpacity(OPACITY_STEPS[nextIdx]);
    }
  };

  const handleCopy = async () => {
    if (isIdle || !current.answer) return;
    await navigator.clipboard.writeText(current.answer);
    setCopied(true);
    setTimeout(() => setCopied(false), 1100);
  };

  return (
    <div className="glass-hud flex h-full w-full flex-col overflow-hidden rounded-[14px]">
      {/* 顶部拖拽栏 */}
      <div
        data-tauri-drag-region
        className="flex h-[36px] shrink-0 items-center justify-between border-b px-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div data-tauri-drag-region className="flex items-center gap-1.5">
          <span className="text-[12px] font-semibold">知微浮窗</span>
          <span
            className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
            style={{
              background: isProtected ? "var(--semantic-success-soft)" : "var(--semantic-warning-soft)",
              color: isProtected ? "var(--semantic-success)" : "var(--semantic-warning)"
            }}
          >
            {isProtected ? <Shield size={10} /> : <ShieldAlert size={10} />}
            <span>{isProtected ? "防录屏" : "未隐藏录屏"}</span>
          </span>
        </div>

        <button
          type="button"
          onClick={() => ipc.hideHud()}
          className="flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)"
          }}
        >
          <EyeOff size={11} />
          <span>隐藏</span>
        </button>
      </div>

      {/* 紧凑控制条（点击不抢焦点） */}
      <div
        className="flex h-[34px] shrink-0 items-center gap-1.5 border-b px-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <HudPill active={showDetails} onClick={() => setShowDetails((v) => !v)}>
          {showDetails ? "含解析" : "纯答案"}
        </HudPill>
        <HudPill onClick={() => setScaleIdx((i) => (i + 1) % FONT_SCALES.length)}>
          字号:{scale.label}
        </HudPill>
        <HudPill onClick={handleCycleOpacity}>
          透明 {Math.round(OPACITY_STEPS[opacityIdx] * 100)}%
        </HudPill>
        <HudPill active={copied} tone="success" disabled={isIdle} onClick={handleCopy}>
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? "已复制" : "复制"}</span>
        </HudPill>
      </div>

      {/* 内容展示区 */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="truncate font-semibold" style={{ color: "var(--text-secondary)" }}>
            {current.qtype}
            {current.sourceLabel ? ` · ${current.sourceLabel}` : ""}
          </span>
          <span className="shrink-0 font-mono-num" style={{ color: "var(--text-muted)" }}>
            {current.latencyMs > 0 ? `${current.latencyMs}ms` : "不抢焦点"}
          </span>
        </div>

        <div
          className="font-mono-num select-text leading-tight font-bold break-words"
          style={{
            fontSize: `${isIdle ? 20 : answerFontSize}px`,
            color: isIdle ? "var(--text-muted)" : "var(--semantic-success)"
          }}
        >
          {current.answer}
        </div>

        {hasExtra && !showDetails && (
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
            <span>包含考点解析与题干</span>
            <span className="flex items-center gap-0.5 font-medium" style={{ color: "var(--accent-primary)" }}>
              {peekOpen ? "收起" : "展开"}
              {peekOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </span>
          </button>
        )}

        {showDetailBox && (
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
      </div>

      {/* 底部历史导航条 */}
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
          <HudPill active={viewIndex === 0 && history.length > 0} disabled={viewIndex === 0} onClick={() => setViewIndex(0)}>
            最新
          </HudPill>
          <HudPill disabled={history.length === 0} onClick={() => { setHistory([]); setViewIndex(0); }}>
            <Trash2 size={10.5} />
          </HudPill>
        </div>

        <span className="font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
          {history.length > 0 ? `历史 ${viewIndex + 1}/${history.length}` : "暂无历史"}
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
