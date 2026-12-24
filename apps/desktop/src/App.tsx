import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  ChevronDown,
  Cpu,
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
  History,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Stethoscope,
  Sun,
  Zap
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ActiveRouteConfig,
  type BankSummary,
  type BridgeHandshakeEvent,
  type BridgeStatusSnapshot,
  type BrowserDetectionResult,
  type HealthCheckReport,
  type ProviderItem,
  type ReasoningEffort,
  type ReceiverPairingSnapshot,
  type SolveChunkEvent,
  type SolveRecordSummary,
  type SolveStatusEvent,
  type SystemDiagnostics,
  type ThemeMode,
  type WatchStateSnapshot
} from "./lib/ipc";
import { applyDocumentTheme, watchSystemTheme } from "./lib/theme";
import { BanksPage } from "./features/banks/BanksPage";
import { AndroidQrModal } from "./features/connect/AndroidQrModal";
import { ConnectPage } from "./features/connect/ConnectPage";
import { QrCodeSvg } from "./features/connect/QrCodeSvg";
import { HistoryPage } from "./features/history/HistoryPage";
import { ModelsPage } from "./features/models/ModelsPage";
import { EFFORT_OPTIONS, effortLabel } from "./features/models/helpers";
import { UsagePage } from "./features/usage/UsagePage";
import { WorkspacePage, type LiveSolveViewState } from "./features/workspace/WorkspacePage";

type NavKey = "workspace" | "history" | "banks" | "models" | "usage" | "connect" | "settings";

const NAV_ITEMS: Array<{ key: NavKey; label: string; badge?: string; icon: typeof Zap }> = [
  { key: "workspace", label: "识题工作台", icon: Zap },
  { key: "history", label: "识题记录", icon: History },
  { key: "banks", label: "题库中心", icon: BookOpen },
  { key: "models", label: "模型与路由", icon: Cpu },
  { key: "usage", label: "用量统计", icon: BarChart3 },
  { key: "connect", label: "多端协同", icon: ArrowLeftRight },
  { key: "settings", label: "设置与生态", icon: Settings }
];

