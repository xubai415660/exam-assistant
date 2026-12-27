import {
  AlertTriangle,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Globe,
  KeyRound,
  Lock,
  Power,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Wifi
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ReceiverPairingSnapshot
} from "../../lib/ipc";
import { QrCodeSvg } from "./QrCodeSvg";

interface AndroidReceiverCardProps {
  receiver: ReceiverPairingSnapshot | null;
  onRefresh: () => Promise<void>;
  onToast: (kind: "ok" | "warn" | "err", text: string) => void;
}

function formatSeenTime(ts: number | null): string {
  if (!ts) return "";
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

export function AndroidReceiverCard({
  receiver,
  onRefresh,
  onToast
}: AndroidReceiverCardProps) {
  const [qrTab, setQrTab] = useState<"pair" | "apk">("pair");
  const [busy, setBusy] = useState<string>("");
  const [copiedJson, setCopiedJson] = useState(false);
  const [customPort, setCustomPort] = useState<string>(String(receiver?.port ?? 18765));
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (receiver?.port) {
      setCustomPort(String(receiver.port));
    }
  }, [receiver?.port]);

  const isRunning = receiver?.running ?? false;
  const online = receiver?.onlineClients ?? 0;
  const qrValue =
    qrTab === "apk"
      ? receiver?.apkDownloadUrl || ""
      : receiver?.qrContent || "";

  const handleToggleRunning = async () => {
    if (!isTauriRuntime()) return;
    setBusy("toggle");
    try {
      const next = !isRunning;
      const snap = await ipc.toggleReceiver(next);
      await onRefresh();
      if (next && snap.running) {
        onToast("ok", `已启动内置手机接收服务（0.0.0.0:${snap.port}）。`);
      } else if (!next) {
        onToast("warn", "已停止手机接收服务。");
      } else if (snap.bindError) {
        onToast("err", snap.bindError);
      }
    } catch (err) {
      onToast("err", String(err));
    } finally {
      setBusy("");
    }
  };

  const handleToggleAutoStart = async (checked: boolean) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.setReceiverAutoStart(checked);
      await onRefresh();
    } catch (err) {
      onToast("err", String(err));
    }
  };

  const handleSelectInterface = async (ip: string) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.setReceiverInterface(ip);
      await onRefresh();
      onToast("ok", `已切换局域网网卡至 ${ip}，配对二维码已刷新。`);
    } catch (err) {
      onToast("err", String(err));
    }
  };

  const handleRefreshInterfaces = async () => {
    if (!isTauriRuntime()) return;
    setBusy("nics");
    try {
      await ipc.listReceiverInterfaces();
      await onRefresh();
    } finally {
      setBusy("");
    }
  };

  const handleApplyPort = async () => {
    if (!isTauriRuntime()) return;
    const p = Number.parseInt(customPort, 10);
    if (!Number.isFinite(p) || p < 1024 || p > 65535) {
      onToast("err", "请输入 1024–65535 之间的有效端口号。");
      return;
    }
    setBusy("port");
    try {
      const snap = await ipc.setReceiverPort(p);
      await onRefresh();
      if (snap.running) {
        onToast("ok", `手机接收服务已切换并监听端口 :${snap.port}。`);
      } else if (snap.bindError) {
        onToast("err", snap.bindError);
      }
    } catch (err) {
      onToast("err", String(err));
    } finally {
      setBusy("");
    }
  };

  const handleCopyJson = async () => {
    if (!receiver?.pairJson) return;
    try {
      await navigator.clipboard.writeText(receiver.pairJson);
    } catch {
      if (isTauriRuntime()) {
        await ipc.copyReceiverPairJson().catch(() => {});
      }
    }
    setCopiedJson(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedJson(false);
    }, 1800);
    onToast("ok", "已复制配对 JSON，可直接粘贴到安卓 App 手动连接。");
  };

  const handleRotateToken = async () => {
    if (!isTauriRuntime()) return;
    setBusy("rotate");
    try {
      await ipc.rotateReceiverToken();
      await onRefresh();
      onToast("warn", "已重置配对口令并踢出全部旧设备，旧手机需重新扫码连接。");
    } catch (err) {
      onToast("err", String(err));
    } finally {
      setBusy("");
    }
  };

  const handleTestPush = async () => {
    if (!isTauriRuntime()) return;
    setBusy("test");
    try {
      const res = await ipc.sendReceiverTest();
      const miNote = res.mipush ? ` · MiPush: ${res.mipush.detail}` : "";
      onToast(
        "ok",
        res.onlineClients > 0
          ? `已向 ${res.onlineClients} 台在线手机推送测试结果（seq #${res.seq}）${miNote}`
          : `测试结果已就绪（seq #${res.seq}），手机扫码后立即可见${miNote}`
      );
    } catch (err) {
      onToast("err", `测试推送失败：${String(err)}`);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="codex-card flex min-w-0 flex-col gap-4 overflow-hidden p-5 min-[1160px]:col-span-5">
      {/* 卡片头部 */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
            style={{
              background: online > 0 ? "var(--semantic-success-soft)" : "var(--accent-soft)",
              color: online > 0 ? "var(--semantic-success)" : "var(--accent-primary)"
            }}
          >
            <Smartphone size={20} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-[15px] font-semibold">安卓 APK / 手机免终端接收</h2>
              <span
                className="flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-semibold"
                style={{
                  background: isRunning
                    ? "var(--semantic-success-soft)"
                    : "var(--semantic-danger-soft)",
                  color: isRunning ? "var(--semantic-success)" : "var(--semantic-danger)"
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    background: isRunning
                      ? "var(--semantic-success)"
                      : "var(--semantic-danger)"
                  }}
                />
                {isRunning ? `运行中 :${receiver?.port ?? 18765}` : "已停止"}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-[11.5px]">
              <label className="flex cursor-pointer items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                <input
                  type="checkbox"
                  checked={receiver?.autoStart ?? true}
                  onChange={(e) => void handleToggleAutoStart(e.target.checked)}
                />
                <span>随桌面端自动启动</span>
              </label>
              <span
                className="font-mono-num font-semibold"
                style={{
                  color: online > 0 ? "var(--semantic-success)" : "var(--text-muted)"
                }}
              >
                {online > 0
                  ? `● 已连接 ${online} 台${receiver?.lastClientSeenAt ? ` · ${formatSeenTime(receiver.lastClientSeenAt)}` : ""}`
                  : "○ 在线设备：0 台"}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={busy === "toggle"}
          onClick={() => void handleToggleRunning()}
          className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium"
          style={{
            background: isRunning ? "var(--bg-surface-elevated)" : "var(--accent-primary)",
            borderColor: isRunning ? "var(--border-strong)" : "var(--accent-primary)",
            color: isRunning ? "var(--text-primary)" : "var(--btn-accent-fg)"
          }}
        >
          <Power size={12} />
          <span>{isRunning ? "停止" : "启动"}</span>
        </button>
      </div>

      {/* 端口冲突告警与自定义备用端口 */}
      {receiver?.bindError && (
        <div
          className="space-y-2 rounded-xl border p-3 text-[11.5px]"
          style={{
            background: "var(--semantic-danger-soft)",
            borderColor: "var(--semantic-danger)",
            color: "var(--semantic-danger)"
          }}
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{receiver.bindError}</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1024}
              max={65535}
              value={customPort}
              onChange={(e) => setCustomPort(e.target.value)}
              className="w-24 rounded-lg border px-2 py-1 font-mono-num text-[11.5px]"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
            <button
              type="button"
              disabled={busy === "port"}
              onClick={() => void handleApplyPort()}
              className="btn-danger-solid rounded-lg px-2.5 py-1 text-[11px] font-semibold"
            >
              切换端口并重试
            </button>
          </div>
        </div>
      )}

      {/* 双二维码分段切换 + 矢量 SVG 二维码 */}
      <div
        className="flex flex-col items-center gap-3 rounded-2xl border p-4"
        style={{
          background: "var(--bg-surface-elevated)",
          borderColor: "var(--border-subtle)"
        }}
      >
        <div
          className="grid w-full grid-cols-2 gap-1 rounded-xl border p-0.5"
          style={{
            background: "var(--bg-surface)",
            borderColor: "var(--border-subtle)"
          }}
        >
          <button
            type="button"
            onClick={() => setQrTab("pair")}
            className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] font-semibold transition-colors"
            style={{
              background: qrTab === "pair" ? "var(--accent-soft)" : "transparent",
              color: qrTab === "pair" ? "var(--accent-primary)" : "var(--text-secondary)"
            }}
          >
            <QrCode size={13} />
            <span>扫码配对连接</span>
          </button>
          <button
            type="button"
            onClick={() => setQrTab("apk")}
            className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] font-semibold transition-colors"
            style={{
              background: qrTab === "apk" ? "var(--accent-soft)" : "transparent",
              color: qrTab === "apk" ? "var(--accent-primary)" : "var(--text-secondary)"
            }}
          >
            <Download size={13} />
            <span>扫码下载 APK</span>
          </button>
        </div>

        <QrCodeSvg
          value={qrValue}
          size={196}
          label={qrTab === "apk" ? "局域网扫码下载安卓 APK" : "安卓扫码配对二维码"}
        />

        <div className="w-full space-y-1 text-center">
          <div
            className="text-[12px] font-medium"
            style={{
              color: online > 0 && qrTab === "pair" ? "var(--semantic-success)" : "var(--text-primary)"
            }}
          >
            {qrTab === "apk"
              ? receiver?.apkAvailable
                ? "同局域网用手机浏览器扫码直下安装 v2.5+ 安卓 App"
                : "未检测到内置 APK 文件（请先运行 pnpm sync:assets）"
              : online > 0
                ? `已连接 ${online} 台手机 · 可点下方「测试推送」即时核验震动与上屏`
                : "打开安卓 App 扫码直连，无需启动终端；重启客户端自动重连免重扫"}
          </div>
          {receiver?.publicUrl && (
            <div className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-medium"
              style={{
                background: "var(--semantic-success-soft)",
                color: "var(--semantic-success)"
              }}
            >
              <Globe size={11} />
              <span>公网已就绪 · {receiver.publicUrl}</span>
            </div>
          )}
        </div>
      </div>

      {/* 物理网卡选择 + 虚拟网卡防踩坑微字 */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 text-[12px] font-medium" style={{ color: "var(--text-secondary)" }}>
            <Wifi size={13} />
            <span>物理网卡</span>
          </div>
          <select
            value={receiver?.lanIp || ""}
            onChange={(e) => void handleSelectInterface(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border px-2.5 py-1 font-mono-num text-[11.5px] outline-none"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            {(receiver?.interfaces ?? []).length === 0 ? (
              <option value="">未检测到真实局域网 IPv4</option>
            ) : (
              receiver?.interfaces.map((nic) => (
                <option key={`${nic.name}:${nic.ip}`} value={nic.ip}>
                  {nic.label}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            disabled={busy === "nics"}
            onClick={() => void handleRefreshInterfaces()}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)"
            }}
            title="重新扫描本机物理网卡"
          >
            <RefreshCw size={12} className={busy === "nics" ? "animate-spin" : ""} />
          </button>
        </div>

        <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
          {receiver && receiver.skippedVirtual.length > 0
            ? `已自动跳过虚拟/代理网卡：${receiver.skippedVirtual.slice(0, 5).join("、")}${receiver.skippedVirtual.length > 5 ? " 等" : ""}`
            : "自动过滤 Clash/TUN、Docker、WSL、VMware 与回环虚拟网卡"}
        </p>
      </div>

      {/* 快捷动作行（窄屏自适应防裁切） */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => void handleCopyJson()}
          className="flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-strong)"
          }}
        >
          {copiedJson ? <Check size={12} /> : <Copy size={12} />}
          <span>{copiedJson ? "已复制" : "配对 JSON"}</span>
        </button>

        <button
          type="button"
          disabled={busy === "rotate"}
          onClick={() => void handleRotateToken()}
          className="flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[11.5px] font-medium"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-strong)",
            color: "var(--semantic-warning)"
          }}
          title="轮换新口令并立刻断开所有已连接旧手机"
        >
          <RotateCcw size={12} />
          <span>重置口令</span>
        </button>

        <button
          type="button"
          disabled={!isRunning || busy === "test"}
          onClick={() => void handleTestPush()}
          className="btn-primary flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
        >
          <Send size={12} />
          <span>{busy === "test" ? "发送中…" : "测试推送"}</span>
        </button>
      </div>
    </section>
  );
}

