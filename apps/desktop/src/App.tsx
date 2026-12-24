import { MODEL_PRICING_PRESETS, PROVIDER_PRESETS, buildQuestionBankIndex, matchSingleQuestion } from "@lucid/shared-core";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Database,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  ScanText,
  Settings,
  Shield,
  ShieldAlert,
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
  type DbSelfTestResult,
  type HealthCheckReport,
  type HudDisplayPayload,
  type OcrProbeResult,
  type ProviderItem,
  type ReasoningEffort,
  type SystemDiagnostics,
  type ThemeMode,
  type VaultRoundtripResult
} from "./lib/ipc";
import { applyDocumentTheme, watchSystemTheme } from "./lib/theme";
import { BanksPage } from "./features/banks/BanksPage";
import { ModelsPage } from "./features/models/ModelsPage";
import { EFFORT_OPTIONS, effortLabel } from "./features/models/helpers";

type NavKey = "workspace" | "history" | "banks" | "models" | "usage" | "settings";

const SAMPLE_BANK = buildQuestionBankIndex([
  {
    id: "m1-demo-bank",
    name: "M1 探针内置前端题库",
    enabled: true,
    questions: [
      {
        number: "1",
        type: "单选题",
        prompt: "以下关于 CSS 中 flex: 1 说法正确的是（）",
        options: [
          "等价于 flex: 1 1 0%",
          "等价于 flex-grow: 1",
          "等价于 flex: 1 0 auto",
          "无法用于弹性子项"
        ],
        answer: "A"
      }
    ]
  }
]);

const NAV_ITEMS: Array<{ key: NavKey; label: string; badge?: string; icon: typeof Zap }> = [
  { key: "workspace", label: "识题工作台", badge: "M1", icon: Zap },
  { key: "history", label: "识题记录", badge: "M4", icon: History },
  { key: "banks", label: "题库中心", badge: "M2", icon: BookOpen },
  { key: "models", label: "模型与路由", badge: "M3", icon: Cpu },
  { key: "usage", label: "用量统计", badge: "M5", icon: BarChart3 },
  { key: "settings", label: "设置与生态", icon: Settings }
];

