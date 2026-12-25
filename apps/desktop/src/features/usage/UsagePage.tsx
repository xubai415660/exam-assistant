import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Coins,
  Download,
  HelpCircle,
  Palette,
  RefreshCw,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ApiRequestLogRow,
  type HeatmapPaletteKey,
  type LogCursor,
  type ProviderItem,
  type UsageBreakdownRow,
  type UsageOverview,
  type UsagePreferences,
  type UsageQuery,
  type UsageRangePreset
} from "../../lib/ipc";
import {
  BreakdownRankTable,
  CacheCompositionBar,
  CostBudgetView,
  UsageVisualPanel
} from "./UsageCharts";
import { UsageLogTable } from "./UsageLogTable";
import {
  HEATMAP_PALETTES,
  SCENARIO_LABELS,
  formatCompactTokens,
  formatCost,
  formatExactInt,
  isDarkDocument
} from "./palettes";

type MainViewTab = "overview" | "breakdown" | "cost" | "logs";

export function UsagePage({
  providers,
  onOpenSolveRecord,
  onNavigateModels,
  onNavigateWorkspace
}: {
  providers: ProviderItem[];
  onOpenSolveRecord: (recordId: string) => void;
  onNavigateModels: () => void;
  onNavigateWorkspace?: () => void;
}) {
  const [range, setRange] = useState<UsageRangePreset>("30d");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [scenario, setScenario] = useState<string>("all");
  const [selectedProviders, setSelectedProviders] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("all");
  const [statusGroup, setStatusGroup] = useState<"all" | "2xx" | "4xx" | "5xx" | "timeout">("all");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [mainTab, setMainTab] = useState<MainViewTab>("overview");

  const [overview, setOverview] = useState<UsageOverview | null>(null);
  const [providerBreakdown, setProviderBreakdown] = useState<UsageBreakdownRow[]>([]);
  const [modelBreakdown, setModelBreakdown] = useState<UsageBreakdownRow[]>([]);
  const [logs, setLogs] = useState<ApiRequestLogRow[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [nextCursor, setNextCursor] = useState<LogCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [recalcBusy, setRecalcBusy] = useState(false);

  const [fxOpen, setFxOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [fxInput, setFxInput] = useState("7.2");
  const [banner, setBanner] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  const [dark, setDark] = useState<boolean>(() => isDarkDocument());
  const loadSeqRef = useRef<number>(0);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setDark(isDarkDocument());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  const baseQuery = useMemo<UsageQuery>(
    () => ({
      range,
      startDate: range === "custom" ? customStart || undefined : undefined,
      endDate: range === "custom" ? customEnd || undefined : undefined,
      scenario: scenario !== "all" ? scenario : undefined,
      providerIds: selectedProviders.length > 0 ? selectedProviders : undefined,
      modelId: selectedModel !== "all" ? selectedModel : undefined
    }),
    [range, customStart, customEnd, scenario, selectedProviders, selectedModel]
  );

  const logQuery = useMemo<UsageQuery>(
    () => ({
      ...baseQuery,
      exactDate: selectedDate ?? undefined,
      statusGroup: statusGroup !== "all" ? statusGroup : undefined
    }),
    [baseQuery, selectedDate, statusGroup]
  );

  const loadAll = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const [ov, pb, mb, lp] = await Promise.all([
        ipc.getUsageOverview(baseQuery),
        ipc.getUsageBreakdown(baseQuery, "provider"),
        ipc.getUsageBreakdown(baseQuery, "model"),
        ipc.listUsageLogs(logQuery, null, 120)
      ]);
      if (seq !== loadSeqRef.current) return;
      setOverview(ov);
      setFxInput(String(ov.preferences.fxRateUsdCny));
      setProviderBreakdown(pb);
      setModelBreakdown(mb);
      setLogs(lp.items);
      setTotalLogs(lp.total);
      setNextCursor(lp.nextCursor);
      setHasMore(lp.hasMore);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setBanner({ tone: "err", text: `加载用量统计失败：${String(err)}` });
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [baseQuery, logQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleLoadMoreLogs = async () => {
    if (!isTauriRuntime() || !hasMore || loadingMore || !nextCursor) return;
    setLoadingMore(true);
    try {
      const next = await ipc.listUsageLogs(logQuery, nextCursor, 120);
      setLogs((prev) => [...prev, ...next.items]);
      setNextCursor(next.nextCursor);
      setHasMore(next.hasMore);
    } finally {
      setLoadingMore(false);
    }
  };

  const updatePreferences = async (patch: Partial<UsagePreferences>) => {
    if (!overview || !isTauriRuntime()) return;
    const merged: UsagePreferences = { ...overview.preferences, ...patch };
    try {
      const saved = await ipc.setUsagePreferences(merged);
      setOverview((prev) => (prev ? { ...prev, preferences: saved } : prev));
    } catch (err) {
      setBanner({ tone: "err", text: `保存偏好失败：${String(err)}` });
    }
  };

  const handleRecalculateAll = async () => {
    if (!isTauriRuntime()) return;
    setRecalcBusy(true);
    try {
      const res = await ipc.recalculateUsageCost(null, null);
      await loadAll();
      setBanner({
        tone: "ok",
        text: `已按最新单价表回算 ${res.updatedLogs} 条日志与 ${res.updatedRollups} 条日汇总（耗时 ${res.elapsedMs}ms）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `成本回算失败：${String(err)}` });
    } finally {
      setRecalcBusy(false);
    }
  };

  const handleExport = async (format: "csv" | "json") => {
    if (!isTauriRuntime()) return;
    try {
      const path = await saveDialog({
        title: `导出用量统计报表 (${format.toUpperCase()})`,
        defaultPath: `lucid-usage-${new Date().toISOString().slice(0, 10)}.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }]
      });
      if (!path) return;
      const count = await ipc.exportUsageReport(logQuery, format, path);
      setBanner({ tone: "ok", text: `已导出 ${count} 条明细及汇总报表至 ${path}` });
    } catch (err) {
      setBanner({ tone: "err", text: `导出报表失败：${String(err)}` });
    }
  };

  const toggleProviderChip = (pid: string) => {
    setSelectedModel("all");
    setSelectedProviders((prev) =>
      prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid]
    );
  };

  const currency = overview?.preferences.displayCurrency ?? "CNY";
  const palette = overview?.preferences.heatmapPalette ?? "amethyst";

  const filteredModelOptions = useMemo(() => {
    const all = overview?.availableModels ?? [];
    if (selectedProviders.length === 0) return all;
    return all.filter((m) => selectedProviders.includes(m.providerId));
  }, [overview, selectedProviders]);

  return (
    <div className="mx-auto flex max-w-[1220px] flex-col gap-4">
      {/* 顶栏标题 + 刷新/汇率/外观/导出 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-[19px] font-semibold tracking-tight">用量与成本观测中心</h1>
          {overview && (
            <span
              className="rounded-full border px-2 py-0.5 font-mono-num text-[10.5px]"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-muted)"
              }}
            >
              汇总耗时 {overview.queryElapsedMs}ms
            </span>
          )}
        </div>

        <div className="relative flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll()}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            <span>刷新</span>
          </button>

          <button
            type="button"
            disabled={recalcBusy}
            onClick={() => void handleRecalculateAll()}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
            title="按最新模型单价重算全部历史请求成本与日汇总"
          >
            <RefreshCw size={11.5} className={recalcBusy ? "animate-spin" : ""} />
            <span>{recalcBusy ? "回算中…" : "重算成本"}</span>
          </button>

          {/* 币种与汇率弹出层 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setFxOpen((v) => !v);
                setPaletteOpen(false);
              }}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-mono-num text-[11.5px] font-medium"
              style={{
                background: fxOpen ? "var(--accent-soft)" : "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                color: fxOpen ? "var(--accent-primary)" : "var(--text-primary)"
              }}
            >
              <Coins size={12} />
              <span>
                {currency} · 1$={overview?.preferences.fxRateUsdCny ?? 7.2}¥
              </span>
            </button>

            {fxOpen && (
              <div
                className="glass-hud absolute right-0 top-[36px] z-30 flex w-[264px] flex-col gap-3 rounded-xl p-3"
                style={{ background: "var(--bg-surface)" }}
              >
                <div className="flex items-center justify-between text-[12px] font-semibold">
                  <span>主显示币种与汇率</span>
                  <button
                    type="button"
                    onClick={() => {
                      setFxOpen(false);
                      onNavigateModels();
                    }}
                    className="text-[11px]"
                    style={{ color: "var(--accent-primary)" }}
                  >
                    单价表 ↗
                  </button>
                </div>
                <div
                  className="grid grid-cols-2 gap-1 rounded-lg border p-0.5 text-[11.5px]"
                  style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
                >
                  {(["CNY", "USD"] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => void updatePreferences({ displayCurrency: c })}
                      className="rounded py-1 font-medium"
                      style={{
                        background: currency === c ? "var(--bg-surface)" : "transparent",
                        color: currency === c ? "var(--accent-primary)" : "var(--text-secondary)"
                      }}
                    >
                      {c === "CNY" ? "人民币 (¥)" : "美元 ($)"}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step="0.01"
                    value={fxInput}
                    onChange={(e) => setFxInput(e.target.value)}
                    className="w-full rounded-lg border px-2 py-1 font-mono-num text-[12px]"
                    style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const n = Number(fxInput);
                      if (Number.isFinite(n) && n > 0) {
                        void updatePreferences({ fxRateUsdCny: n });
                        setFxOpen(false);
                      }
                    }}
                    className="btn-primary shrink-0 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                  >
                    应用
                  </button>
                </div>
                <p className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                  修改汇率仅影响后续新请求的快照汇率，不会破坏已落盘的历史账本。
                </p>
              </div>
            )}
          </div>

          {/* 热力图色阶外观自定义 */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setPaletteOpen((v) => !v);
                setFxOpen(false);
              }}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
              style={{
                background: paletteOpen ? "var(--accent-soft)" : "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                color: paletteOpen ? "var(--accent-primary)" : "var(--text-primary)"
              }}
            >
              <Palette size={12} />
              <span>色阶</span>
            </button>

            {paletteOpen && (
              <div
                className="glass-hud absolute right-0 top-[36px] z-30 flex w-[240px] flex-col gap-1.5 rounded-xl p-2.5"
                style={{ background: "var(--bg-surface)" }}
              >
                <div className="px-1 text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                  热力图色阶方案
                </div>
                {(Object.keys(HEATMAP_PALETTES) as HeatmapPaletteKey[]).map((key) => {
                  const p = HEATMAP_PALETTES[key];
                  const swatches = dark ? p.dark.slice(1) : p.light.slice(1);
                  const active = palette === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        void updatePreferences({ heatmapPalette: key });
                        setPaletteOpen(false);
                      }}
                      className="flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[12px]"
                      style={{
                        background: active ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                        borderColor: active ? "var(--accent-primary)" : "transparent"
                      }}
                    >
                      <span className="font-medium">{p.name}</span>
                      <span className="flex items-center gap-1">
                        {swatches.map((hex, i) => (
                          <span key={i} className="h-3 w-3 rounded-sm" style={{ background: hex }} />
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleExport("csv")}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
          >
            <Download size={12} />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport("json")}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
          >
            <Download size={12} />
            <span>JSON</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className="flex items-center justify-between rounded-xl border px-3.5 py-2 text-[12px]"
          style={{
            background:
              banner.tone === "ok"
                ? "var(--semantic-success-soft)"
                : banner.tone === "err"
                  ? "var(--semantic-danger-soft)"
                  : "var(--accent-soft)",
            borderColor:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)",
            color:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)"
          }}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* 筛选控制条 + 供应商胶囊 + 4 个主视图 Tab */}
      <div className="codex-card flex flex-col gap-2.5 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={range}
            onChange={(e) => {
              setRange(e.target.value as UsageRangePreset);
              setSelectedDate(null);
            }}
            className="rounded-lg border px-2.5 py-1 text-[12px] outline-none"
            style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
          >
            <option value="today">今日</option>
            <option value="7d">近 7 天</option>
            <option value="30d">近 30 天</option>
            <option value="this_month">本月</option>
            <option value="this_year">今年</option>
            <option value="all">全部累计</option>
            <option value="custom">自定义日期</option>
          </select>

          {range === "custom" && (
            <div className="flex items-center gap-1 text-[11.5px]">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="rounded-lg border px-2 py-1 font-mono-num"
                style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              />
              <span>–</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="rounded-lg border px-2 py-1 font-mono-num"
                style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
              />
            </div>
          )}

          <select
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
            className="rounded-lg border px-2.5 py-1 text-[12px] outline-none"
            style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
          >
            {Object.entries(SCENARIO_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>

          {/* 供应商快捷图标胶囊 */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setSelectedProviders([]);
                setSelectedModel("all");
              }}
              className="rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium"
              style={{
                background: selectedProviders.length === 0 ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: selectedProviders.length === 0 ? "var(--accent-primary)" : "transparent",
                color: selectedProviders.length === 0 ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              全部供应商
            </button>
            {(overview?.availableProviders ?? []).map((p) => {
              const active = selectedProviders.includes(p.providerId);
              return (
                <button
                  key={p.providerId}
                  type="button"
                  onClick={() => toggleProviderChip(p.providerId)}
                  className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                    borderColor: active ? "var(--accent-primary)" : "transparent",
                    color: active ? "var(--accent-primary)" : "var(--text-secondary)"
                  }}
                >
                  <span>{p.providerName}</span>
                  <span className="font-mono-num text-[10px] opacity-75">{p.requestCount}</span>
                </button>
              );
            })}
          </div>

          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            className="ml-auto rounded-lg border px-2.5 py-1 font-mono-num text-[11.5px] outline-none"
            style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
          >
            <option value="all">全部模型</option>
            {filteredModelOptions.map((m) => (
              <option key={`${m.providerId}:${m.modelId}`} value={m.modelId}>
                {m.modelId} ({m.requestCount})
              </option>
            ))}
          </select>
        </div>

        {/* 4 个主视图 Tab */}
        <div className="flex flex-wrap items-center gap-1 border-t pt-2" style={{ borderColor: "var(--border-subtle)" }}>
          {(
            [
              ["overview", "概览与趋势"],
              ["breakdown", "按模型 / 供应商"],
              ["cost", "API 参考金额"],
              ["logs", "请求日志"]
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setMainTab(key)}
              className="rounded-lg px-3 py-1 text-[12px] font-medium transition-colors"
              style={{
                background: mainTab === key ? "var(--accent-soft)" : "transparent",
                color: mainTab === key ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {overview && (
        <>
          {overview.totalRequests === 0 && (
            <div
              className="codex-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12px]"
              style={{ background: "var(--bg-surface)" }}
            >
              <div className="min-w-0">
                <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
                  当前周期尚无外部模型 API 调用记录
                </div>
                <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                  命中本地题库始终为 0 Token 免费响应，不会产生模型账单
                  {overview.bankSavedCount > 0 ? `（当前已通过题库省流 ${overview.bankSavedCount} 次）` : ""}
                  ；使用视觉模型识题或测速后，这里将自动统计真实 Token、缓存命中率与参考成本。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={onNavigateModels}
                  className="btn-primary rounded-lg px-3 py-1.5 text-[11.5px] font-semibold"
                >
                  配置视觉模型
                </button>
                {onNavigateWorkspace && (
                  <button
                    type="button"
                    onClick={onNavigateWorkspace}
                    className="btn-secondary rounded-lg px-3 py-1.5 text-[11.5px] font-medium"
                  >
                    前往工作台
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 4 联核心 KPI 卡（全等宽 tabular-nums + 悬停 ? 公式浮层） */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="总成本"
              formula="单次成本 = (新增输入×输入价 + 缓存读×缓存读价 + 缓存写×缓存写价 + 输出×输出价) / 1,000,000，按调用当下汇率落盘双币种快照。"
              value={formatCost(
                currency === "CNY" ? overview.totalCostCny : overview.totalCostUsd,
                currency,
                4
              )}
              sub={
                currency === "CNY"
                  ? `≈ ${formatCost(overview.totalCostUsd, "USD", 4)} · 日均 ${formatCost(overview.dailyAvgCostCny, "CNY", 2)} / 活跃 ${formatCost(overview.activeDailyAvgCostCny, "CNY", 2)}`
                  : `≈ ${formatCost(overview.totalCostCny, "CNY", 4)} · 日均 ${formatCost(overview.dailyAvgCostUsd, "USD", 2)} / 活跃 ${formatCost(overview.activeDailyAvgCostUsd, "USD", 2)}`
              }
              tone="accent"
            />
            <KpiCard
              label="总请求数"
              formula="统计周期内所有模型 HTTP 请求尝试次数（含主线失败切备线与识图测速）；副行额外展示本地题库 0 Token 省流拦截次数。"
              value={formatExactInt(overview.totalRequests)}
              sub={`成功 ${formatExactInt(overview.successRequests)} · 失败 ${formatExactInt(overview.failedRequests)} · 备线 ${formatExactInt(overview.backupRequests)} · 题库省 ${formatExactInt(overview.bankSavedCount)} 次`}
              tone="primary"
            />
            <KpiCard
              label="真实消耗 Tokens"
              formula="总消耗 = 未缓存新增输入 + 缓存读取 + 缓存写入 + 输出 Tokens（已自动归一化不同厂商 prompt_tokens 是否包含缓存的口径差异）。"
              value={formatCompactTokens(overview.totalTokens)}
              sub={`精确 ${formatExactInt(overview.totalTokens)} · 今日 ${formatCompactTokens(overview.todayTokens)} · 本月 ${formatCompactTokens(overview.monthTokens)}`}
              tone="cache"
            />
            <KpiCard
              label="缓存命中率"
              formula="加权平均缓存命中率 = Σ cache_read_tokens / Σ (uncached_input + cache_read + cache_write) × 100%。"
              value={`${overview.cacheHitRate.toFixed(1)}%`}
              sub={
                overview.estimatedRequests > 0
                  ? `加权缓存读取占比 · 含 ${overview.estimatedRequests} 条估算项`
                  : "加权缓存读取占比 · 100% 精确 usage"
              }
              tone="success"
            />
          </div>

          <CacheCompositionBar overview={overview} />

          {/* 主视图切换内容 */}
          {mainTab === "overview" && (
            <>
              <UsageVisualPanel
                overview={overview}
                palette={palette}
                dark={dark}
                currency={currency}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
              />
              <UsageLogTable
                logs={logs}
                totalLogs={totalLogs}
                hasMore={hasMore}
                loadingMore={loadingMore}
                providerBreakdown={providerBreakdown}
                modelBreakdown={modelBreakdown}
                providers={providers}
                currency={currency}
                statusGroup={statusGroup}
                selectedDate={selectedDate}
                onStatusGroupChange={setStatusGroup}
                onClearSelectedDate={() => setSelectedDate(null)}
                onLoadMore={handleLoadMoreLogs}
                onOpenSolveRecord={onOpenSolveRecord}
                onPricingRecalculated={async (msg) => {
                  await loadAll();
                  setBanner({ tone: "ok", text: msg });
                }}
                onFilterByBreakdown={(row) => {
                  setSelectedProviders([row.providerId]);
                  if (row.modelId) setSelectedModel(row.modelId);
                }}
              />
            </>
          )}

          {mainTab === "breakdown" && (
            <div className="flex flex-col gap-4">
              <BreakdownRankTable
                title="按模型性能与成本排行"
                rows={modelBreakdown}
                currency={currency}
                onFilterByRow={(row) => {
                  setSelectedProviders([row.providerId]);
                  if (row.modelId) setSelectedModel(row.modelId);
                  setMainTab("logs");
                }}
              />
              <BreakdownRankTable
                title="按供应商聚合对比"
                rows={providerBreakdown}
                currency={currency}
                onFilterByRow={(row) => {
                  setSelectedProviders([row.providerId]);
                  setSelectedModel("all");
                  setMainTab("logs");
                }}
              />
            </div>
          )}

          {mainTab === "cost" && (
            <div className="flex flex-col gap-4">
              <CostBudgetView
                overview={overview}
                currency={currency}
                onSaveBudget={async (budgetCny) => {
                  await updatePreferences({ monthlyBudgetCny: budgetCny });
                  setBanner({
                    tone: "ok",
                    text: budgetCny ? `已设置月度参考预算为 ¥${budgetCny.toFixed(2)}。` : "已清除月度预算上限。"
                  });
                }}
              />
              <UsageVisualPanel
                overview={overview}
                palette={palette}
                dark={dark}
                currency={currency}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
              />
            </div>
          )}

          {mainTab === "logs" && (
            <UsageLogTable
              logs={logs}
              totalLogs={totalLogs}
              hasMore={hasMore}
              loadingMore={loadingMore}
              providerBreakdown={providerBreakdown}
              modelBreakdown={modelBreakdown}
              providers={providers}
              currency={currency}
              statusGroup={statusGroup}
              selectedDate={selectedDate}
              onStatusGroupChange={setStatusGroup}
              onClearSelectedDate={() => setSelectedDate(null)}
              onLoadMore={handleLoadMoreLogs}
              onOpenSolveRecord={onOpenSolveRecord}
              onPricingRecalculated={async (msg) => {
                await loadAll();
                setBanner({ tone: "ok", text: msg });
              }}
              onFilterByBreakdown={(row) => {
                setSelectedProviders([row.providerId]);
                if (row.modelId) setSelectedModel(row.modelId);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function KpiCard({
  label,
  formula,
  value,
  sub,
  tone
}: {
  label: string;
  formula: string;
  value: string;
  sub: string;
  tone: "accent" | "primary" | "cache" | "success";
}) {
  const [tipOpen, setTipOpen] = useState(false);
  const colorMap = {
    accent: "var(--accent-primary)",
    primary: "var(--text-primary)",
    cache: "var(--semantic-cache)",
    success: "var(--semantic-success)"
  };

  return (
    <div className="codex-card relative flex flex-col gap-1 p-4">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-medium" style={{ color: "var(--text-secondary)" }}>
          {label}
        </span>
        <button
          type="button"
          onMouseEnter={() => setTipOpen(true)}
          onMouseLeave={() => setTipOpen(false)}
          onClick={() => setTipOpen((v) => !v)}
          className="opacity-65 hover:opacity-100"
          style={{ color: "var(--text-muted)" }}
          title={formula}
        >
          <HelpCircle size={13.5} />
        </button>
      </div>

      <div
        className="font-mono-num text-[24px] font-bold tracking-tight"
        style={{ color: colorMap[tone] }}
      >
        {value}
      </div>
      <div className="truncate font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }} title={sub}>
        {sub}
      </div>

      {tipOpen && (
        <div
          className="glass-hud pointer-events-none absolute left-3 right-3 top-10 z-30 rounded-xl p-2.5 text-[11px] leading-relaxed"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          {formula}
        </div>
      )}
    </div>
  );
}
