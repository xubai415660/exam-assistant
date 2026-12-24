// 知微 · Lucid Desktop 共享核心：模型供应商预设、端点规范化、视觉/推理映射
// 移植并演进自 chrome-extension/model-providers.js

export type ProviderPresetKey = "deepseek" | "qwen" | "zhipu" | "gemini" | "openai" | "anthropic" | "relay";
export type ProviderProtocol = "openai_compatible" | "anthropic" | "gemini";
export type ReasoningEffort = "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export interface ProviderPreset {
  key: ProviderPresetKey;
  name: string;
  protocol: ProviderProtocol;
  endpoint: string;
  defaultModel: string;
}

export const PROVIDER_PRESETS: Record<ProviderPresetKey, ProviderPreset> = {
  deepseek: {
    key: "deepseek",
    name: "DeepSeek",
    protocol: "openai_compatible",
    endpoint: "https://api.deepseek.com",
    defaultModel: "deepseek-flash"
  },
  qwen: {
    key: "qwen",
    name: "阿里云百炼",
    protocol: "openai_compatible",
    endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen3-vl-plus"
  },
  zhipu: {
    key: "zhipu",
    name: "智谱 BigModel",
    protocol: "openai_compatible",
    endpoint: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5.3-flash"
  },
  gemini: {
    key: "gemini",
    name: "Google Gemini",
    protocol: "openai_compatible",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash"
  },
  openai: {
    key: "openai",
    name: "OpenAI",
    protocol: "openai_compatible",
    endpoint: "https://api.openai.com/v1",
    defaultModel: "gpt-4o"
  },
  anthropic: {
    key: "anthropic",
    name: "Anthropic Claude",
    protocol: "anthropic",
    endpoint: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5"
  },
  relay: {
    key: "relay",
    name: "中转 / 自定义兼容",
    protocol: "openai_compatible",
    endpoint: "https://api.kakouai.com",
    defaultModel: ""
  }
};

const VISION_HINT =
  /(vl|vision|omni|multimodal|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo|gpt-[5-9]|gpt-\d{2}|\bo[1-9](?:[-.]|$)|gemini|claude-[3-9]|claude-(sonnet|opus|haiku)|qvq|qwen3\.[5-9]|glm-[4-9].*v|doubao.*(seed|1\.5|1\.6|2)|step-1v|internvl|pixtral|llava|minicpm-v|grok-[2-9]|kimi)/i;
const UTILITY_MODEL =
  /(embedding|tts|whisper|transcribe|dall-e|moderation|rerank|bge-|sora|midjourney|flux|suno|kling|cogvideo|veo|wanx|audio-preview|realtime)/i;
const REASONING_HINT =
  /(gpt-[5-9]|gpt-\d{2}|\bo[1-9](?:[-.]|$)|reasoner|thinking|qvq|r1|gemini-2\.5|gemini-3|claude-(?:3\.7|4|sonnet-4|opus-4))/i;
const VALID_EFFORTS = new Set<string>(["none", "minimal", "low", "medium", "high", "xhigh"]);
const FLASH_GLM = /^glm-5\.3-flash(?:x)?(?:-|$)/i;

export function parseEndpoint(raw: unknown): URL | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(/^[\w+.-]+:\/\//.test(value) ? value : `https://${value}`);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function providerOf(url: URL | null): "deepseek" | "qwen" | "zhipu" | "anthropic" | "compatible" {
  const host = url?.hostname || "";
  if (host === "api.deepseek.com") return "deepseek";
  if (/^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$|\.maas\.aliyuncs\.com$/.test(host)) return "qwen";
  if (host === "open.bigmodel.cn") return "zhipu";
  if (host === "api.anthropic.com") return "anthropic";
  return "compatible";
}

function basePath(url: URL): string {
  return url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|messages|models)$/i, "");
}

