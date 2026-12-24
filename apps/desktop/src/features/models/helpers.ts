import { chatUrl, parseEndpoint, providerOf } from "@lucid/shared-core";
import type { ImageDetail, ProviderProtocol, ReasoningEffort } from "../../lib/ipc";

export const EFFORT_OPTIONS: Array<{
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
  desc: string;
}> = [
  { value: "", label: "默认", shortLabel: "默认", desc: "沿用模型与厂商默认思考策略" },
  { value: "none", label: "关", shortLabel: "关", desc: "尽量关闭思考链，追求最低首字延迟" },
  { value: "minimal", label: "极低", shortLabel: "极低", desc: "轻量思考，适合直觉客观题" },
  { value: "low", label: "低", shortLabel: "低", desc: "速度与准确率均衡（常规考试推荐）" },
  { value: "medium", label: "中", shortLabel: "中", desc: "中等深度推理，适合多选题与易错题" },
  { value: "high", label: "高", shortLabel: "高", desc: "深度推理（首字超时放宽至 24s / 总 45s）" },
  { value: "xhigh", label: "极高", shortLabel: "极高", desc: "最高推理预算，适合复杂计算与压轴题" }
];

export const IMAGE_DETAIL_OPTIONS: Array<{
  value: ImageDetail;
  label: string;
  hint: string;
}> = [
  { value: "auto", label: "自动", hint: "平衡清晰度与 Token 消耗" },
  { value: "low", label: "省流", hint: "低分辨率快速识图，降低延迟" },
  { value: "high", label: "高清", hint: "密集文字/小字公式更清晰（Qwen 启用高分模式）" }
];

export const PROTOCOL_LABELS: Record<ProviderProtocol, string> = {
  openai_compatible: "OpenAI 兼容",
  anthropic: "Anthropic 原生",
  gemini: "Gemini 兼容"
};

export function effortLabel(effort: ReasoningEffort | string | undefined): string {
  const found = EFFORT_OPTIONS.find((item) => item.value === (effort || ""));
  return found ? found.shortLabel : "默认";
}

export function resolveChatEndpointPreview(endpoint: string, protocol: ProviderProtocol): {
  valid: boolean;
  text: string;
} {
  const trimmed = endpoint.trim();
  if (!trimmed) {
    return { valid: false, text: "等待输入接口地址" };
  }
  const resolved = chatUrl(trimmed, protocol);
  if (!resolved) {
    return { valid: false, text: "接口地址格式无效" };
  }
  return { valid: true, text: resolved };
}

/**
 * 厂商思考档位映射提示（对齐扩展端 thinkingHint 并补充 Anthropic 原生映射）
 */
export function thinkingHint(endpoint: string, protocol: ProviderProtocol, modelId: string): string {
  const url = parseEndpoint(endpoint);
  const kind = providerOf(url);
  if (protocol === "anthropic" || kind === "anthropic") {
    return "Anthropic 原生映射：关档关闭思考；极低/低 → 1024、中 → 2048、高 → 4096、极高 → 8192 thinking budget_tokens。";
  }
  if (kind === "zhipu" && /^glm-5\.3-flash(?:x)?(?:-|$)/i.test(modelId)) {
    return "GLM-5.3-Flash 始终开启思考：关/极低/低映射为 low，中/高映射为 high，极高映射为 max。";
  }
  if (kind === "deepseek") {
    return "DeepSeek 映射：关档关闭思考；极低/低映射为 low，中/高映射为 high，极高映射为 max。";
  }
  if (kind === "qwen") {
    return "阿里云百炼映射：支持切换思考的模型用关档关闭，其余显式档位下发 enable_thinking=true；默认档沿用模型设置。";
  }
  return "按 OpenAI 兼容标准下发 reasoning_effort；若目标中转拒绝扩展参数将自动剥离并重试一次。";
}

export function formatUnitPrice(val: number | null | undefined, currency: "USD" | "CNY"): string {
  if (val == null || Number.isNaN(val)) return "—";
  const sym = currency === "CNY" ? "¥" : "$";
  return `${sym}${val}`;
}

export function isBuiltinProvider(id: string): boolean {
  return ["deepseek", "qwen", "zhipu", "gemini", "openai", "anthropic", "relay"].includes(id);
}
