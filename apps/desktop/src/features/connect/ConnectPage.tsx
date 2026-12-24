import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Chrome,
  Copy,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Lock,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ActiveRouteConfig,
  type BridgeHandshakeEvent,
  type BridgeStatusSnapshot,
  type BridgeSyncMode,
  type BrowserDetectionResult
} from "../../lib/ipc";
import { InstallExtensionModal } from "./InstallExtensionModal";

interface ConnectPageProps {
  bridgeStatus: BridgeStatusSnapshot | null;
  browsers: BrowserDetectionResult | null;
  activeRoute: ActiveRouteConfig | null;
  enabledBanksCount: number;
  latestHandshake: BridgeHandshakeEvent | null;
  installModalOpen: boolean;
  onSetInstallModalOpen: (open: boolean) => void;
  onRefreshBridge: () => Promise<void>;
}

function formatRelativeTime(ts: number | null): string {
  if (!ts) return "尚未通信";
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

export function ConnectPage({
  bridgeStatus,
  browsers,
  activeRoute,
  enabledBanksCount,
  latestHandshake,
  installModalOpen,
  onSetInstallModalOpen,
  onRefreshBridge
}: ConnectPageProps) {
  const [selectedBrowserId, setSelectedBrowserId] = useState<string>("");
  const [busyAction, setBusyAction] = useState<string>("");
  const [toast, setToast] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);
  const [confirmOfflineOpen, setConfirmOfflineOpen] = useState(false);
  const [copiedNonce, setCopiedNonce] = useState(false);

  useEffect(() => {
    if (!browsers) return;
    if (
      !selectedBrowserId ||
      !browsers.browsers.some((b) => b.id === selectedBrowserId)
    ) {
      setSelectedBrowserId(
        browsers.recommendedBrowserId || browsers.browsers[0]?.id || ""
      );
    }
  }, [browsers, selectedBrowserId]);

  const showToast = (kind: "ok" | "warn" | "err", text: string) => {
    setToast({ kind, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3600);
  };

  const syncMode: BridgeSyncMode =
    bridgeStatus?.syncMode === "full_offline" ? "full_offline" : "desktop_proxy";
  const onlineCount = bridgeStatus?.onlineCount ?? 0;
  const pairedClients = bridgeStatus?.pairedClients ?? [];
  const hasConnectedExt = onlineCount > 0;

  const handleSyncNow = async () => {
    if (!isTauriRuntime()) return;
    setBusyAction("sync");
    try {
      await ipc.syncBridgeNow();
      await onRefreshBridge();
      showToast("ok", `已向在线插件广播最新配置（v${bridgeStatus?.configVersion ?? 1}）。`);
    } catch (err) {
      showToast("err", `同步失败：${String(err)}`);
    } finally {
      setBusyAction("");
    }
  };

  const handleSwitchSyncMode = async (next: BridgeSyncMode) => {
    if (next === syncMode || !isTauriRuntime()) return;
    if (next === "full_offline") {
      setConfirmOfflineOpen(true);
      return;
    }
    setBusyAction("mode");
    try {
      await ipc.setBridgeSyncMode("desktop_proxy");
      await onRefreshBridge();
      showToast("ok", "已切换至「桌面代理模式」，API Key 绝不下发至浏览器。");
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleConfirmFullOffline = async () => {
    if (!isTauriRuntime()) return;
    setConfirmOfflineOpen(false);
    setBusyAction("mode");
    try {
      await ipc.setBridgeSyncMode("full_offline");
      await onRefreshBridge();
      showToast("warn", "已授权「完整离线模式」，并向已配对插件推送兼容配置。");
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleToggleOption = async (field: "autoSync" | "forwardHud", value: boolean) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.setBridgeOptions({ [field]: value });
      await onRefreshBridge();
    } catch (err) {
      showToast("err", String(err));
    }
  };

  const handleRevokeClient = async (id: string, name: string) => {
    if (!isTauriRuntime()) return;
    setBusyAction(`revoke:${id}`);
    try {
      await ipc.revokeBridgeClient(id);
      await onRefreshBridge();
      showToast("ok", `已吊销「${name}」授权并即时切断其 SSE 连接。`);
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleIssuePairNonce = async () => {
    if (!isTauriRuntime()) return;
    try {
      const nonce = await ipc.issueBridgePairNonce(true);
      await onRefreshBridge();
      setCopiedNonce(true);
      setTimeout(() => setCopiedNonce(false), 2000);
      showToast("ok", `已签发一次性配对码并复制到剪贴板：${nonce.slice(0, 8)}…`);
    } catch (err) {
      showToast("err", String(err));
    }
  };

  const handleOpenInstallDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const dir = await ipc.openExtensionInstallDir();
      showToast("ok", `已打开并复制插件目录：${dir}`);
    } catch (err) {
      showToast("warn", String(err));
    }
  };

  const handleRestartBridge = async () => {
    if (!isTauriRuntime()) return;
    setBusyAction("restart");
    try {
      await ipc.restartBridge();
      await onRefreshBridge();
      showToast("ok", "已重试拉起 127.0.0.1:18766 本地桥接服务。");
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="mx-auto flex max-w-[1160px] flex-col gap-5">
      {/* 顶部标题与服务状态 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ArrowLeftRight size={18} style={{ color: "var(--accent-primary)" }} />
            <h1 className="text-[19px] font-semibold tracking-tight">多端协同中心</h1>
            <span
              className="rounded-full border px-2 py-0.5 font-mono-num text-[11px] font-medium"
              style={{
                background: bridgeStatus?.running
                  ? "var(--semantic-success-soft)"
                  : "var(--semantic-danger-soft)",
                borderColor: "transparent",
                color: bridgeStatus?.running
                  ? "var(--semantic-success)"
                  : "var(--semantic-danger)"
              }}
            >
              127.0.0.1:{bridgeStatus?.port ?? 18766}{" "}
              {bridgeStatus?.running ? "运行中" : "未启动"}
            </span>
            <span
              className="rounded-full border px-2 py-0.5 font-mono-num text-[11px]"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)"
              }}
            >
              配置版本 v{bridgeStatus?.configVersion ?? 1}
            </span>
          </div>
          <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
            一次配置桌面端，通过本机安全桥接实时同步至浏览器扩展，并零终端推送到移动端。
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onRefreshBridge()}
          className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors"
          style={{
            background: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
            color: "var(--text-primary)"
          }}
        >
          <RefreshCw size={12.5} />
          <span>刷新状态</span>
        </button>
      </div>

      {/* 端口占用或启动异常告警 */}
      {bridgeStatus?.bindError && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[12.5px]"
          style={{
            background: "var(--semantic-danger-soft)",
            borderColor: "var(--semantic-danger)",
            color: "var(--semantic-danger)"
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>{bridgeStatus.bindError}</span>
          </div>
          <button
            type="button"
            disabled={busyAction === "restart"}
            onClick={() => void handleRestartBridge()}
            className="rounded-lg border px-3 py-1 text-[11.5px] font-semibold"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--semantic-danger)",
              color: "var(--semantic-danger)"
            }}
          >
            重试绑定 18766
          </button>
        </div>
      )}

      {/* 操作反馈 Toast */}
      {toast && (
        <div
          className="flex items-center justify-between rounded-xl border px-3.5 py-2 text-[12px]"
          style={{
            background:
              toast.kind === "ok"
                ? "var(--semantic-success-soft)"
                : toast.kind === "warn"
                  ? "var(--semantic-warning-soft)"
                  : "var(--semantic-danger-soft)",
            borderColor:
              toast.kind === "ok"
                ? "var(--semantic-success)"
                : toast.kind === "warn"
                  ? "var(--semantic-warning)"
                  : "var(--semantic-danger)",
            color:
              toast.kind === "ok"
                ? "var(--semantic-success)"
                : toast.kind === "warn"
                  ? "var(--semantic-warning)"
                  : "var(--semantic-danger)"
          }}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="text-[11px] opacity-80">
            关闭
          </button>
        </div>
      )}

      {/* 双卡网格：左卡浏览器插件（M6-A），右卡安卓 18765 预览（M6-B） */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* 左卡：浏览器插件协同与一键安装（占 7 列） */}
        <section className="codex-card flex flex-col gap-4 p-5 lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
              >
                <Chrome size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold">浏览器插件（Chrome / Edge / Brave）</h2>
                  <span
                    className="flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-semibold"
                    style={{
                      background: hasConnectedExt
                        ? "var(--semantic-success-soft)"
                        : "var(--bg-surface-elevated)",
                      color: hasConnectedExt
                        ? "var(--semantic-success)"
                        : "var(--text-muted)"
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: hasConnectedExt
                          ? "var(--semantic-success)"
                          : "var(--border-strong)"
                      }}
                    />
                    {hasConnectedExt ? `已连接 (${onlineCount})` : "未连接"}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                  四重防跨站安全桥接 · 当前主模型{" "}
                  <code className="font-mono-num">
                    {activeRoute?.primary.modelId || "未配置"}
                  </code>{" "}
                  · 联动 <span className="font-mono-num">{enabledBanksCount}</span> 个启用题库
                </p>
              </div>
            </div>
          </div>

          {/* 浏览器选择器与自适应主按钮 */}
          <div
            className="flex flex-col gap-3 rounded-xl border p-3.5"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)"
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12px]">
                <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                  目标浏览器
                </span>
                <select
                  value={selectedBrowserId}
                  onChange={(e) => setSelectedBrowserId(e.target.value)}
                  className="rounded-lg border px-2.5 py-1 text-[12px] font-medium outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                >
                  {(browsers?.browsers ?? []).length === 0 ? (
                    <option value="">未检测到 Chromium 浏览器</option>
                  ) : (
                    browsers?.browsers.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                        {b.isDefault ? "（系统默认）" : ""}
                      </option>
                    ))
                  )}
                </select>
              </div>

              {browsers && !browsers.defaultIsChromium && (
                <span
                  className="rounded-md px-2 py-0.5 text-[11px]"
                  style={{
                    background: "var(--semantic-warning-soft)",
                    color: "var(--semantic-warning)"
                  }}
                >
                  系统默认为 {browsers.defaultBrowserName}，已自动推荐 Chromium 浏览器
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {hasConnectedExt ? (
                <>
                  <button
                    type="button"
                    disabled={busyAction === "sync"}
                    onClick={() => void handleSyncNow()}
                    className="flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-50"
                    style={{ background: "var(--accent-primary)" }}
                  >
                    <RefreshCw size={13} className={busyAction === "sync" ? "animate-spin" : ""} />
                    <span>立即同步至插件</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetInstallModalOpen(true)}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)"
                    }}
                  >
                    <ExternalLink size={12.5} />
                    <span>安装到其他浏览器</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onSetInstallModalOpen(true)}
                  className="flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-white"
                  style={{ background: "var(--accent-primary)" }}
                >
                  <ExternalLink size={13.5} />
                  <span>一键安装插件 ↗</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleIssuePairNonce()}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)"
                }}
              >
                {copiedNonce ? <Check size={12.5} /> : <KeyRound size={12.5} />}
                <span>{copiedNonce ? "已复制一次性配对码" : "签发一次性配对码"}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleOpenInstallDir()}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)"
                }}
              >
                <FolderOpen size={12.5} />
                <span>打开插件目录</span>
              </button>
            </div>
          </div>

          {/* 同步安全模式切换 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold">密钥托管与同步模式</span>
              <span
                className="flex items-center gap-1 text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                <Lock size={11} />
                <span>
                  {syncMode === "desktop_proxy"
                    ? "API Key 永不离开系统钥匙串"
                    : "已授权下发完整离线配置"}
                </span>
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={busyAction === "mode"}
                onClick={() => void handleSwitchSyncMode("desktop_proxy")}
                className="flex flex-col items-start rounded-xl border p-3 text-left transition-colors"
                style={{
                  background:
                    syncMode === "desktop_proxy"
                      ? "var(--accent-soft)"
                      : "var(--bg-surface-elevated)",
                  borderColor:
                    syncMode === "desktop_proxy"
                      ? "var(--accent-primary)"
                      : "var(--border-subtle)"
                }}
              >
                <div className="flex w-full items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    <ShieldCheck size={14} style={{ color: "var(--semantic-success)" }} />
                    <span>桌面代理模式（推荐）</span>
                  </span>
                  {syncMode === "desktop_proxy" && (
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{
                        background: "var(--accent-primary)",
                        color: "#fff"
                      }}
                    >
                      当前
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  零明文 Key 落浏览器；插件识题经本机 18766 复用桌面 SQLite 题库与主备容灾，并统一记入用量统计。
                </p>
              </button>

              <button
                type="button"
                disabled={busyAction === "mode"}
                onClick={() => void handleSwitchSyncMode("full_offline")}
                className="flex flex-col items-start rounded-xl border p-3 text-left transition-colors"
                style={{
                  background:
                    syncMode === "full_offline"
                      ? "var(--semantic-warning-soft)"
                      : "var(--bg-surface-elevated)",
                  borderColor:
                    syncMode === "full_offline"
                      ? "var(--semantic-warning)"
                      : "var(--border-subtle)"
                }}
              >
                <div className="flex w-full items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    <ShieldAlert size={14} style={{ color: "var(--semantic-warning)" }} />
                    <span>完整离线模式</span>
                  </span>
                  {syncMode === "full_offline" && (
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{
                        background: "var(--semantic-warning)",
                        color: "#fff"
                      }}
                    >
                      当前
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  二次确认后下发完整主/备配置至浏览器本地，即使退出桌面端，插件也能离线平滑降级直连识题。
                </p>
              </button>
            </div>
          </div>

          {/* 自动化联动选项 */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-[12px]"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <div>
                <div className="font-medium">变更 1 秒自动推送</div>
                <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                  切换模型或题库时 SSE 实时同步插件
                </div>
              </div>
              <input
                type="checkbox"
                checked={bridgeStatus?.autoSync ?? true}
                onChange={(e) => void handleToggleOption("autoSync", e.target.checked)}
              />
            </label>

            <label
              className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-[12px]"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <div>
                <div className="font-medium">转发至防录屏 HUD</div>
                <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                  插件识题答案同时推送至桌面隐形浮窗
                </div>
              </div>
              <input
                type="checkbox"
                checked={bridgeStatus?.forwardHud ?? true}
                onChange={(e) => void handleToggleOption("forwardHud", e.target.checked)}
              />
            </label>
          </div>

          {/* 已授权扩展客户端列表 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold">
                已授权浏览器扩展（<span className="font-mono-num">{pairedClients.length}</span>）
              </span>
              {bridgeStatus?.activePairNonce && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(bridgeStatus.activePairNonce);
                    setCopiedNonce(true);
                    setTimeout(() => setCopiedNonce(false), 1800);
                  }}
                  className="flex items-center gap-1 font-mono-num text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                  title="点击复制当前有效的一次性配对码"
                >
                  <Copy size={11} />
                  <span>当前配对码：{bridgeStatus.activePairNonce.slice(0, 10)}…</span>
                </button>
              )}
            </div>

            {pairedClients.length === 0 ? (
              <div
                className="rounded-xl border border-dashed px-4 py-5 text-center text-[12px]"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-muted)"
                }}
              >
                暂无已配对的浏览器扩展。点击上方「一键安装插件 ↗」完成 3 步安全握手，或在已安装扩展弹窗中粘贴一次性配对码。
              </div>
            ) : (
              <div className="space-y-2">
                {pairedClients.map((client) => (
                  <div
                    key={client.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-[12px]"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-subtle)"
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{
                            background: client.online
                              ? "var(--semantic-success)"
                              : "var(--border-strong)"
                          }}
                        />
                        <span className="truncate font-semibold">{client.name}</span>
                        <span
                          className="rounded px-1.5 py-0.5 font-mono-num text-[10px]"
                          style={{
                            background: "var(--bg-surface)",
                            color: "var(--text-secondary)"
                          }}
                        >
                          v{client.lastConfigVersion}
                        </span>
                        <span
                          className="text-[10.5px]"
                          style={{
                            color: client.online
                              ? "var(--semantic-success)"
                              : "var(--text-muted)"
                          }}
                        >
                          {client.online ? "SSE 在线" : "离线"}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-2 font-mono-num text-[10.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>ID: {client.clientIdentifier.slice(0, 14)}…</span>
                        <span>·</span>
                        <span>最近活跃：{formatRelativeTime(client.lastSeenAt)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busyAction === `revoke:${client.id}`}
                      onClick={() => void handleRevokeClient(client.id, client.name)}
                      className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors"
                      style={{
                        background: "var(--semantic-danger-soft)",
                        borderColor: "transparent",
                        color: "var(--semantic-danger)"
                      }}
                    >
                      <Trash2 size={11.5} />
                      <span>吊销授权</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 右卡：安卓客户端与局域网推送（M6-B 占位预告，占 5 列） */}
        <section className="codex-card flex flex-col justify-between gap-4 p-5 lg:col-span-5">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{
                  background: "var(--bg-surface-elevated)",
                  color: "var(--text-secondary)"
                }}
              >
                <Smartphone size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold">安卓客户端 & 手机端推送</h2>
                  <span
                    className="rounded-full px-2 py-0.5 font-mono-num text-[10px] font-semibold"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent-primary)"
                    }}
                  >
                    M6-B 即将上线
                  </span>
                </div>
                <p className="mt-0.5 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                  原生内置 0.0.0.0:18765 接收服务，彻底告别终端脚本
                </p>
              </div>
            </div>

            <div
              className="space-y-2.5 rounded-xl border p-4 text-[12px]"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <div className="flex items-start gap-2.5">
                <Wifi size={15} className="mt-0.5 shrink-0" style={{ color: "var(--accent-primary)" }} />
                <div>
                  <div className="font-semibold">智能局域网网卡识别 + 一键扫码配对</div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    自动过滤 Clash/TUN、Docker、WSL 等虚拟网卡，生成与现有 v2.5 Android APK 100% 兼容的双模式配对二维码。
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <Radio size={15} className="mt-0.5 shrink-0" style={{ color: "var(--accent-primary)" }} />
                <div>
                  <div className="font-semibold">Cloudflare 公网隧道 & 小米息屏推送</div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    桌面端进程内托管 cloudflared 隧道（关闭即回收零孤儿进程），并支持将小米 AppSecret 存入系统钥匙串实现锁屏弹窗。
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <Smartphone size={15} className="mt-0.5 shrink-0" style={{ color: "var(--accent-primary)" }} />
                <div>
                  <div className="font-semibold">局域网直下 Android APK</div>
                  <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    桌面端内置最新 v2.5 APK，手机扫码即可直接下载安装并自动填入局域网/公网双地址与安全口令。
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div
            className="rounded-xl border px-3.5 py-2.5 text-[11.5px]"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-muted)"
            }}
          >
            当前 M6-A 已打通本机 18766 安全桥接与浏览器扩展同步；下一步 M6-B 将在同一页面点亮右侧安卓扫码卡片。
          </div>
        </section>
      </div>

      {/* 3 步跟随式安装引导 Modal */}
      <InstallExtensionModal
        open={installModalOpen}
        onClose={() => onSetInstallModalOpen(false)}
        browsers={browsers}
        selectedBrowserId={selectedBrowserId}
        onSelectBrowserId={setSelectedBrowserId}
        bridgeStatus={bridgeStatus}
        latestHandshake={latestHandshake}
        onRefresh={onRefreshBridge}
      />

      {/* 切换 full_offline 二次安全确认弹层 */}
      {confirmOfflineOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(10, 12, 18, 0.56)", backdropFilter: "blur(6px)" }}
          onClick={() => setConfirmOfflineOpen(false)}
        >
          <div
            className="glass-hud w-full max-w-[440px] rounded-2xl border p-5 shadow-2xl"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--semantic-warning)"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                style={{
                  background: "var(--semantic-warning-soft)",
                  color: "var(--semantic-warning)"
                }}
              >
                <ShieldAlert size={18} />
              </div>
              <div>
                <h3 className="text-[14.5px] font-semibold">确认开启「完整离线模式」？</h3>
                <p className="mt-1.5 text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  开启后，桌面端会将当前主/备路由的 <strong>API Key</strong> 通过本机{" "}
                  <code className="font-mono-num">127.0.0.1:18766</code> 同步至已授权浏览器扩展的本地存储，以便在关闭桌面端后插件仍可独立识题。
                </p>
                <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  若你希望 API Key 始终只保存在系统钥匙串中，请保持默认的「桌面代理模式」。
                </p>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOfflineOpen(false)}
                className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)"
                }}
              >
                保持桌面代理
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmFullOffline()}
                className="rounded-lg px-3.5 py-1.5 text-[12px] font-semibold text-white"
                style={{ background: "var(--semantic-warning)" }}
              >
                确认授权并同步
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
