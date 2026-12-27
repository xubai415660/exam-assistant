import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ActiveRouteConfig,
  type BridgeHandshakeEvent,
  type BridgeStatusSnapshot,
  type BridgeSyncMode,
  type BrowserDetectionResult,
  type ReceiverPairingSnapshot,
  type SolveMode
} from "../../lib/ipc";
import { AdvancedEcoDrawer, AndroidReceiverCard } from "./AndroidReceiverCard";
import { InstallExtensionModal } from "./InstallExtensionModal";

interface ConnectPageProps {
  bridgeStatus: BridgeStatusSnapshot | null;
  browsers: BrowserDetectionResult | null;
  receiverStatus: ReceiverPairingSnapshot | null;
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
  receiverStatus,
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
  const toastTimerRef = useRef<number | null>(null);
  const nonceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (nonceTimerRef.current !== null) {
        window.clearTimeout(nonceTimerRef.current);
      }
    };
  }, []);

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
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3600);
  };

  const syncMode: BridgeSyncMode =
    bridgeStatus?.syncMode === "full_offline" ? "full_offline" : "desktop_proxy";
  const solveMode: SolveMode =
    bridgeStatus?.solveMode === "bank_only"
      ? "bank_only"
      : bridgeStatus?.solveMode === "model_only"
        ? "model_only"
        : "hybrid";
  const onlineCount = bridgeStatus?.onlineCount ?? 0;
  const pairedClients = bridgeStatus?.pairedClients ?? [];
  const hasConnectedExt = onlineCount > 0;
  const connectionState =
    bridgeStatus?.connectionState ||
    (bridgeStatus?.bindError && !bridgeStatus?.running
      ? "port_conflict"
      : onlineCount > 0
        ? "online"
        : bridgeStatus?.running && pairedClients.length > 0
          ? "standby"
          : bridgeStatus?.hasRevokedClients
            ? "revoked"
            : "unpaired");
  const isStandby = connectionState === "standby";
  const isRevoked = connectionState === "revoked";
  const isPortConflict = connectionState === "port_conflict";
  const latestSeenAt =
    bridgeStatus?.lastSeenAt ??
    pairedClients.reduce<number | null>((acc, c) => {
      const ts = c.lastSeenAt ?? c.createdAt;
      return !acc || ts > acc ? ts : acc;
    }, null);

  const extBadge = hasConnectedExt
    ? {
        bg: "var(--semantic-success-soft)",
        fg: "var(--semantic-success)",
        dot: "var(--semantic-success)",
        text: `实时在线 (${onlineCount})`
      }
    : isStandby
      ? {
          bg: "var(--accent-soft)",
          fg: "var(--accent-primary)",
          dot: "var(--accent-primary)",
          text: `已配对 · 休眠待机`
        }
      : isRevoked
        ? {
            bg: "var(--semantic-warning-soft)",
            fg: "var(--semantic-warning)",
            dot: "var(--semantic-warning)",
            text: "授权已吊销"
          }
        : isPortConflict
          ? {
              bg: "var(--semantic-danger-soft)",
              fg: "var(--semantic-danger)",
              dot: "var(--semantic-danger)",
              text: "端口被占用"
            }
          : {
              bg: "var(--bg-surface-elevated)",
              fg: "var(--text-muted)",
              dot: "var(--border-strong)",
              text: "尚未配对"
            };

  const handleSyncNow = async () => {
    if (!isTauriRuntime()) return;
    setBusyAction("sync");
    try {
      await ipc.syncBridgeNow();
      await onRefreshBridge();
      showToast(
        "ok",
        `已向在线插件全量广播配置（v${bridgeStatus?.configVersion ?? 1}）与题库更新。`
      );
    } catch (err) {
      showToast("err", `同步失败：${String(err)}`);
    } finally {
      setBusyAction("");
    }
  };

  const handleSwitchSolveMode = async (next: SolveMode) => {
    if (next === solveMode || !isTauriRuntime()) return;
    setBusyAction("solve_mode");
    try {
      await ipc.setBridgeSolveMode(next);
      await onRefreshBridge();
      const label =
        next === "bank_only"
          ? "仅题库模式（零模型消耗）"
          : next === "model_only"
            ? "纯大模型模式"
            : "混合模式（题库优先）";
      showToast("ok", `已同步插件默认识题策略为「${label}」。`);
    } catch (err) {
      showToast("err", String(err));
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
      if (nonceTimerRef.current !== null) window.clearTimeout(nonceTimerRef.current);
      nonceTimerRef.current = window.setTimeout(() => {
        nonceTimerRef.current = null;
        setCopiedNonce(false);
      }, 2000);
      showToast("ok", `已签发一次性配对码并复制到剪贴板：${nonce.slice(0, 8)}…`);
    } catch (err) {
      showToast("err", String(err));
    }
  };

  const handleOpenInstallDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const dir = await ipc.openExtensionInstallDir();
      showToast("ok", `已在文件管理器定位并复制路径：${dir}`);
    } catch (err) {
      showToast("warn", String(err));
    }
  };

  const handleExportExtension = async (format: "crx" | "zip") => {
    if (!isTauriRuntime()) return;
    setBusyAction(`export:${format}`);
    try {
      const picked = await saveDialog({
        title: format === "crx" ? "导出 CRX3 插件包（.crx）" : "导出浏览器扩展压缩包（.zip）",
        defaultPath: `Lucid-chrome-extension.${format}`,
        filters: [
          {
            name: format === "crx" ? "Chrome 扩展安装包 (.crx)" : "ZIP 压缩包 (.zip)",
            extensions: [format]
          }
        ]
      });
      if (!picked || typeof picked !== "string") return;
      const res = await ipc.exportExtensionPackage(format, picked);
      showToast("ok", res.note);
    } catch (err) {
      showToast("err", `导出 .${format} 失败：${String(err)}`);
    } finally {
      setBusyAction("");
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
              插件桥接 :{bridgeStatus?.port ?? 18766}{" "}
              {bridgeStatus?.running ? "运行中" : "未启动"}
            </span>
            <span
              className="rounded-full border px-2 py-0.5 font-mono-num text-[11px] font-medium"
              style={{
                background: receiverStatus?.running
                  ? "var(--semantic-success-soft)"
                  : "var(--semantic-danger-soft)",
                borderColor: "transparent",
                color: receiverStatus?.running
                  ? "var(--semantic-success)"
                  : "var(--semantic-danger)"
              }}
            >
              手机接收 :{receiverStatus?.port ?? 18765}{" "}
              {receiverStatus?.running
                ? (receiverStatus.onlineClients > 0
                    ? `已连 ${receiverStatus.onlineClients} 台`
                    : "待扫码")
                : "未启动"}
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

      {/* 双卡网格：窄屏 <1160px 自动单列堆叠防裁切（BUG-020） */}
      <div className="grid grid-cols-1 gap-5 min-[1160px]:grid-cols-12">
        {/* 左卡：浏览器插件协同与一键安装（占 7 列） */}
        <section className="codex-card flex min-w-0 flex-col gap-4 p-5 min-[1160px]:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
              >
                <Chrome size={20} />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold">浏览器插件（Chrome / Edge / Brave）</h2>
                  <span
                    className="flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-semibold"
                    style={{
                      background: extBadge.bg,
                      color: extBadge.fg
                    }}
                    title={
                      isStandby
                        ? "Chrome 扩展空闲约 30 秒会自动进入休眠省电待机，切回考题页或点击扩展图标即刻自动唤醒同步，无需重新配对。"
                        : undefined
                    }
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        background: extBadge.dot
                      }}
                    />
                    {extBadge.text}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                  {isStandby ? (
                    <>
                      用时自动唤醒 · 最近活跃{" "}
                      <span className="font-mono-num">{formatRelativeTime(latestSeenAt)}</span> ·
                      当前主模型{" "}
                      <code className="font-mono-num">
                        {activeRoute?.primary.modelId || "未配置"}
                      </code>
                    </>
                  ) : (
                    <>
                      四重防跨站安全桥接 · 当前主模型{" "}
                      <code className="font-mono-num">
                        {activeRoute?.primary.modelId || "未配置"}
                      </code>{" "}
                      · 联动 <span className="font-mono-num">{enabledBanksCount}</span> 个启用题库
                    </>
                  )}
                </p>
              </div>
            </div>
          </div>

          {isStandby && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[12px]"
              style={{
                background: "var(--accent-soft)",
                borderColor: "transparent",
                color: "var(--text-primary)"
              }}
            >
              <span className="leading-relaxed">
                已与扩展完成配对（最近活跃 {formatRelativeTime(latestSeenAt)}）。浏览器后台空闲休眠属正常省电行为，在考题网页使用或点击插件图标时将自动唤醒并同步最新配置。
              </span>
              <button
                type="button"
                disabled={busyAction === "sync"}
                onClick={() => void handleSyncNow()}
                className="shrink-0 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                检测唤醒
              </button>
            </div>
          )}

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
              {hasConnectedExt || isStandby ? (
                <>
                  <button
                    type="button"
                    disabled={busyAction === "sync"}
                    onClick={() => void handleSyncNow()}
                    className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
                  >
                    <RefreshCw size={13} className={busyAction === "sync" ? "animate-spin" : ""} />
                    <span>{hasConnectedExt ? "立即同步至插件" : "广播并检测同步"}</span>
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
                  className="btn-primary flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12.5px] font-semibold"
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
                <span>定位插件目录</span>
              </button>

              <button
                type="button"
                disabled={busyAction.startsWith("export:")}
                onClick={() => void handleExportExtension("crx")}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)"
                }}
              >
                <Download size={12.5} />
                <span>{busyAction === "export:crx" ? "导出中…" : "导出 .crx"}</span>
              </button>

              <button
                type="button"
                disabled={busyAction.startsWith("export:")}
                onClick={() => void handleExportExtension("zip")}
                className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)"
                }}
              >
                <Download size={12.5} />
                <span>{busyAction === "export:zip" ? "导出中…" : "导出 .zip"}</span>
              </button>
            </div>
          </div>

          {/* 同步安全模式切换 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold">默认插件识题策略（同步至扩展）</span>
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                题库版本 v{bridgeStatus?.banksVersion ?? 1}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  { id: "bank_only", label: "仅题库（零消耗）", desc: "未命中绝不调模型" },
                  { id: "hybrid", label: "混合·题库优先", desc: "推荐 · 未命中回退模型" },
                  { id: "model_only", label: "纯大模型", desc: "跳过题库直连视觉模型" }
                ] as const
              ).map((item) => {
                const active = solveMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={busyAction === "solve_mode"}
                    onClick={() => void handleSwitchSolveMode(item.id)}
                    className="flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors"
                    style={{
                      background: active ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                      borderColor: active ? "var(--accent-primary)" : "var(--border-subtle)"
                    }}
                  >
                    <span className="text-[12px] font-semibold">{item.label}</span>
                    <span className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                      {item.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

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
                        color: "var(--btn-accent-fg)"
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
                        color: "var(--btn-warning-fg)"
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
                    if (nonceTimerRef.current !== null) {
                      window.clearTimeout(nonceTimerRef.current);
                    }
                    nonceTimerRef.current = window.setTimeout(() => {
                      nonceTimerRef.current = null;
                      setCopiedNonce(false);
                    }, 1800);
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
                              : bridgeStatus?.running
                                ? "var(--accent-primary)"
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
                              : bridgeStatus?.running
                                ? "var(--accent-primary)"
                                : "var(--text-muted)"
                          }}
                        >
                          {client.online
                            ? "实时在线"
                            : bridgeStatus?.running
                              ? "休眠待机"
                              : "桥接未启"}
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

        {/* 右卡：安卓 APK / 手机免终端接收（M6-B 完整交付，占 5 列） */}
        <AndroidReceiverCard
          receiver={receiverStatus}
          onRefresh={onRefreshBridge}
          onToast={showToast}
        />
      </div>

      {/* 底部折叠抽屉：Cloudflared 公网穿透 + MiPush 钥匙串表单 */}
      <AdvancedEcoDrawer
        receiver={receiverStatus}
        onRefresh={onRefreshBridge}
        onToast={showToast}
      />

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
                className="btn-warning-solid rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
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