export default function App() {
  const [nav, setNav] = useState<NavKey>("workspace");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const themeRef = useRef<ThemeMode>("system");

  const [diag, setDiag] = useState<SystemDiagnostics | null>(null);
  const [diagError, setDiagError] = useState<string>("");
  const [banks, setBanks] = useState<BankSummary[]>([]);
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [activeRoute, setActiveRoute] = useState<ActiveRouteConfig | null>(null);
  const [bankMenuOpen, setBankMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [healthMenuOpen, setHealthMenuOpen] = useState(false);
  const [healthReport, setHealthReport] = useState<HealthCheckReport | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [dbTest, setDbTest] = useState<DbSelfTestResult | null>(null);
  const [vaultTest, setVaultTest] = useState<VaultRoundtripResult | null>(null);
  const [ocrResult, setOcrResult] = useState<OcrProbeResult | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [matcherProbeText, setMatcherProbeText] = useState<string>("");

  const isMac = useMemo(() => (diag?.os ?? (navigator.platform.toLowerCase().includes("mac") ? "macos" : "windows")) === "macos", [diag]);

  const refreshBanks = async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await ipc.listBanks();
      setBanks(list);
    } catch {
      // ignore during preview
    }
  };

  const refreshDiagnostics = async () => {
    if (!isTauriRuntime()) return;
    try {
      const [next, bankList, providerList, routeCfg] = await Promise.all([
        ipc.getDiagnostics(),
        ipc.listBanks(),
        ipc.listProviders(),
        ipc.getActiveRoute()
      ]);
      setDiag(next);
      setBanks(bankList);
      setProviders(providerList);
      setActiveRoute(routeCfg);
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

  useEffect(() => {
    applyDocumentTheme(themeRef.current);
    const stopWatch = watchSystemTheme(() => themeRef.current);
    void refreshDiagnostics();

    if (!isTauriRuntime()) return stopWatch;
    let unlistenHud: (() => void) | undefined;
    let unlistenTheme: (() => void) | undefined;
    void ipc.onHudState((snap) => {
      setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
    }).then((fn) => {
      unlistenHud = fn;
    });
    void ipc.onThemeChanged((mode) => {
      themeRef.current = mode;
      setThemeMode(mode);
      applyDocumentTheme(mode);
    }).then((fn) => {
      unlistenTheme = fn;
    });
    return () => {
      stopWatch();
      unlistenHud?.();
      unlistenTheme?.();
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

  const handleToggleProtection = async () => {
    if (!isTauriRuntime() || !diag) return;
    const snap = await ipc.setHudProtection(!diag.hud.sharingProtected);
    setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
  };

  const handlePushSampleToHud = async (variant: "bank" | "multi") => {
    if (!isTauriRuntime()) return;
    const payload: HudDisplayPayload =
      variant === "bank"
        ? {
            status: "done",
            answer: "A（单选）",
            qtype: "单选题",
            sourceLabel: "本地题库 · 0 Token",
            model: "本地题库",
            reason: "命中内置前端题库标准答案：CSS 中 flex: 1 展开为 flex-grow: 1, flex-shrink: 1, flex-basis: 0%。",
            question: "1. 以下关于 CSS 中 flex: 1 说法正确的是（）\nA. 等价于 flex: 1 1 0%\nB. 等价于 flex-grow: 1",
            latencyMs: 18,
            timestamp: Date.now()
          }
        : {
            status: "done",
            answer: "1:C  2:ABD  3:A对",
            qtype: "同屏多题(3道)",
            sourceLabel: "题库 + 模型混合",
            model: "题库+qwen3-vl-plus",
            reason: "1: 命中本地题库（选项换序已重映射 C）\n2: 命中本地题库（ES2015 不含 BigInt）\n3: 模型补齐（let/const 存在 TDZ）",
            question: "同屏 3 题演示：单选 + 多选 + 判断混合合并展示",
            latencyMs: 1420,
            timestamp: Date.now()
          };
    const snap = await ipc.pushHudPayload(payload, true);
    setDiag((prev) => (prev ? { ...prev, hud: snap } : prev));
  };

  const handleRunOcrProbe = async (captureRealScreen = false) => {
    if (!isTauriRuntime()) return;
    setOcrBusy(true);
    setMatcherProbeText("");
    try {
      const res = captureRealScreen ? await ipc.captureScreenAndOcr() : await ipc.runSampleOcrProbe();
      setOcrResult(res);

      // 若为测试题图，优先查询用户已启用的真实 SQLite 题库，未导入时回退演示题库
      if (res.ok && !captureRealScreen && res.lines.length >= 2) {
        const stemLine = res.lines[0]?.text || "";
        const optLines = res.lines.slice(1).map((line, i) => {
          const m = line.text.match(/^([A-F])\s*[.、:：)\s]\s*(.+)$/i);
          return {
            letter: m ? m[1].toUpperCase() : String.fromCharCode(65 + i),
            text: m ? m[2].trim() : line.text.trim()
          };
        });
        const liveMatched = await ipc.matchLiveBank(
          { pageNumber: 1, type: "单选题", stem: stemLine, options: optLines },
          { ocrTolerance: true }
        );
        if (liveMatched.status === "hit" && liveMatched.mapped) {
          setMatcherProbeText(
            `真实 SQLite 题库命中：${liveMatched.mapped.singleAnswerOnly}（来自「${liveMatched.bankName}」，0 Token）`
          );
        } else {
          const matched = matchSingleQuestion(
            SAMPLE_BANK,
            { pageNumber: 1, type: "单选题", stem: stemLine, options: optLines },
            { ocrTolerance: true }
          );
          if (matched.status === "hit" && matched.mapped) {
            setMatcherProbeText(`内置演示题库命中：${matched.mapped.singleAnswerOnly}（来自「${matched.bankName}」，0 Token）`);
          } else {
            setMatcherProbeText(`OCR 已提取 ${res.lines.length} 行，匹配状态：${matched.status} (${matched.reason || ""})`);
          }
        }
      }
    } finally {
      setOcrBusy(false);
    }
  };

  const handleRunDbSelfTest = async () => {
    if (!isTauriRuntime()) return;
    const res = await ipc.runDbSelfTest();
    setDbTest(res);
    await refreshDiagnostics();
  };

  const handleRunVaultProbe = async () => {
    if (!isTauriRuntime()) return;
    const res = await ipc.testVaultRoundtrip();
    setVaultTest(res);
  };

  const hudProtected = diag?.hud.sharingProtected ?? true;
  const hudVisible = diag?.hud.visible ?? false;
  const sharingReadback = diag?.hud.actualSharingType;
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

  const openTopMenu = (which: "bank" | "model" | "health") => {
    setBankMenuOpen(which === "bank" ? (v) => !v : false);
    setModelMenuOpen(which === "model" ? (v) => !v : false);
    setHealthMenuOpen(which === "health" ? (v) => !v : false);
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
        className="glass-shell flex h-[48px] shrink-0 items-center justify-between border-b px-3"
        style={{
          borderColor: "var(--border-subtle)",
          paddingLeft: isMac ? "82px" : "14px"
        }}
      >
        <div data-tauri-drag-region className="flex items-center gap-2.5">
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

          <div data-tauri-drag-region className="flex items-center gap-2">
            <span className="text-[13.5px] font-semibold tracking-tight">知微 · Lucid</span>
            <span
              className="rounded-full border px-2 py-0.5 text-[10.5px] font-medium font-mono-num"
              style={{
                background: "var(--accent-soft)",
                borderColor: "transparent",
                color: "var(--accent-primary)"
              }}
            >
              M3 Desktop
            </span>
          </div>
        </div>

        {/* 顶栏右侧快捷状态与动作 */}
        <div className="relative flex items-center gap-2">
          {/* 全局题库速选胶囊 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => openTopMenu("bank")}
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
              style={{
                background: enabledBanksCount > 0 ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color: enabledBanksCount > 0 ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              <BookOpen size={12} />
              <span>
                {banks.length === 0
                  ? "未导入题库"
                  : `题库: ${enabledBanksCount}/${banks.length} (${enabledQuestionsCount}题)`}
              </span>
              <ChevronDown size={11} />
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
              className="flex max-w-[240px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
              style={{
                background: activePrimaryProvider?.hasKey
                  ? "var(--bg-surface)"
                  : "var(--semantic-warning-soft)",
                borderColor: "var(--border-subtle)",
                color: activePrimaryProvider?.hasKey ? "var(--text-primary)" : "var(--semantic-warning)"
              }}
              title="点击快速切换主模型、思考档位与备线状态"
            >
              <Cpu size={12} style={{ color: "var(--accent-primary)" }} className="shrink-0" />
              <span className="truncate font-mono-num">
                {activeRoute?.primary.modelId || "未选模型"}
              </span>
              <span
                className="shrink-0 rounded px-1 text-[10px]"
                style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
              >
                {effortLabel(activeRoute?.primary.reasoningEffort)}
              </span>
              {activeRoute?.backupEnabled && (
                <span
                  className="hidden h-1.5 w-1.5 shrink-0 rounded-full sm:inline-block"
                  style={{ background: "var(--semantic-success)" }}
                  title="备线容灾已就绪"
                />
              )}
              <ChevronDown size={11} className="shrink-0" />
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

                {/* 思考档位速切 */}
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

                {/* 视觉模型快捷列表 */}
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

          {/* 考前一键体检指示灯胶囊 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                openTopMenu("health");
                if (!healthReport && !healthBusy) {
                  void handleRunHealthCheck(false);
                }
              }}
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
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
              <Stethoscope size={12} />
              <span>
                {healthBusy
                  ? "体检中…"
                  : healthReport?.overall === "ok"
                    ? "体检正常"
                    : healthReport?.overall === "warn"
                      ? "体检待优化"
                      : healthReport?.overall === "error"
                        ? "体检告警"
                        : "考前体检"}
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
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ background: color }}
                              />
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

          <div
            className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] lg:flex"
            style={{
              background: hudProtected ? "var(--semantic-success-soft)" : "var(--semantic-warning-soft)",
              borderColor: "var(--border-subtle)",
              color: hudProtected ? "var(--semantic-success)" : "var(--semantic-warning)"
            }}
          >
            {hudProtected ? <Shield size={12} /> : <ShieldAlert size={12} />}
            <span>{hudProtected ? "浮窗防录屏已开启" : "防录屏未启用"}</span>
          </div>

          <button
            type="button"
            onClick={handleToggleHud}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-all"
            style={{
              background: hudVisible ? "var(--accent-primary)" : "var(--bg-surface)",
              borderColor: hudVisible ? "transparent" : "var(--border-strong)",
              color: hudVisible ? "#ffffff" : "var(--text-primary)"
            }}
          >
            {hudVisible ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>{hudVisible ? "隐藏浮窗" : "显示防录屏浮窗"}</span>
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
                  onClick={() => handleThemeSwitch(key)}
                  title={title}
                  className="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
                  style={{
                    background: active ? "var(--bg-surface)" : "transparent",
                    color: active ? "var(--text-primary)" : "var(--text-muted)",
                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none"
                  }}
                >
                  <Icon size={12.5} />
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
                      {(key === "banks" ? `${banks.length}` : badge) && (
                        <span
                          className="ml-auto rounded px-1.5 py-0.5 text-[10px] font-mono-num"
                          style={{
                            background: active ? "var(--bg-surface)" : "var(--bg-surface-elevated)",
                            color: "var(--text-muted)"
                          }}
                        >
                          {key === "banks" ? banks.length : badge}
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
                <span>底座状态</span>
                <span className="font-mono-num" style={{ color: "var(--semantic-success)" }}>
                  {diag ? `${diag.db.journalMode.toUpperCase()} OK` : "预览模式"}
                </span>
              </div>
              <p className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                {diag?.hud.registeredShortcuts.length
                  ? diag.hud.registeredShortcuts.join(" · ")
                  : "快捷键就绪"}
              </p>
            </div>
          )}
        </aside>

        {/* 主内容区（Codex 高信噪比实底画布） */}
        <main
          className="min-w-0 flex-1 overflow-y-auto p-6"
          style={{ background: "var(--bg-canvas)" }}
        >
          {nav === "workspace" && (
            <div className="mx-auto flex max-w-[980px] flex-col gap-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-[19px] font-semibold tracking-tight">
                    M1 架构底座与核心探针工作台
                  </h1>
                  <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
                    验证 Tauri v2 + Rust 原生防录屏非激活浮窗、Apple Vision 零体积中文 OCR、SQLite WAL/FTS5 与 Keychain 安全存储。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={refreshDiagnostics}
                  className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                >
                  刷新实时状态
                </button>
              </div>

              {diagError && (
                <div
                  className="rounded-xl border px-3.5 py-2.5 text-[12.5px]"
                  style={{
                    background: "var(--semantic-danger-soft)",
                    borderColor: "var(--semantic-danger)",
                    color: "var(--semantic-danger)"
                  }}
                >
                  诊断读取异常：{diagError}
                </div>
              )}

              {/* 顶部四联 KPI 状态条（Codex 风格高对比等宽数字） */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <MetricCard
                  label="SQLite 核心表"
                  value={diag ? `${diag.db.tableCount} 张` : "—"}
                  sub={diag ? `v${diag.db.sqliteVersion} · ${diag.db.journalMode.toUpperCase()}` : "等待连接 Rust 后端"}
                  tone="accent"
                />
                <MetricCard
                  label="内置供应商预设"
                  value={diag ? `${diag.db.providerCount} 家` : `${Object.keys(PROVIDER_PRESETS).length} 家`}
                  sub={`含 ${MODEL_PRICING_PRESETS.length} 组参考单价`}
                  tone="cache"
                />
                <MetricCard
                  label="浮窗防录屏校验"
                  value={sharingReadback === 0 ? "sharingType=0" : sharingReadback === 1 ? "未排除" : "就绪"}
                  sub={sharingReadback === 0 ? "NSWindowSharingNone 已生效" : "点击下方显隐并切换校验"}
                  tone={sharingReadback === 0 ? "success" : "warning"}
                />
                <MetricCard
                  label="屏幕录制权限"
                  value={diag?.screenPermission.granted ? "已授权" : "待授权"}
                  sub={diag?.os === "macos" ? "CGPreflightScreenCaptureAccess" : "Windows 桌面截屏"}
                  tone={diag?.screenPermission.granted ? "success" : "warning"}
                />
              </div>

              {/* 双列探针卡片 */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* 探针 1：防录屏非激活浮窗 */}
                <section className="codex-card flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Shield size={16} style={{ color: "var(--semantic-success)" }} />
                      <h2 className="text-[14px] font-semibold">1. 防录屏非激活浮窗（Stealth HUD）</h2>
                    </div>
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-mono-num"
                      style={{
                        background: hudVisible ? "var(--semantic-success-soft)" : "var(--bg-surface-elevated)",
                        color: hudVisible ? "var(--semantic-success)" : "var(--text-muted)"
                      }}
                    >
                      {hudVisible ? "已显示" : "隐藏中"}
                    </span>
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    在 macOS 上通过动态派生不抢焦点窗口（<code className="font-mono-num">canBecomeKey=NO</code>）与{" "}
                    <code className="font-mono-num">sharingType = .none</code> 实现系统级录屏透明隐身，点击复制/切模式不触发考场失焦。
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <ActionBtn primary onClick={() => handlePushSampleToHud("bank")}>
                      推送「本地题库秒出」至浮窗
                    </ActionBtn>
                    <ActionBtn onClick={() => handlePushSampleToHud("multi")}>
                      推送「同屏多题混合」
                    </ActionBtn>
                    <ActionBtn onClick={handleToggleProtection}>
                      {hudProtected ? "测试关闭防录屏" : "重新开启防录屏"}
                    </ActionBtn>
                    <ActionBtn onClick={() => ipc.toggleBoss()}>
                      测试一键老板键 ({isMac ? "⌥⇧3" : "Alt+Shift+3"})
                    </ActionBtn>
                  </div>
                </section>

                {/* 探针 2：系统原生零体积 OCR */}
                <section className="codex-card flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <ScanText size={16} style={{ color: "var(--accent-primary)" }} />
                      <h2 className="text-[14px] font-semibold">2. 零体积系统原生 OCR（Vision）</h2>
                    </div>
                    {ocrResult && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-mono-num"
                        style={{
                          background: ocrResult.ok ? "var(--semantic-success-soft)" : "var(--semantic-danger-soft)",
                          color: ocrResult.ok ? "var(--semantic-success)" : "var(--semantic-danger)"
                        }}
                      >
                        {ocrResult.ok ? `${ocrResult.latencyMs}ms · ${ocrResult.lines.length}行` : "失败"}
                      </span>
                    )}
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    零增量包体直调 Apple <code className="font-mono-num">VNRecognizeTextRequest</code>（zh-Hans + en-US）。无需权限即可先用离屏渲染中文考题图验证端到端 OCR + 本地题库匹配。
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <ActionBtn primary disabled={ocrBusy} onClick={() => handleRunOcrProbe(false)}>
                      <Play size={12} />
                      <span>{ocrBusy ? "识别中…" : "运行原生中文 OCR + 题库联调"}</span>
                    </ActionBtn>
                    <ActionBtn disabled={ocrBusy} onClick={() => handleRunOcrProbe(true)}>
                      实屏截取并 OCR
                    </ActionBtn>
                    {!diag?.screenPermission.granted && isMac && (
                      <ActionBtn onClick={() => ipc.openScreenCaptureSettings()}>
                        打开录屏授权页
                      </ActionBtn>
                    )}
                  </div>

                  {ocrResult && (
                    <div
                      className="mt-1 rounded-lg border p-2.5 text-[12px]"
                      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
                    >
                      {ocrResult.ok ? (
                        <>
                          {matcherProbeText && (
                            <div
                              className="mb-2 flex items-center gap-1.5 rounded-md px-2 py-1 font-medium"
                              style={{ background: "var(--semantic-success-soft)", color: "var(--semantic-success)" }}
                            >
                              <CheckCircle2 size={13} />
                              <span>{matcherProbeText}</span>
                            </div>
                          )}
                          <pre
                            className="max-h-28 overflow-y-auto whitespace-pre-wrap font-mono-num text-[11.5px]"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {ocrResult.fullText}
                          </pre>
                        </>
                      ) : (
                        <div style={{ color: "var(--semantic-danger)" }}>{ocrResult.error}</div>
                      )}
                    </div>
                  )}
                </section>

                {/* 探针 3：SQLite WAL + FTS5 trigram 中文检索 */}
                <section className="codex-card flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Database size={16} style={{ color: "var(--semantic-cache)" }} />
                      <h2 className="text-[14px] font-semibold">3. SQLite WAL + FTS5 中文底座</h2>
                    </div>
                    {dbTest && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-mono-num"
                        style={{
                          background: dbTest.ok ? "var(--semantic-success-soft)" : "var(--semantic-danger-soft)",
                          color: dbTest.ok ? "var(--semantic-success)" : "var(--semantic-danger)"
                        }}
                      >
                        {dbTest.ok ? `通过 · ${dbTest.elapsedMs}ms` : "异常"}
                      </span>
                    )}
                  </div>
                  <p className="break-all font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {diag?.db.path || "应用数据目录/lucid.db"}
                  </p>
                  <div className="flex items-center gap-2">
                    <ActionBtn onClick={handleRunDbSelfTest}>运行 WAL + FTS5 中文自检</ActionBtn>
                    {dbTest && (
                      <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                        trigram命中 {dbTest.ftsTrigramHits} · 短词命中 {dbTest.shortKeywordHits}
                      </span>
                    )}
                  </div>
                </section>

                {/* 探针 4：Keychain 系统钥匙串加密存储 */}
                <section className="codex-card flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <KeyRound size={16} style={{ color: "var(--semantic-warning)" }} />
                      <h2 className="text-[14px] font-semibold">4. Keyring 系统钥匙串密钥库</h2>
                    </div>
                    {vaultTest && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-mono-num"
                        style={{
                          background: vaultTest.ok ? "var(--semantic-success-soft)" : "var(--semantic-danger-soft)",
                          color: vaultTest.ok ? "var(--semantic-success)" : "var(--semantic-danger)"
                        }}
                      >
                        {vaultTest.ok ? "读写闭环通过" : "失败"}
                      </span>
                    )}
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    API Key 严禁明文写入 SQLite 或配置文件，写入 macOS Keychain / Windows Credential Manager 后仅返回掩码预览。
                  </p>
                  <div className="flex items-center gap-2">
                    <ActionBtn onClick={handleRunVaultProbe}>测试 Keyring 写入/读回/清理</ActionBtn>
                    {vaultTest && (
                      <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                        {vaultTest.ok ? `${vaultTest.maskedPreview} (已清理)` : vaultTest.error}
                      </span>
                    )}
                  </div>
                </section>
              </div>
            </div>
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

          {nav !== "workspace" && nav !== "banks" && nav !== "models" && (
            <div className="mx-auto flex max-w-[820px] flex-col gap-4">
              <div className="codex-card flex flex-col gap-2.5 p-6">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} style={{ color: "var(--accent-primary)" }} />
                  <h2 className="text-[16px] font-semibold">
                    {NAV_ITEMS.find((i) => i.key === nav)?.label}
                  </h2>
                </div>
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  M1 阶段已完成底层 SQLite 表结构（9 张核心表 + FTS5 索引）、Keyring 钥匙串与共享核心库{" "}
                  <code className="font-mono-num">@lucid/shared-core</code>。该模块将按{" "}
                  <code className="font-mono-num">prompt/03-Tech-开发文档.md</code> 既定里程碑逐步点亮：
                </p>
                <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <RoadmapPill stage="M2" title="题库中心" desc="Excel/CSV/JSON 导入校验、多题库独立启停与刷题复习" />
                  <RoadmapPill stage="M3" title="模型与路由" desc="自定义供应商/模型池、主备容灾流式识图与单价配置" />
                  <RoadmapPill stage="M4" title="识题闭环与记录" desc="跨屏框选遮罩、三级流水线、全量记录与错题本" />
                  <RoadmapPill stage="M5" title="CC Switch 用量面板" desc="四联 KPI、缓存占比条、热力图高峰轴与万级日志虚拟表" />
                </div>
                <div className="mt-2 flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
                  <Activity size={13} />
                  <span>当前已就绪底座：SQLite WAL · Keyring · Vision OCR · Stealth HUD</span>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function MetricCard({
  label,
  value,
  sub,
  tone
}: {
  label: string;
  value: string;
  sub: string;
  tone: "accent" | "success" | "warning" | "cache";
}) {
  const colorMap = {
    accent: "var(--accent-primary)",
    success: "var(--semantic-success)",
    warning: "var(--semantic-warning)",
    cache: "var(--semantic-cache)"
  };
  return (
    <div className="codex-card flex flex-col gap-1 p-3.5">
      <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
        {label}
      </span>
      <span className="font-mono-num text-[20px] font-bold tracking-tight" style={{ color: colorMap[tone] }}>
        {value}
      </span>
      <span className="truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
        {sub}
      </span>
    </div>
  );
}

function ActionBtn({
  children,
  onClick,
  primary,
  disabled
}: {
  children: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-opacity disabled:opacity-50"
      style={{
        background: primary ? "var(--accent-primary)" : "var(--bg-surface-elevated)",
        borderColor: primary ? "transparent" : "var(--border-strong)",
        color: primary ? "#ffffff" : "var(--text-primary)"
      }}
    >
      {children}
    </button>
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