export default function App() {
  const [nav, setNav] = useState<NavKey>("workspace");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const themeRef = useRef<ThemeMode>("system");
  const latestReqRef = useRef<number>(0);

  const [diag, setDiag] = useState<SystemDiagnostics | null>(null);
  const [diagError, setDiagError] = useState<string>("");
  const [banks, setBanks] = useState<BankSummary[]>([]);
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [activeRoute, setActiveRoute] = useState<ActiveRouteConfig | null>(null);
  const [watchState, setWatchState] = useState<WatchStateSnapshot | null>(null);
  const [recentRecords, setRecentRecords] = useState<SolveRecordSummary[]>([]);
  const [totalHistoryCount, setTotalHistoryCount] = useState<number>(0);
  const [historyRefreshSignal, setHistoryRefreshSignal] = useState<number>(0);
  const [focusedHistoryId, setFocusedHistoryId] = useState<string | null>(null);
  const [liveSolve, setLiveSolve] = useState<LiveSolveViewState | null>(null);

  const [bankMenuOpen, setBankMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [healthMenuOpen, setHealthMenuOpen] = useState(false);
  const [connectMenuOpen, setConnectMenuOpen] = useState(false);
  const [healthReport, setHealthReport] = useState<HealthCheckReport | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatusSnapshot | null>(null);
  const [browsers, setBrowsers] = useState<BrowserDetectionResult | null>(null);
  const [receiverStatus, setReceiverStatus] = useState<ReceiverPairingSnapshot | null>(null);
  const [latestHandshake, setLatestHandshake] = useState<BridgeHandshakeEvent | null>(null);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [androidQrModalOpen, setAndroidQrModalOpen] = useState(false);
  const [topbarQrTab, setTopbarQrTab] = useState<"pair" | "apk">("pair");

  const isMac = useMemo(
    () => (diag?.os ?? (navigator.platform.toLowerCase().includes("mac") ? "macos" : "windows")) === "macos",
    [diag]
  );

  const refreshRecentHistory = async () => {
    if (!isTauriRuntime()) return;
    try {
      const page = await ipc.listHistory({}, 0, 12);
      setRecentRecords(page.items);
      setTotalHistoryCount(page.total);
      setHistoryRefreshSignal((v) => v + 1);
    } catch {
      // ignore during preview
    }
  };

  const refreshBanks = async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await ipc.listBanks();
      setBanks(list);
    } catch {
      // ignore during preview
    }
  };

  const refreshBridge = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [status, detected, receiverSnap] = await Promise.all([
        ipc.getBridgeStatus(),
        ipc.detectBrowsers(),
        ipc.getReceiverPairing()
      ]);
      setBridgeStatus(status);
      setBrowsers(detected);
      setReceiverStatus(receiverSnap);
    } catch {
      // ignore during preview
    }
  };

  const refreshDiagnostics = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [
        next,
        bankList,
        providerList,
        routeCfg,
        watchSnap,
        historyPage,
        bridgeSnap,
        browserRes,
        receiverSnap
      ] = await Promise.all([
        ipc.getDiagnostics(),
        ipc.listBanks(),
        ipc.listProviders(),
        ipc.getActiveRoute(),
        ipc.getWatchState(),
        ipc.listHistory({}, 0, 12),
        ipc.getBridgeStatus(),
        ipc.detectBrowsers(),
        ipc.getReceiverPairing()
      ]);
      setDiag(next);
      setBanks(bankList);
      setProviders(providerList);
      setActiveRoute(routeCfg);
      setWatchState(watchSnap);
      setRecentRecords(historyPage.items);
      setTotalHistoryCount(historyPage.total);
      setBridgeStatus(bridgeSnap);
      setBrowsers(browserRes);
      setReceiverStatus(receiverSnap);
      setHistoryRefreshSignal((v) => v + 1);
      setDiagError("");
      const savedTheme = next.hud.themeMode || "system";
      themeRef.current = savedTheme;
      setThemeMode(savedTheme);
      applyDocumentTheme(savedTheme);
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleRunHealthCheck = async (testModels = true) => {
    if (!isTauriRuntime()) return;
    setHealthBusy(true);
    try {
      const report = await ipc.runHealthCheck(testModels);
      setHealthReport(report);
      await refreshDiagnostics();
    } catch (err) {
      setDiagError(`考前体检执行失败：${String(err)}`);
    } finally {
      setHealthBusy(false);
    }
  };

  const handleQuickSelectModel = async (providerId: string, modelId: string) => {
    if (!isTauriRuntime() || !activeRoute) return;
    const saved = await ipc.setActiveRoute(
      { ...activeRoute.primary, providerId, modelId },
      activeRoute.backupEnabled,
      activeRoute.backup
    );
    setActiveRoute(saved);
  };

  const handleQuickEffortChange = async (effort: ReasoningEffort) => {
    if (!isTauriRuntime() || !activeRoute) return;
    const saved = await ipc.setActiveRoute(
      { ...activeRoute.primary, reasoningEffort: effort },
      activeRoute.backupEnabled,
      activeRoute.backup
    );
    setActiveRoute(saved);
  };

  const handleQuickToggleBackup = async () => {
    if (!isTauriRuntime() || !activeRoute) return;
    const saved = await ipc.setActiveRoute(
      activeRoute.primary,
      !activeRoute.backupEnabled,
      activeRoute.backup
    );
    setActiveRoute(saved);
  };

  const handleTriggerCrop = async (purpose: "solve" | "watch_region", forceModel = false) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.openCropOverlay(purpose, forceModel);
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleTriggerQuickSolve = async (forceModel = false) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.triggerSolve("quick", { forceModel });
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleCancelSolve = async () => {
    if (!isTauriRuntime()) return;
    await ipc.cancelSolve(liveSolve?.requestId).catch(() => {});
    setLiveSolve(null);
  };

  const handleToggleWatch = async () => {
    if (!isTauriRuntime()) return;
    try {
      const next = !(watchState?.enabled ?? false);
      const snap = await ipc.setWatchEnabled(next);
      setWatchState(snap);
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleClearWatchRegion = async () => {
    if (!isTauriRuntime()) return;
    try {
      const snap = await ipc.setWatchRegion(null);
      setWatchState(snap);
    } catch (err) {
      setDiagError(String(err));
    }
  };

  useEffect(() => {
    applyDocumentTheme(themeRef.current);
    const stopWatch = watchSystemTheme(() => themeRef.current);
    void refreshDiagnostics();

    if (!isTauriRuntime()) return stopWatch;
    const unsubs: Array<() => void> = [];
    const bind = (p: Promise<() => void>) => {
      void p.then((fn) => unsubs.push(fn));
    };

    bind(
      ipc.onHudState((snap) => {
        setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
      })
    );
    bind(
      ipc.onThemeChanged((mode) => {
        themeRef.current = mode;
        setThemeMode(mode);
        applyDocumentTheme(mode);
      })
    );
    bind(ipc.onWatchState((snap) => setWatchState(snap)));

    bind(
      ipc.onSolveStatus((ev: SolveStatusEvent) => {
        if (ev.requestId < latestReqRef.current) return;
        latestReqRef.current = ev.requestId;
        setLiveSolve((prev) => ({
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
        if (ev.requestId < latestReqRef.current) return;
        latestReqRef.current = ev.requestId;
        setLiveSolve((prev) => {
          const base =
            prev && prev.requestId === ev.requestId
              ? prev
              : {
                  requestId: ev.requestId,
                  stage: "model",
                  message: `流式输出 · ${ev.model}`,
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
      ipc.onSolveDone((ev) => {
        if (ev.requestId < latestReqRef.current) return;
        latestReqRef.current = ev.requestId;
        setLiveSolve(null);
        void refreshRecentHistory();
      })
    );
    bind(
      ipc.onSolveError((ev) => {
        if (ev.requestId < latestReqRef.current) return;
        latestReqRef.current = ev.requestId;
        setLiveSolve(null);
        setDiagError(ev.error);
        void refreshRecentHistory();
      })
    );
    bind(ipc.onBridgeStatusChanged((snap) => setBridgeStatus(snap)));
    bind(
      ipc.onBridgeHandshakeDone((ev) => {
        setLatestHandshake(ev);
        void refreshBridge();
      })
    );
    bind(ipc.onReceiverPairingUpdated((snap) => setReceiverStatus(snap)));
    bind(
      ipc.onReceiverClientsChanged((ev) => {
        setReceiverStatus((prev) =>
          prev
            ? {
                ...prev,
                onlineClients: ev.onlineClients,
                lastClientSeenAt: ev.lastClientSeenAt
              }
            : prev
        );
      })
    );
    bind(
      ipc.onOpenAndroidQr(() => {
        void refreshBridge();
        setAndroidQrModalOpen(true);
      })
    );
    bind(
      ipc.onNavigateRequest((target) => {
        if (target === "connect") setNav("connect");
      })
    );

    return () => {
      stopWatch();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const handleThemeSwitch = async (mode: ThemeMode) => {
    themeRef.current = mode;
    setThemeMode(mode);
    applyDocumentTheme(mode);
    if (isTauriRuntime()) {
      const snap = await ipc.setTheme(mode);
      setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
    }
  };

  const handleToggleHud = async () => {
    if (!isTauriRuntime()) return;
    const snap = await ipc.toggleHud();
    setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
  };

  const hudProtected = diag?.hud.sharingProtected ?? true;
  const hudVisible = diag?.hud.visible ?? false;
  const enabledBanksCount = banks.filter((b) => b.enabled).length;
  const enabledQuestionsCount = banks.filter((b) => b.enabled).reduce((s, b) => s + b.totalCount, 0);
  const activePrimaryProvider = useMemo(
    () => providers.find((p) => p.id === activeRoute?.primary.providerId) ?? null,
    [providers, activeRoute]
  );
  const quickSelectableModels = useMemo(() => {
    const items: Array<{
      providerId: string;
      providerName: string;
      hasKey: boolean;
      modelId: string;
      supportsVision: boolean | null;
      visionInferred: boolean;
      latencyMs: number | null;
    }> = [];
    for (const p of providers) {
      for (const m of p.models) {
        if (m.supportsVision === false) continue;
        items.push({
          providerId: p.id,
          providerName: p.name,
          hasKey: p.hasKey,
          modelId: m.modelId,
          supportsVision: m.supportsVision,
          visionInferred: m.visionInferred,
          latencyMs: m.lastTestLatencyMs
        });
      }
    }
    return items.sort((a, b) => Number(b.hasKey) - Number(a.hasKey));
  }, [providers]);

  const openTopMenu = (which: "bank" | "model" | "health" | "connect") => {
    setBankMenuOpen(which === "bank" ? (v) => !v : false);
    setModelMenuOpen(which === "model" ? (v) => !v : false);
    setHealthMenuOpen(which === "health" ? (v) => !v : false);
    setConnectMenuOpen(which === "connect" ? (v) => !v : false);
  };

  const handleQuickToggleBank = async (bank: BankSummary) => {
    if (!isTauriRuntime()) return;
    await ipc.toggleBankEnabled(bank.id, !bank.enabled);
    await refreshBanks();
  };

  return (
    <div
      className="flex h-full w-full flex-col select-none"
      style={{ background: "var(--bg-app-window)" }}
    >
      {/* 顶栏（一体化可拖拽 Liquid Glass Shell） */}
      <header
        data-tauri-drag-region
        className="glass-shell flex h-[48px] shrink-0 items-center justify-between gap-2 border-b px-3"
        style={{
          borderColor: "var(--border-subtle)",
          paddingLeft: isMac ? "82px" : "14px"
        }}
      >
        <div data-tauri-drag-region className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setSidebarCollapsed((v) => !v)}
            className="flex h-7 w-7 items-center justify-center rounded-lg border transition-colors hover:opacity-90"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
            title="折叠/展开侧栏"
          >
            {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>

          <div data-tauri-drag-region className="flex items-center gap-1.5">
            <span className="text-[13.5px] font-semibold tracking-tight">知微 · Lucid</span>
            <span
              className="hidden rounded-full border px-2 py-0.5 font-mono-num text-[10px] font-medium xl:inline-block"
              style={{
                background: "var(--accent-soft)",
                borderColor: "transparent",
                color: "var(--accent-primary)"
              }}
            >
              M6 Desktop
            </span>
          </div>
        </div>

        {/* 顶栏右侧快捷胶囊与高频动作 */}
        <div className="relative flex items-center gap-1.5">
          {/* 全局题库速选胶囊 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => openTopMenu("bank")}
              className="flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors"
              style={{
                background: enabledBanksCount > 0 ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color: enabledBanksCount > 0 ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              <BookOpen size={11.5} />
              <span className="hidden md:inline">
                {banks.length === 0
                  ? "未导题库"
                  : `题库 ${enabledBanksCount}/${banks.length} (${enabledQuestionsCount})`}
              </span>
              <ChevronDown size={10.5} />
            </button>

            {bankMenuOpen && (
              <div
                className="glass-hud absolute right-0 top-[34px] z-40 w-[264px] rounded-xl p-2"
                style={{ background: "var(--bg-surface)" }}
              >
                <div
                  className="flex items-center justify-between border-b px-2 pb-1.5 text-[11px] font-semibold"
                  style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
                >
                  <span>勾选生效题库（实时重建索引）</span>
                  <button
                    type="button"
                    onClick={() => {
                      setBankMenuOpen(false);
                      setNav("banks");
                    }}
                    style={{ color: "var(--accent-primary)" }}
                  >
                    管理 ↗
                  </button>
                </div>
                <div className="mt-1.5 max-h-56 space-y-1 overflow-y-auto">
                  {banks.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setBankMenuOpen(false);
                        setNav("banks");
                      }}
                      className="w-full rounded-lg py-3 text-center text-[12px]"
                      style={{ color: "var(--accent-primary)" }}
                    >
                      前往题库中心导入第一份题库 →
                    </button>
                  ) : (
                    banks.map((b) => (
                      <label
                        key={b.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] hover:opacity-90"
                        style={{ background: "var(--bg-surface-elevated)" }}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={b.enabled}
                            onChange={() => void handleQuickToggleBank(b)}
                          />
                          <span className="truncate font-medium">{b.name}</span>
                        </div>
                        <span className="shrink-0 font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
                          {b.totalCount}题
                        </span>
                      </label>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 全局模型速选胶囊 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => openTopMenu("model")}
              className="flex max-w-[200px] items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors"
              style={{
                background: activePrimaryProvider?.hasKey
                  ? "var(--bg-surface)"
                  : "var(--semantic-warning-soft)",
                borderColor: "var(--border-subtle)",
                color: activePrimaryProvider?.hasKey ? "var(--text-primary)" : "var(--semantic-warning)"
              }}
              title="点击快速切换主模型、思考档位与备线状态"
            >
              <Cpu size={11.5} style={{ color: "var(--accent-primary)" }} className="shrink-0" />
              <span className="truncate font-mono-num">
                {activeRoute?.primary.modelId || "未选模型"}
              </span>
              <span
                className="shrink-0 rounded px-1 text-[9.5px]"
                style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
              >
                {effortLabel(activeRoute?.primary.reasoningEffort)}
              </span>
              {activeRoute?.backupEnabled && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: "var(--semantic-success)" }}
                  title="备线容灾已就绪"
                />
              )}
              <ChevronDown size={10.5} className="shrink-0" />
            </button>

            {modelMenuOpen && (
              <div
                className="glass-hud absolute right-0 top-[34px] z-40 w-[320px] rounded-xl p-2.5"
                style={{ background: "var(--bg-surface)" }}
              >
                <div
                  className="flex items-center justify-between border-b px-1 pb-2 text-[11px] font-semibold"
                  style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
                >
                  <span>主模型速选与思考档位</span>
                  <button
                    type="button"
                    onClick={() => {
                      setModelMenuOpen(false);
                      setNav("models");
                    }}
                    style={{ color: "var(--accent-primary)" }}
                  >
                    模型中心 ↗
                  </button>
                </div>

                <div className="mt-2">
                  <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
                    <span>思考强度</span>
                    <button
                      type="button"
                      onClick={() => void handleQuickToggleBackup()}
                      className="text-[11px] font-medium"
                      style={{
                        color: activeRoute?.backupEnabled ? "var(--semantic-success)" : "var(--text-secondary)"
                      }}
                    >
                      备线容灾：{activeRoute?.backupEnabled ? "已开启" : "已关闭"}
                    </button>
                  </div>
                  <div
                    className="grid grid-cols-7 gap-0.5 rounded-lg border p-0.5"
                    style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
                  >
                    {EFFORT_OPTIONS.map((opt) => {
                      const active = (activeRoute?.primary.reasoningEffort || "") === opt.value;
                      return (
                        <button
                          key={opt.value || "default"}
                          type="button"
                          onClick={() => void handleQuickEffortChange(opt.value)}
                          className="rounded py-1 text-[10.5px] font-medium"
                          style={{
                            background: active ? "var(--bg-surface)" : "transparent",
                            color: active ? "var(--accent-primary)" : "var(--text-secondary)"
                          }}
                        >
                          {opt.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-0.5">
                  {quickSelectableModels.map((item) => {
                    const isCurrent =
                      activeRoute?.primary.providerId === item.providerId &&
                      activeRoute?.primary.modelId === item.modelId;
                    return (
                      <button
                        key={`${item.providerId}:${item.modelId}`}
                        type="button"
                        onClick={() => {
                          void handleQuickSelectModel(item.providerId, item.modelId);
                          setModelMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-left text-[11.5px] transition-colors"
                        style={{
                          background: isCurrent ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                          borderColor: isCurrent ? "var(--accent-primary)" : "transparent",
                          color: isCurrent ? "var(--accent-primary)" : "var(--text-primary)"
                        }}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{
                                background: item.hasKey ? "var(--semantic-success)" : "var(--border-strong)"
                              }}
                            />
                            <span className="truncate font-mono-num font-medium">{item.modelId}</span>
                          </div>
                          <span className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                            {item.providerName}
                            {!item.hasKey ? " · 未配 Key" : ""}
                          </span>
                        </div>
                        {item.latencyMs != null && (
                          <span className="shrink-0 font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                            {item.latencyMs}ms
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 全局多端协同微胶囊（18766 插件 + 18765 手机就地亮码浮层，不打断当前页面） */}
          <div className="relative">
            <button
              type="button"
              onClick={() => openTopMenu("connect")}
              className="flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors"
              style={{
                background:
                  (bridgeStatus?.onlineCount ?? 0) > 0 || (receiverStatus?.onlineClients ?? 0) > 0
                    ? "var(--semantic-success-soft)"
                    : "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color:
                  (bridgeStatus?.onlineCount ?? 0) > 0 || (receiverStatus?.onlineClients ?? 0) > 0
                    ? "var(--semantic-success)"
                    : "var(--text-secondary)"
              }}
              title="多端协同：点击就地展开安卓扫码二维码与插件同步状态"
            >
              <QrCode size={11.5} />
              <span className="hidden lg:inline font-mono-num">
                {(receiverStatus?.onlineClients ?? 0) > 0
                  ? `手机 ${receiverStatus?.onlineClients} 台`
                  : (bridgeStatus?.onlineCount ?? 0) > 0
                    ? `插件 ${bridgeStatus?.onlineCount}`
                    : "扫码 / 插件"}
              </span>
              <ChevronDown size={10.5} />
            </button>

            {connectMenuOpen && (
              <div
                className="glass-hud absolute right-0 top-[34px] z-40 w-[328px] rounded-2xl p-3.5"
                style={{ background: "var(--bg-surface)" }}
              >
                <div
                  className="flex items-center justify-between border-b pb-2 text-[11.5px] font-semibold"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <span className="flex items-center gap-1.5">
                    <Smartphone size={13} style={{ color: "var(--accent-primary)" }} />
                    <span>手机扫码直连 & 插件协同</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setConnectMenuOpen(false);
                      setNav("connect");
                    }}
                    style={{ color: "var(--accent-primary)" }}
                  >
                    多端协同 ↗
                  </button>
                </div>

                {/* 就地液态玻璃二维码（无需切页） */}
                <div
                  className="mt-2.5 flex flex-col items-center gap-2 rounded-xl border p-3"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-subtle)"
                  }}
                >
                  <div className="flex w-full items-center justify-between text-[11px]">
                    <span
                      className="font-mono-num font-semibold"
                      style={{
                        color:
                          (receiverStatus?.onlineClients ?? 0) > 0
                            ? "var(--semantic-success)"
                            : "var(--text-secondary)"
                      }}
                    >
                      {(receiverStatus?.onlineClients ?? 0) > 0
                        ? `● 已连接 ${receiverStatus?.onlineClients} 台手机`
                        : receiverStatus?.running
                          ? `● :${receiverStatus.port} 等待扫码`
                          : "○ 接收服务未启动"}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setTopbarQrTab("pair")}
                        className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{
                          background:
                            topbarQrTab === "pair" ? "var(--accent-soft)" : "transparent",
                          color:
                            topbarQrTab === "pair"
                              ? "var(--accent-primary)"
                              : "var(--text-muted)"
                        }}
                      >
                        扫码配对
                      </button>
                      <button
                        type="button"
                        onClick={() => setTopbarQrTab("apk")}
                        className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{
                          background:
                            topbarQrTab === "apk" ? "var(--accent-soft)" : "transparent",
                          color:
                            topbarQrTab === "apk"
                              ? "var(--accent-primary)"
                              : "var(--text-muted)"
                        }}
                      >
                        下载 APK
                      </button>
                    </div>
                  </div>

                  <QrCodeSvg
                    value={
                      topbarQrTab === "apk"
                        ? receiverStatus?.apkDownloadUrl || ""
                        : receiverStatus?.qrContent || ""
                    }
                    size={162}
                  />

                  <div className="flex w-full items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!receiverStatus?.running}
                      onClick={() => void ipc.sendReceiverTest()}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
                      style={{ background: "var(--accent-primary)" }}
                    >
                      <Send size={11} />
                      <span>测试推送</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConnectMenuOpen(false);
                        setAndroidQrModalOpen(true);
                      }}
                      className="rounded-lg border px-2 py-1 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-strong)"
                      }}
                    >
                      放大码
                    </button>
                  </div>
                </div>

                {/* 插件 18766 摘要行 */}
                <div
                  className="mt-2.5 flex items-center justify-between border-t pt-2 text-[11.5px]"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div>
                    <div className="font-medium">
                      浏览器插件：
                      <span
                        className="font-mono-num"
                        style={{
                          color:
                            (bridgeStatus?.onlineCount ?? 0) > 0
                              ? "var(--semantic-success)"
                              : "var(--text-muted)"
                        }}
                      >
                        {(bridgeStatus?.onlineCount ?? 0) > 0
                          ? `在线 ${bridgeStatus?.onlineCount} 个 (v${bridgeStatus?.configVersion ?? 1})`
                          : "未连接"}
                      </span>
                    </div>
                  </div>
                  {(bridgeStatus?.onlineCount ?? 0) > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        void ipc.syncBridgeNow().then(setBridgeStatus);
                        setConnectMenuOpen(false);
                      }}
                      className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent-primary)"
                      }}
                    >
                      <RefreshCw size={11} />
                      <span>同步</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setConnectMenuOpen(false);
                        setNav("connect");
                        setInstallModalOpen(true);
                      }}
                      className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent-primary)"
                      }}
                    >
                      <ExternalLink size={11} />
                      <span>装插件</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 考前一键体检胶囊 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                openTopMenu("health");
                if (!healthReport && !healthBusy) {
                  void handleRunHealthCheck(false);
                }
              }}
              className="flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors"
              style={{
                background:
                  healthReport?.overall === "ok"
                    ? "var(--semantic-success-soft)"
                    : healthReport?.overall === "warn"
                      ? "var(--semantic-warning-soft)"
                      : healthReport?.overall === "error"
                        ? "var(--semantic-danger-soft)"
                        : "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color:
                  healthReport?.overall === "ok"
                    ? "var(--semantic-success)"
                    : healthReport?.overall === "warn"
                      ? "var(--semantic-warning)"
                      : healthReport?.overall === "error"
                        ? "var(--semantic-danger)"
                        : "var(--text-secondary)"
              }}
              title="考前全链路体检（权限 / 防录屏 / 题库 / 主备识图测速）"
            >
              <Stethoscope size={11.5} />
              <span className="hidden lg:inline">
                {healthBusy
                  ? "体检中…"
                  : healthReport?.overall === "ok"
                    ? "体检正常"
                    : healthReport?.overall === "warn"
                      ? "待优化"
                      : healthReport?.overall === "error"
                        ? "告警"
                        : "体检"}
              </span>
            </button>

            {healthMenuOpen && (
              <div
                className="glass-hud absolute right-0 top-[34px] z-40 w-[348px] rounded-xl p-3"
                style={{ background: "var(--bg-surface)" }}
              >
                <div
                  className="flex items-center justify-between border-b pb-2"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div>
                    <div className="text-[12.5px] font-semibold">考前一键全链路体检</div>
                    <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                      并发校验权限、防录屏、题库与主/备模型固定 OK 识图延迟
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={healthBusy}
                    onClick={() => void handleRunHealthCheck(true)}
                    className="flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium text-white disabled:opacity-50"
                    style={{ background: "var(--accent-primary)" }}
                  >
                    <RefreshCw size={11.5} className={healthBusy ? "animate-spin" : ""} />
                    <span>{healthBusy ? "测速中…" : "全链路测速"}</span>
                  </button>
                </div>

                <div className="mt-2 space-y-1.5">
                  {healthReport ? (
                    healthReport.items.map((item) => {
                      const color =
                        item.level === "ok"
                          ? "var(--semantic-success)"
                          : item.level === "warn"
                            ? "var(--semantic-warning)"
                            : item.level === "error"
                              ? "var(--semantic-danger)"
                              : "var(--text-muted)";
                      return (
                        <div
                          key={item.id}
                          className="rounded-lg border px-2.5 py-2 text-[11.5px]"
                          style={{
                            background: "var(--bg-surface-elevated)",
                            borderColor: "var(--border-subtle)"
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 font-medium">
                              <span className="h-2 w-2 rounded-full" style={{ background: color }} />
                              <span>{item.label}</span>
                            </span>
                            <span className="font-mono-num text-[11px] font-medium" style={{ color }}>
                              {item.summary}
                            </span>
                          </div>
                          <div
                            className="mt-1 flex items-center justify-between gap-2 text-[10.5px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <span className="leading-snug">{item.detail}</span>
                            {item.id === "permission" && item.level === "error" && isMac && (
                              <button
                                type="button"
                                onClick={() => void ipc.openScreenCaptureSettings()}
                                className="shrink-0 font-medium"
                                style={{ color: "var(--accent-primary)" }}
                              >
                                去授权 ↗
                              </button>
                            )}
                            {(item.id === "primary_model" || item.id === "backup_model") &&
                              item.level !== "ok" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setHealthMenuOpen(false);
                                    setNav("models");
                                  }}
                                  className="shrink-0 font-medium"
                                  style={{ color: "var(--accent-primary)" }}
                                >
                                  配置 ↗
                                </button>
                              )}
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div className="flex items-center justify-center gap-1.5 py-6 text-[12px]" style={{ color: "var(--text-muted)" }}>
                      <AlertTriangle size={13} />
                      <span>点击右上角「全链路测速」开始考前体检</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 全局自动监测开关 */}
          <button
            type="button"
            disabled={!watchState?.hasRegion}
            onClick={() => void handleToggleWatch()}
            title={watchState?.hasRegion ? "开关固定监控区自动监测 (⌥⇧5)" : "请先在工作台或按 ⌥⇧R 划定固定监控区"}
            className="hidden items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-45 xl:flex"
            style={{
              background: watchState?.enabled ? "var(--semantic-success-soft)" : "var(--bg-surface-elevated)",
              borderColor: watchState?.enabled ? "var(--semantic-success)" : "var(--border-subtle)",
              color: watchState?.enabled ? "var(--semantic-success)" : "var(--text-secondary)"
            }}
          >
            <Radio size={11} className={watchState?.enabled ? "animate-pulse" : ""} />
            <span>自动监测</span>
          </button>

          {/* 快捷框选 / 立即识题 */}
          <button
            type="button"
            onClick={() => void handleTriggerCrop("solve", false)}
            className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
            title="跨屏框选识题 (⌥⇧2)"
          >
            <Crosshair size={12} />
            <span className="hidden sm:inline">框选</span>
          </button>

          <button
            type="button"
            onClick={() => void handleTriggerQuickSolve(false)}
            className="hidden items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] font-medium md:flex"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
            title="立即识题 (⌥⇧1)"
          >
            <Zap size={11.5} style={{ color: "var(--accent-primary)" }} />
            <span>识题</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleHud()}
            className="flex items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-all"
            style={{
              background: hudVisible ? "var(--accent-soft)" : "var(--bg-surface)",
              borderColor: hudVisible ? "var(--accent-primary)" : "var(--border-strong)",
              color: hudVisible ? "var(--accent-primary)" : "var(--text-primary)"
            }}
            title="显示/隐藏独立防录屏浮窗 (⌥⇧6)"
          >
            {hudVisible ? <Eye size={12.5} /> : <EyeOff size={12.5} />}
            <span className="hidden xl:inline">浮窗</span>
          </button>

          {/* 跟随系统 / 浅色 / 深色三态主题切换 */}
          <div
            className="flex items-center rounded-lg border p-0.5"
            style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
          >
            {(
              [
                { key: "system", icon: Monitor, title: "跟随系统" },
                { key: "light", icon: Sun, title: "浅色模式" },
                { key: "dark", icon: Moon, title: "深色模式" }
              ] as const
            ).map(({ key, icon: Icon, title }) => {
              const active = themeMode === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => void handleThemeSwitch(key)}
                  title={title}
                  className="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
                  style={{
                    background: active ? "var(--bg-surface)" : "transparent",
                    color: active ? "var(--text-primary)" : "var(--text-muted)",
                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none"
                  }}
                >
                  <Icon size={12} />
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* 主体：左侧液态玻璃导航栏 + 右侧高可读 Codex 工程画布 */}
      <div className="flex min-h-0 flex-1">
        <aside
          className="glass-shell flex shrink-0 flex-col justify-between border-r p-2.5 transition-[width] duration-150"
          style={{
            width: sidebarCollapsed ? "64px" : "212px",
            borderColor: "var(--border-subtle)"
          }}
        >
          <nav className="flex flex-col gap-1">
            {NAV_ITEMS.map(({ key, label, badge, icon: Icon }) => {
              const active = nav === key;
              const totalConnected =
                (bridgeStatus?.onlineCount ?? 0) + (receiverStatus?.onlineClients ?? 0);
              const dynBadge =
                key === "banks"
                  ? `${banks.length}`
                  : key === "history"
                    ? `${totalHistoryCount}`
                    : key === "connect" && totalConnected > 0
                      ? `${totalConnected}在线`
                      : badge;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setNav(key)}
                  className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors"
                  style={{
                    background: active ? "var(--accent-soft)" : "transparent",
                    color: active ? "var(--accent-primary)" : "var(--text-secondary)"
                  }}
                >
                  <Icon size={15} className="shrink-0" />
                  {!sidebarCollapsed && (
                    <>
                      <span className="truncate">{label}</span>
                      {dynBadge && (
                        <span
                          className="ml-auto rounded px-1.5 py-0.5 font-mono-num text-[10px]"
                          style={{
                            background: active ? "var(--bg-surface)" : "var(--bg-surface-elevated)",
                            color: "var(--text-muted)"
                          }}
                        >
                          {dynBadge}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
            })}
          </nav>

          {!sidebarCollapsed && (
            <div
              className="rounded-xl border p-2.5 text-[11.5px]"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <div className="flex items-center justify-between font-medium">
                <span className="flex items-center gap-1">
                  {hudProtected ? (
                    <Shield size={11.5} style={{ color: "var(--semantic-success)" }} />
                  ) : (
                    <ShieldAlert size={11.5} style={{ color: "var(--semantic-warning)" }} />
                  )}
                  <span>防录屏保护</span>
                </span>
                <span
                  className="font-mono-num"
                  style={{
                    color: hudProtected ? "var(--semantic-success)" : "var(--semantic-warning)"
                  }}
                >
                  {hudProtected ? "已开启" : "已关闭"}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                {diag?.hud.registeredShortcuts.length
                  ? diag.hud.registeredShortcuts.slice(0, 4).join(" · ")
                  : "全局快捷键就绪"}
              </p>
            </div>
          )}
        </aside>

        {/* 主内容区（Codex 高信噪比实底画布） */}
        <main
          className="min-w-0 flex-1 overflow-y-auto p-6"
          style={{ background: "var(--bg-canvas)" }}
        >
          {diagError && (
            <div
              className="mx-auto mb-4 flex max-w-[1160px] items-center justify-between rounded-xl border px-3.5 py-2 text-[12px]"
              style={{
                background: "var(--semantic-danger-soft)",
                borderColor: "var(--semantic-danger)",
                color: "var(--semantic-danger)"
              }}
            >
              <span>{diagError}</span>
              <button type="button" onClick={() => setDiagError("")}>
                关闭
              </button>
            </div>
          )}

          {nav === "workspace" && (
            <WorkspacePage
              diag={diag}
              banks={banks}
              watchState={watchState}
              recentRecords={recentRecords}
              totalHistoryCount={totalHistoryCount}
              liveSolve={liveSolve}
              onTriggerCrop={handleTriggerCrop}
              onTriggerQuickSolve={handleTriggerQuickSolve}
              onCancelSolve={handleCancelSolve}
              onToggleWatch={handleToggleWatch}
              onClearWatchRegion={handleClearWatchRegion}
              onGoHistory={() => setNav("history")}
              onRecordsChanged={refreshDiagnostics}
            />
          )}

          {nav === "history" && (
            <HistoryPage
              banks={banks}
              providers={providers}
              refreshSignal={historyRefreshSignal}
              initialRecordId={focusedHistoryId}
              onRecordsChanged={refreshDiagnostics}
            />
          )}

          {nav === "banks" && (
            <BanksPage banks={banks} onBanksChanged={refreshDiagnostics} />
          )}

          {nav === "models" && (
            <ModelsPage
              providers={providers}
              activeRoute={activeRoute}
              onDataChanged={refreshDiagnostics}
            />
          )}

          {nav === "usage" && (
            <UsagePage
              providers={providers}
              onOpenSolveRecord={(recordId) => {
                setFocusedHistoryId(recordId);
                setNav("history");
              }}
              onNavigateModels={() => setNav("models")}
            />
          )}

          {nav === "connect" && (
            <ConnectPage
              bridgeStatus={bridgeStatus}
              browsers={browsers}
              receiverStatus={receiverStatus}
              activeRoute={activeRoute}
              enabledBanksCount={enabledBanksCount}
              latestHandshake={latestHandshake}
              installModalOpen={installModalOpen}
              onSetInstallModalOpen={setInstallModalOpen}
              onRefreshBridge={refreshBridge}
            />
          )}

          {nav === "settings" && (
            <div className="mx-auto flex max-w-[820px] flex-col gap-4">
              <div className="codex-card flex flex-col gap-2.5 p-6">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} style={{ color: "var(--accent-primary)" }} />
                  <h2 className="text-[16px] font-semibold">
                    {NAV_ITEMS.find((i) => i.key === nav)?.label}
                  </h2>
                </div>
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  M1–M6 阶段已完成桌面底座、本地题库中心、模型路由与流式容灾、三级识题流水线、防录屏 HUD、CC Switch 用量面板、浏览器插件 18766 安全桥接及内置零终端 18765 安卓扫码推送。下一阶段按{" "}
                  <code className="font-mono-num">prompt/03-Tech-开发文档.md</code> 继续点亮：
                </p>
                <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <RoadmapPill stage="M7" title="数据备份与打磨发布" desc="全量加密导出/迁移、自动体检完善与双端安装包发布" />
                  <RoadmapPill stage="v1.0" title="持续演进" desc="三端长期体验打磨、快捷键自定义与多设备协同优化" />
                </div>
                <div className="mt-2 flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
                  <Activity size={13} />
                  <span>当前已就绪：Stealth HUD · 三级识题 · 本地题库 · 主备容灾 · 用量热力图 · 插件 18766 · 安卓 18765</span>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* 系统托盘「显示安卓配对二维码」及快速放大亮码弹层 */}
      <AndroidQrModal
        open={androidQrModalOpen}
        onClose={() => setAndroidQrModalOpen(false)}
        receiver={receiverStatus}
        onRefresh={refreshBridge}
        onOpenConnectPage={() => setNav("connect")}
      />
    </div>
  );
}

function RoadmapPill({ stage, title, desc }: { stage: string; title: string; desc: string }) {
  return (
    <div
      className="rounded-lg border p-3"
      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
    >
      <div className="flex items-center gap-2">
        <span
          className="rounded px-1.5 py-0.5 font-mono-num text-[10.5px] font-semibold"
          style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
        >
          {stage}
        </span>
        <span className="text-[13px] font-semibold">{title}</span>
      </div>
      <p className="mt-1 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
        {desc}
      </p>
    </div>
  );
}
