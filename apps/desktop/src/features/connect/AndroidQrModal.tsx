import {
  Check,
  Copy,
  Download,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Wifi,
  X
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ReceiverPairingSnapshot
} from "../../lib/ipc";
import { QrCodeSvg } from "./QrCodeSvg";

interface AndroidQrModalProps {
  open: boolean;
  onClose: () => void;
  receiver: ReceiverPairingSnapshot | null;
  onRefresh: () => Promise<void>;
  onOpenConnectPage: () => void;
}

/**
 * 托盘菜单「显示安卓配对二维码」及快速亮码弹层（液态玻璃浮层，不打断当前工作）
 */
export function AndroidQrModal({
  open,
  onClose,
  receiver,
  onRefresh,
  onOpenConnectPage
}: AndroidQrModalProps) {
  const [qrTab, setQrTab] = useState<"pair" | "apk">("pair");
  const [copied, setCopied] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testNote, setTestNote] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (!open) return null;

  const isRunning = receiver?.running ?? false;
  const online = receiver?.onlineClients ?? 0;
  const qrValue =
    qrTab === "apk"
      ? receiver?.apkDownloadUrl || ""
      : receiver?.qrContent || "";

  const handleCopyJson = async () => {
    if (!receiver?.pairJson) return;
    const markCopied = () => {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    };
    try {
      await navigator.clipboard.writeText(receiver.pairJson);
      markCopied();
    } catch {
      if (isTauriRuntime()) {
        await ipc.copyReceiverPairJson().catch(() => {});
        markCopied();
      }
    }
  };

  const handleTestPush = async () => {
    if (!isTauriRuntime()) return;
    setTestBusy(true);
    setTestNote("");
    try {
      const res = await ipc.sendReceiverTest();
      setTestNote(
        res.onlineClients > 0
          ? `已发送测试推送（seq #${res.seq}，在线 ${res.onlineClients} 台）`
          : `测试消息已写入（seq #${res.seq}，手机扫码后即可看到）`
      );
    } catch (err) {
      setTestNote(`推送失败：${String(err)}`);
    } finally {
      setTestBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(10, 12, 18, 0.56)", backdropFilter: "blur(8px)" }}
      onClick={onClose}
    >
      <div
        className="glass-hud flex w-full max-w-[400px] flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border-strong)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <Smartphone size={16} style={{ color: "var(--accent-primary)" }} />
            <span className="text-[14px] font-semibold">安卓手机扫码直连</span>
            <span
              className="rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-semibold"
              style={{
                background:
                  online > 0
                    ? "var(--semantic-success-soft)"
                    : isRunning
                      ? "var(--accent-soft)"
                      : "var(--semantic-danger-soft)",
                color:
                  online > 0
                    ? "var(--semantic-success)"
                    : isRunning
                      ? "var(--accent-primary)"
                      : "var(--semantic-danger)"
              }}
            >
              {online > 0
                ? `已连接 ${online} 台`
                : isRunning
                  ? `:${receiver?.port ?? 18765} 待扫码`
                  : "服务未启动"}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg border"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            <X size={13.5} />
          </button>
        </div>

        <div className="flex flex-col items-center gap-3.5 px-5 py-4">
          {/* 扫码配对 | 扫码下载 APK 分段切换 */}
          <div
            className="grid w-full grid-cols-2 gap-1 rounded-xl border p-1"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)"
            }}
          >
            <button
              type="button"
              onClick={() => setQrTab("pair")}
              className="flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12px] font-semibold transition-colors"
              style={{
                background: qrTab === "pair" ? "var(--bg-surface)" : "transparent",
                color:
                  qrTab === "pair" ? "var(--accent-primary)" : "var(--text-secondary)"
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
                background: qrTab === "apk" ? "var(--bg-surface)" : "transparent",
                color:
                  qrTab === "apk" ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              <Download size={13} />
              <span>扫码下载 APK</span>
            </button>
          </div>

          <QrCodeSvg
            value={qrValue}
            size={204}
            label={qrTab === "apk" ? "下载安卓 APK 二维码" : "安卓扫码配对二维码"}
          />

          <div className="w-full space-y-1 text-center">
            <p className="text-[12px] font-medium">
              {qrTab === "apk"
                ? receiver?.apkAvailable
                  ? "使用手机相机或浏览器扫码直接下载安装知微安卓 App"
                  : "尚未检测到内置 APK，请先执行 pnpm sync:assets"
                : online > 0
                  ? `手机已在线（${online} 台），重启桌面端后自动重连无需重扫`
                  : "打开安卓 App 扫码直连，全程零终端黑框"}
            </p>
            <div
              className="flex items-center justify-center gap-1.5 font-mono-num text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              <Wifi size={11.5} />
              <span className="truncate">
                {receiver?.publicUrl
                  ? `公网 ${receiver.publicUrl}`
                  : receiver?.lanUrl || "未检测到局域网 IP"}
              </span>
            </div>
          </div>

          {testNote && (
            <div
              className="w-full rounded-lg border px-2.5 py-1.5 text-center text-[11.5px]"
              style={{
                background: "var(--semantic-success-soft)",
                borderColor: "var(--semantic-success)",
                color: "var(--semantic-success)"
              }}
            >
              {testNote}
            </div>
          )}

          <div className="flex w-full items-center gap-2">
            <button
              type="button"
              disabled={!isRunning || testBusy}
              onClick={() => void handleTestPush()}
              className="btn-primary flex flex-1 items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            >
              <Send size={12} />
              <span>{testBusy ? "推送中…" : "测试推送"}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyJson()}
              className="flex items-center justify-center gap-1 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? "已复制" : "配对 JSON"}</span>
            </button>
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="flex h-8 w-8 items-center justify-center rounded-lg border"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
              title="刷新网卡与二维码"
            >
              <RefreshCw size={12.5} />
            </button>
          </div>
        </div>

        <div
          className="flex items-center justify-between border-t px-4 py-2.5 text-[11.5px]"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)"
          }}
        >
          <span style={{ color: "var(--text-muted)" }}>
            主窗关闭至托盘后手机仍持续在线
          </span>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenConnectPage();
            }}
            className="font-semibold"
            style={{ color: "var(--accent-primary)" }}
          >
            更多设置 ↗
          </button>
        </div>
      </div>
    </div>
  );
}
