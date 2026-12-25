import { listen } from "@tauri-apps/api/event";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GripVertical,
  KeyRound,
  Loader2,
  Puzzle,
  RefreshCw,
  Sparkles,
  X
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BridgeHandshakeEvent,
  type BridgeStatusSnapshot,
  type BrowserDetectionResult,
  type OpenExtensionsPageResult,
  type PrepareExtensionResult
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
  const [preparing, setPreparing] = useState(false);
  const [prepareResult, setPrepareResult] = useState<PrepareExtensionResult | null>(null);
  const [prepareError, setPrepareError] = useState("");
  const [openingPage, setOpeningPage] = useState(false);
  const [openPageResult, setOpenPageResult] = useState<OpenExtensionsPageResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragHint, setDragHint] = useState("");
  const [dragError, setDragError] = useState("");
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<"" | "crx" | "zip">("");
  const [exportNotice, setExportNotice] = useState("");
  const [copiedField, setCopiedField] = useState("");
  const [handshakeAtOpen, setHandshakeAtOpen] = useState<string | null>(null);
  const [completedHandshake, setCompletedHandshake] = useState<BridgeHandshakeEvent | null>(null);

  const mountedRef = useRef(true);
  const prepareSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const dragTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (dragTimerRef.current !== null) window.clearTimeout(dragTimerRef.current);
    };
  }, []);

  const flashCopied = (field: string) => {
    setCopiedField(field);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      if (mountedRef.current) setCopiedField("");
    }, 1800);
  };

  const runPrepare = async () => {
    if (!isTauriRuntime()) {
      setPrepareError("仅在桌面端客户端运行环境下支持自动解压与原生拖拽安装。");
      return;
    }
    const seq = ++prepareSeqRef.current;
    setPreparing(true);
    setPrepareError("");
    try {
      const res = await ipc.prepareExtensionInstall();
      if (!mountedRef.current || seq !== prepareSeqRef.current) return;
      setPrepareResult(res);
      await onRefresh();
    } catch (err) {
      if (!mountedRef.current || seq !== prepareSeqRef.current) return;
      setPrepareResult(null);
      setPrepareError(String(err));
    } finally {
      if (mountedRef.current && seq === prepareSeqRef.current) {
        setPreparing(false);
      }
    }
  };

  // 打开弹层瞬间静默解压并执行 manifest.json 完整性自检，防 StrictMode 竞态与卸载后 setState
  useEffect(() => {
    if (!open) return;
    setOpenPageResult(null);
    setDragError("");
    setDragHint("");
    setExportNotice("");
    setFallbackOpen(false);
    setCompletedHandshake(null);
    setHandshakeAtOpen(
      latestHandshake
        ? `${latestHandshake.clientId}:${latestHandshake.configVersion}`
        : null
    );
    void runPrepare();

    // 监听 Windows 异步原生拖拽失败回退事件
    let disposed = false;
    let unlisten: (() => void) | null = null;
    if (isTauriRuntime()) {
      void listen<string>("bridge:drag_error", (ev) => {
        if (disposed || !mountedRef.current) return;
        setDragError(ev.payload || "系统原生文件拖出失败，请改用下方「定位文件夹」手动拖入。");
        setFallbackOpen(true);
      }).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    }
    return () => {
      disposed = true;
      prepareSeqRef.current += 1;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 实时捕获 bridge:handshake_done，插件装好瞬间切翡翠绿成功态
  useEffect(() => {
    if (!open || !latestHandshake) return;
    const sig = `${latestHandshake.clientId}:${latestHandshake.configVersion}`;
    if (sig !== handshakeAtOpen) {
      setCompletedHandshake(latestHandshake);
    }
  }, [open, latestHandshake, handshakeAtOpen]);

  if (!open) return null;

  const browserList = browsers?.browsers ?? [];
  const activeBrowser =
    browserList.find((b) => b.id === selectedBrowserId) ?? browserList[0] ?? null;

  const isMac =
    typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
  const fileManagerLabel = isMac ? "访达" : "资源管理器";
  const targetBrowserText = `${activeBrowser?.id || ""} ${activeBrowser?.name || ""}`;
  const isEdgeBrowser = /edge/i.test(targetBrowserText);
  const loadUnpackedLabel = isEdgeBrowser ? "加载解压缩的扩展" : "加载未打包的扩展程序";

  const displayDir = prepareResult?.installDir || bridgeStatus?.installDir || "";
  const readablePath = prepareResult?.displayPath || "文稿 / Lucid-Extension";
  const displayNonce = prepareResult?.pairNonce || bridgeStatus?.activePairNonce || "";
  const displayExtUrl = activeBrowser?.extensionsUrl || "chrome://extensions";
  const canNativeDrag = Boolean(prepareResult?.ready && prepareResult?.nativeDragSupported);

  const copyText = async (label: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      flashCopied(label);
    } catch {
      // 忽略剪贴板权限异常
    }
  };

  const handleOpenExtensionsPage = async () => {
    if (!isTauriRuntime()) return;
    setOpeningPage(true);
    setDragError("");
    try {
      const res = await ipc.openExtensionsPage(activeBrowser?.id ?? null);
      if (mountedRef.current) setOpenPageResult(res);
    } catch (err) {
      if (mountedRef.current) setDragError(String(err));
    } finally {
      if (mountedRef.current) setOpeningPage(false);
    }
  };

  const handleNativeDragStart = async () => {
    if (!isTauriRuntime() || !prepareResult?.ready) return;
    setDragging(true);
    setDragHint("");
    setDragError("");
    try {
      await ipc.startExtensionDrag();
    } catch (err) {
      if (mountedRef.current) {
        setDragError(String(err));
        setFallbackOpen(true);
      }
    } finally {
      if (dragTimerRef.current !== null) window.clearTimeout(dragTimerRef.current);
      dragTimerRef.current = window.setTimeout(() => {
        dragTimerRef.current = null;
        if (mountedRef.current) setDragging(false);
      }, 350);
    }
  };

  const handleOpenDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const dir = await ipc.openExtensionInstallDir();
      flashCopied("dir");
      if (mountedRef.current && prepareResult && dir !== prepareResult.installDir) {
        setPrepareResult({ ...prepareResult, installDir: dir });
      }
    } catch (err) {
      if (mountedRef.current) setDragError(String(err));
    }
  };

  const handleExportPackage = async (format: "crx" | "zip") => {
    if (!isTauriRuntime()) return;
    setExportingFormat(format);
    setDragError("");
    setExportNotice("");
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
      setExportNotice(res.note);
    } catch (err) {
      setDragError(String(err));
    } finally {
      setExportingFormat("");
    }
  };

  const handleRefreshNonce = async () => {
    if (!isTauriRuntime()) return;
    const nonce = await ipc.issueBridgePairNonce(true);
    if (!mountedRef.current) return;
    setPrepareResult((prev) => (prev ? { ...prev, pairNonce: nonce } : prev));
    flashCopied("nonce");
    await onRefresh();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(10, 12, 18, 0.62)", backdropFilter: "blur(8px)" }}
      onClick={onClose}
    >
      <div
        className="glass-hud relative flex max-h-[90vh] w-full max-w-[548px] flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border-strong)"
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏（彻底去工程师黑话） */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
            >
              <Puzzle size={17} />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold leading-tight">
                安装「知微 · Lucid」浏览器插件
              </h3>
              <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                安装后自动同步桌面端模型与题库，无需重复配置
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭安装向导"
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

        {/* 正文区 */}
        <div className="flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          {/* 目标浏览器切换 + 插件文件就绪状态条 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12px]">
              <span style={{ color: "var(--text-secondary)" }}>目标浏览器</span>
              {browserList.length > 0 ? (
                <select
                  value={activeBrowser?.id || ""}
                  onChange={(e) => {
                    onSelectBrowserId(e.target.value);
                    setOpenPageResult(null);
                  }}
                  className="rounded-lg border px-2.5 py-1 text-[12px] font-medium outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                >
                  {browserList.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                      {b.isDefault ? "（默认）" : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  type="button"
                  onClick={() => void onRefresh()}
                  className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)"
                  }}
                >
                  <RefreshCw size={11} />
                  <span>重新探测浏览器</span>
                </button>
              )}
            </div>

            {/* 完整性就绪徽章 */}
            {preparing ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{
                  background: "var(--bg-surface-elevated)",
                  color: "var(--text-secondary)"
                }}
              >
                <Loader2 size={11.5} className="animate-spin" />
                <span>正在校验插件文件…</span>
              </span>
            ) : prepareResult?.ready ? (
              <span
                title={`完整性校验通过（共 ${prepareResult.fileCount} 个文件）`}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{
                  background: "var(--semantic-success-soft)",
                  color: "var(--semantic-success)"
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: "var(--semantic-success)" }}
                />
                <span>插件文件已就绪</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void runPrepare()}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{
                  background: "var(--semantic-danger-soft)",
                  color: "var(--semantic-danger)"
                }}
              >
                <RefreshCw size={11} />
                <span>重试准备</span>
              </button>
            )}
          </div>

          {/* 非 Chromium 默认浏览器友好切换提示 */}
          {browsers && !browsers.defaultIsChromium && (
            <div
              className="flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px]"
              style={{
                background: "var(--semantic-warning-soft)",
                borderColor: "var(--semantic-warning)",
                color: "var(--text-primary)"
              }}
            >
              <AlertTriangle
                size={14}
                className="mt-0.5 shrink-0"
                style={{ color: "var(--semantic-warning)" }}
              />
              <div className="space-y-1.5">
                <div>
                  系统默认为 <strong>{browsers.defaultBrowserName}</strong>（不支持 Chrome 扩展）
                  {browserList.length > 0
                    ? "，已为你列出本机可用的浏览器："
                    : "，请先安装 Google Chrome 或 Microsoft Edge。"}
                </div>
                {browserList.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {browserList.map((b) => {
                      const picked = activeBrowser?.id === b.id;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => onSelectBrowserId(b.id)}
                          className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
                          style={{
                            background: picked ? "var(--accent-primary)" : "var(--bg-surface)",
                            borderColor: picked ? "var(--accent-primary)" : "var(--border-strong)",
                            color: picked ? "var(--btn-accent-fg)" : "var(--text-primary)"
                          }}
                        >
                          <Chrome size={11} />
                          <span>{b.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 完整性校验失败或拖拽异常提示 */}
          {(prepareError || dragError) && (
            <div
              className="flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 text-[12px]"
              style={{
                background: "var(--semantic-danger-soft)",
                borderColor: "var(--semantic-danger)",
                color: "var(--semantic-danger)"
              }}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>{prepareError || dragError}</span>
              </div>
              {prepareError && (
                <button
                  type="button"
                  onClick={() => void runPrepare()}
                  className="shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--semantic-danger)",
                    color: "var(--semantic-danger)"
                  }}
                >
                  重试修复
                </button>
              )}
            </div>
          )}

          {/* 安装成功自动切翡翠绿闭环卡片 */}
          {completedHandshake ? (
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
                已连接 {completedHandshake.browserName}，安装并同步完成！
              </h4>
              <p className="mt-1 text-[12px]" style={{ color: "var(--text-secondary)" }}>
                已自动同步主模型{" "}
                <strong className="font-mono-num" style={{ color: "var(--text-primary)" }}>
                  {completedHandshake.primaryModel || "（待在模型中心配置）"}
                </strong>{" "}
                与{" "}
                <strong className="font-mono-num" style={{ color: "var(--text-primary)" }}>
                  {completedHandshake.enabledBankCount}
                </strong>{" "}
                个启用题库，后续修改将自动实时同步。
              </p>
            </div>
          ) : (
            <>
              {/* 第 1 步：一键直开扩展页 + 拨开开发者模式 */}
              <div
                className="rounded-xl border p-3.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-bold"
                    style={{
                      background: "var(--accent-primary)",
                      color: "var(--btn-accent-fg)"
                    }}
                  >
                    1
                  </span>
                  <span>打开浏览器扩展页，拨开右上角「开发者模式」</span>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={openingPage || browserList.length === 0}
                    onClick={() => void handleOpenExtensionsPage()}
                    className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[12.5px] font-semibold disabled:opacity-50"
                  >
                    {openingPage ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <ExternalLink size={14} />
                    )}
                    <span>
                      {openingPage
                        ? "正在打开扩展页…"
                        : `一键打开 ${activeBrowser?.name || "Chrome"} 扩展页 ↗`}
                    </span>
                  </button>

                  {/* 极简开关示意图 */}
                  <div
                    className="inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)"
                    }}
                  >
                    <span>右上角「开发者模式」</span>
                    <span
                      className="inline-flex h-4 w-7 items-center justify-end rounded-full p-0.5"
                      style={{ background: "var(--accent-primary)" }}
                    >
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ background: "var(--btn-accent-fg)" }}
                      />
                    </span>
                  </div>
                </div>

                {openPageResult && (
                  <div
                    className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      background: openPageResult.openedDirectly
                        ? "var(--semantic-success-soft)"
                        : "var(--accent-soft)",
                      borderColor: openPageResult.openedDirectly
                        ? "var(--semantic-success)"
                        : "var(--accent-primary)",
                      color: "var(--text-primary)"
                    }}
                  >
                    <span>{openPageResult.note}</span>
                    {!openPageResult.openedDirectly && (
                      <button
                        type="button"
                        onClick={() => void copyText("extUrl", displayExtUrl)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-strong)"
                        }}
                      >
                        {copiedField === "extUrl" ? <Check size={10.5} /> : <Copy size={10.5} />}
                        <span>{copiedField === "extUrl" ? "已复制" : "复制地址"}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 第 2 步：超大虚线拖拽区（原生拖出 Documents/Lucid-Extension 文件夹本体） */}
              <div
                className="rounded-xl border p-3.5"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono-num text-[11px] font-bold"
                    style={{
                      background: "var(--accent-primary)",
                      color: "var(--btn-accent-fg)"
                    }}
                  >
                    2
                  </span>
                  <span>直接拖进去，松手即完成安装（不用找文件夹）</span>
                </div>

                <div
                  className="mt-3 flex flex-col items-center justify-between gap-3 rounded-xl border-2 border-dashed px-4 py-4 sm:flex-row"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: dragging ? "var(--accent-primary)" : "var(--border-strong)"
                  }}
                >
                  {canNativeDrag ? (
                    <div
                      draggable
                      onDragStart={(e) => {
                        e.preventDefault();
                        void handleNativeDragStart();
                      }}
                      onClick={() =>
                        setDragHint("请按住鼠标左键不放，拖到浏览器扩展页空白处松手即可自动安装。")
                      }
                      title="按住拖到浏览器扩展页空白处松手即可自动安装"
                      className="group flex w-full cursor-grab select-none items-center gap-3 rounded-xl border px-3.5 py-3 shadow-sm transition-all active:cursor-grabbing sm:w-auto sm:min-w-[208px]"
                      style={{
                        background: dragging ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                        borderColor: "var(--accent-primary)",
                        boxShadow: dragging ? "0 0 0 3px var(--accent-soft)" : undefined
                      }}
                    >
                      <GripVertical
                        size={15}
                        className="shrink-0 opacity-60 group-hover:opacity-100"
                        style={{ color: "var(--accent-primary)" }}
                      />
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                        style={{
                          background: "var(--accent-primary)",
                          color: "var(--btn-accent-fg)"
                        }}
                      >
                        <Puzzle size={18} />
                      </div>
                      <div className="min-w-0 text-left">
                        <div className="text-[13px] font-semibold leading-tight">知微插件</div>
                        <div
                          className="mt-0.5 text-[11px]"
                          style={{ color: "var(--accent-primary)" }}
                        >
                          按住拖进浏览器
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={preparing}
                      onClick={() => void handleOpenDir()}
                      className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[12.5px] font-semibold disabled:opacity-50"
                    >
                      <FolderOpen size={15} />
                      <span>在{fileManagerLabel}中选中插件文件夹</span>
                    </button>
                  )}

                  <ArrowRight
                    size={18}
                    className="hidden shrink-0 sm:block"
                    style={{ color: "var(--text-muted)" }}
                  />

                  <div className="flex-1 text-center sm:text-left">
                    <div className="text-[12.5px] font-medium">
                      拖到 {activeBrowser?.name || "Chrome"} 扩展页空白处松手
                    </div>
                    <p
                      className="mt-1 text-[11.5px] leading-relaxed"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      拖出的是完整的「{readablePath}」文件夹本体，松手 0.5 秒自动装完，无需翻找目录。
                    </p>
                    {dragHint && (
                      <p className="mt-1 text-[11px] font-medium" style={{ color: "var(--accent-primary)" }}>
                        {dragHint}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* 实时等待握手状态条 */}
              <div
                className="flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12px]"
                style={{
                  background: "var(--accent-soft)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)"
                }}
              >
                <Loader2
                  size={14}
                  className="shrink-0 animate-spin"
                  style={{ color: "var(--accent-primary)" }}
                />
                <span>正在等待插件装好自动连接…（拖入松手后 1 秒内自动同步完成）</span>
              </div>
            </>
          )}

          {/* 底部默认收起的手动导入 / 导出 .crx·.zip / 排障配对码折叠区 */}
          <div
            className="rounded-xl border px-3.5 py-2.5"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)"
            }}
          >
            <button
              type="button"
              onClick={() => setFallbackOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 text-left text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="flex items-center gap-1.5">
                {fallbackOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>
                  无法拖拽？手动从「{readablePath}」导入 / 导出 .crx·.zip / 排障配对码
                </span>
              </span>
            </button>

            {fallbackOpen && (
              <div
                className="mt-3 space-y-3 border-t pt-3 text-[11.5px]"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                {/* 手动定位文件夹 */}
                <div className="space-y-1.5">
                  <div style={{ color: "var(--text-secondary)" }}>
                    点击下方按钮在{fileManagerLabel}中直接选中文件夹拖入，或在浏览器点{" "}
                    <strong style={{ color: "var(--text-primary)" }}>「{loadUnpackedLabel}」</strong>{" "}
                    选择 <code className="font-mono-num">{readablePath}</code>：
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenDir()}
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      <FolderOpen size={11.5} />
                      <span>在{fileManagerLabel}中选中文件夹</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText("dir", displayDir)}
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      {copiedField === "dir" ? <Check size={11.5} /> : <Copy size={11.5} />}
                      <span>{copiedField === "dir" ? "已复制路径" : "复制完整路径"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportingFormat !== ""}
                      onClick={() => void handleExportPackage("crx")}
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      {exportingFormat === "crx" ? (
                        <Loader2 size={11.5} className="animate-spin" />
                      ) : (
                        <Download size={11.5} />
                      )}
                      <span>导出 .crx</span>
                    </button>
                    <button
                      type="button"
                      disabled={exportingFormat !== ""}
                      onClick={() => void handleExportPackage("zip")}
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      {exportingFormat === "zip" ? (
                        <Loader2 size={11.5} className="animate-spin" />
                      ) : (
                        <Download size={11.5} />
                      )}
                      <span>导出 .zip</span>
                    </button>
                  </div>
                  {displayDir && (
                    <div
                      className="break-all rounded-lg border px-2.5 py-1.5 font-mono-num text-[10.5px]"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)"
                      }}
                    >
                      {displayDir}
                    </div>
                  )}
                  {exportNotice && (
                    <div
                      className="rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed"
                      style={{
                        background: "var(--semantic-success-soft)",
                        borderColor: "var(--semantic-success)",
                        color: "var(--text-primary)"
                      }}
                    >
                      {exportNotice}
                    </div>
                  )}
                </div>

                {/* 旧版插件或 .crx/.zip 手动配对码 */}
                <div className="space-y-1.5 border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
                  <div className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                    <KeyRound size={12} />
                    <span>一次性手动配对码（仅用于旧版或手动导入 .crx/.zip 未自动握手时）</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <code
                      className="flex-1 truncate rounded-lg border px-2.5 py-1.5 font-mono-num text-[11px]"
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
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 底栏按钮 */}
        <div
          className="flex items-center justify-between border-t px-5 py-3"
          style={{
            background: "var(--bg-surface-elevated)",
            borderColor: "var(--border-subtle)"
          }}
        >
          {completedHandshake ? (
            <div className="flex w-full items-center justify-end">
              <button
                type="button"
                onClick={onClose}
                className="btn-success-solid inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12.5px] font-semibold"
              >
                <Sparkles size={13.5} />
                <span>完成</span>
              </button>
            </div>
          ) : (
            <>
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                无需填写 API Key，装好即同步
              </span>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border px-3.5 py-1.5 text-[12px] font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)"
                }}
              >
                后台等待连接
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
