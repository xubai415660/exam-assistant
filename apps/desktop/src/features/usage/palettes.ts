import type { HeatmapPaletteKey } from "../../lib/ipc";

export interface HeatmapPalette {
  key: HeatmapPaletteKey;
  name: string;
  desc: string;
  light: [string, string, string, string, string]; // L0..L4
  dark: [string, string, string, string, string]; // L0..L4
}

// 严格对齐 prompt/02-Design-设计文档.md 4.2 节热力图色阶方案
export const HEATMAP_PALETTES: Record<HeatmapPaletteKey, HeatmapPalette> = {
  amethyst: {
    key: "amethyst",
    name: "紫晶（默认）",
    desc: "深度洞察紫晶色阶",
    light: ["rgba(15,23,42,0.06)", "#EDE9FE", "#C4B5FD", "#8B5CF6", "#6D28D9"],
    dark: ["rgba(255,255,255,0.06)", "#2E1065", "#5B21B6", "#7C3AED", "#A855F7"]
  },
  aurora: {
    key: "aurora",
    name: "极光青",
    desc: "清透科技青蓝色阶",
    light: ["rgba(15,23,42,0.06)", "#CFFAFE", "#67E8F9", "#06B6D4", "#0E7490"],
    dark: ["rgba(255,255,255,0.06)", "#083344", "#155E75", "#0284C7", "#38BDF8"]
  },
  emerald: {
    key: "emerald",
    name: "翡翠绿",
    desc: "沉稳自然翡翠色阶",
    light: ["rgba(15,23,42,0.06)", "#DCFCE7", "#86EFAC", "#22C55E", "#15803D"],
    dark: ["rgba(255,255,255,0.06)", "#052E16", "#166534", "#16A34A", "#4ADE80"]
  },
  amber: {
    key: "amber",
    name: "琥珀暖金",
    desc: "高辨识暖金色阶",
    light: ["rgba(15,23,42,0.06)", "#FEF3C7", "#FCD34D", "#F59E0B", "#B45309"],
    dark: ["rgba(255,255,255,0.06)", "#451A03", "#92400E", "#D97706", "#FBBF24"]
  }
};

export const SCENARIO_LABELS: Record<string, string> = {
  all: "全部场景",
  crop: "框选识题",
  region: "监控区识题",
  fullscreen: "全屏识题",
  auto_watch: "自动监测",
  retry: "记录重识",
  vision_test: "识图测试"
};

export function isDarkDocument(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.getAttribute("data-theme") !== "light";
}

export function paletteColor(paletteKey: HeatmapPaletteKey, level: number, dark: boolean): string {
  const pal = HEATMAP_PALETTES[paletteKey] ?? HEATMAP_PALETTES.amethyst;
  const idx = Math.max(0, Math.min(4, Math.round(level))) as 0 | 1 | 2 | 3 | 4;
  return dark ? pal.dark[idx] : pal.light[idx];
}

export function formatCompactTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return String(Math.round(n));
}

export function formatExactInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function formatCost(val: number | null | undefined, currency: "CNY" | "USD", digits = 4): string {
  if (val == null || Number.isNaN(val)) return "未定价";
  const sym = currency === "CNY" ? "¥" : "$";
  if (val >= 100) return `${sym}${val.toFixed(2)}`;
  if (val >= 1) return `${sym}${val.toFixed(digits > 2 ? 3 : digits)}`;
  return `${sym}${val.toFixed(digits)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

export function shortMonthDay(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[1]}.${parts[2]}`;
}
