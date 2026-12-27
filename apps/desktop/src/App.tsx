import {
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
  FlaskConical,
  HelpCircle,
  History,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Play,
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
  X,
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
  type SolveMode,
  type SolveRecordSummary,
  type SolveStatusEvent,
  type SystemDiagnostics,
  type ThemeMode,
  type WatchNoticeEvent,
  type WatchStateSnapshot
} from "./lib/ipc";
import { applyDocumentTheme, DEFAULT_THEME_MODE, watchSystemTheme } from "./lib/theme";
import { BanksPage } from "./features/banks/BanksPage";
import { AndroidQrModal } from "./features/connect/AndroidQrModal";
import { ConnectPage } from "./features/connect/ConnectPage";
import { QrCodeSvg } from "./features/connect/QrCodeSvg";
import { HistoryPage } from "./features/history/HistoryPage";
import { ModelsPage } from "./features/models/ModelsPage";
import { EFFORT_OPTIONS, effortLabel } from "./features/models/helpers";
import { OnboardingModal } from "./features/onboarding/OnboardingModal";
import { SettingsPage } from "./features/settings/SettingsPage";
import { UsagePage } from "./features/usage/UsagePage";
import { WorkspacePage, type LiveSolveViewState } from "./features/workspace/WorkspacePage";

type NavKey = "workspace" | "history" | "banks" | "models" | "usage" | "connect" | "settings";
type TopPopover = "mode" | "env" | "health" | "solve" | "shortcuts" | null;
type EnvTab = "banks" | "models" | "connect";

const SOLVE_MODE_META: Record<
  SolveMode,
  { label: string; short: string; desc: string; bg: string; color: string }
> = {
  bank_only: {
    label: "仅题库模式",
    short: "仅题库",
    desc: "0 Token 离线匹配，未命中绝不调模型",
    bg: "var(--semantic-success-soft)",
    color: "var(--semantic-success)"
  },
  hybrid: {
    label: "混合·题库优先",
    short: "混合·题库优先",
    desc: "优先本地题库 0 Token 秒出，未命中自动回退模型",
    bg: "var(--semantic-cache-soft)",
    color: "var(--semantic-cache)"
  },
  model_only: {
    label: "纯大模型模式",
    short: "纯大模型",
    desc: "跳过本地题库，直接交由视觉大模型作答",
    bg: "var(--accent-soft)",
    color: "var(--accent-primary)"
  }
};

function normalizeSolveMode(raw?: string | null): SolveMode {
  if (raw === "bank_only" || raw === "model_only") return raw;
  return "hybrid";
}

interface NavGroup {
  title?: string;
  items: Array<{ key: NavKey; label: string; icon: typeof Zap }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { key: "workspace", label: "识题工作台", icon: Zap },
      { key: "history", label: "识题记录", icon: History }
    ]
  },
  {
    title: "知识与观测",
    items: [
      { key: "banks", label: "题库中心", icon: BookOpen },
      { key: "models", label: "模型与路由", icon: Cpu },
      { key: "usage", label: "用量统计", icon: BarChart3 }
    ]
  },
  {
    title: "协同与系统",
    items: [
      { key: "connect", label: "多端协同", icon: ArrowLeftRight },
      { key: "settings", label: "设置与生态", icon: Settings }
    ]
  }
];

