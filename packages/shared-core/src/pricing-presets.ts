// 内置主流视觉/推理模型官方参考单价表（每 1M Tokens，支持用户覆写）

import type { ModelPricing } from "./usage-metrics.ts";

export interface ModelPricingPreset extends ModelPricing {
  pattern: string;
  label: string;
}

export const MODEL_PRICING_PRESETS: ModelPricingPreset[] = [
  { pattern: "^qwen3-vl-plus", label: "Qwen3-VL-Plus", currency: "CNY", inputPricePerM: 2.0, outputPricePerM: 6.0, cacheReadPricePerM: 0.2 },
  { pattern: "^qwen3-vl-flash", label: "Qwen3-VL-Flash", currency: "CNY", inputPricePerM: 0.3, outputPricePerM: 1.2, cacheReadPricePerM: 0.03 },
  { pattern: "^deepseek-flash", label: "DeepSeek Flash", currency: "CNY", inputPricePerM: 1.0, outputPricePerM: 4.0, cacheReadPricePerM: 0.1 },
  { pattern: "^deepseek-chat", label: "DeepSeek Chat", currency: "CNY", inputPricePerM: 2.0, outputPricePerM: 8.0, cacheReadPricePerM: 0.2 },
  { pattern: "^glm-5\\.3-flash", label: "GLM-5.3-Flash", currency: "CNY", inputPricePerM: 0.5, outputPricePerM: 2.0, cacheReadPricePerM: 0.05 },
  { pattern: "^gemini-2\\.5-flash", label: "Gemini 2.5 Flash", currency: "USD", inputPricePerM: 0.3, outputPricePerM: 2.5, cacheReadPricePerM: 0.03 },
  { pattern: "^gemini-2\\.5-pro", label: "Gemini 2.5 Pro", currency: "USD", inputPricePerM: 1.25, outputPricePerM: 10.0, cacheReadPricePerM: 0.125 },
  { pattern: "^gpt-4o-mini", label: "GPT-4o mini", currency: "USD", inputPricePerM: 0.15, outputPricePerM: 0.6, cacheReadPricePerM: 0.075 },
  { pattern: "^gpt-4o", label: "GPT-4o", currency: "USD", inputPricePerM: 2.5, outputPricePerM: 10.0, cacheReadPricePerM: 1.25 },
  { pattern: "^claude-sonnet-4", label: "Claude Sonnet 4", currency: "USD", inputPricePerM: 3.0, outputPricePerM: 15.0, cacheReadPricePerM: 0.3, cacheWritePricePerM: 3.75 }
];

export function matchPricingPreset(modelId: string): ModelPricingPreset | null {
  const id = (modelId || "").trim();
  if (!id) return null;
  for (const preset of MODEL_PRICING_PRESETS) {
    if (new RegExp(preset.pattern, "i").test(id)) return preset;
  }
  return null;
}
