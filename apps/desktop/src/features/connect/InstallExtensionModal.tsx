import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Chrome,
  Copy,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BridgeHandshakeEvent,
  type BridgeStatusSnapshot,
  type BrowserDetectionResult,
  type InstallLaunchResult
} from "../../lib/ipc";

interface InstallExtensionModalProps {
  open: boolean;
  onClose: () => void;
  browsers: BrowserDetectionResult | null;
  selectedBrowserId: string;
  onSelectBrowserId: (id: string) => void;
  bridgeStatus: BridgeStatusSnapshot | null;
  latestHandshake: BridgeHandshakeEvent | null;
  onRefresh: () => Promise<void>;
}

export function InstallExtensionModal({
  open,
  onClose,
  browsers,
  selectedBrowserId,
  onSelectBrowserId,
  bridgeStatus,
  latestHandshake,
  onRefresh
}: InstallExtensionModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [launching, setLaunching] = useState(false);
  const [launchResult, setLaunchResult] = useState<InstallLaunchResult | null>(null);
  const [error, setError] = useState("");
  const [copiedField, setCopiedField] = useState<string>("");
  const [manualNonceOpen, setManualNonceOpen] = useState(false);
  const [handshakeAtOpen, setHandshakeAtOpen] = useState<string | null>(null);
  const [completedHandshake, setCompletedHandshake] = useState<BridgeHandshakeEvent | null>(null);

  useEffect(() => {
    if (open) {
      setStep(1);
      setLaunchResult(null);
      setError("");
      setManualNonceOpen(false);
      setCompletedHandshake(null);
      setHandshakeAtOpen(
        latestHandshake
          ? `${latestHandshake.clientId}:${latestHandshake.configVersion}`
          : null
      );
    }
  }, [open]);

  // 实时监听 bridge:handshake_done 事件，握手完成瞬间自动切到第 3 步亮绿勾
  useEffect(() => {
    if (!open || !latestHandshake) return;
    const sig = `${latestHandshake.clientId}:${latestHandshake.configVersion}`;
    if (sig !== handshakeAtOpen) {
      setCompletedHandshake(latestHandshake);
      setStep(3);
    }
  }, [open, latestHandshake, handshakeAtOpen]);

  if (!open) return null;

  const browserList = browsers?.browsers ?? [];
  const activeBrowser =
    browserList.find((b) => b.id === selectedBrowserId) ?? browserList[0] ?? null;

  const copyText = async (label: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(label);
      setTimeout(() => setCopiedField(""), 1800);
    } catch {
      // 忽略剪贴板权限异常
    }
  };

  const handleLaunchInstall = async () => {
    if (!isTauriRuntime()) {
      setError("仅在桌面端运行环境下支持一键解压并唤起浏览器。");
      return;
    }
    setLaunching(true);
    setError("");
    try {
      const res = await ipc.launchExtensionInstall(activeBrowser?.id ?? null);
      setLaunchResult(res);
      setStep(2);
      await onRefresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setLaunching(false);
    }
  };

  const handleOpenDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const dir = await ipc.openExtensionInstallDir();
      setCopiedField("dir");
      setTimeout(() => setCopiedField(""), 1800);
      if (launchResult && dir !== launchResult.installDir) {
        setLaunchResult({ ...launchResult, installDir: dir });
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const handleRefreshNonce = async () => {
    if (!isTauriRuntime()) return;
    const nonce = await ipc.issueBridgePairNonce(true);
    setLaunchResult((prev) => (prev ? { ...prev, pairNonce: nonce } : prev));
    setCopiedField("nonce");
    setTimeout(() => setCopiedField(""), 1800);
    await onRefresh();
  };

  const displayNonce = launchResult?.pairNonce || bridgeStatus?.activePairNonce || "";
  const displayDir = launchResult?.installDir || bridgeStatus?.installDir || "";
  const displayExtUrl =
    launchResult?.extensionsUrl || activeBrowser?.extensionsUrl || "chrome://extensions";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(10, 12, 18, 0.56)", backdropFilter: "blur(8px)" }}
      onClick={onClose}
    >
      <div
        className="glass-hud relative flex max-h-[88vh] w-full max-w-[600px] flex-col overflow-hidden rounded-2xl border shadow-2xl"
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
              <Chrome size={17} />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold leading-tight">
                安装「知微 · Lucid」浏览器插件
              </h3>
              <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                127.0.0.1:{bridgeStatus?.port ?? 18766} 本机安全握手 · 零明文 Key 落浏览器
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg border transition-colors hover:opacity-80"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            <X size={14} />
          </button>
        </div>

        {/* 3 步进度指示条 */}
        <div
          className="grid grid-cols-3 gap-2 border-b px-5 py-3"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)"
          }}
        >
          {(
            [
              { num: 1, title: "选择浏览器与解压" },
              { num: 2, title: "加载扩展并等待握手" },
              { num: 3, title: "自动同步配置完成" }
            ] as const
          ).map((item) => {
            const done = step > item.num || (item.num === 3 && step === 3);
            const active = step === item.num;
            return (
              <div key={item.num} className="flex items-center gap-2">
                <span
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-semibold"
                  style={{
                    background: done
                      ? "var(--semantic-success)"
                      : active
                        ? "var(--accent-primary)"
                        : "var(--bg-surface)",
                    color: done
                      ? "var(--btn-success-fg)"
                      : active
                        ? "var(--btn-accent-fg)"
                        : "var(--text-muted)",
                    border: done || active ? "none" : "1px solid var(--border-strong)"
                  }}
                >
                  {done ? <Check size={11} /> : item.num}
                </span>
                <span
                  className="truncate text-[11.5px] font-medium"
                  style={{
                    color: active || done ? "var(--text-primary)" : "var(--text-muted)"
                  }}
                >
                  {item.title}
                </span>
              </div>
            );
          })}
        </div>

        {/* 正文区 */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div
              className="flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px]"
              style={{
                background: "var(--semantic-danger-soft)",
                borderColor: "var(--semantic-danger)",
                color: "var(--semantic-danger)"
              }}
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* STEP 1 */}
          {step === 1 && (
            <div className="space-y-3.5">
              {browsers && !browsers.defaultIsChromium && (
                <div
                  className="flex items-start gap-2.5 rounded-xl border p-3 text-[12px]"
                  style={{
                    background: "var(--semantic-warning-soft)",
                    borderColor: "var(--semantic-warning)",
                    color: "var(--text-primary)"
                  }}
                >
                  <AlertTriangle
                    size={15}
                    className="mt-0.5 shrink-0"
                    style={{ color: "var(--semantic-warning)" }}
                  />
                  <div>
                    <div className="font-semibold">
                      当前系统默认浏览器为 {browsers.defaultBrowserName}（非 Chromium 内核）
                    </div>
                    <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      浏览器插件需运行在 Chrome、Edge、Brave 或 Arc 等 Chromium 内核浏览器中。
                      {browserList.length > 0
                        ? "已为你探测到本机可用的 Chromium 浏览器，请在下方直接选择："
                        : "本机暂未检测到已安装的 Chromium 浏览器，请先安装 Google Chrome 或 Microsoft Edge。"}
                    </p>
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[12px] font-semibold">目标浏览器</span>
                  <button
                    type="button"
                    onClick={() => void onRefresh()}
                    className="flex items-center gap-1 text-[11px]"
                    style={{ color: "var(--accent-primary)" }}
                  >
                    <RefreshCw size={11} />
                    <span>重新探测</span>
                  </button>
                </div>

                {browserList.length > 0 ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {browserList.map((b) => {
                      const picked = activeBrowser?.id === b.id;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onSelectBrowserId(b.id)}
                          className="flex items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors"
                          style={{
                            background: picked
                              ? "var(--accent-soft)"
                              : "var(--bg-surface-elevated)",
                            borderColor: picked
                              ? "var(--accent-primary)"
                              : "var(--border-subtle)"
                          }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                              <span className="truncate">{b.name}</span>
                              {b.isDefault && (
                                <span
                                  className="shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-medium"
                                  style={{
                                    background: "var(--semantic-success-soft)",
                                    color: "var(--semantic-success)"
                                  }}
                                >
                                  默认
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-0.5 truncate font-mono-num text-[10.5px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {b.extensionsUrl}
                            </div>
                          </div>
                          {picked && (
                            <CheckCircle2
                              size={15}
                              className="shrink-0"
                              style={{ color: "var(--accent-primary)" }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    className="rounded-xl border p-4 text-center text-[12px]"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)"
                    }}
                  >
                    未在本机检测到 Chrome / Edge / Brave，请先安装后再点击「重新探测」。
                  </div>
                )}
              </div>

              <div
                className="rounded-xl border p-3 text-[11.5px] leading-relaxed"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)"
                }}
              >
                <div className="mb-1 flex items-center gap-1.5 font-semibold" style={{ color: "var(--text-primary)" }}>
                  <ShieldCheck size={13.5} style={{ color: "var(--semantic-success)" }} />
                  <span>一键解压与免手输安全握手说明</span>
                </div>
                <p>
                  点击下方按钮后，桌面端会自动把内置扩展解压到固定非受限目录（避免卸载或受权限拦截），自动复制目录路径并写入一次性临时配对码，同时在目标浏览器中打开本机图文指引页与资源管理器高亮目录。
                </p>
              </div>
            </div>
          )}

          {/* STEP 2 */}
          {step === 2 && (
            <div className="space-y-3.5">
              {/* 实时等待握手横幅 */}
              <div
                className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
                style={{
                  background: "var(--accent-soft)",
                  borderColor: "var(--accent-primary)"
                }}
              >
                <div className="flex items-center gap-2.5 text-[12px] font-medium">
                  <Loader2
                    size={15}
                    className="shrink-0 animate-spin"
                    style={{ color: "var(--accent-primary)" }}
                  />
                  <span>
                    正在监听 <code className="font-mono-num">127.0.0.1:{bridgeStatus?.port ?? 18766}</code> 自动握手，加载插件后将自动亮绿勾完成首同步…
                  </span>
                </div>
              </div>

              {/* 三步加载操作卡片 */}
              <div
                className="space-y-2.5 rounded-xl border p-3.5 text-[12px]"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-semibold">① 打开扩展管理页</span>
                    <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      在 {launchResult?.browserName || activeBrowser?.name || "浏览器"} 地址栏输入{" "}
                      <code className="font-mono-num font-semibold" style={{ color: "var(--accent-primary)" }}>
                        {displayExtUrl}
                      </code>{" "}
                      并回车，开启右上角「开发者模式」。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText("extUrl", displayExtUrl)}
                    className="flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)"
                    }}
                  >
                    {copiedField === "extUrl" ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedField === "extUrl" ? "已复制" : "复制地址"}</span>
                  </button>
                </div>

                <div className="border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">② 加载已解压的扩展程序</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void copyText("dir", displayDir)}
                        className="flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-strong)"
                        }}
                      >
                        {copiedField === "dir" ? <Check size={11} /> : <Copy size={11} />}
                        <span>{copiedField === "dir" ? "已复制路径" : "复制路径"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenDir()}
                        className="flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-strong)"
                        }}
                      >
                        <FolderOpen size={11} />
                        <span>高亮目录</span>
                      </button>
                    </div>
                  </div>
                  <p className="mt-1 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    点击「加载已解压的扩展程序」，直接选择已高亮的目录（或粘贴以下路径）：
                  </p>
                  <div
                    className="mt-1.5 break-all rounded-lg border px-2.5 py-1.5 font-mono-num text-[11px]"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)"
                    }}
                  >
                    {displayDir}
                  </div>
                </div>

                <div className="border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
                  <span className="font-semibold">③ 自动完成首同步</span>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    插件加载后会自动读取目录内的临时配对凭证并向本机{" "}
                    <code className="font-mono-num">18766</code> 发起握手，此弹窗将自动进入第 3 步。
                  </p>
                </div>
              </div>

              {/* 手动配对码折叠区（兼容已提前装好插件的场景） */}
              <div
                className="rounded-xl border px-3.5 py-2.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <button
                  type="button"
                  onClick={() => setManualNonceOpen((v) => !v)}
                  className="flex w-full items-center justify-between text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="flex items-center gap-1.5">
                    <KeyRound size={12.5} />
                    <span>已有旧版插件？展开一次性手动配对码</span>
                  </span>
                  <span>{manualNonceOpen ? "收起" : "展开"}</span>
                </button>
                {manualNonceOpen && (
                  <div className="mt-2 flex items-center gap-2">
                    <code
                      className="flex-1 truncate rounded-lg border px-2.5 py-1.5 font-mono-num text-[11.5px]"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-subtle)"
                      }}
                    >
                      {displayNonce || "点击右侧生成"}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText("nonce", displayNonce)}
                      className="rounded-lg border px-2.5 py-1.5 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      {copiedField === "nonce" ? "已复制" : "复制"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRefreshNonce()}
                      className="rounded-lg border px-2.5 py-1.5 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      刷新
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 3 */}
          {step === 3 && (
            <div className="space-y-3.5 py-2">
              <div
                className="flex flex-col items-center rounded-2xl border px-5 py-6 text-center"
                style={{
                  background: "var(--semantic-success-soft)",
                  borderColor: "var(--semantic-success)"
                }}
              >
                <div
                  className="flex h-12 w-12 items-center justify-center rounded-full shadow-sm"
                  style={{
                    background: "var(--semantic-success)",
                    color: "var(--btn-success-fg)"
                  }}
                >
                  <Check size={24} />
                </div>
                <h4 className="mt-3 text-[15.5px] font-semibold">
                  浏览器插件已成功配对并完成首次同步！
                </h4>
                <p className="mt-1 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                  后续在桌面端修改模型、思考档位或启用题库，均会在 1 秒内实时推送至扩展端。
                </p>

                {completedHandshake && (
                  <div
                    className="mt-4 grid w-full grid-cols-2 gap-2 rounded-xl border p-3 text-left text-[11.5px]"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)"
                    }}
                  >
                    <div>
                      <div style={{ color: "var(--text-muted)" }}>已连浏览器</div>
                      <div className="mt-0.5 font-semibold">{completedHandshake.browserName}</div>
                    </div>
                    <div>
                      <div style={{ color: "var(--text-muted)" }}>同步模式 / 版本</div>
                      <div className="mt-0.5 font-mono-num font-semibold">
                        {completedHandshake.syncMode === "full_offline" ? "完整离线" : "桌面代理"} · v
                        {completedHandshake.configVersion}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: "var(--text-muted)" }}>当前主模型</div>
                      <div className="mt-0.5 truncate font-mono-num font-semibold">
                        {completedHandshake.primaryModel || "待在模型中心配置"}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: "var(--text-muted)" }}>联动启用题库</div>
                      <div className="mt-0.5 font-mono-num font-semibold">
                        {completedHandshake.enabledBankCount} 个题库
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 底栏按钮 */}
        <div
          className="flex items-center justify-between border-t px-5 py-3"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)"
          }}
        >
          {step === 1 ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)"
                }}
              >
                稍后再说
              </button>
              <button
                type="button"
                disabled={launching || browserList.length === 0}
                onClick={() => void handleLaunchInstall()}
                className="btn-primary flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
              >
                {launching ? (
                  <Loader2 size={13.5} className="animate-spin" />
                ) : (
                  <ExternalLink size={13.5} />
                )}
                <span>
                  {launching
                    ? "正在解压并唤起…"
                    : `解压并打开 ${activeBrowser?.name ?? "浏览器"} ↗`}
                </span>
              </button>
            </>
          ) : step === 2 ? (
            <>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)"
                }}
              >
                上一步
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleLaunchInstall()}
                  className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-strong)"
                  }}
                >
                  <RefreshCw size={12} />
                  <span>重新打开引导页</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-primary rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                >
                  后台等待握手
                </button>
              </div>
            </>
          ) : (
            <div className="flex w-full items-center justify-end">
              <button
                type="button"
                onClick={onClose}
                className="btn-success-solid flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12.5px] font-semibold"
              >
                <Sparkles size={13.5} />
                <span>完成并返回多端协同</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
