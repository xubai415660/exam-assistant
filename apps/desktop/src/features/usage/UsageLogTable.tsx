import {
  ArrowUpRight,
  Columns3,
  Filter,
  Loader2,
  RefreshCw,
  Tag,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ApiRequestLogRow,
  type PriceCurrency,
  type ProviderItem,
  type UsageBreakdownRow
} from "../../lib/ipc";
import { BreakdownRankTable } from "./UsageCharts";
import {
  SCENARIO_LABELS,
  formatCompactTokens,
  formatCost,
  formatDurationMs,
  formatExactInt
} from "./palettes";

type ColKey =
  | "scenario"
  | "provider"
  | "effort"
  | "cost"
  | "uncachedInput"
  | "output"
  | "cacheRead"
  | "cacheWrite"
  | "hitRate"
  | "speed"
  | "ttft"
  | "totalMs"
  | "action";

const ALL_COLUMNS: Array<{ key: ColKey; label: string; width: number; align?: "left" | "right" }> = [
  { key: "scenario", label: "场景", width: 88, align: "left" },
  { key: "provider", label: "供应商", width: 108, align: "left" },
  { key: "effort", label: "思考", width: 58, align: "left" },
  { key: "cost", label: "成本", width: 92, align: "right" },
  { key: "uncachedInput", label: "新增输入", width: 86, align: "right" },
  { key: "output", label: "输出", width: 76, align: "right" },
  { key: "cacheRead", label: "缓存命中", width: 86, align: "right" },
  { key: "cacheWrite", label: "缓存写入", width: 86, align: "right" },
  { key: "hitRate", label: "命中率", width: 72, align: "right" },
  { key: "speed", label: "速度", width: 82, align: "right" },
  { key: "ttft", label: "首字", width: 70, align: "right" },
  { key: "totalMs", label: "总耗时", width: 72, align: "right" },
  { key: "action", label: "操作", width: 78, align: "right" }
];

const ROW_HEIGHT = 40;
const VIEWPORT_HEIGHT = 420;
const OVERSCAN = 8;

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatFullDateTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

interface QuickPriceTarget {
  providerId: string;
  providerName: string;
  modelId: string;
}

