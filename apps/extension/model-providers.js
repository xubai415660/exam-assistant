const examModelProviders = (() => {
  const presets = {
    relay: { endpoint: "https://api.kakouai.com", model: "" },
    deepseek: { endpoint: "https://api.deepseek.com", model: "deepseek-flash" },
    qwen: { endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen3-vl-plus" },
    zhipu: { endpoint: "https://open.bigmodel.cn/api/paas/v4", model: "glm-5.3-flash" },
    gemini: { endpoint: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
    openai: { endpoint: "https://api.openai.com/v1", model: "gpt-4o" }
  };
  const visionHint = /(vl|vision|omni|multimodal|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo|gpt-[5-9]|gpt-\d{2}|\bo[1-9](?:[-.]|$)|gemini|claude-[3-9]|claude-(sonnet|opus|haiku)|qvq|qwen3\.[5-9]|glm-[4-9].*v|doubao.*(seed|1\.5|1\.6|2)|step-1v|internvl|pixtral|llava|minicpm-v|grok-[2-9]|kimi)/i;
  const utilityModel = /(embedding|tts|whisper|transcribe|dall-e|moderation|rerank|bge-|sora|midjourney|flux|suno|kling|cogvideo|veo|wanx|audio-preview|realtime)/i;
  const reasoningHint = /(gpt-[5-9]|gpt-\d{2}|\bo[1-9](?:[-.]|$)|reasoner|thinking|qvq|r1|gemini-2\.5|gemini-3|claude-(?:3\.7|4|sonnet-4|opus-4))/i;
  const validEfforts = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);
  const flashGlm = /^glm-5\.3-flash(?:x)?(?:-|$)/i;

  function parseEndpoint(raw) {
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    if (!value) return null;
    try {
      const url = new URL(/^[\w+.-]+:\/\//.test(value) ? value : `https://${value}`);
      return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url : null;
    } catch (_) {
      return null;
    }
  }

  function providerOf(url) {
    const host = url?.hostname || "";
    if (host === "api.deepseek.com") return "deepseek";
    if (/^dashscope(?:-[a-z0-9-]+)?\.aliyuncs\.com$|\.maas\.aliyuncs\.com$/.test(host)) return "qwen";
    if (host === "open.bigmodel.cn") return "zhipu";
    return "compatible";
  }

  function basePath(url) {
    return url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models)$/i, "");
  }

  function chatUrl(endpoint) {
    const url = parseEndpoint(endpoint);
    if (!url) return "";
    url.hash = "";
    if (/\/chat\/completions\/?$/i.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/+$/, "");
      return url.href;
    }
    let base = basePath(url);
    if (!base) {
      const defaults = { deepseek: "", qwen: "/compatible-mode/v1", zhipu: "/api/paas/v4", compatible: "/v1" };
      base = defaults[providerOf(url)];
    } else if (!/\/(v\d+\w*|openai)$/i.test(base)) {
      base += "/v1";
    }
    url.pathname = `${base}/chat/completions`;
    return url.href;
  }

  function modelsUrls(endpoint) {
    const url = parseEndpoint(endpoint);
    if (!url) return [];
    url.hash = "";
    const base = basePath(url);
    const provider = providerOf(url);
    const paths = {
      deepseek: ["/models"],
      qwen: ["/api/v1/models"],
      zhipu: [base ? `${base}/models` : "/api/paas/v4/models"]
    }[provider] || (/\/(v\d+\w*|openai)$/i.test(base)
      ? [`${base}/models`]
      : [`${base}/v1/models`, `${base}/models`]);
    return paths.map(path => {
      url.pathname = path;
      return url.href;
    });
  }

  function sameOrigin(a, b) {
    const first = parseEndpoint(a);
    return !!first && first.origin === parseEndpoint(b)?.origin;
  }

  function routeFor(config, backup = false) {
    const endpoint = backup ? config.backupEndpoint || config.endpoint : config.endpoint;
    const crossOrigin = backup && !!config.backupEndpoint && !sameOrigin(endpoint, config.endpoint);
    return {
      name: backup ? "备线" : "主线",
      endpoint,
      apiKey: backup ? config.backupApiKey || (crossOrigin ? "" : config.apiKey) : config.apiKey,
      model: backup ? config.backupModel : config.model,
      effort: backup ? config.backupEffort : config.reasoningEffort,
      crossOrigin
    };
  }

  function knownVision(id) {
    if (/^(deepseek-flash|deepseek-v4-flash-vision-exp)(?:$|:\w+$)/i.test(id) || flashGlm.test(id)) return true;
    if (utilityModel.test(id)) return false;
    if (/^(deepseek-(chat|reasoner|v3(?:[.-].*)?|r1(?:-.*)?|v4-(?:pro|flash)|pro)|glm-5(?:[.-](?:2|3|4))?(?:-air|-turbo|-plus)?|qwen-(?:turbo|plus|max)(?:-latest|-\d{4}-\d{2}-\d{2})?|gpt-3\.5(?:-.*)?)$/i.test(id)) return false;
    return null;
  }

  function visionCapability(id, catalog, endpoint) {
    const row = catalog?.endpoint === chatUrl(endpoint) && Array.isArray(catalog.models)
      ? catalog.models.find(item => item?.id === id && typeof item.vision === "boolean") : null;
    return row?.vision ?? knownVision(id);
  }

  function identifyVision(item) {
    const inputs = item?.input_modalities ?? item?.inference_metadata?.request_modality ?? item?.architecture?.input_modalities ?? item?.modalities?.input;
    if (Array.isArray(inputs) && inputs.length) return inputs.some(value => /^image(s)?$/i.test(value));
    if (typeof item?.vision === "boolean") return item.vision;
    if (item?.capabilities?.includes?.("VU")) return true;
    return null;
  }

  function modelEntries(json) {
    const lists = [json, json?.data, json?.models, json?.list, json?.data?.data, json?.data?.models,
      json?.data?.list, json?.result, json?.output?.models];
    const entries = new Map();
    for (const list of lists.filter(Array.isArray)) {
      for (const item of list) {
        const id = String(typeof item === "string" ? item : item?.id || item?.model || item?.name || item?.model_name || "")
          .trim().replace(/^models\//, "");
        if (id) entries.set(id, { id, vision: identifyVision(item) ?? entries.get(id)?.vision ?? null });
      }
    }
    return [...entries.values()];
  }

  function visionOrder({ id, vision }) {
    const supported = vision ?? knownVision(id);
    if (supported === true) return 0;
    if (supported === false) return 3;
    return visionHint.test(id) ? 1 : 2;
  }

  function reasoningFor(route) {
    const provider = providerOf(parseEndpoint(route.endpoint));
    const effort = validEfforts.has(route.effort) ? route.effort : "";
    const level = { minimal: "low", low: "low", medium: "high", high: "high", xhigh: "max" }[effort];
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
      const canSwitchThinking = /^qwen(?:4|3(?:-vl|\.\d)|3-omni)/i.test(route.model) && !/-instruct(?:-|$)/i.test(route.model);
      const active = /-thinking(?:-|$)/i.test(route.model) || (canSwitchThinking && (effort ? effort !== "none" : !/^qwen3-vl/i.test(route.model)));
      return { active, params: canSwitchThinking && effort && !/-thinking(?:-|$)/i.test(route.model) ? { enable_thinking: active } : {} };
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
          ...(alwaysOn && alwaysOnLevel ? { reasoning_effort: alwaysOnLevel } : /^glm-5\.2(?:$|-)/i.test(route.model) && effort ? { reasoning_effort: effort } : {})
        }
      };
    }
    return { active: (!!effort && effort !== "none") || reasoningHint.test(route.model), params: effort ? { reasoning_effort: effort } : {} };
  }

  function routeError(route, catalog) {
    if (!route.endpoint || !route.model) return `请填写${route.name}接口地址和模型名称。`;
    if (!chatUrl(route.endpoint)) return `${route.name}接口地址无效。`;
    if (!route.apiKey) return route.crossOrigin ? "备线与主线不同源，请单独填写备用 API Key。" : `请填写${route.name} API Key。`;
    if (visionCapability(route.model, catalog, route.endpoint) === false) return `${route.name}模型 ${route.model} 不支持图片输入，请选择视觉模型。`;
    return "";
  }

  function requestBody(route, { systemPrompt, text, image, detail, stream, maxTokens, temperature }, withOptions) {
    const provider = providerOf(parseEndpoint(route.endpoint));
    const reasoning = reasoningFor(route);
    const imageUrl = { url: image };
    if (detail && (provider === "compatible" || provider === "deepseek")) imageUrl.detail = detail;
    const imagePart = { type: "image_url", image_url: imageUrl };
    const userText = provider === "qwen" && systemPrompt ? `${systemPrompt}\n\n${text}` : text;
    const textPart = { type: "text", text: userText };
    const messages = image ? [{ role: "user", content: provider === "qwen" ? [imagePart, textPart] : [textPart, imagePart] }]
      : [{ role: "user", content: text }];
    if (systemPrompt && provider !== "qwen") messages.unshift({ role: "system", content: systemPrompt });

    const body = { model: route.model, stream, messages };
    if (withOptions) Object.assign(body, reasoning.params);
    if (!reasoning.active && maxTokens && withOptions) body.max_tokens = maxTokens;
    if (!reasoning.active && withOptions) body.temperature = temperature;
    if (provider === "qwen" && detail === "high" && image && withOptions) body.vl_high_resolution_images = true;
    return body;
  }

  return { presets, parseEndpoint, providerOf, chatUrl, modelsUrls, sameOrigin, routeFor, routeError,
    visionCapability, modelEntries, visionOrder, reasoningFor, requestBody, flashGlm };
})();
