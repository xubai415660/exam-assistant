import { BarChart2, Calendar, ChevronDown, ChevronUp, Flame, Layers, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import type {
  DailyUsagePoint,
  HeatmapPaletteKey,
  UsageBreakdownRow,
  UsageOverview
} from "../../lib/ipc";
import {
  formatCompactTokens,
  formatCost,
  formatDurationMs,
  formatExactInt,
  paletteColor,
  shortMonthDay
} from "./palettes";

export function CacheCompositionBar({ overview }: { overview: UsageOverview }) {
  const total = Math.max(1, overview.totalTokens);
  const cacheReadPct = (overview.cacheReadTokens / total) * 100;
  const uncachedPct = (overview.uncachedInputTokens / total) * 100;
  const cacheWritePct = (overview.cacheWriteTokens / total) * 100;
  const outputPct = (overview.outputTokens / total) * 100;

  return (
    <div className="codex-card flex flex-col gap-2.5 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <MetricInline
            dot="var(--chart-bar-primary)"
            label="新输入未缓存"
            value={formatCompactTokens(overview.uncachedInputTokens)}
          />
          <MetricInline
            dot="var(--chart-bar-cache)"
            label="缓存读取"
            value={formatCompactTokens(overview.cacheReadTokens)}
          />
          {overview.cacheWriteTokens > 0 && (
            <MetricInline
              dot="var(--semantic-warning)"
              label="缓存写入"
              value={formatCompactTokens(overview.cacheWriteTokens)}
            />
          )}
          <MetricInline
            dot="var(--text-muted)"
            label="总输入含缓存"
            value={formatCompactTokens(overview.totalInputTokens)}
          />
          <MetricInline
            dot="var(--chart-bar-output)"
            label="输出"
            value={formatCompactTokens(overview.outputTokens)}
          />
          {overview.reasoningTokens > 0 && (
            <MetricInline
              dot="var(--chart-bar-primary)"
              label="含思考推理"
              value={formatCompactTokens(overview.reasoningTokens)}
            />
          )}
        </div>

        <span
          className="font-mono-num text-[12px] font-semibold"
          style={{ color: "var(--semantic-cache)" }}
        >
          缓存读取占比 {overview.cacheHitRate.toFixed(1)}%
        </span>
      </div>

      {/* 紫/蓝/绿分段比例进度条 */}
      <div
        className="flex h-2.5 w-full overflow-hidden rounded-full"
        style={{ background: "var(--bg-surface-elevated)" }}
      >
        {overview.totalTokens > 0 && (
          <>
            <div
              style={{ width: `${cacheReadPct}%`, background: "var(--chart-bar-cache)" }}
              title={`缓存读取 ${formatExactInt(overview.cacheReadTokens)}`}
            />
            <div
              style={{ width: `${uncachedPct}%`, background: "var(--chart-bar-primary)" }}
              title={`新增输入未缓存 ${formatExactInt(overview.uncachedInputTokens)}`}
            />
            <div
              style={{ width: `${cacheWritePct}%`, background: "var(--semantic-warning)" }}
              title={`缓存写入 ${formatExactInt(overview.cacheWriteTokens)}`}
            />
            <div
              style={{ width: `${outputPct}%`, background: "var(--chart-bar-output)" }}
              title={`输出 ${formatExactInt(overview.outputTokens)}`}
            />
          </>
        )}
      </div>
    </div>
  );
}

function MetricInline({ dot, label, value }: { dot: string; label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2 w-2 rounded-full" style={{ background: dot }} />
      <span style={{ color: "var(--text-secondary)" }}>{label}</span>
      <span className="font-mono-num font-semibold" style={{ color: "var(--text-primary)" }}>
        {value}
      </span>
    </span>
  );
}

export function UsageVisualPanel({
  overview,
  palette,
  dark,
  currency,
  selectedDate,
  onSelectDate
}: {
  overview: UsageOverview;
  palette: HeatmapPaletteKey;
  dark: boolean;
  currency: "CNY" | "USD";
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}) {
  const [barMetric, setBarMetric] = useState<"tokens" | "cost" | "requests">("tokens");
  const [stacked, setStacked] = useState(true);
  const [heatmapOpen, setHeatmapOpen] = useState(true);
  const [granularity, setGranularity] = useState<"day" | "week" | "month">("day");
  const [hovered, setHovered] = useState<DailyUsagePoint | null>(null);

  // 按粒度聚合柱状图序列（每天 / 每周 / 每月）
  const bars = useMemo(() => {
    if (granularity === "day") return overview.daily;
    const buckets = new Map<string, DailyUsagePoint>();
    for (const pt of overview.daily) {
      const key =
        granularity === "month"
          ? pt.date.slice(0, 7)
          : (() => {
              const d = new Date(`${pt.date}T00:00:00`);
              const day = (d.getDay() + 6) % 7;
              d.setDate(d.getDate() - day);
              return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
            })();
      const cur = buckets.get(key) ?? {
        date: key,
        requestCount: 0,
        successCount: 0,
        uncachedInputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        costCny: 0,
        level: 0 as const
      };
      cur.requestCount += pt.requestCount;
      cur.successCount += pt.successCount;
      cur.uncachedInputTokens += pt.uncachedInputTokens;
      cur.cacheReadTokens += pt.cacheReadTokens;
      cur.cacheWriteTokens += pt.cacheWriteTokens;
      cur.outputTokens += pt.outputTokens;
      cur.totalTokens += pt.totalTokens;
      cur.costUsd += pt.costUsd;
      cur.costCny += pt.costCny;
      buckets.set(key, cur);
    }
    return [...buckets.values()];
  }, [overview.daily, granularity]);

  const maxVal = useMemo(() => {
    let m = 0;
    for (const b of bars) {
      const v =
        barMetric === "tokens"
          ? b.totalTokens
          : barMetric === "requests"
            ? b.requestCount
            : currency === "CNY"
              ? b.costCny
              : b.costUsd;
      if (v > m) m = v;
    }
    return m;
  }, [bars, barMetric, currency]);

  const activePoint = hovered ?? (selectedDate ? overview.daily.find((d) => d.date === selectedDate) ?? null : null);

  return (
    <section className="codex-card flex flex-col gap-4 p-4">
      {/* 顶部图表控制栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[13.5px] font-semibold">
            <BarChart2 size={15} style={{ color: "var(--accent-primary)" }} />
            <span>
              {barMetric === "tokens" ? "Tokens" : barMetric === "cost" ? "成本" : "请求数"} ·{" "}
              {granularity === "day" ? "按天" : granularity === "week" ? "按周" : "按月"}
            </span>
          </div>

          <div
            className="flex items-center rounded-lg border p-0.5 text-[11px]"
            style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
          >
            {(
              [
                ["tokens", "Tokens"],
                ["cost", "成本"],
                ["requests", "请求数"]
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setBarMetric(k)}
                className="rounded-md px-2 py-0.5 font-medium"
                style={{
                  background: barMetric === k ? "var(--bg-surface)" : "transparent",
                  color: barMetric === k ? "var(--accent-primary)" : "var(--text-secondary)"
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {barMetric === "tokens" && (
            <button
              type="button"
              onClick={() => setStacked((v) => !v)}
              className="flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
              style={{
                background: stacked ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: stacked ? "transparent" : "var(--border-subtle)",
                color: stacked ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              <Layers size={11} />
              <span>堆叠构成</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex items-center rounded-lg border p-0.5 text-[11px]"
            style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
          >
            {(
              [
                ["day", "每天"],
                ["week", "每周"],
                ["month", "每月"]
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setGranularity(k)}
                className="rounded-md px-2 py-0.5 font-medium"
                style={{
                  background: granularity === k ? "var(--bg-surface)" : "transparent",
                  color: granularity === k ? "var(--accent-primary)" : "var(--text-secondary)"
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
            {shortMonthDay(overview.startDate)} – {shortMonthDay(overview.endDate)}
          </span>

          <button
            type="button"
            onClick={() => setHeatmapOpen((v) => !v)}
            className="flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            <span>活动热力图</span>
            {heatmapOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        </div>
      </div>

      {/* 按天/周/月柱状图 */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
          <span className="font-mono-num">
            峰值：
            {barMetric === "tokens"
              ? formatCompactTokens(maxVal)
              : barMetric === "requests"
                ? `${formatExactInt(maxVal)} 次`
                : formatCost(maxVal, currency)}
          </span>
          {activePoint ? (
            <span className="font-mono-num" style={{ color: "var(--text-primary)" }}>
              {activePoint.date} · {formatCompactTokens(activePoint.totalTokens)} tok（入{" "}
              {formatCompactTokens(activePoint.uncachedInputTokens)} / 缓{" "}
              {formatCompactTokens(activePoint.cacheReadTokens)} / 出{" "}
              {formatCompactTokens(activePoint.outputTokens)}）· {activePoint.requestCount} 次 ·{" "}
              {formatCost(currency === "CNY" ? activePoint.costCny : activePoint.costUsd, currency)}
            </span>
          ) : (
            <span>悬停查看当日构成，点击柱体或热力点联动筛选下方日志</span>
          )}
        </div>

        <div
          className="relative flex h-[156px] items-end gap-[3px] rounded-xl border px-3 pb-6 pt-3"
          style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
        >
          {bars.length === 0 || maxVal <= 0 ? (
            <div className="flex h-full w-full items-center justify-center text-[12px]" style={{ color: "var(--text-muted)" }}>
              当前筛选范围内暂无模型调用记录（本地题库命中不消耗任何 Token）
            </div>
          ) : (
            bars.map((b, idx) => {
              const rawVal =
                barMetric === "tokens"
                  ? b.totalTokens
                  : barMetric === "requests"
                    ? b.requestCount
                    : currency === "CNY"
                      ? b.costCny
                      : b.costUsd;
              const hPct = rawVal > 0 ? Math.max(4, (rawVal / maxVal) * 100) : 0;
              const isSelected = granularity === "day" && selectedDate === b.date;
              const showLabel =
                bars.length <= 14 ||
                idx === 0 ||
                idx === bars.length - 1 ||
                idx % Math.max(1, Math.ceil(bars.length / 8)) === 0;

              const totTok = Math.max(1, b.totalTokens);
              const crPct = (b.cacheReadTokens / totTok) * 100;
              const inPct = (b.uncachedInputTokens / totTok) * 100;
              const cwPct = (b.cacheWriteTokens / totTok) * 100;
              const outPct = (b.outputTokens / totTok) * 100;

              return (
                <button
                  key={b.date}
                  type="button"
                  onMouseEnter={() => setHovered(b)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => {
                    if (granularity === "day") {
                      onSelectDate(selectedDate === b.date ? null : b.date);
                    }
                  }}
                  className="group relative flex h-full min-w-[4px] flex-1 flex-col items-center justify-end"
                >
                  <div
                    className="flex w-full max-w-[28px] flex-col-reverse overflow-hidden rounded-t-[4px] transition-opacity"
                    style={{
                      height: `${hPct}%`,
                      outline: isSelected ? "2px solid var(--accent-primary)" : "none",
                      outlineOffset: "1px",
                      opacity: selectedDate && !isSelected && granularity === "day" ? 0.45 : 1
                    }}
                  >
                    {barMetric === "tokens" && stacked ? (
                      <>
                        <div style={{ height: `${crPct}%`, background: "var(--chart-bar-cache)" }} />
                        <div style={{ height: `${inPct}%`, background: "var(--chart-bar-primary)" }} />
                        {cwPct > 0 && (
                          <div style={{ height: `${cwPct}%`, background: "var(--semantic-warning)" }} />
                        )}
                        <div style={{ height: `${outPct}%`, background: "var(--chart-bar-output)" }} />
                      </>
                    ) : (
                      <div
                        className="h-full w-full"
                        style={{ background: paletteColor(palette, Math.max(2, b.level || 3), dark) }}
                      />
                    )}
                  </div>
                  {showLabel && (
                    <span
                      className="pointer-events-none absolute -bottom-5 font-mono-num text-[9.5px] whitespace-nowrap"
                      style={{ color: isSelected ? "var(--accent-primary)" : "var(--text-muted)" }}
                    >
                      {granularity === "month" ? b.date : shortMonthDay(b.date)}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Token 活动热力图与高峰时间轴（对齐截图 1） */}
      {heatmapOpen && (
        <div
          className="flex flex-col gap-3 rounded-xl border p-3.5"
          style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
        >
          {/* 跨量级尺 */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                跨量级尺 · {overview.scaleRuler.tierLabel}
                {overview.firstUseDate ? ` · 首次使用 ${overview.firstUseDate}` : ""}
              </span>
              <span className="font-mono-num font-bold" style={{ color: "var(--text-primary)" }}>
                {formatCompactTokens(overview.totalTokens)}
              </span>
            </div>
            <div className="relative flex flex-col gap-1">
              <div
                className="relative h-1.5 w-full rounded-full"
                style={{ background: "var(--border-subtle)" }}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(2, overview.scaleRuler.logPosition * 100)}%`,
                    background: paletteColor(palette, 3, dark)
                  }}
                />
                <span
                  className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2"
                  style={{
                    left: `${Math.min(99, Math.max(1, overview.scaleRuler.logPosition * 100))}%`,
                    background: paletteColor(palette, 4, dark),
                    borderColor: "var(--bg-surface)"
                  }}
                />
              </div>
              <div className="flex justify-between font-mono-num text-[10px]" style={{ color: "var(--text-muted)" }}>
                <span>100K</span>
                <span>1M</span>
                <span>10M</span>
                <span>100M</span>
                <span>1B</span>
              </div>
            </div>
          </div>

          {/* 高峰占比气泡与色块条 */}
          {overview.topPeaks.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {overview.topPeaks.map((pk, i) => (
                  <button
                    key={pk.date}
                    type="button"
                    onClick={() => onSelectDate(selectedDate === pk.date ? null : pk.date)}
                    className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono-num text-[10.5px] font-medium transition-opacity hover:opacity-90"
                    style={{
                      background:
                        selectedDate === pk.date
                          ? paletteColor(palette, 4, dark)
                          : "var(--bg-surface)",
                      borderColor: paletteColor(palette, 3, dark),
                      color:
                        selectedDate === pk.date
                          ? dark
                            ? "#101216"
                            : "#ffffff"
                          : "var(--text-primary)"
                    }}
                  >
                    <Flame
                      size={10.5}
                      style={{
                        color:
                          selectedDate === pk.date
                            ? dark
                              ? "#101216"
                              : "#ffffff"
                            : paletteColor(palette, 3, dark)
                      }}
                    />
                    <span>
                      高峰 #{i + 1} {shortMonthDay(pk.date)} 占 {pk.sharePct.toFixed(1)}%
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--bg-surface)" }}>
                {overview.daily.map((d) => {
                  const pct = overview.totalTokens > 0 ? (d.totalTokens / overview.totalTokens) * 100 : 0;
                  if (pct <= 0) return null;
                  return (
                    <div
                      key={d.date}
                      style={{
                        width: `${pct}%`,
                        background: paletteColor(palette, d.level, dark),
                        borderRight: "1px solid var(--bg-surface-elevated)"
                      }}
                      title={`${d.date}: ${formatCompactTokens(d.totalTokens)} (${pct.toFixed(1)}%)`}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {/* 时间轴活跃点阵（0 用量明确标 ×） */}
          <div className="flex flex-wrap items-center gap-1.5">
            {overview.daily.map((d) => {
              const isSel = selectedDate === d.date;
              const isZero = d.totalTokens <= 0;
              return (
                <button
                  key={d.date}
                  type="button"
                  onMouseEnter={() => setHovered(d)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => onSelectDate(isSel ? null : d.date)}
                  title={`${d.date} · ${formatCompactTokens(d.totalTokens)} Tokens · ${d.requestCount} 次`}
                  className="flex h-6 w-6 items-center justify-center rounded-md font-mono-num text-[10px] transition-transform hover:scale-110"
                  style={{
                    background: isZero ? "var(--bg-surface)" : paletteColor(palette, d.level, dark),
                    color: isZero
                      ? "var(--text-muted)"
                      : d.level >= 4
                        ? dark
                          ? "#101216"
                          : "#ffffff"
                        : d.level === 3
                          ? dark || palette === "amethyst"
                            ? "#ffffff"
                            : "#111318"
                          : "var(--text-primary)",
                    outline: isSel ? "2px solid var(--accent-primary)" : "1px solid var(--border-subtle)"
                  }}
                >
                  {isZero ? "×" : d.level >= 4 ? "●" : "•"}
                </button>
              );
            })}
          </div>

          {/* 50% 用量集中度洞察条 + 日均/活跃日均 */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-[11.5px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <span className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
              <Calendar size={12} style={{ color: paletteColor(palette, 3, dark) }} />
              {overview.concentration ? (
                <span>
                  50% 用量集中在{" "}
                  <strong className="font-mono-num" style={{ color: "var(--text-primary)" }}>
                    {shortMonthDay(overview.concentration.startDate)} –{" "}
                    {shortMonthDay(overview.concentration.endDate)}
                  </strong>
                  （{overview.concentration.days} 天 · 占{" "}
                  <span className="font-mono-num">{overview.concentration.sharePct.toFixed(1)}%</span>）·
                  峰值{" "}
                  <span className="font-mono-num font-semibold" style={{ color: "var(--text-primary)" }}>
                    {shortMonthDay(overview.concentration.peakDate)}{" "}
                    {formatCompactTokens(overview.concentration.peakTokens)}（
                    {overview.concentration.peakSharePct.toFixed(1)}%）
                  </span>
                </span>
              ) : (
                <span>暂无足够调用数据生成集中度洞察</span>
              )}
            </span>

            <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              折合每天{" "}
              <strong style={{ color: "var(--text-primary)" }}>
                {formatCost(
                  currency === "CNY" ? overview.dailyAvgCostCny : overview.dailyAvgCostUsd,
                  currency,
                  2
                )}
              </strong>{" "}
              · 活跃日均{" "}
              <strong style={{ color: "var(--text-primary)" }}>
                {formatCost(
                  currency === "CNY"
                    ? overview.activeDailyAvgCostCny
                    : overview.activeDailyAvgCostUsd,
                  currency,
                  2
                )}
              </strong>
            </span>
          </div>
        </div>
      )}
    </section>
  );
}

export function BreakdownRankTable({
  title,
  rows,
  currency,
  onFilterByRow
}: {
  title: string;
  rows: UsageBreakdownRow[];
  currency: "CNY" | "USD";
  onFilterByRow?: (row: UsageBreakdownRow) => void;
}) {
  return (
    <section className="codex-card flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-[14px] font-semibold">{title}</h3>
        <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
          共 {rows.length} 项
        </span>
      </div>

      <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "var(--border-subtle)" }}>
        <table className="w-full border-collapse text-left text-[12px]">
          <thead>
            <tr
              className="border-b text-[11px]"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-muted)"
              }}
            >
              <th className="px-3 py-2 font-semibold">名称</th>
              <th className="px-2.5 py-2 text-right font-semibold">请求数 / 成功率</th>
              <th className="px-2.5 py-2 text-right font-semibold">真实消耗 Tokens / 占比</th>
              <th className="px-2.5 py-2 text-right font-semibold">缓存命中率</th>
              <th className="px-2.5 py-2 text-right font-semibold">均速 / 平均 TTFT</th>
              <th className="px-3 py-2 text-right font-semibold">参考成本 / 占比</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                  当前筛选范围内暂无统计数据
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr
                  key={r.key}
                  onClick={() => onFilterByRow?.(r)}
                  className="cursor-pointer border-b last:border-b-0 hover:opacity-95"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <td className="px-3 py-2.5">
                    <div className="font-mono-num font-semibold">{r.label}</div>
                    {r.modelId && (
                      <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                        {r.providerName}
                        {r.backupCount > 0 ? ` · 含 ${r.backupCount} 次备线` : ""}
                      </div>
                    )}
                  </td>
                  <td className="px-2.5 py-2.5 text-right font-mono-num">
                    <div>{formatExactInt(r.requestCount)}</div>
                    <div className="text-[10.5px]" style={{ color: r.successRate >= 95 ? "var(--semantic-success)" : "var(--semantic-warning)" }}>
                      {r.successRate.toFixed(1)}% 成功
                    </div>
                  </td>
                  <td className="px-2.5 py-2.5 text-right font-mono-num">
                    <div>{formatCompactTokens(r.totalTokens)}</div>
                    <div className="mt-0.5 flex items-center justify-end gap-1.5">
                      <div className="h-1.5 w-16 overflow-hidden rounded-full" style={{ background: "var(--bg-surface-elevated)" }}>
                        <div className="h-full" style={{ width: `${r.tokenSharePct}%`, background: "var(--accent-primary)" }} />
                      </div>
                      <span className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                        {r.tokenSharePct.toFixed(1)}%
                      </span>
                    </div>
                  </td>
                  <td className="px-2.5 py-2.5 text-right font-mono-num" style={{ color: "var(--semantic-cache)" }}>
                    {r.cacheHitRate.toFixed(1)}%
                  </td>
                  <td className="px-2.5 py-2.5 text-right font-mono-num">
                    <div>{r.avgTokensPerSec != null ? `${r.avgTokensPerSec.toFixed(1)} tok/s` : "—"}</div>
                    <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                      TTFT {formatDurationMs(r.avgTtftMs)} · 总 {formatDurationMs(r.avgTotalMs)}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono-num">
                    <div className="font-semibold">
                      {formatCost(currency === "CNY" ? r.costCny : r.costUsd, currency)}
                    </div>
                    <div className="text-[10.5px]" style={{ color: r.hasUnpricedLogs ? "var(--semantic-warning)" : "var(--text-muted)" }}>
                      {r.hasUnpricedLogs ? "含未定价项" : `${r.costSharePct.toFixed(1)}%`}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function CostBudgetView({
  overview,
  currency,
  onSaveBudget
}: {
  overview: UsageOverview;
  currency: "CNY" | "USD";
  onSaveBudget: (budgetCny: number | null) => Promise<void>;
}) {
  const [budgetInput, setBudgetInput] = useState(
    overview.preferences.monthlyBudgetCny != null ? String(overview.preferences.monthlyBudgetCny) : ""
  );
  const budgetCny = overview.preferences.monthlyBudgetCny;
  const usedPct =
    budgetCny && budgetCny > 0 ? Math.min(100, (overview.monthCostCny / budgetCny) * 100) : 0;

  return (
    <section className="codex-card flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Wallet size={15} style={{ color: "var(--semantic-success)" }} />
          <h3 className="text-[14px] font-semibold">API 参考金额与月度预算追踪</h3>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="number"
            step="1"
            min="0"
            value={budgetInput}
            onChange={(e) => setBudgetInput(e.target.value)}
            placeholder="设置月预算 (¥ CNY)"
            className="w-[150px] rounded-lg border px-2.5 py-1 font-mono-num text-[12px] outline-none"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          />
          <button
            type="button"
            onClick={() => {
              const n = Number(budgetInput.trim());
              void onSaveBudget(budgetInput.trim() && Number.isFinite(n) && n > 0 ? n : null);
            }}
            className="btn-primary rounded-lg px-3 py-1 text-[12px] font-medium"
          >
            保存预算
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <BudgetStat
          label="周期总花费（主币种）"
          value={formatCost(currency === "CNY" ? overview.totalCostCny : overview.totalCostUsd, currency, 4)}
          sub={
            currency === "CNY"
              ? `≈ ${formatCost(overview.totalCostUsd, "USD", 4)}`
              : `≈ ${formatCost(overview.totalCostCny, "CNY", 4)}`
          }
        />
        <BudgetStat
          label="折合每天花费"
          value={formatCost(currency === "CNY" ? overview.dailyAvgCostCny : overview.dailyAvgCostUsd, currency, 4)}
          sub={`按 ${overview.naturalDays} 自然日均摊`}
        />
        <BudgetStat
          label="活跃日均花费"
          value={formatCost(currency === "CNY" ? overview.activeDailyAvgCostCny : overview.activeDailyAvgCostUsd, currency, 4)}
          sub={`共 ${overview.activeDays} 个活跃日`}
        />
        <BudgetStat
          label="本地题库省流估算"
          value={`省 ¥${overview.bankSavedEstCny.toFixed(2)}`}
          sub={`题库拦截 ${formatExactInt(overview.bankSavedCount)} 次调用`}
        />
      </div>

      <div
        className="flex flex-col gap-1.5 rounded-xl border p-3"
        style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center justify-between text-[12px]">
          <span>
            本月累计参考金额：
            <strong className="ml-1 font-mono-num">¥{overview.monthCostCny.toFixed(4)}</strong>
          </span>
          <span className="font-mono-num" style={{ color: usedPct >= 85 ? "var(--semantic-danger)" : "var(--text-secondary)" }}>
            {budgetCny ? `月预算 ¥${budgetCny.toFixed(2)} · 已用 ${usedPct.toFixed(1)}%` : "尚未设置月预算上限"}
          </span>
        </div>
        <div className="h-2.5 w-full overflow-hidden rounded-full" style={{ background: "var(--bg-surface)" }}>
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${usedPct}%`,
              background:
                usedPct >= 90
                  ? "var(--semantic-danger)"
                  : usedPct >= 70
                    ? "var(--semantic-warning)"
                    : "var(--semantic-success)"
            }}
          />
        </div>
      </div>
    </section>
  );
}

function BudgetStat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div
      className="rounded-xl border p-3"
      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
    >
      <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
        {label}
      </div>
      <div className="mt-1 font-mono-num text-[18px] font-bold">{value}</div>
      <div className="mt-0.5 font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
        {sub}
      </div>
    </div>
  );
}