export function UsageLogTable({
  logs,
  totalLogs,
  hasMore,
  loadingMore,
  providerBreakdown,
  modelBreakdown,
  providers,
  currency,
  statusGroup,
  selectedDate,
  onStatusGroupChange,
  onClearSelectedDate,
  onLoadMore,
  onOpenSolveRecord,
  onPricingRecalculated,
  onFilterByBreakdown
}: {
  logs: ApiRequestLogRow[];
  totalLogs: number;
  hasMore: boolean;
  loadingMore: boolean;
  providerBreakdown: UsageBreakdownRow[];
  modelBreakdown: UsageBreakdownRow[];
  providers: ProviderItem[];
  currency: "CNY" | "USD";
  statusGroup: "all" | "2xx" | "4xx" | "5xx" | "timeout";
  selectedDate: string | null;
  onStatusGroupChange: (g: "all" | "2xx" | "4xx" | "5xx" | "timeout") => void;
  onClearSelectedDate: () => void;
  onLoadMore: () => Promise<void>;
  onOpenSolveRecord: (recordId: string) => void;
  onPricingRecalculated: (msg: string) => Promise<void>;
  onFilterByBreakdown: (row: UsageBreakdownRow) => void;
}) {
  const [subTab, setSubTab] = useState<"logs" | "providers" | "models">("logs");
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const [visibleCols, setVisibleCols] = useState<Set<ColKey>>(
    () => new Set(ALL_COLUMNS.map((c) => c.key))
  );
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // 切换日期/状态筛选或列表缩短时重置虚拟滚动偏移，防止切片越界整屏空白
  useEffect(() => {
    const maxScroll = Math.max(0, logs.length * ROW_HEIGHT - VIEWPORT_HEIGHT);
    if (scrollTop > maxScroll) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [logs.length, scrollTop]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [selectedDate, statusGroup]);

  // 行内补录单价与询问回算状态
  const [priceTarget, setPriceTarget] = useState<QuickPriceTarget | null>(null);
  const [priceCurrency, setPriceCurrency] = useState<PriceCurrency>("CNY");
  const [pIn, setPIn] = useState("");
  const [pOut, setPOut] = useState("");
  const [pCr, setPCr] = useState("");
  const [pCw, setPCw] = useState("");
  const [priceSavedAskRecalc, setPriceSavedAskRecalc] = useState(false);
  const [priceBusy, setPriceBusy] = useState(false);
  const [priceError, setPriceError] = useState("");

  const activeCols = useMemo(
    () => ALL_COLUMNS.filter((c) => visibleCols.has(c.key)),
    [visibleCols]
  );

  const totalWidth = useMemo(
    () => 240 + activeCols.reduce((sum, c) => sum + c.width, 0),
    [activeCols]
  );

  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2;
  const endIdx = Math.min(logs.length, startIdx + visibleCount);
  const slice = logs.slice(startIdx, endIdx);
  const topPad = startIdx * ROW_HEIGHT;
  const bottomPad = Math.max(0, (logs.length - endIdx) * ROW_HEIGHT);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    if (
      hasMore &&
      !loadingMore &&
      el.scrollHeight - el.scrollTop - el.clientHeight < 260
    ) {
      void onLoadMore();
    }
  };

  const toggleCol = (key: ColKey) => {
    setVisibleCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openQuickPrice = (row: ApiRequestLogRow) => {
    const prov = providers.find((p) => p.id === row.providerId);
    const model = prov?.models.find((m) => m.modelId === row.modelId);
    setPriceTarget({
      providerId: row.providerId,
      providerName: row.providerName,
      modelId: row.modelId
    });
    setPriceCurrency(model?.priceCurrency ?? "CNY");
    setPIn(model?.inputPricePerM != null ? String(model.inputPricePerM) : "");
    setPOut(model?.outputPricePerM != null ? String(model.outputPricePerM) : "");
    setPCr(model?.cacheReadPricePerM != null ? String(model.cacheReadPricePerM) : "");
    setPCw(model?.cacheWritePricePerM != null ? String(model.cacheWritePricePerM) : "");
    setPriceSavedAskRecalc(false);
    setPriceError("");
  };

  const parseOpt = (raw: string) => {
    const t = raw.trim();
    if (!t) return null;
    const v = Number(t);
    return Number.isFinite(v) && v >= 0 ? v : null;
  };

  const handleSaveQuickPrice = async () => {
    if (!priceTarget || !isTauriRuntime()) return;
    const inVal = parseOpt(pIn);
    const outVal = parseOpt(pOut);
    if (inVal == null || outVal == null) {
      setPriceError("请至少填写输入单价与输出单价。");
      return;
    }
    setPriceBusy(true);
    setPriceError("");
    try {
      const prov = providers.find((p) => p.id === priceTarget.providerId);
      const existing = prov?.models.find((m) => m.modelId === priceTarget.modelId);
      await ipc.upsertModel({
        id: existing?.id,
        providerId: priceTarget.providerId,
        modelId: priceTarget.modelId,
        displayName: existing?.displayName ?? priceTarget.modelId,
        supportsVision: existing?.supportsVision ?? null,
        supportsReasoning: existing?.supportsReasoning ?? false,
        contextWindow: existing?.contextWindow ?? null,
        priceCurrency,
        inputPricePerM: inVal,
        outputPricePerM: outVal,
        cacheReadPricePerM: parseOpt(pCr),
        cacheWritePricePerM: parseOpt(pCw),
        isCustom: existing?.isCustom ?? true,
        enabled: true
      });
      setPriceSavedAskRecalc(true);
    } catch (err) {
      setPriceError(String(err));
    } finally {
      setPriceBusy(false);
    }
  };

  const handleConfirmRecalc = async () => {
    if (!priceTarget || !isTauriRuntime()) return;
    setPriceBusy(true);
    try {
      const res = await ipc.recalculateUsageCost(priceTarget.providerId, priceTarget.modelId);
      setPriceTarget(null);
      setPriceSavedAskRecalc(false);
      await onPricingRecalculated(
        `已完成「${priceTarget.modelId}」历史成本回算：更新 ${res.updatedLogs} 条日志与 ${res.updatedRollups} 条日汇总（${res.elapsedMs}ms）。`
      );
    } catch (err) {
      setPriceError(String(err));
    } finally {
      setPriceBusy(false);
    }
  };

  return (
    <section className="codex-card flex flex-col gap-3 p-4">
      {/* 底部三标签页 + 状态码筛选 + 列配置 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["logs", `请求日志 (${formatExactInt(totalLogs)})`],
              ["providers", `供应商 (${providerBreakdown.length})`],
              ["models", `模型 (${modelBreakdown.length})`]
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className="rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors"
              style={{
                background: subTab === key ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: subTab === key ? "var(--accent-primary)" : "transparent",
                color: subTab === key ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              {label}
            </button>
          ))}

          {selectedDate && (
            <span
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono-num text-[11px] font-medium"
              style={{
                background: "var(--semantic-cache-soft)",
                borderColor: "var(--semantic-cache)",
                color: "var(--semantic-cache)"
              }}
            >
              <span>已联动日期：{selectedDate}</span>
              <button type="button" onClick={onClearSelectedDate} title="清除日期筛选">
                <X size={11} />
              </button>
            </span>
          )}
        </div>

        {subTab === "logs" && (
          <div className="relative flex items-center gap-2">
            <div className="flex items-center gap-1 text-[11.5px]">
              <Filter size={12} style={{ color: "var(--text-muted)" }} />
              <select
                value={statusGroup}
                onChange={(e) =>
                  onStatusGroupChange(e.target.value as "all" | "2xx" | "4xx" | "5xx" | "timeout")
                }
                className="rounded-lg border px-2 py-1 text-[11.5px] outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                <option value="all">全部状态码</option>
                <option value="2xx">2xx 成功</option>
                <option value="4xx">4xx 客户端错</option>
                <option value="5xx">5xx 服务端错</option>
                <option value="timeout">超时 / 中断</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => setColMenuOpen((v) => !v)}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium"
              style={{
                background: colMenuOpen ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: colMenuOpen ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              <Columns3 size={12} />
              <span>列配置</span>
            </button>

            {colMenuOpen && (
              <div
                className="glass-hud absolute right-0 top-[34px] z-30 w-[200px] rounded-xl p-2.5"
                style={{ background: "var(--bg-surface)" }}
              >
                <div className="mb-1.5 text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                  自定义显示列（时间+模型固定）
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11.5px]">
                  {ALL_COLUMNS.map((c) => (
                    <label key={c.key} className="flex cursor-pointer items-center gap-1.5 py-0.5">
                      <input
                        type="checkbox"
                        checked={visibleCols.has(c.key)}
                        onChange={() => toggleCol(c.key)}
                      />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 子标签 1：虚拟滚动细粒度请求日志表 */}
      {subTab === "logs" && (
        <>
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="relative overflow-auto rounded-xl border"
            style={{
              height: `${VIEWPORT_HEIGHT}px`,
              borderColor: "var(--border-subtle)",
              background: "var(--bg-canvas)"
            }}
          >
            <div style={{ minWidth: `${totalWidth}px` }}>
              {/* 吸顶表头 */}
              <div
                className="sticky top-0 z-20 flex items-center border-b text-[11px] font-semibold"
                style={{
                  height: "34px",
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)"
                }}
              >
                <div
                  className="sticky left-0 z-30 flex h-full shrink-0 items-center gap-2 border-r px-3"
                  style={{
                    width: "240px",
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-subtle)"
                  }}
                >
                  <span className="w-[66px]">时间</span>
                  <span className="flex-1 truncate">模型</span>
                </div>
                {activeCols.map((c) => (
                  <div
                    key={c.key}
                    className={`shrink-0 px-2 ${c.align === "right" ? "text-right" : "text-left"}`}
                    style={{ width: `${c.width}px` }}
                  >
                    {c.label}
                  </div>
                ))}
              </div>

              {logs.length === 0 ? (
                <div
                  className="flex items-center justify-center text-[12px]"
                  style={{ height: `${VIEWPORT_HEIGHT - 40}px`, color: "var(--text-muted)" }}
                >
                  暂无符合筛选条件的 API 请求日志
                </div>
              ) : (
                <div>
                  {topPad > 0 && <div style={{ height: `${topPad}px` }} />}
                  {slice.map((row) => {
                    const isEstimated = row.usageSource === "estimated";
                    const isOk = row.status === "ok";
                    const mainCost = currency === "CNY" ? row.costCny : row.costUsd;
                    const altCost = currency === "CNY" ? row.costUsd : row.costCny;
                    const altCurrency = currency === "CNY" ? "USD" : "CNY";

                    return (
                      <div
                        key={row.id}
                        onClick={() => {
                          if (row.solveRecordId) onOpenSolveRecord(row.solveRecordId);
                        }}
                        className={`flex items-center border-b text-[11.5px] transition-colors ${
                          row.solveRecordId ? "cursor-pointer hover:opacity-95" : ""
                        }`}
                        style={{
                          height: `${ROW_HEIGHT}px`,
                          borderColor: "var(--border-subtle)",
                          background: "var(--bg-surface)"
                        }}
                      >
                        {/* 左侧粘性列：时间 + 模型 */}
                        <div
                          className="sticky left-0 z-10 flex h-full shrink-0 items-center gap-2 border-r px-3"
                          style={{
                            width: "240px",
                            background: "var(--bg-surface)",
                            borderColor: "var(--border-subtle)"
                          }}
                        >
                          <span
                            className="w-[66px] shrink-0 font-mono-num text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                            title={formatFullDateTime(row.createdAt)}
                          >
                            {formatTimeShort(row.createdAt)}
                          </span>
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              title={`${row.status} (${row.statusCode ?? "—"}) ${row.errorMessage}`}
                              style={{
                                background: isOk
                                  ? "var(--semantic-success)"
                                  : row.status === "param_retry"
                                    ? "var(--semantic-warning)"
                                    : "var(--semantic-danger)"
                              }}
                            />
                            <span className="truncate font-mono-num font-medium" title={row.modelId}>
                              {row.modelId}
                            </span>
                            {row.isBackup && (
                              <span
                                className="shrink-0 rounded px-1 text-[9.5px] font-semibold"
                                style={{
                                  background: "var(--semantic-warning-soft)",
                                  color: "var(--semantic-warning)"
                                }}
                              >
                                备
                              </span>
                            )}
                          </div>
                        </div>

                        {/* 动态数据列 */}
                        {activeCols.map((c) => (
                          <div
                            key={c.key}
                            className={`shrink-0 truncate px-2 font-mono-num ${
                              c.align === "right" ? "text-right" : "text-left"
                            }`}
                            style={{ width: `${c.width}px` }}
                          >
                            {c.key === "scenario" && (
                              <span style={{ color: "var(--text-secondary)" }}>
                                {SCENARIO_LABELS[row.scenario] ?? row.scenario}
                              </span>
                            )}
                            {c.key === "provider" && (
                              <span style={{ color: "var(--text-secondary)" }}>{row.providerName}</span>
                            )}
                            {c.key === "effort" && (
                              <span style={{ color: "var(--text-muted)" }}>
                                {row.reasoningEffort || "—"}
                              </span>
                            )}
                            {c.key === "cost" && (
                              <span
                                onClick={(e) => {
                                  if (isOk && mainCost == null) {
                                    e.stopPropagation();
                                    openQuickPrice(row);
                                  }
                                }}
                                title={
                                  mainCost != null
                                    ? `另一币种快照：${formatCost(altCost, altCurrency, 4)}`
                                    : "点击快捷补录单价并回算历史成本"
                                }
                              >
                                {mainCost != null ? (
                                  <span style={{ color: "var(--text-primary)" }}>
                                    {formatCost(mainCost, currency, 4)}
                                  </span>
                                ) : isOk ? (
                                  <button
                                    type="button"
                                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium underline decoration-dashed"
                                    style={{
                                      background: "var(--semantic-warning-soft)",
                                      color: "var(--semantic-warning)"
                                    }}
                                  >
                                    <Tag size={10} />
                                    <span>补录单价</span>
                                  </button>
                                ) : (
                                  <span style={{ color: "var(--text-muted)" }}>—</span>
                                )}
                              </span>
                            )}
                            {c.key === "uncachedInput" && (
                              <span
                                className={isEstimated ? "underline decoration-dashed" : ""}
                                title={
                                  isEstimated
                                    ? "估算项：服务端未返回 usage，按字符与分辨率估算"
                                    : undefined
                                }
                              >
                                {isEstimated ? "~" : ""}
                                {formatExactInt(row.uncachedInputTokens)}
                              </span>
                            )}
                            {c.key === "output" && (
                              <span
                                className={isEstimated ? "underline decoration-dashed" : ""}
                                title={
                                  row.reasoningTokens > 0
                                    ? `含思考推理 Tokens: ${formatExactInt(row.reasoningTokens)}`
                                    : undefined
                                }
                              >
                                {isEstimated ? "~" : ""}
                                {formatExactInt(row.outputTokens)}
                              </span>
                            )}
                            {c.key === "cacheRead" && (
                              <span style={{ color: row.cacheReadTokens > 0 ? "var(--semantic-cache)" : "var(--text-muted)" }}>
                                {row.cacheReadTokens > 0 ? formatCompactTokens(row.cacheReadTokens) : "—"}
                              </span>
                            )}
                            {c.key === "cacheWrite" && (
                              <span style={{ color: row.cacheWriteTokens > 0 ? "var(--semantic-warning)" : "var(--text-muted)" }}>
                                {row.cacheWriteTokens > 0 ? formatCompactTokens(row.cacheWriteTokens) : "—"}
                              </span>
                            )}
                            {c.key === "hitRate" && (
                              <span style={{ color: row.cacheHitRate > 0 ? "var(--semantic-cache)" : "var(--text-muted)" }}>
                                {row.cacheHitRate > 0 ? `${row.cacheHitRate.toFixed(1)}%` : "—"}
                              </span>
                            )}
                            {c.key === "speed" && (
                              <span style={{ color: "var(--text-secondary)" }}>
                                {row.tokensPerSec != null ? `≈${row.tokensPerSec.toFixed(0)} t/s` : "—"}
                              </span>
                            )}
                            {c.key === "ttft" && (
                              <span style={{ color: "var(--text-secondary)" }}>
                                {formatDurationMs(row.ttftMs)}
                              </span>
                            )}
                            {c.key === "totalMs" && (
                              <span style={{ color: "var(--text-secondary)" }}>
                                {formatDurationMs(row.totalMs)}
                              </span>
                            )}
                            {c.key === "action" &&
                              (row.solveRecordId ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenSolveRecord(row.solveRecordId!);
                                  }}
                                  className="inline-flex items-center gap-0.5 text-[11px] font-medium"
                                  style={{ color: "var(--accent-primary)" }}
                                >
                                  <span>题目</span>
                                  <ArrowUpRight size={11} />
                                </button>
                              ) : (
                                <span style={{ color: "var(--text-muted)" }}>—</span>
                              ))}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                  {bottomPad > 0 && <div style={{ height: `${bottomPad}px` }} />}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
            <span className="font-mono-num">
              已加载 {formatExactInt(logs.length)} / 共 {formatExactInt(totalLogs)} 条（~ 前缀表示估算项）
            </span>
            {hasMore && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void onLoadMore()}
                className="flex items-center gap-1 font-medium"
                style={{ color: "var(--accent-primary)" }}
              >
                {loadingMore && <Loader2 size={11} className="animate-spin" />}
                <span>{loadingMore ? "加载更多中…" : "加载更多日志"}</span>
              </button>
            )}
          </div>
        </>
      )}

      {subTab === "providers" && (
        <BreakdownRankTable
          title="按供应商聚合统计"
          rows={providerBreakdown}
          currency={currency}
          onFilterByRow={onFilterByBreakdown}
        />
      )}

      {subTab === "models" && (
        <BreakdownRankTable
          title="按模型聚合统计"
          rows={modelBreakdown}
          currency={currency}
          onFilterByRow={onFilterByBreakdown}
        />
      )}

      {/* 行内快捷补录单价与历史成本回算确认弹层 */}
      {priceTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(15, 23, 42, 0.45)", backdropFilter: "blur(6px)" }}
        >
          <div
            className="glass-hud flex w-full max-w-[440px] flex-col gap-3.5 rounded-2xl p-5"
            style={{ background: "var(--bg-surface)" }}
          >
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-[14.5px] font-semibold">快捷补录模型单价</h4>
                <p className="font-mono-num text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  {priceTarget.providerName} · {priceTarget.modelId}（每 1M Tokens）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPriceTarget(null)}
                style={{ color: "var(--text-muted)" }}
              >
                <X size={14} />
              </button>
            </div>

            {!priceSavedAskRecalc ? (
              <>
                <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                  <label className="col-span-2 flex flex-col gap-1">
                    <span>计费币种</span>
                    <select
                      value={priceCurrency}
                      onChange={(e) => setPriceCurrency(e.target.value as PriceCurrency)}
                      className="rounded-lg border px-2.5 py-1.5 font-mono-num"
                      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    >
                      <option value="CNY">CNY (¥ / 1M Tokens)</option>
                      <option value="USD">USD ($ / 1M Tokens)</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span>输入单价（必填）</span>
                    <input
                      type="number"
                      step="0.01"
                      value={pIn}
                      onChange={(e) => setPIn(e.target.value)}
                      placeholder="如 2.0"
                      className="rounded-lg border px-2.5 py-1.5 font-mono-num"
                      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span>输出单价（必填）</span>
                    <input
                      type="number"
                      step="0.01"
                      value={pOut}
                      onChange={(e) => setPOut(e.target.value)}
                      placeholder="如 6.0"
                      className="rounded-lg border px-2.5 py-1.5 font-mono-num"
                      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span>缓存读单价（选填）</span>
                    <input
                      type="number"
                      step="0.01"
                      value={pCr}
                      onChange={(e) => setPCr(e.target.value)}
                      placeholder="留空按输入10%"
                      className="rounded-lg border px-2.5 py-1.5 font-mono-num"
                      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span>缓存写单价（选填）</span>
                    <input
                      type="number"
                      step="0.01"
                      value={pCw}
                      onChange={(e) => setPCw(e.target.value)}
                      placeholder="留空等于输入价"
                      className="rounded-lg border px-2.5 py-1.5 font-mono-num"
                      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    />
                  </label>
                </div>

                {priceError && (
                  <div className="rounded-lg px-2.5 py-1.5 text-[11.5px]" style={{ background: "var(--semantic-danger-soft)", color: "var(--semantic-danger)" }}>
                    {priceError}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPriceTarget(null)}
                    className="rounded-lg border px-3 py-1.5 text-[12px]"
                    style={{ borderColor: "var(--border-strong)" }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={priceBusy}
                    onClick={() => void handleSaveQuickPrice()}
                    className="btn-primary rounded-lg px-4 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                  >
                    {priceBusy ? "保存中…" : "保存单价"}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  单价已写入模型配置。是否立即按历史汇率快照同步回算{" "}
                  <strong className="font-mono-num" style={{ color: "var(--text-primary)" }}>
                    {priceTarget.modelId}
                  </strong>{" "}
                  的历史日志与日汇总表？
                </p>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPriceTarget(null);
                      void onPricingRecalculated("已保存单价（仅对后续新请求生效）。");
                    }}
                    className="rounded-lg border px-3 py-1.5 text-[12px]"
                    style={{ borderColor: "var(--border-strong)" }}
                  >
                    暂不回算
                  </button>
                  <button
                    type="button"
                    disabled={priceBusy}
                    onClick={() => void handleConfirmRecalc()}
                    className="btn-success-solid flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                  >
                    <RefreshCw size={12} className={priceBusy ? "animate-spin" : ""} />
                    <span>{priceBusy ? "回算中…" : "立即回算历史成本"}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