export default function App() {
  const [nav, setNav] = useState<NavKey>("workspace");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>(DEFAULT_THEME_MODE);
  const themeRef = useRef<ThemeMode>(DEFAULT_THEME_MODE);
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

  const [openPopover, setOpenPopover] = useState<TopPopover>(null);
  const [envTab, setEnvTab] = useState<EnvTab>("models");
  const [solveMode, setSolveMode] = useState<SolveMode>("hybrid");
  const [modeToast, setModeToast] = useState<{ text: string; allowAbort: boolean } | null>(null);
  const [watchNotice, setWatchNotice] = useState<WatchNoticeEvent | null>(null);
  const modeToastTimerRef = useRef<number | null>(null);
  const watchNoticeTimerRef = useRef<number | null>(null);
  const [healthReport, setHealthReport] = useState<HealthCheckReport | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatusSnapshot | null>(null);
  const [browsers, setBrowsers] = useState<BrowserDetectionResult | null>(null);
  const [receiverStatus, setReceiverStatus] = useState<ReceiverPairingSnapshot | null>(null);
  const [latestHandshake, setLatestHandshake] = useState<BridgeHandshakeEvent | null>(null);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [androidQrModalOpen, setAndroidQrModalOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [topbarQrTab, setTopbarQrTab] = useState<"pair" | "apk">("pair");
  const onboardingCheckedRef = useRef(false);

  const isMac = useMemo(
    () => (diag?.os ?? (navigator.platform.toLowerCase().includes("mac") ? "macos" : "windows")) === "macos",
    [diag]
  );

  const shortcutItems = useMemo(() => {
    const p = isMac ? "⌥⇧" : "Alt+Shift+";
    return [
      { key: `${p}1`, label: "立即识题（监控区/全屏）" },
      { key: `${p}2`, label: "跨屏框选识题" },
      { key: `${p}3`, label: "老板键（0ms 隐身/恢复）" },
      { key: `${p}4`, label: "浮窗切换纯答案/含解析" },
      { key: `${p}5`, label: "开关自动监测" },
      { key: `${p}6`, label: "显隐防录屏浮窗" },
      { key: `${p}R`, label: "划定固定监控区" }
    ];
  }, [isMac]);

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

  const refreshBridge = async (redetectBrowsers = false) => {
    if (!isTauriRuntime()) return;
    try {
      const [status, receiverSnap, detected] = await Promise.all([
        ipc.getBridgeStatus(),
        ipc.getReceiverPairing(),
        redetectBrowsers ? ipc.detectBrowsers() : Promise.resolve(null)
      ]);
      setBridgeStatus(status);
      setReceiverStatus(receiverSnap);
      if (detected) setBrowsers(detected);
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
        receiverSnap,
        maintSettings
      ] = await Promise.all([
        ipc.getDiagnostics(),
        ipc.listBanks(),
        ipc.listProviders(),
        ipc.getActiveRoute(),
        ipc.getWatchState(),
        ipc.listHistory({}, 0, 12),
        ipc.getBridgeStatus(),
        ipc.detectBrowsers(),
        ipc.getReceiverPairing(),
        ipc.getMaintenanceSettings()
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
      if (!onboardingCheckedRef.current) {
        onboardingCheckedRef.current = true;
        if (!maintSettings.onboardingCompleted) {
          setOnboardingOpen(true);
        }
      }
      setHistoryRefreshSignal((v) => v + 1);
      setDiagError("");
      const savedTheme = next.hud.themeMode || DEFAULT_THEME_MODE;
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
    try {
      const saved = await ipc.setActiveRoute(
        { ...activeRoute.primary, providerId, modelId },
        activeRoute.backupEnabled,
        activeRoute.backup
      );
      setActiveRoute(saved);
    } catch (err) {
      setDiagError(`切换主线模型失败：${String(err)}`);
    }
  };

  const handleQuickEffortChange = async (effort: ReasoningEffort) => {
    if (!isTauriRuntime() || !activeRoute) return;
    try {
      const saved = await ipc.setActiveRoute(
        { ...activeRoute.primary, reasoningEffort: effort },
        activeRoute.backupEnabled,
        activeRoute.backup
      );
      setActiveRoute(saved);
    } catch (err) {
      setDiagError(`调整思考档位失败：${String(err)}`);
    }
  };

  const handleQuickToggleBackup = async () => {
    if (!isTauriRuntime() || !activeRoute) return;
    try {
      const saved = await ipc.setActiveRoute(
        activeRoute.primary,
        !activeRoute.backupEnabled,
        activeRoute.backup
      );
      setActiveRoute(saved);
    } catch (err) {
      setDiagError(`切换备线容灾失败：${String(err)}`);
    }
  };

  const handleTriggerCrop = async (purpose: "solve" | "watch_region", forceModel = false) => {
    if (!isTauriRuntime()) return;
    setOpenPopover(null);
    try {
      await ipc.openCropOverlay(purpose, forceModel);
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleTriggerQuickSolve = async (forceModel = false) => {
    if (!isTauriRuntime()) return;
    setOpenPopover(null);
    try {
      await ipc.triggerSolve("quick", { forceModel });
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleTriggerSampleSolve = async (forceModel = false) => {
    if (!isTauriRuntime()) return;
    setOpenPopover(null);
    setNav("workspace");
    try {
      await ipc.triggerSolve("sample", { forceModel });
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleOpenMockExam = async () => {
    if (!isTauriRuntime()) return;
    setOpenPopover(null);
    try {
      await ipc.openMockExamWindow();
    } catch (err) {
      setDiagError(String(err));
    }
  };

  const handleSeedMockBank = async () => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.seedMockExamBank();
      await refreshDiagnostics();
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
    if (!watchState?.hasRegion) {
      await handleTriggerCrop("watch_region", false);
      return;
    }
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
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenPopover(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    applyDocumentTheme(themeRef.current);
    const stopWatch = watchSystemTheme(() => themeRef.current);
    void refreshDiagnostics();

    if (!isTauriRuntime()) return stopWatch;
    let disposed = false;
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
        void refreshRecentHistory();
      })
    );
    bind(
      ipc.onBridgeStatusChanged((snap) => {
        setBridgeStatus(snap);
        if (snap.solveMode) {
          setSolveMode(normalizeSolveMode(snap.solveMode));
        }
      })
    );
    bind(
      ipc.onSolveModeChanged((ev) => {
        setSolveMode(normalizeSolveMode(ev.solveMode));
      })
    );
    bind(
      ipc.onWatchNotice((ev) => {
        setWatchNotice(ev);
        if (watchNoticeTimerRef.current !== null) {
          window.clearTimeout(watchNoticeTimerRef.current);
        }
        watchNoticeTimerRef.current = window.setTimeout(() => {
          watchNoticeTimerRef.current = null;
          setWatchNotice(null);
        }, 4500);
      })
    );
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
      disposed = true;
      if (modeToastTimerRef.current !== null) window.clearTimeout(modeToastTimerRef.current);
      if (watchNoticeTimerRef.current !== null) window.clearTimeout(watchNoticeTimerRef.current);
      stopWatch();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const handleThemeSwitch = async (mode: ThemeMode) => {
    themeRef.current = mode;
    setThemeMode(mode);
    applyDocumentTheme(mode);
    if (isTauriRuntime()) {
      try {
        const snap = await ipc.setTheme(mode);
        setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
      } catch (err) {
        setDiagError(`切换外观主题失败：${String(err)}`);
      }
    }
  };

  const handleToggleHud = async () => {
    if (!isTauriRuntime()) return;
    try {
      const snap = await ipc.toggleHud();
      setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
    } catch (err) {
      setDiagError(`切换防录屏浮窗失败：${String(err)}`);
    }
  };

  const handleQuickToggleBank = async (bank: BankSummary) => {
    if (!isTauriRuntime()) return;
    await ipc.toggleBankEnabled(bank.id, !bank.enabled);
    await refreshBanks();
  };

  const hudProtected = diag?.hud.sharingProtected ?? true;
  const hudVisible = diag?.hud.visible ?? false;
  const enabledBanksCount = banks.filter((b) => b.enabled).length;
  const enabledQuestionsCount = banks.filter((b) => b.enabled).reduce((s, b) => s + b.totalCount, 0);
  const extOnlineCount = bridgeStatus?.onlineCount ?? 0;
  const extConnectionState =
    bridgeStatus?.connectionState ||
    (bridgeStatus?.bindError && !bridgeStatus?.running
      ? "port_conflict"
      : extOnlineCount > 0
        ? "online"
        : bridgeStatus?.running && (bridgeStatus?.pairedClients?.length ?? 0) > 0
          ? "standby"
          : bridgeStatus?.hasRevokedClients
            ? "revoked"
            : "unpaired");
  const phoneOnlineCount = receiverStatus?.onlineClients ?? 0;
  const effectiveSolveMode = normalizeSolveMode(bridgeStatus?.solveMode ?? solveMode);
  const currentModeMeta = SOLVE_MODE_META[effectiveSolveMode];

  const handleSwitchSolveMode = async (next: SolveMode) => {
    setOpenPopover(null);
    if (next === effectiveSolveMode) return;
    setSolveMode(next);
    if (isTauriRuntime()) {
      try {
        const snap = await ipc.setSolveMode(next);
        setBridgeStatus(snap);
      } catch (err) {
        setDiagError(`切换识题模式失败：${String(err)}`);
        return;
      }
    }
    // 在途请求保护提示（M11 BUG-018 / AC-M11-02）
    if (liveSolve) {
      const allowAbort = next === "bank_only";
      setModeToast({
        text: `已切换为「${SOLVE_MODE_META[next].label}」，将在下一题生效`,
        allowAbort
      });
      if (modeToastTimerRef.current !== null) window.clearTimeout(modeToastTimerRef.current);
      modeToastTimerRef.current = window.setTimeout(() => {
        modeToastTimerRef.current = null;
        setModeToast(null);
      }, 4000);
    }
  };

  const activePrimaryProvider = useMemo(
    () => providers.find((p) => p.id === activeRoute?.primary.providerId) ?? null,
    [providers, activeRoute]
  );
  const modelReady = Boolean(activePrimaryProvider?.hasKey && activeRoute?.primary.modelId);
  const anySolverReady = modelReady || enabledQuestionsCount > 0;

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

  const envSummaryText = useMemo(() => {
    const parts: string[] = [];
    if (enabledBanksCount > 0) {
      parts.push(`题库 ${enabledBanksCount}`);
    }
    if (modelReady && activeRoute?.primary.modelId) {
      parts.push(activeRoute.primary.modelId);
    }
    if (parts.length === 0) return "待配置模型或题库";
    return parts.join(" · ");
  }, [enabledBanksCount, modelReady, activeRoute]);

  const healthDotColor =
    healthReport?.overall === "ok"
      ? "var(--semantic-success)"
      : healthReport?.overall === "warn"
        ? "var(--semantic-warning)"
        : healthReport?.overall === "error"
          ? "var(--semantic-danger)"
          : null;

  return (
    <div
      className="flex h-full w-full select-none overflow-hidden"
      style={{ background: "var(--bg-app-window)" }}
    >
      {/* 弹出层透明遮罩（点击任意空白处关闭所有顶部/快捷键浮层） */}
      {openPopover && (
        <div
          className="fixed inset-0 z-30"
          onClick={() => setOpenPopover(null)}
        />
      )}

      {/* 左侧一体化磨砂侧栏（232px / 64px，macOS 交通灯自然融入顶部） */}
      <aside
        className="glass-sidebar relative flex shrink-0 flex-col justify-between border-r transition-[width] duration-150"
        style={{
          width: sidebarCollapsed ? "64px" : "232px",
          borderColor: "var(--border-subtle)"
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 侧栏顶部：交通灯安全区 + 折叠键 */}
          <div
            data-tauri-drag-region
            className="flex shrink-0 items-center justify-end px-2.5"
            style={{
              height: sidebarCollapsed && isMac ? "74px" : "48px",
              paddingTop: sidebarCollapsed && isMac ? "34px" : "0px",
              paddingLeft: !sidebarCollapsed && isMac ? "78px" : "10px"
            }}
          >
            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              className="btn-ghost flex h-7 w-7 items-center justify-center rounded-lg"
              title={sidebarCollapsed ? "展开侧栏" : "折叠侧栏"}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>
          </div>

          {/* 品牌标识（移除硬编码 v1.0 Desktop） */}
          {!sidebarCollapsed && (
            <div data-tauri-drag-region className="flex items-center gap-2 px-4 pb-3 pt-0.5">
              <img
                src="/logo.png"
                alt="知微 · Lucid"
                className="h-5 w-5 rounded-md object-contain"
              />
              <span className="text-[13.5px] font-semibold tracking-tight">知微 · Lucid</span>
            </div>
          )}

          {/* 三组语义导航 */}
          <nav className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-2.5 pb-2">
            {NAV_GROUPS.map((group, gIdx) => (
              <div key={group.title || `core-${gIdx}`} className="flex flex-col gap-0.5">
                {group.title && !sidebarCollapsed && (
                  <div
                    className="px-2.5 pb-1 pt-0.5 text-[10.5px] font-medium tracking-wide"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {group.title}
                  </div>
                )}
                {group.items.map(({ key, label, icon: Icon }) => {
                  const active = nav === key;
                  const showModelPending = key === "models" && !modelReady;
                  const showConnectOnline =
                    key === "connect" &&
                    (extConnectionState === "online" ||
                      extConnectionState === "standby" ||
                      extConnectionState === "revoked" ||
                      phoneOnlineCount > 0);
                  const countBadge =
                    key === "history" && totalHistoryCount > 0
                      ? String(totalHistoryCount)
                      : key === "banks" && banks.length > 0
                        ? String(banks.length)
                        : null;

                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setNav(key);
                        setOpenPopover(null);
                      }}
                      title={sidebarCollapsed ? label : undefined}
                      className="group relative flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors"
                      style={{
                        background: active ? "var(--sidebar-accent)" : "transparent",
                        color: active ? "var(--sidebar-accent-fg)" : "var(--text-secondary)"
                      }}
                    >
                      <Icon
                        size={15}
                        className="shrink-0"
                        style={{
                          color: active ? "var(--sidebar-accent-fg)" : "var(--text-muted)"
                        }}
                      />
                      {!sidebarCollapsed && (
                        <>
                          <span className="truncate">{label}</span>
                          {showModelPending && (
                            <span
                              className="ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                background: "var(--semantic-warning-soft)",
                                color: "var(--semantic-warning)"
                              }}
                            >
                              待配
                            </span>
                          )}
                          {showConnectOnline && (
                            <span
                              className="ml-auto flex items-center gap-1 font-mono-num text-[10px] font-medium"
                              title={`插件：${
                                extConnectionState === "online"
                                  ? `实时在线 (${extOnlineCount})`
                                  : extConnectionState === "standby"
                                    ? "已配对 · 休眠待机"
                                    : extConnectionState === "revoked"
                                      ? "授权已吊销"
                                      : "未配对"
                              } · 手机：${phoneOnlineCount > 0 ? `已连 ${phoneOnlineCount} 台` : "待扫码"}`}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{
                                  background:
                                    extConnectionState === "online"
                                      ? "var(--semantic-success)"
                                      : extConnectionState === "standby"
                                        ? "var(--accent-primary)"
                                        : extConnectionState === "revoked"
                                          ? "var(--semantic-warning)"
                                          : "var(--border-strong)"
                                }}
                              />
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{
                                  background:
                                    phoneOnlineCount > 0
                                      ? "var(--semantic-success)"
                                      : "var(--border-strong)"
                                }}
                              />
                            </span>
                          )}
                          {!showModelPending && !showConnectOnline && countBadge && (
                            <span
                              className="ml-auto font-mono-num text-[10.5px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {countBadge}
                            </span>
                          )}
                        </>
                      )}
                      {sidebarCollapsed && (showModelPending || showConnectOnline) && (
                        <span
                          className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full"
                          style={{
                            background: showConnectOnline
                              ? "var(--semantic-success)"
                              : "var(--semantic-warning)"
                          }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>

        {/* 侧栏底部紧凑两行锚点：防录屏状态 + [?] 快捷键速查气泡 + 三态外观切换 */}
        <div
          className="relative shrink-0 border-t p-2.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {openPopover === "shortcuts" && (
            <div
              className="glass-popover absolute bottom-[calc(100%+8px)] left-2.5 z-40 w-[280px] rounded-xl p-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="flex items-center justify-between border-b pb-2 text-[12px] font-semibold"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <span>全局快捷键速查</span>
                <button
                  type="button"
                  onClick={() => setOpenPopover(null)}
                  className="btn-ghost flex h-5 w-5 items-center justify-center rounded"
                >
                  <X size={12} />
                </button>
              </div>
              <div className="mt-2 space-y-1.5">
                {shortcutItems.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between gap-2 text-[11.5px]"
                  >
                    <span style={{ color: "var(--text-secondary)" }}>{item.label}</span>
                    <kbd
                      className="shrink-0 rounded border px-1.5 py-0.5 font-mono-num text-[10.5px]"
                      style={{
                        background: "var(--bg-surface-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)"
                      }}
                    >
                      {item.key}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          )}

          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => setNav("settings")}
                title={hudProtected ? "防录屏保护已开启" : "防录屏保护已关闭"}
                className="btn-ghost flex h-8 w-8 items-center justify-center rounded-lg"
              >
                {hudProtected ? (
                  <Shield size={14} style={{ color: "var(--semantic-success)" }} />
                ) : (
                  <ShieldAlert size={14} style={{ color: "var(--semantic-warning)" }} />
                )}
              </button>
              <button
                type="button"
                onClick={() => setOpenPopover((v) => (v === "shortcuts" ? null : "shortcuts"))}
                title="查看全局快捷键"
                className="btn-ghost flex h-8 w-8 items-center justify-center rounded-lg"
              >
                <HelpCircle size={14} />
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleThemeSwitch(
                    themeMode === "dark" ? "light" : themeMode === "light" ? "system" : "dark"
                  )
                }
                title={`切换外观（当前：${themeMode === "dark" ? "深色" : themeMode === "light" ? "浅色" : "跟随系统"}）`}
                className="btn-ghost flex h-8 w-8 items-center justify-center rounded-lg"
              >
                {themeMode === "dark" ? (
                  <Moon size={13.5} />
                ) : themeMode === "light" ? (
                  <Sun size={13.5} />
                ) : (
                  <Monitor size={13.5} />
                )}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-1.5 px-1 text-[11.5px]">
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  {hudProtected ? (
                    <Shield size={13} className="shrink-0" style={{ color: "var(--semantic-success)" }} />
                  ) : (
                    <ShieldAlert size={13} className="shrink-0" style={{ color: "var(--semantic-warning)" }} />
                  )}
                  <span
                    className="truncate"
                    style={{
                      color: hudProtected ? "var(--text-secondary)" : "var(--semantic-warning)"
                    }}
                  >
                    {hudProtected ? "防录屏 · 已保护" : "防录屏 · 未保护"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setOpenPopover((v) => (v === "shortcuts" ? null : "shortcuts"))}
                  className="btn-ghost flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                  title="查看完整全局快捷键"
                >
                  <HelpCircle size={13} />
                </button>
              </div>

              {/* 静谧三态外观切换 */}
              <div
                className="grid grid-cols-3 gap-0.5 rounded-lg border p-0.5"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)"
                }}
              >
                {(
                  [
                    { key: "dark", label: "深色", icon: Moon },
                    { key: "light", label: "浅色", icon: Sun },
                    { key: "system", label: "系统", icon: Monitor }
                  ] as const
                ).map(({ key, label, icon: Icon }) => {
                  const active = themeMode === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => void handleThemeSwitch(key)}
                      className="flex h-6 items-center justify-center gap-1 rounded-md text-[11px] font-medium transition-colors"
                      style={{
                        background: active ? "var(--sidebar-accent)" : "transparent",
                        color: active ? "var(--sidebar-accent-fg)" : "var(--text-muted)"
                      }}
                    >
                      <Icon size={11} />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* 右侧沉静工作区：48px 极简语境顶栏（≤ 4 视觉单元）+ 主画布 */}
      <div className="flex min-w-0 flex-1 flex-col" style={{ background: "var(--bg-canvas)" }}>
        <header
          data-tauri-drag-region
          className="flex h-[48px] shrink-0 items-center justify-between gap-3 border-b px-4"
          style={{
            borderColor: "var(--border-subtle)",
            background: "var(--bg-canvas)",
            paddingLeft: sidebarCollapsed && isMac ? "20px" : "16px"
          }}
        >
          {/* 左侧核心 2 胶囊：统一三模式切换 + 环境与独立插件/手机状态微胶囊 */}
          <div className="flex min-w-0 items-center gap-2">
            {/* 单元 1A：桌面/浮窗/插件统一三模式切换胶囊（M11 F-48） */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setOpenPopover((v) => (v === "mode" ? null : "mode"))}
                className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-colors"
                style={{
                  background: currentModeMeta.bg,
                  borderColor: "transparent",
                  color: currentModeMeta.color
                }}
                title="点击一步切换桌面端、浮窗与在线扩展的识题策略（仅题库 / 混合 / 纯大模型）"
              >
                <Zap size={11.5} />
                <span>{currentModeMeta.short}</span>
                <ChevronDown size={11} className="opacity-75" />
              </button>

              {openPopover === "mode" && (
                <div
                  className="glass-popover absolute left-0 top-[38px] z-40 w-[288px] space-y-1.5 rounded-xl p-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between px-1 pb-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    <span>全局识题策略（桌面 · 浮窗 · 扩展同步）</span>
                  </div>
                  {(["bank_only", "hybrid", "model_only"] as SolveMode[]).map((m) => {
                    const meta = SOLVE_MODE_META[m];
                    const active = effectiveSolveMode === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => void handleSwitchSolveMode(m)}
                        className="flex w-full flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-colors"
                        style={{
                          background: active ? meta.bg : "var(--bg-surface-elevated)",
                          borderColor: active ? meta.color : "transparent"
                        }}
                      >
                        <div className="flex w-full items-center justify-between">
                          <span
                            className="text-[12px] font-semibold"
                            style={{ color: active ? meta.color : "var(--text-primary)" }}
                          >
                            {meta.label}
                          </span>
                          {active && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[9.5px] font-semibold"
                              style={{ background: "var(--bg-surface)", color: meta.color }}
                            >
                              生效中
                            </span>
                          )}
                        </div>
                        <span className="mt-0.5 text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                          {meta.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 单元 1B：合并后的「当前环境与独立插件/手机状态微胶囊」（彻底告别模糊协同 N） */}
            <div className="relative min-w-0">
              <button
                type="button"
                onClick={() => {
                  setOpenPopover((v) => (v === "env" ? null : "env"));
                  if (!modelReady && banks.length === 0) setEnvTab("models");
                  else if (enabledBanksCount > 0 && !modelReady) setEnvTab("banks");
                }}
                className="flex max-w-[340px] items-center gap-2 rounded-full border px-3 py-1 text-[11.5px] font-medium transition-colors"
                style={{
                  background: anySolverReady ? "var(--bg-surface)" : "var(--semantic-warning-soft)",
                  borderColor: anySolverReady ? "var(--border-subtle)" : "transparent",
                  color: anySolverReady ? "var(--text-primary)" : "var(--semantic-warning)"
                }}
                title="点击快速管理生效题库、主/备模型与手机/插件独立状态"
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    background: anySolverReady ? "var(--semantic-success)" : "var(--semantic-warning)"
                  }}
                />
                <span className="truncate font-mono-num">{envSummaryText}</span>
                {/* 独立插件状态点 */}
                <span
                  className="hidden shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] sm:inline-flex"
                  style={{
                    background:
                      extConnectionState === "online"
                        ? "var(--semantic-success-soft)"
                        : extConnectionState === "standby"
                          ? "var(--accent-soft)"
                          : extConnectionState === "revoked"
                            ? "var(--semantic-warning-soft)"
                            : "var(--bg-surface-elevated)",
                    color:
                      extConnectionState === "online"
                        ? "var(--semantic-success)"
                        : extConnectionState === "standby"
                          ? "var(--accent-primary)"
                          : extConnectionState === "revoked"
                            ? "var(--semantic-warning)"
                            : "var(--text-muted)"
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      background:
                        extConnectionState === "online"
                          ? "var(--semantic-success)"
                          : extConnectionState === "standby"
                            ? "var(--accent-primary)"
                            : extConnectionState === "revoked"
                              ? "var(--semantic-warning)"
                              : "var(--border-strong)"
                    }}
                  />
                  <span>
                    {extConnectionState === "online"
                      ? "插件在线"
                      : extConnectionState === "standby"
                        ? "插件待机"
                        : extConnectionState === "revoked"
                          ? "插件失效"
                          : "插件"}
                  </span>
                </span>
                {/* 独立手机状态点 */}
                {phoneOnlineCount > 0 && (
                  <span
                    className="hidden shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-mono-num text-[10px] md:inline-flex"
                    style={{
                      background: "var(--semantic-success-soft)",
                      color: "var(--semantic-success)"
                    }}
                  >
                    <Smartphone size={10} />
                    <span>{phoneOnlineCount}</span>
                  </span>
                )}
                <ChevronDown size={11.5} className="shrink-0 opacity-70" />
              </button>

              {openPopover === "env" && (
                <div
                  className="glass-popover absolute left-0 top-[38px] z-40 w-[356px] rounded-xl p-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* 浮层内三区分段切换 */}
                  <div
                    className="grid grid-cols-3 gap-1 rounded-lg border p-0.5"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-subtle)"
                    }}
                  >
                    {(
                      [
                        { key: "models", label: "模型与档位" },
                        { key: "banks", label: `题库 (${enabledBanksCount}/${banks.length})` },
                        { key: "connect", label: "插件与手机" }
                      ] as const
                    ).map((t) => {
                    const active = envTab === t.key;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => setEnvTab(t.key)}
                        className="rounded-md py-1 text-[11px] font-medium transition-colors"
                        style={{
                          background: active ? "var(--bg-surface)" : "transparent",
                          color: active ? "var(--text-primary)" : "var(--text-muted)"
                        }}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>

                {/* Tab 1: 模型与档位 */}
                {envTab === "models" && (
                  <div className="mt-2.5 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span style={{ color: "var(--text-muted)" }}>思考强度与备线容灾</span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => void handleQuickToggleBackup()}
                          className="font-medium"
                          style={{
                            color: activeRoute?.backupEnabled
                              ? "var(--semantic-success)"
                              : "var(--text-secondary)"
                          }}
                        >
                          备线：{activeRoute?.backupEnabled ? "开" : "关"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenPopover(null);
                            setNav("models");
                          }}
                          style={{ color: "var(--accent-primary)" }}
                        >
                          模型中心 ↗
                        </button>
                      </div>
                    </div>

                    <div
                      className="grid grid-cols-7 gap-0.5 rounded-lg border p-0.5"
                      style={{
                        background: "var(--bg-surface-elevated)",
                        borderColor: "var(--border-subtle)"
                      }}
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

                    <div className="max-h-52 space-y-1 overflow-y-auto pr-0.5">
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
                              setOpenPopover(null);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11.5px] transition-colors"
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
                                    background: item.hasKey
                                      ? "var(--semantic-success)"
                                      : "var(--border-strong)"
                                  }}
                                />
                                <span className="truncate font-mono-num font-medium">{item.modelId}</span>
                              </div>
                              <span className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                                {item.providerName}
                                {!item.hasKey ? " · 未配 Key" : ""}
                                {isCurrent ? ` · ${effortLabel(activeRoute?.primary.reasoningEffort)}` : ""}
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

                {/* Tab 2: 生效题库快选 */}
                {envTab === "banks" && (
                  <div className="mt-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span style={{ color: "var(--text-muted)" }}>
                        勾选生效题库（共 {enabledQuestionsCount} 题实时命中）
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenPopover(null);
                          setNav("banks");
                        }}
                        style={{ color: "var(--accent-primary)" }}
                      >
                        题库中心 ↗
                      </button>
                    </div>
                    <div className="max-h-56 space-y-1 overflow-y-auto">
                      {banks.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 py-5 text-center">
                          <span className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                            尚未导入本地题库
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                void handleSeedMockBank();
                                setOpenPopover(null);
                              }}
                              className="btn-primary rounded-lg px-3 py-1 text-[11.5px] font-semibold"
                            >
                              一键写入 4 题示例库
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenPopover(null);
                                setNav("banks");
                              }}
                              className="btn-secondary rounded-lg px-2.5 py-1 text-[11.5px]"
                            >
                              导入文件
                            </button>
                          </div>
                        </div>
                      ) : (
                        banks.map((b) => (
                          <label
                            key={b.id}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[12px]"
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

                {/* Tab 3: 手机扫码 & 插件协同 */}
                {envTab === "connect" && (
                  <div className="mt-2.5 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="flex items-center gap-1.5 font-medium">
                        <Smartphone size={12.5} style={{ color: "var(--accent-primary)" }} />
                        <span>
                          {(receiverStatus?.onlineClients ?? 0) > 0
                            ? `已连接 ${receiverStatus?.onlineClients} 台手机`
                            : receiverStatus?.running
                              ? `:${receiverStatus.port} 等待手机扫码`
                              : "手机接收服务未启动"}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenPopover(null);
                          setNav("connect");
                        }}
                        style={{ color: "var(--accent-primary)" }}
                      >
                        多端协同 ↗
                      </button>
                    </div>

                    <div
                      className="flex flex-col items-center gap-2 rounded-xl border p-3"
                      style={{
                        background: "var(--bg-surface-elevated)",
                        borderColor: "var(--border-subtle)"
                      }}
                    >
                      <div className="flex w-full items-center justify-between text-[10.5px]">
                        <span style={{ color: "var(--text-muted)" }}>
                          {topbarQrTab === "apk" ? "手机扫码下载安装包" : "Android App 扫码直连"}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setTopbarQrTab("pair")}
                            className="rounded px-1.5 py-0.5 font-medium"
                            style={{
                              background: topbarQrTab === "pair" ? "var(--accent-soft)" : "transparent",
                              color: topbarQrTab === "pair" ? "var(--accent-primary)" : "var(--text-muted)"
                            }}
                          >
                            配对
                          </button>
                          <button
                            type="button"
                            onClick={() => setTopbarQrTab("apk")}
                            className="rounded px-1.5 py-0.5 font-medium"
                            style={{
                              background: topbarQrTab === "apk" ? "var(--accent-soft)" : "transparent",
                              color: topbarQrTab === "apk" ? "var(--accent-primary)" : "var(--text-muted)"
                            }}
                          >
                            下 APK
                          </button>
                        </div>
                      </div>

                      <QrCodeSvg
                        value={
                          topbarQrTab === "apk"
                            ? receiverStatus?.apkDownloadUrl || ""
                            : receiverStatus?.qrContent || ""
                        }
                        size={146}
                      />

                      <div className="flex w-full items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!receiverStatus?.running}
                          onClick={() => void ipc.sendReceiverTest()}
                          title={receiverStatus?.running ? "向已连接手机发送一条测试消息" : "接收服务未启动"}
                          className="btn-primary flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold disabled:opacity-45"
                        >
                          <Send size={11} />
                          <span>测试推送</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenPopover(null);
                            setAndroidQrModalOpen(true);
                          }}
                          className="btn-secondary rounded-lg px-2.5 py-1 text-[11px] font-medium"
                        >
                          放大码
                        </button>
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-between border-t pt-2 text-[11.5px]"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <span>
                        浏览器插件：
                        <span
                          className="font-mono-num"
                          style={{
                            color:
                              extConnectionState === "online"
                                ? "var(--semantic-success)"
                                : extConnectionState === "standby"
                                  ? "var(--accent-primary)"
                                  : extConnectionState === "revoked"
                                    ? "var(--semantic-warning)"
                                    : "var(--text-muted)"
                          }}
                        >
                          {extConnectionState === "online"
                            ? `实时在线 (${extOnlineCount} · v${bridgeStatus?.configVersion ?? 1})`
                            : extConnectionState === "standby"
                              ? `已配对 · 休眠待机 (v${bridgeStatus?.configVersion ?? 1})`
                              : extConnectionState === "revoked"
                                ? "授权已吊销"
                                : "尚未配对"}
                        </span>
                      </span>
                      {extConnectionState === "online" || extConnectionState === "standby" ? (
                        <button
                          type="button"
                          onClick={() => {
                            void ipc
                              .syncBridgeNow()
                              .then(setBridgeStatus)
                              .catch((err) => setDiagError(`同步浏览器插件失败：${String(err)}`));
                            setOpenPopover(null);
                          }}
                          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
                          style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
                        >
                          <RefreshCw size={11} />
                          <span>{extConnectionState === "online" ? "立即同步" : "检测唤醒"}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenPopover(null);
                            setNav("connect");
                            setInstallModalOpen(true);
                          }}
                          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
                          style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
                        >
                          <ExternalLink size={11} />
                          <span>安装插件</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
            </div>
          </div>

          {/* 右侧 3 个精简动作：体检 + 浮窗 + 唯一单色主行动胶囊（框选识题 ▾） */}
          <div className="flex shrink-0 items-center gap-1.5">
            {/* 单元 2：体检 Ghost 按钮 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  const nextOpen = openPopover !== "health";
                  setOpenPopover(nextOpen ? "health" : null);
                  if (nextOpen && !healthReport && !healthBusy) {
                    void handleRunHealthCheck(false);
                  }
                }}
                className="btn-ghost flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium"
                title="考前全链路体检（权限 / 防录屏 / 题库 / 主备模型）"
              >
                <Stethoscope size={13} />
                <span>{healthBusy ? "体检中…" : "体检"}</span>
                {healthDotColor && (
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: healthDotColor }} />
                )}
              </button>

              {openPopover === "health" && (
                <div
                  className="glass-popover absolute right-0 top-[36px] z-40 w-[356px] rounded-xl p-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div
                    className="flex items-center justify-between border-b pb-2"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div>
                      <div className="text-[12.5px] font-semibold">考前一键全链路体检</div>
                      <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                        并发校验权限、防录屏、题库与主/备模型识图延迟
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={healthBusy}
                      onClick={() => void handleRunHealthCheck(true)}
                      className="btn-primary flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold disabled:opacity-45"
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
                                      setOpenPopover(null);
                                      setNav("models");
                                    }}
                                    className="shrink-0 font-medium"
                                    style={{ color: "var(--accent-primary)" }}
                                  >
                                    配置 ↗
                                  </button>
                                )}
                              {item.id === "receiver" && item.level !== "ok" && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenPopover(null);
                                    setNav("connect");
                                  }}
                                  className="shrink-0 font-medium"
                                  style={{ color: "var(--accent-primary)" }}
                                >
                                  多端协同 ↗
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div
                        className="flex items-center justify-center gap-1.5 py-6 text-[12px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <AlertTriangle size={13} />
                        <span>点击右上角「全链路测速」开始体检</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 单元 3：浮窗开关 Ghost 按钮 */}
            <button
              type="button"
              onClick={() => void handleToggleHud()}
              className="flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors"
              style={{
                background: hudVisible ? "var(--bg-hover)" : "transparent",
                borderColor: hudVisible ? "var(--border-strong)" : "transparent",
                color: hudVisible ? "var(--text-primary)" : "var(--text-secondary)"
              }}
              title="显示/隐藏独立防录屏浮窗 (⌥⇧6)"
            >
              {hudVisible ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>浮窗</span>
            </button>

            {/* 单元 4：唯一单色高对比主行动胶囊（框选识题 + 下拉拓展菜单） */}
            <div className="relative flex items-center">
              <button
                type="button"
                onClick={() => void handleTriggerCrop("solve", false)}
                className="btn-primary flex h-7 items-center gap-1.5 rounded-l-lg px-3 text-[12px] font-semibold"
                title={`跨屏框选识题 (${isMac ? "⌥⇧2" : "Alt+Shift+2"})`}
              >
                <Crosshair size={12.5} />
                <span>框选识题</span>
              </button>
              <button
                type="button"
                onClick={() => setOpenPopover((v) => (v === "solve" ? null : "solve"))}
                className="btn-primary flex h-7 items-center justify-center rounded-r-lg border-l px-1.5"
                style={{ borderColor: "rgba(128,128,128,0.28)" }}
                title="更多识题与演练方式"
              >
                <ChevronDown size={12} />
              </button>

              {openPopover === "solve" && (
                <div
                  className="glass-popover absolute right-0 top-[36px] z-40 w-[248px] rounded-xl p-1.5 text-[12px]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => void handleTriggerQuickSolve(false)}
                    className="btn-ghost flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="flex items-center gap-2 font-medium" style={{ color: "var(--text-primary)" }}>
                      <Zap size={13} style={{ color: "var(--accent-primary)" }} />
                      <span>{watchState?.hasRegion ? "识别固定监控区" : "全屏立即识题"}</span>
                    </span>
                    <span className="font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                      {isMac ? "⌥⇧1" : "Alt+⇧1"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleTriggerCrop("solve", true)}
                    className="btn-ghost flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                      <Sparkles size={13} style={{ color: "var(--semantic-cache)" }} />
                      <span>强制模型框选（跳过题库）</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleTriggerCrop("watch_region", false)}
                    className="btn-ghost flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                      <Pin size={13} style={{ color: "var(--text-secondary)" }} />
                      <span>{watchState?.hasRegion ? "重新划定监控区" : "划定固定监控区"}</span>
                    </span>
                    <span className="font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                      {isMac ? "⌥⇧R" : "Alt+⇧R"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void handleToggleWatch();
                      setOpenPopover(null);
                    }}
                    className="btn-ghost flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                      <Radio
                        size={13}
                        className={watchState?.enabled ? "animate-pulse" : ""}
                        style={{
                          color: watchState?.enabled ? "var(--semantic-success)" : "var(--text-secondary)"
                        }}
                      />
                      <span>
                        {watchState?.enabled
                          ? "关闭自动监测"
                          : watchState?.hasRegion
                            ? "开启自动监测"
                            : "自动监测（先划定区域）"}
                      </span>
                    </span>
                    <span className="font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                      {isMac ? "⌥⇧5" : "Alt+⇧5"}
                    </span>
                  </button>

                  <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />

                  <button
                    type="button"
                    onClick={() => void handleTriggerSampleSolve(false)}
                    className="btn-ghost flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                      <Play size={12.5} style={{ color: "var(--semantic-success)" }} />
                      <span>演示题图演练（免权限）</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleOpenMockExam()}
                    className="btn-ghost flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left"
                  >
                    <span className="flex items-center gap-2" style={{ color: "var(--text-primary)" }}>
                      <FlaskConical size={12.5} style={{ color: "var(--text-secondary)" }} />
                      <span>打开模拟考场演练窗 ↗</span>
                    </span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* 主内容区（沉静高可读画布） */}
        <main className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
          {diagError && (
            <div
              className="mx-auto mb-4 flex max-w-[1120px] items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-[12px]"
              style={{
                background: "var(--semantic-danger-soft)",
                borderColor: "rgba(255, 123, 123, 0.32)",
                color: "var(--semantic-danger)"
              }}
            >
              <span>{diagError}</span>
              <button
                type="button"
                onClick={() => setDiagError("")}
                className="shrink-0 rounded px-2 py-0.5 text-[11px] hover:opacity-80"
              >
                关闭
              </button>
            </div>
          )}

          {/* 在途模式切换保护轻提示（M11 BUG-018 / AC-M11-02） */}
          {modeToast && (
            <div
              className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-[12px]"
              style={{
                background: "var(--accent-soft)",
                borderColor: "transparent",
                color: "var(--accent-primary)"
              }}
            >
              <span>{modeToast.text}</span>
              <div className="flex items-center gap-2">
                {modeToast.allowAbort && liveSolve && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleCancelSolve();
                      setModeToast(null);
                    }}
                    className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      background: "var(--semantic-danger-soft)",
                      color: "var(--semantic-danger)"
                    }}
                  >
                    立即中止当前请求
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setModeToast(null)}
                  className="text-[11px] opacity-80 hover:opacity-100"
                >
                  关闭
                </button>
              </div>
            </div>
          )}

          {nav === "workspace" && (
            <WorkspacePage
              diag={diag}
              banks={banks}
              providers={providers}
              activeRoute={activeRoute}
              watchState={watchState}
              solveMode={effectiveSolveMode}
              watchNotice={watchNotice}
              extConnectionState={extConnectionState}
              recentRecords={recentRecords}
              totalHistoryCount={totalHistoryCount}
              liveSolve={liveSolve}
              onSwitchSolveMode={handleSwitchSolveMode}
              onTriggerCrop={handleTriggerCrop}
              onTriggerQuickSolve={handleTriggerQuickSolve}
              onTriggerSampleSolve={handleTriggerSampleSolve}
              onOpenMockExam={handleOpenMockExam}
              onSeedMockBank={handleSeedMockBank}
              onCancelSolve={handleCancelSolve}
              onToggleWatch={handleToggleWatch}
              onClearWatchRegion={handleClearWatchRegion}
              onNavigate={(target) => setNav(target)}
              onRecordsChanged={refreshDiagnostics}
            />
          )}

          {nav === "history" && (
            <HistoryPage
              banks={banks}
              providers={providers}
              refreshSignal={historyRefreshSignal}
              latestRecordId={recentRecords[0]?.id || ""}
              initialRecordId={focusedHistoryId}
              onNavigate={(target) => setNav(target)}
              onSeedMockBank={handleSeedMockBank}
              onTriggerCrop={() => void handleTriggerCrop("solve", false)}
              onTriggerSampleSolve={() => void handleTriggerSampleSolve(false)}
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
              onNavigateWorkspace={() => setNav("workspace")}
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
              onRefreshBridge={() => refreshBridge(true)}
            />
          )}

          {nav === "settings" && (
            <SettingsPage
              diag={diag}
              onRefreshAll={refreshDiagnostics}
              onOpenOnboarding={() => setOnboardingOpen(true)}
              onNavigate={(target) => setNav(target)}
            />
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

      {/* 3 步首次启动引导 Modal */}
      <OnboardingModal
        open={onboardingOpen}
        onClose={(markCompleted) => {
          setOnboardingOpen(false);
          if (markCompleted && isTauriRuntime()) {
            void ipc.setOnboardingCompleted(true).catch(() => {});
          }
        }}
        diag={diag}
        banks={banks}
        providers={providers}
        receiverStatus={receiverStatus}
        onRefresh={refreshDiagnostics}
        onNavigate={(target) => setNav(target)}
        onOpenAndroidQr={() => setAndroidQrModalOpen(true)}
      />
    </div>
  );
}
