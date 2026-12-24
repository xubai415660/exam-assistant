import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Cpu,
  ExternalLink,
  FlaskConical,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X
} from "lucide-react";
import { useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BankSummary,
  type ProviderItem,
  type ReceiverPairingSnapshot,
  type SystemDiagnostics
} from "../../lib/ipc";

interface OnboardingModalProps {
  open: boolean;
  onClose: (markCompleted: boolean) => void;
  diag: SystemDiagnostics | null;
  banks: BankSummary[];
  providers: ProviderItem[];
  receiverStatus: ReceiverPairingSnapshot | null;
  onRefresh: () => Promise<void>;
  onNavigate: (nav: "models" | "banks" | "connect") => void;
  onOpenAndroidQr: () => void;
}

export function OnboardingModal({
  open,
  onClose,
  diag,
  banks,
  providers,
  receiverStatus,
  onRefresh,
  onNavigate,
  onOpenAndroidQr
}: OnboardingModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  if (!open) return null;

  const isMac =
    (diag?.os ?? (navigator.platform.toLowerCase().includes("mac") ? "macos" : "windows")) ===
    "macos";
  const screenGranted = diag?.screenPermission.granted ?? false;
  const accessGranted = diag?.accessibilityPermission?.granted ?? !isMac;
  const actualSharing = diag?.hud.actualSharingType ?? 0;
  const hasProviderKey = providers.some((p) => p.hasKey);
  const enabledBanks = banks.filter((b) => b.enabled).length;

  const handleSeedMockBank = async () => {
    if (!isTauriRuntime()) return;
    setBusy("seed");
    setNote("");
    try {
      const bank = await ipc.seedMockExamBank();
      await onRefresh();
      setNote(`已导入「${bank.name}」（共 ${bank.totalCount} 题），可在模拟考场 0 Token 秒出验证。`);
    } catch (err) {
      setNote(`导入示例题库失败：${String(err)}`);
    } finally {
      setBusy("");
    }
  };

  const handleOpenMockExam = async () => {
    if (!isTauriRuntime()) return;
    setBusy("mock");
    setNote("");
    try {
      await ipc.openMockExamWindow();
      setNote("已打开模拟考场演练窗！按 ⌥⇧2 (Alt+Shift+2) 框选题目即可看到防录屏浮窗弹出答案。");
    } catch (err) {
      setNote(String(err));
    } finally {
      setBusy("");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(10, 12, 18, 0.58)", backdropFilter: "blur(8px)" }}
      onClick={() => onClose(true)}
    >
      <div
        className="glass-hud flex max-h-[88vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border-strong)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
            >
              <Sparkles size={17} />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold">欢迎使用 知微 · Lucid</h2>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                3 步完成权限检查、模型/题库配置与首次离线模拟演练
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onClose(true)}
            className="flex h-7 w-7 items-center justify-center rounded-lg border"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* 3 步进度条 */}
        <div
          className="grid grid-cols-3 gap-2 border-b px-5 py-3"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)"
          }}
        >
          {(
            [
              { num: 1, title: "系统权限与防录屏" },
              { num: 2, title: "模型或本地题库" },
              { num: 3, title: "模拟考场首次演练" }
            ] as const
          ).map((item) => {
            const done = step > item.num;
            const active = step === item.num;
            return (
              <button
                key={item.num}
                type="button"
                onClick={() => setStep(item.num)}
                className="flex items-center gap-2 text-left"
              >
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-semibold"
                  style={{
                    background: done
                      ? "var(--semantic-success)"
                      : active
                        ? "var(--accent-primary)"
                        : "var(--bg-surface)",
                    color: done || active ? "#fff" : "var(--text-muted)",
                    border: done || active ? "none" : "1px solid var(--border-strong)"
                  }}
                >
                  {done ? <Check size={11} /> : item.num}
                </span>
                <span
                  className="truncate text-[11.5px] font-medium"
                  style={{ color: active || done ? "var(--text-primary)" : "var(--text-muted)" }}
                >
                  {item.title}
                </span>
              </button>
            );
          })}
        </div>

        {/* 正文 */}
        <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          {note && (
            <div
              className="rounded-xl border px-3 py-2 text-[12px]"
              style={{
                background: "var(--semantic-success-soft)",
                borderColor: "var(--semantic-success)",
                color: "var(--semantic-success)"
              }}
            >
              {note}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold">
                  {isMac ? "macOS 权限与防录屏自检" : "Windows 防录屏与截屏能力自检"}
                </span>
                <button
                  type="button"
                  onClick={() => void onRefresh()}
                  className="flex items-center gap-1 text-[11.5px] font-medium"
                  style={{ color: "var(--accent-primary)" }}
                >
                  <RefreshCw size={11.5} />
                  <span>刷新状态</span>
                </button>
              </div>

              {/* 屏幕录制 */}
              <div
                className="flex items-center justify-between gap-3 rounded-xl border p-3.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    {screenGranted ? (
                      <CheckCircle2 size={14} style={{ color: "var(--semantic-success)" }} />
                    ) : (
                      <AlertTriangle size={14} style={{ color: "var(--semantic-warning)" }} />
                    )}
                    <span>屏幕录制权限（截屏识题必需）</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    {diag?.screenPermission.detail || "正在检测系统屏幕录制状态…"}
                  </p>
                </div>
                {isMac && !screenGranted && (
                  <button
                    type="button"
                    onClick={() => void ipc.openScreenCaptureSettings()}
                    className="shrink-0 rounded-lg px-3 py-1.5 text-[11.5px] font-semibold text-white"
                    style={{ background: "var(--accent-primary)" }}
                  >
                    前往授权 ↗
                  </button>
                )}
              </div>

              {/* macOS 辅助功能 / Windows 全局热键 */}
              <div
                className="flex items-center justify-between gap-3 rounded-xl border p-3.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    {accessGranted ? (
                      <CheckCircle2 size={14} style={{ color: "var(--semantic-success)" }} />
                    ) : (
                      <AlertTriangle size={14} style={{ color: "var(--semantic-warning)" }} />
                    )}
                    <span>{isMac ? "辅助功能权限（全局快捷键增强）" : "全局快捷键支持"}</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    {diag?.accessibilityPermission?.detail ||
                      (isMac
                        ? "授权后可稳定响应双击修饰键及全系统全局热键"
                        : "Windows 默认允许注册系统全局快捷键")}
                  </p>
                </div>
                {isMac && !accessGranted && (
                  <button
                    type="button"
                    onClick={() => void ipc.openAccessibilitySettings()}
                    className="shrink-0 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)"
                    }}
                  >
                    打开辅助功能 ↗
                  </button>
                )}
              </div>

              {/* 防录屏保护能力 */}
              <div
                className="flex items-center justify-between gap-3 rounded-xl border p-3.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div>
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    <ShieldCheck
                      size={14}
                      style={{
                        color:
                          actualSharing === 0
                            ? "var(--semantic-success)"
                            : "var(--semantic-warning)"
                      }}
                    />
                    <span>系统级防录屏浮窗（Stealth HUD）</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    {isMac
                      ? "NSPanel(.nonactivatingPanel) + sharingType = .none 已就绪（不抢焦点、录屏不可见）。"
                      : actualSharing === 2
                        ? "当前系统版本不支持完全透明排除，已自动降级为 WDA_MONITOR 兼容黑框模式。"
                        : "WS_EX_NOACTIVATE + WDA_EXCLUDEFROMCAPTURE 已就绪。"}
                  </p>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <p className="text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
                知微采用「本地题库 0 Token 优先 + 视觉大模型兜底」三级架构。你可以任选其一，或直接导入 4 道演练示例题零成本体验：
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div
                  className="flex flex-col justify-between gap-3 rounded-xl border p-4"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: hasProviderKey
                      ? "var(--semantic-success)"
                      : "var(--border-subtle)"
                  }}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[13px] font-semibold">
                        <Cpu size={14} style={{ color: "var(--accent-primary)" }} />
                        <span>配置视觉大模型</span>
                      </span>
                      <span
                        className="font-mono-num text-[11px] font-semibold"
                        style={{
                          color: hasProviderKey
                            ? "var(--semantic-success)"
                            : "var(--text-muted)"
                        }}
                      >
                        {hasProviderKey ? "已配 Key" : "未配置"}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      支持阿里云百炼、DeepSeek、智谱、Gemini、OpenAI、Anthropic 及中转站，API Key 加密存入系统钥匙串。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose(false);
                      onNavigate("models");
                    }}
                    className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)"
                    }}
                  >
                    前往模型与路由中心 ↗
                  </button>
                </div>

                <div
                  className="flex flex-col justify-between gap-3 rounded-xl border p-4"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: enabledBanks > 0
                      ? "var(--semantic-success)"
                      : "var(--border-subtle)"
                  }}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[13px] font-semibold">
                        <BookOpen size={14} style={{ color: "var(--accent-primary)" }} />
                        <span>导入本地题库</span>
                      </span>
                      <span
                        className="font-mono-num text-[11px] font-semibold"
                        style={{
                          color: enabledBanks > 0
                            ? "var(--semantic-success)"
                            : "var(--text-muted)"
                        }}
                      >
                        已启 {enabledBanks} 个
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      导入自有 Excel / CSV / JSON 或 QuizLens 题库；亦可一键写入配套 4 题示例题库立即演练。
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy === "seed"}
                      onClick={() => void handleSeedMockBank()}
                      className="flex-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-50"
                      style={{ background: "var(--accent-primary)" }}
                    >
                      {busy === "seed" ? "写入中…" : "写入 4 题示例库"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClose(false);
                        onNavigate("banks");
                      }}
                      className="rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      导入自有
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3.5">
              <div
                className="flex flex-col gap-3 rounded-2xl border p-4"
                style={{
                  background: "var(--accent-soft)",
                  borderColor: "var(--accent-primary)"
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-[14px] font-semibold">
                      <FlaskConical size={16} style={{ color: "var(--accent-primary)" }} />
                      <span>内置模拟考场演练沙盒</span>
                    </div>
                    <p className="mt-1 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                      模拟考场为本地离线普通窗口（含实时 <code>window.onblur</code> 失焦计数器），可安全体验框选识题、锁定监控区自动监测、防录屏浮窗 0 失焦交互。
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy === "mock"}
                    onClick={() => void handleOpenMockExam()}
                    className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-[12.5px] font-semibold text-white"
                    style={{ background: "var(--accent-primary)" }}
                  >
                    <ExternalLink size={13.5} />
                    <span>一键打开模拟考场演练窗 ↗</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy === "seed"}
                    onClick={() => void handleSeedMockBank()}
                    className="rounded-lg border px-3 py-2 text-[12px] font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)"
                    }}
                  >
                    同步写入配套 4 题示例库
                  </button>
                </div>
              </div>

              {/* 快捷多端手机扫码直连卡片 */}
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    <QrCode size={14} style={{ color: "var(--accent-primary)" }} />
                    <span>手机扫码直连（零终端 · 后台已就绪）</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    内置 18765 手机接收服务{receiverStatus?.running ? "已静默就绪" : "可在多端协同启用"}，安卓 App 扫码即可实时接收模拟考场演练答案。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose(true);
                    onOpenAndroidQr();
                  }}
                  className="shrink-0 rounded-lg border px-3 py-1.5 text-[12px] font-semibold"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--accent-primary)",
                    color: "var(--accent-primary)"
                  }}
                >
                  亮出手机二维码
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 底栏 */}
        <div
          className="flex items-center justify-between border-t px-5 py-3"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)"
          }}
        >
          <button
            type="button"
            onClick={() => onClose(true)}
            className="text-[12px] font-medium"
            style={{ color: "var(--text-muted)" }}
          >
            跳过引导
          </button>

          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)"
                }}
              >
                上一步
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                className="rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-white"
                style={{ background: "var(--accent-primary)" }}
              >
                下一步
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onClose(true)}
                className="rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-white"
                style={{ background: "var(--semantic-success)" }}
              >
                完成并进入工作台
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
