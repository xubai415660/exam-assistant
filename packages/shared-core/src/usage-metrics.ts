// 知微 · Lucid Desktop 共享核心：Token 归一化、缓存命中率、双币种成本与活动集中度计算

export type UsageProtocol = "openai_compatible" | "anthropic";

export interface RawProviderUsage {
  prompt_tokens?: number;
  input_tokens?: number;
  completion_tokens?: number;
  output_tokens?: number;
  prompt_cache_hit_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_creation_tokens?: number;
  };
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
}

export interface NormalizedUsage {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cacheHitRate: number; // 0..100
}

export interface ModelPricing {
  currency: "USD" | "CNY";
  inputPricePerM: number | null;
  outputPricePerM: number | null;
  cacheReadPricePerM?: number | null;
  cacheWritePricePerM?: number | null;
}

export interface ComputedCost {
  costUsd: number | null;
  costCny: number | null;
}

export function normalizeUsage(raw: RawProviderUsage, protocol: UsageProtocol = "openai_compatible"): NormalizedUsage {
  const rawPrompt = Math.max(0, Number(raw.prompt_tokens ?? raw.input_tokens ?? 0) || 0);
  const cacheRead = Math.max(
    0,
    Number(
      raw.prompt_tokens_details?.cached_tokens ??
        raw.prompt_cache_hit_tokens ??
        raw.cache_read_input_tokens ??
        0
    ) || 0
  );
  const cacheWrite = Math.max(
    0,
    Number(raw.cache_creation_input_tokens ?? raw.prompt_tokens_details?.cache_creation_tokens ?? 0) || 0
  );
  const outputTokens = Math.max(0, Number(raw.completion_tokens ?? raw.output_tokens ?? 0) || 0);
  const reasoningTokens = Math.max(0, Number(raw.completion_tokens_details?.reasoning_tokens ?? 0) || 0);

  const uncachedInput =
    protocol === "anthropic" ? rawPrompt : Math.max(0, rawPrompt - cacheRead - cacheWrite);
  const totalInput = uncachedInput + cacheRead + cacheWrite;
  const totalTokens = totalInput + outputTokens;
  const cacheHitRate = totalInput > 0 ? Number(((cacheRead / totalInput) * 100).toFixed(1)) : 0;

  return {
    uncachedInputTokens: uncachedInput,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalInputTokens: totalInput,
    outputTokens,
    reasoningTokens,
    totalTokens,
    cacheHitRate
  };
}

export function computeRequestCost(
  usage: NormalizedUsage,
  pricing: ModelPricing | null | undefined,
  fxRateUsdCny = 7.2
): ComputedCost {
  if (!pricing || pricing.inputPricePerM == null || pricing.outputPricePerM == null) {
    return { costUsd: null, costCny: null };
  }
  const cacheReadPrice = pricing.cacheReadPricePerM ?? pricing.inputPricePerM * 0.1;
  const cacheWritePrice = pricing.cacheWritePricePerM ?? pricing.inputPricePerM;

  const nativeCost =
    (usage.uncachedInputTokens * pricing.inputPricePerM +
      usage.cacheReadTokens * cacheReadPrice +
      usage.cacheWriteTokens * cacheWritePrice +
      usage.outputTokens * pricing.outputPricePerM) /
    1_000_000;

  if (pricing.currency === "CNY") {
    return {
      costCny: Number(nativeCost.toFixed(6)),
      costUsd: Number((nativeCost / fxRateUsdCny).toFixed(6))
    };
  }
  return {
    costUsd: Number(nativeCost.toFixed(6)),
    costCny: Number((nativeCost * fxRateUsdCny).toFixed(6))
  };
}

export function computeTokensPerSec(outputTokens: number, streamDurationMs: number): number | null {
  if (outputTokens < 10 || streamDurationMs < 200) return null;
  return Number((outputTokens / (streamDurationMs / 1000)).toFixed(1));
}