/**
 * 底部折叠抽屉：Cloudflared 公网穿透静默托管 + 小米推送（MiPush 钥匙串表单）
 */
export function AdvancedEcoDrawer({
  receiver,
  onRefresh,
  onToast
}: AndroidReceiverCardProps) {
  const [open, setOpen] = useState(false);
  const [tunnelProto, setTunnelProto] = useState<string>(receiver?.tunnel.protocol || "auto");
  const [tunnelBusy, setTunnelBusy] = useState(false);

  const [miEnabled, setMiEnabled] = useState(receiver?.mipush.enabled ?? false);
  const [miSecretInput, setMiSecretInput] = useState("");
  const [miRegId, setMiRegId] = useState(receiver?.mipush.regId ?? "");
  const [miChannelId, setMiChannelId] = useState(receiver?.mipush.channelId ?? "");
  const [miTemplateId, setMiTemplateId] = useState(receiver?.mipush.templateId ?? "");
  const [miBusy, setMiBusy] = useState(false);

  useEffect(() => {
    if (!receiver) return;
    setTunnelProto(receiver.tunnel.protocol || "auto");
    setMiEnabled(receiver.mipush.enabled);
    setMiRegId(receiver.mipush.regId);
    setMiChannelId(receiver.mipush.channelId);
    setMiTemplateId(receiver.mipush.templateId);
  }, [
    receiver?.tunnel.protocol,
    receiver?.mipush.enabled,
    receiver?.mipush.regId,
    receiver?.mipush.channelId,
    receiver?.mipush.templateId
  ]);

  const tunnel = receiver?.tunnel;
  const mipush = receiver?.mipush;

  const handleToggleTunnel = async (enable: boolean) => {
    if (!isTauriRuntime()) return;
    setTunnelBusy(true);
    try {
      await ipc.toggleReceiverTunnel(enable, tunnelProto);
      await onRefresh();
      onToast(
        enable ? "ok" : "warn",
        enable
          ? "已在后台静默启动 Cloudflared 公网穿透（无黑框），就绪后将自动刷新二维码。"
          : "已停止 Cloudflared 隧道并回收子进程。"
      );
    } catch (err) {
      onToast("err", String(err));
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleSaveMiPush = async () => {
    if (!isTauriRuntime()) return;
    setMiBusy(true);
    try {
      const secretArg = miSecretInput.trim() ? miSecretInput.trim() : null;
      await ipc.saveReceiverMiPush(
        {
          enabled: miEnabled,
          regId: miRegId.trim(),
          channelId: miChannelId.trim(),
          templateId: miTemplateId.trim()
        },
        secretArg
      );
      setMiSecretInput("");
      await onRefresh();
      onToast("ok", "MiPush 配置已保存（AppSecret 已加密存入系统钥匙串）。");
    } catch (err) {
      onToast("err", String(err));
    } finally {
      setMiBusy(false);
    }
  };

  const handleTestMiPush = async () => {
    if (!isTauriRuntime()) return;
    setMiBusy(true);
    try {
      const res = await ipc.sendReceiverTest();
      if (res.mipush) {
        onToast(
          res.mipush.status === "accepted" ? "ok" : "warn",
          `MiPush 结果：${res.mipush.detail}${res.mipush.traceId ? `（trace ${res.mipush.traceId}）` : ""}`
        );
      } else {
        onToast("warn", "请先勾选启用 MiPush、填写 RegID 与 AppSecret 并保存后再测试。");
      }
    } catch (err) {
      onToast("err", String(err));
    } finally {
      setMiBusy(false);
    }
  };

  const tunnelSummary = tunnel?.status === "connected"
    ? "已就绪"
    : tunnel?.status === "starting"
      ? "连接中…"
      : tunnel?.binaryFound
        ? "未开启"
        : "未安装 cloudflared";

  const mipushSummary = mipush?.configured
    ? "已配置生效"
    : mipush?.hasSecret
      ? "已存密钥待启用"
      : "未配置";

  return (
    <section className="codex-card overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span className="font-semibold">高级生态配置</span>
          <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
            公网穿透（Cloudflared · {tunnelSummary}） · 小米系统通知与手环推送（MiPush · {mipushSummary}）
          </span>
        </div>
        <span className="text-[11.5px] font-medium" style={{ color: "var(--accent-primary)" }}>
          {open ? "收起" : "展开配置"}
        </span>
      </button>

      {open && (
        <div
          className="grid grid-cols-1 gap-5 border-t p-5 lg:grid-cols-2"
          style={{
            borderColor: "var(--border-subtle)",
            background: "var(--bg-surface-elevated)"
          }}
        >
          {/* 左：Cloudflared 无黑框公网穿透 */}
          <div
            className="space-y-3 rounded-xl border p-4"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)"
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cloud size={16} style={{ color: "var(--accent-primary)" }} />
                <div>
                  <div className="text-[13.5px] font-semibold">Cloudflared 公网穿透（跨网推送）</div>
                  <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    手机使用 4G/5G 流量或校园网隔离时开启，全程后台无黑框托管
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={tunnelBusy || !tunnel?.binaryFound}
                onClick={() => void handleToggleTunnel(!(tunnel?.enabled ?? false))}
                className={`${tunnel?.enabled ? "btn-danger-solid" : "btn-primary"} rounded-lg px-3 py-1.5 text-[11.5px] font-semibold disabled:opacity-45`}
              >
                {tunnelBusy ? "处理中…" : tunnel?.enabled ? "停止穿透" : "开启穿透"}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span style={{ color: "var(--text-secondary)" }}>传输协议</span>
              <div
                className="grid grid-cols-3 gap-1 rounded-lg border p-0.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                {(["auto", "http2", "quic"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setTunnelProto(p)}
                    className="rounded px-2.5 py-0.5 font-mono-num text-[11px] font-medium"
                    style={{
                      background: tunnelProto === p ? "var(--bg-surface)" : "transparent",
                      color:
                        tunnelProto === p ? "var(--accent-primary)" : "var(--text-secondary)"
                    }}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="rounded-lg border px-3 py-2 text-[11.5px]"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              {!tunnel?.binaryFound ? (
                <div style={{ color: "var(--semantic-warning)" }}>
                  本机未检测到 <code className="font-mono-num">cloudflared</code>。macOS 可运行{" "}
                  <code className="font-mono-num">brew install cloudflared</code>，Windows 可运行{" "}
                  <code className="font-mono-num">winget install Cloudflare.cloudflared</code>。
                </div>
              ) : tunnel.publicUrl ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono-num" style={{ color: "var(--semantic-success)" }}>
                    ● {tunnel.publicUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(tunnel.publicUrl);
                      onToast("ok", "已复制公网穿透地址。");
                    }}
                    className="shrink-0 text-[11px] font-medium"
                    style={{ color: "var(--accent-primary)" }}
                  >
                    复制
                  </button>
                </div>
              ) : tunnel.lastError ? (
                <div style={{ color: "var(--semantic-danger)" }}>{tunnel.lastError}</div>
              ) : (
                <div style={{ color: "var(--text-muted)" }}>
                  已就绪路径：<code className="font-mono-num">{tunnel.binaryPath}</code>（关闭开关或退出客户端时自动回收进程）
                </div>
              )}
            </div>
          </div>

          {/* 右：小米推送（MiPush 钥匙串表单） */}
          <div
            className="space-y-3 rounded-xl border p-4"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)"
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell size={16} style={{ color: "var(--accent-primary)" }} />
                <div>
                  <div className="text-[13.5px] font-semibold">小米系统通知与手环推送（MiPush）</div>
                  <div className="flex items-center gap-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    <Lock size={10.5} />
                    <span>AppSecret 仅存入系统钥匙串（mipush:app_secret）</span>
                  </div>
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-medium">
                <input
                  type="checkbox"
                  checked={miEnabled}
                  onChange={(e) => setMiEnabled(e.target.checked)}
                />
                <span>启用</span>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span style={{ color: "var(--text-secondary)" }}>AppSecret（钥匙串加密）</span>
                  {mipush?.hasSecret && (
                    <span
                      className="flex items-center gap-1 font-mono-num"
                      style={{ color: "var(--semantic-success)" }}
                    >
                      <KeyRound size={10.5} />
                      <span>已存 {mipush.maskedSecret}</span>
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  value={miSecretInput}
                  onChange={(e) => setMiSecretInput(e.target.value)}
                  placeholder={
                    mipush?.hasSecret
                      ? "已保存在系统钥匙串（留空保持不变，输入新值可覆盖）"
                      : "输入小米推送后台 AppSecret"
                  }
                  className="w-full rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)"
                  }}
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  RegID（从安卓 App「小米系统通知」复制）
                </label>
                <input
                  type="text"
                  value={miRegId}
                  onChange={(e) => setMiRegId(e.target.value)}
                  placeholder="输入设备注册 RegID"
                  className="w-full rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)"
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Channel ID（可选）
                </label>
                <input
                  type="text"
                  value={miChannelId}
                  onChange={(e) => setMiChannelId(e.target.value)}
                  placeholder="通知类别 ID"
                  className="w-full rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)"
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Template ID（可选，需配 Channel ID）
                </label>
                <input
                  type="text"
                  value={miTemplateId}
                  onChange={(e) => setMiTemplateId(e.target.value)}
                  placeholder="通知模板 ID"
                  className="w-full rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)"
                  }}
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={miBusy}
                onClick={() => void handleTestMiPush()}
                className="rounded-lg border px-3 py-1.5 text-[11.5px] font-medium"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)"
                }}
              >
                发送测试通知
              </button>
              <button
                type="button"
                disabled={miBusy}
                onClick={() => void handleSaveMiPush()}
                className="btn-primary rounded-lg px-3.5 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
              >
                {miBusy ? "保存中…" : "保存并生效"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