export function chatUrl(endpoint: string, protocol: ProviderProtocol = "openai_compatible"): string {
  const url = parseEndpoint(endpoint);
  if (!url) return "";
  url.hash = "";
  if (protocol === "anthropic" || providerOf(url) === "anthropic") {
    if (/\/messages\/?$/i.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/+$/, "");
      return url.href;
    }
    let base = basePath(url);
    if (!base) base = "/v1";
    url.pathname = `${base}/messages`;
    return url.href;
  }
  if (/\/chat\/completions\/?$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/+$/, "");
    return url.href;
  }
  let base = basePath(url);
  if (!base) {
    const defaults: Record<string, string> = {
      deepseek: "",
      qwen: "/compatible-mode/v1",
      zhipu: "/api/paas/v4",
      compatible: "/v1"
    };
    base = defaults[providerOf(url)] ?? "/v1";
  } else if (!/\/(v\d+\w*|openai)$/i.test(base)) {
    base += "/v1";
  }
  url.pathname = `${base}/chat/completions`;
  return url.href;
}

export function knownVision(id: string): boolean | null {
  if (/^(deepseek-flash|deepseek-v4-flash-vision-exp)(?:$|:\w+$)/i.test(id) || FLASH_GLM.test(id)) return true;
  if (UTILITY_MODEL.test(id)) return false;
  if (
    /^(deepseek-(chat|reasoner|v3(?:[.-].*)?|r1(?:-.*)?|v4-(?:pro|flash)|pro)|glm-5(?:[.-](?:2|3|4))?(?:-air|-turbo|-plus)?|qwen-(?:turbo|plus|max)(?:-latest|-\d{4}-\d{2}-\d{2})?|gpt-3\.5(?:-.*)?)$/i.test(
      id
    )
  ) {
    return false;
  }
  return null;
}

export function visionOrder(item: { id: string; vision?: boolean | null }): 0 | 1 | 2 | 3 {
  const supported = item.vision ?? knownVision(item.id);
  if (supported === true) return 0;
  if (supported === false) return 3;
  return VISION_HINT.test(item.id) ? 1 : 2;
}

export function reasoningFor(route: { endpoint: string; model: string; effort?: ReasoningEffort }): {
  active: boolean;
  params: Record<string, unknown>;
} {
  const provider = providerOf(parseEndpoint(route.endpoint));
  const effort = route.effort && VALID_EFFORTS.has(route.effort) ? route.effort : "";
  const levelMap: Record<string, string> = { minimal: "low", low: "low", medium: "high", high: "high", xhigh: "max" };
  const level = levelMap[effort];

  if (provider === "deepseek") {
    return {
      active: effort !== "none",
      params: {
        thinking: { type: effort === "none" ? "disabled" : "enabled" },
        ...(level ? { reasoning_effort: level } : {})
      }
    };
  }
  if (provider === "qwen") {
    const canSwitchThinking =
      /^qwen(?:4|3(?:-vl|\.\d)|3-omni)/i.test(route.model) && !/-instruct(?:-|$)/i.test(route.model);
    const active =
      /-thinking(?:-|$)/i.test(route.model) ||
      (canSwitchThinking && (effort ? effort !== "none" : !/^qwen3-vl/i.test(route.model)));
    return {
      active,
      params: canSwitchThinking && effort && !/-thinking(?:-|$)/i.test(route.model) ? { enable_thinking: active } : {}
    };
  }
  if (provider === "zhipu") {
    const alwaysOn = /^glm-(?:5\.4|5\.3)(?:$|-)/i.test(route.model);
    const canThink = /^glm-(?:4\.[5-9]|5)/i.test(route.model);
    if (!canThink) return { active: false, params: {} };
    const alwaysOnLevel = effort === "none" ? "low" : level;
    return {
      active: alwaysOn || effort !== "none",
      params: {
        thinking: { type: alwaysOn || effort !== "none" ? "enabled" : "disabled" },
        ...(alwaysOn && alwaysOnLevel
          ? { reasoning_effort: alwaysOnLevel }
          : /^glm-5\.2(?:$|-)/i.test(route.model) && effort
            ? { reasoning_effort: effort }
            : {})
      }
    };
  }
  return {
    active: (Boolean(effort) && effort !== "none") || REASONING_HINT.test(route.model),
    params: effort ? { reasoning_effort: effort } : {}
  };
}
