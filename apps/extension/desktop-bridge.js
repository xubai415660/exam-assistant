// 知微 · Lucid 桌面端 127.0.0.1:18766 安全配置桥接模块（零新增 manifest 权限）
// 协议字段严格对齐 packages/protocol/src/index.ts

(function initLucidDesktopBridge(globalScope) {
  const BRIDGE_DEFAULT_PORT = 18766;
  const BRIDGE_BASE = `http://127.0.0.1:${BRIDGE_DEFAULT_PORT}`;
  const TOKEN_HEADER = "X-Lucid-Bridge-Token";
  const STORAGE_KEY = "desktopBridgeState";

  const DEFAULT_STATE = {
    status: "disconnected", // disconnected | pairing | connected | revoked
    bridgeToken: "",
    clientId: "",
    syncMode: "desktop_proxy", // desktop_proxy | full_offline
    configVersion: 0,
    desktopVersion: "",
    primarySummary: "",
    backupSummary: "",
    enabledBankCount: 0,
    lastSyncAt: 0,
    lastError: "",
    consumedPairNonce: ""
  };

  let state = { ...DEFAULT_STATE };
  let hydrated = false;
  let hydratePromise = null;
  let connectPromise = null;
  let sseAbortController = null;
  let reconnectTimer = null;
  let reconnectBackoffMs = 3000;

  function detectBrowserLabel() {
    const ua = typeof navigator !== "undefined" ? (navigator.userAgent || "") : "";
    if (/Edg\//i.test(ua)) return "Microsoft Edge";
    if (/OPR\//i.test(ua)) return "Opera";
    if (/Vivaldi\//i.test(ua)) return "Vivaldi";
    if (typeof navigator !== "undefined" && navigator.brave) return "Brave";
    if (/Chrome\//i.test(ua)) return "Google Chrome";
    return "Chromium";
  }

  async function ensureHydrated() {
    if (hydrated) return state;
    if (!hydratePromise) {
      hydratePromise = chrome.storage.local
        .get(STORAGE_KEY)
        .then((res) => {
          const saved = res?.[STORAGE_KEY];
          if (saved && typeof saved === "object") {
            state = { ...DEFAULT_STATE, ...saved };
            if (state.status === "pairing") state.status = "disconnected";
          }
          hydrated = true;
          return state;
        })
        .catch(() => {
          hydrated = true;
          return state;
        });
    }
    return hydratePromise;
  }

  async function persistState(patch) {
    state = { ...state, ...patch };
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: { ...state } });
    } catch (_) {
      // 忽略瞬时存储异常
    }
    return { ...state };
  }

  function publicState() {
    return {
      status: state.status,
      hasToken: Boolean(state.bridgeToken),
      clientId: state.clientId,
      syncMode: state.syncMode,
      configVersion: state.configVersion,
      desktopVersion: state.desktopVersion,
      primarySummary: state.primarySummary,
      backupSummary: state.backupSummary,
      enabledBankCount: state.enabledBankCount,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError
    };
  }

  async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        cache: "no-store",
        ...options,
        signal: controller.signal
      });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch (_) {
        data = null;
      }
      return { ok: resp.ok, status: resp.status, data, text };
    } finally {
      clearTimeout(timer);
    }
  }

  // 读取离线解压目录中的临时配对文件（仅含一次性 pairNonce，不含任何密钥）
  async function readBundledPairNonce() {
    try {
      const url = chrome.runtime.getURL(".lucid-pair.json");
      const resp = await fetch(url, { cache: "no-store" });
      if (!resp.ok) return "";
      const json = await resp.json();
      const nonce = typeof json?.pairNonce === "string" ? json.pairNonce.trim() : "";
      if (!nonce) return "";
      if (state.consumedPairNonce && state.consumedPairNonce === nonce) {
        return "";
      }
      return nonce;
    } catch (_) {
      return "";
    }
  }

  function formatRouteSummary(route) {
    if (!route || !route.model) return "";
    return route.providerName ? `${route.providerName} / ${route.model}` : route.model;
  }

  // 按协议同步桌面端配置：desktop_proxy 严禁将任何明文 apiKey 落盘至浏览器
  async function applyConfigSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return;
    const syncMode = snapshot.syncMode === "full_offline" ? "full_offline" : "desktop_proxy";
    const stored = await chrome.storage.local.get(["apiConfig", "syllabusMode", "customPrompt"]).catch(() => ({}));
    const currentApiCfg = stored?.apiConfig && typeof stored.apiConfig === "object" ? stored.apiConfig : {};
    const primary = snapshot.primary || {};
    const backup = snapshot.backup || null;

    const nextApiCfg = { ...currentApiCfg };
    // 公共非敏感字段（展示用模型、思考档位、画质与备线开关）
    if (typeof primary.model === "string" && primary.model) {
      nextApiCfg.model = primary.model;
    }
    if (typeof primary.reasoningEffort === "string") {
      nextApiCfg.reasoningEffort = primary.reasoningEffort;
    }
    if (["auto", "low", "high"].includes(primary.imageDetail)) {
      nextApiCfg.imageDetail = primary.imageDetail;
    }
    nextApiCfg.backupEnabled = snapshot.backupEnabled === true;
    if (backup && typeof backup.model === "string") {
      nextApiCfg.backupModel = backup.model;
    }
    if (backup && typeof backup.reasoningEffort === "string") {
      nextApiCfg.backupEffort = backup.reasoningEffort;
    }

    if (syncMode === "full_offline") {
      // 仅在用户显式二次确认启用完整离线模式时，同步完整兼容配置以支持桌面关闭后离线降级
      if (typeof primary.endpoint === "string" && primary.endpoint) {
        nextApiCfg.endpoint = primary.endpoint;
      }
      if (typeof primary.apiKey === "string" && primary.apiKey) {
        nextApiCfg.apiKey = primary.apiKey;
      }
      if (backup) {
        if (typeof backup.endpoint === "string") nextApiCfg.backupEndpoint = backup.endpoint;
        if (typeof backup.apiKey === "string") nextApiCfg.backupApiKey = backup.apiKey;
      }
    } else {
      // desktop_proxy 模式：绝不写入桌面端 API Key，仅保留非敏感端点展示（若本地无自填 key）
      if (typeof primary.endpoint === "string" && primary.endpoint && !nextApiCfg.apiKey) {
        nextApiCfg.endpoint = primary.endpoint;
      }
    }

    const storagePatch = { apiConfig: nextApiCfg };
    if (["frontend", "general", "custom"].includes(snapshot.syllabusMode)) {
      storagePatch.syllabusMode = snapshot.syllabusMode;
    }
    if (typeof snapshot.customPrompt === "string") {
      storagePatch.customPrompt = snapshot.customPrompt;
    }

    await chrome.storage.local.set(storagePatch);
    await persistState({
      status: "connected",
      syncMode,
      configVersion: Number(snapshot.configVersion) || 0,
      primarySummary: formatRouteSummary(primary),
      backupSummary: snapshot.backupEnabled && backup ? formatRouteSummary(backup) : "",
      enabledBankCount: Number(snapshot.enabledBankCount) || 0,
      lastSyncAt: Date.now(),
      lastError: ""
    });
  }

  async function pullConfig() {
    await ensureHydrated();
    if (!state.bridgeToken) return { ok: false, status: 401, error: "尚未配对" };
    const res = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/bridge/config`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          [TOKEN_HEADER]: state.bridgeToken
        }
      },
      5000
    );
    if (res.status === 401 || res.status === 403) {
      stopSse();
      await persistState({
        status: "revoked",
        bridgeToken: "",
        lastError: res.data?.error || "桌面端授权已吊销或已失效"
      });
      return { ok: false, status: res.status, error: res.data?.error || "授权失效" };
    }
    if (!res.ok || !res.data) {
      return { ok: false, status: res.status, error: res.data?.error || `同步失败（HTTP ${res.status}）` };
    }
    await applyConfigSnapshot(res.data);
    return { ok: true, snapshot: res.data };
  }

  async function pairWithNonce(pairNonce, isFromBundledFile = false) {
    const cleanNonce = String(pairNonce || "").trim();
    if (!cleanNonce) return { ok: false, error: "配对码为空" };
    await persistState({ status: "pairing", lastError: "" });
    const res = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/bridge/pair`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        // 严格对齐 packages/protocol/src/index.ts BridgePairRequest
        body: JSON.stringify({
          pairNonce: cleanNonce,
          extensionId: chrome.runtime.id,
          browserName: detectBrowserLabel()
        })
      },
      5000
    );
    if (!res.ok || !res.data?.ok || !res.data?.bridgeToken) {
      const errMsg = res.data?.error || `配对失败（HTTP ${res.status}）`;
      await persistState({
        status: "disconnected",
        consumedPairNonce: isFromBundledFile ? cleanNonce : state.consumedPairNonce,
        lastError: isFromBundledFile ? "" : errMsg
      });
      return { ok: false, error: errMsg };
    }

    await persistState({
      status: "connected",
      bridgeToken: res.data.bridgeToken,
      clientId: res.data.clientId || "",
      syncMode: res.data.syncMode === "full_offline" ? "full_offline" : "desktop_proxy",
      configVersion: Number(res.data.configVersion) || 0,
      consumedPairNonce: isFromBundledFile ? cleanNonce : state.consumedPairNonce,
      lastError: ""
    });
    const pulled = await pullConfig();
    if (pulled.ok) {
      startSse();
    }
    return { ok: true, state: publicState() };
  }

  function stopSse() {
    if (sseAbortController) {
      try {
        sseAbortController.abort();
      } catch (_) {}
      sseAbortController = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect(delayMs) {
    if (reconnectTimer) return;
    if (state.status === "revoked" && !state.bridgeToken) return;
    const wait = typeof delayMs === "number" ? delayMs : reconnectBackoffMs;
    reconnectBackoffMs = Math.min(reconnectBackoffMs * 1.6, 20000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void probeAndConnect({ silent: true });
    }, wait);
  }

  function startSse() {
    stopSse();
    if (!state.bridgeToken) return;
    const controller = new AbortController();
    sseAbortController = controller;
    const tokenSnapshot = state.bridgeToken;

    (async () => {
      try {
        const resp = await fetch(`${BRIDGE_BASE}/bridge/events`, {
          method: "GET",
          cache: "no-store",
          headers: {
            Accept: "text/event-stream",
            [TOKEN_HEADER]: tokenSnapshot
          },
          signal: controller.signal
        });

        if (resp.status === 401 || resp.status === 403) {
          await persistState({
            status: "revoked",
            bridgeToken: "",
            lastError: "桌面端已吊销此浏览器扩展授权"
          });
          return;
        }
        if (!resp.ok || !resp.body) {
          throw new Error(`SSE HTTP ${resp.status}`);
        }

        reconnectBackoffMs = 3000;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let eventName = "message";
        let dataLines = [];

        const dispatchEvent = async (evt, rawData) => {
          let payload = null;
          try {
            payload = rawData ? JSON.parse(rawData) : null;
          } catch (_) {
            payload = null;
          }
          if (evt === "revoked") {
            stopSse();
            await persistState({
              status: "revoked",
              bridgeToken: "",
              lastError: "桌面端已吊销此浏览器扩展授权"
            });
            return true;
          }
          if (evt === "config_updated" || evt === "bank_updated") {
            await pullConfig();
            return false;
          }
          if (evt === "status_updated" && payload) {
            await persistState({
              status: "connected",
              syncMode: payload.syncMode === "full_offline" ? "full_offline" : state.syncMode,
              configVersion: Number(payload.configVersion) || state.configVersion,
              lastSyncAt: Date.now()
            });
          }
          return false;
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (line === "") {
              if (dataLines.length > 0) {
                const raw = dataLines.join("\n");
                const evt = eventName;
                eventName = "message";
                dataLines = [];
                const shouldStop = await dispatchEvent(evt, raw);
                if (shouldStop) return;
              } else {
                eventName = "message";
              }
            } else if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        }

        if (!controller.signal.aborted && state.bridgeToken) {
          await persistState({ status: "disconnected" });
          scheduleReconnect(3000);
        }
      } catch (_) {
        if (controller.signal.aborted) return;
        if (state.status !== "revoked") {
          await persistState({ status: "disconnected" });
          scheduleReconnect();
        }
      }
    })();
  }

  async function probeAndConnect({ manualNonce = "", silent = false } = {}) {
    await ensureHydrated();
    if (connectPromise && !manualNonce) return connectPromise;

    const run = (async () => {
      try {
        // 显式携带自定义头确保 MV3 Service Worker 稳定发送 Origin: chrome-extension://... 并返回 paired 状态
        const health = await fetchJsonWithTimeout(
          `${BRIDGE_BASE}/bridge/health`,
          {
            method: "GET",
            headers: {
              Accept: "application/json",
              [TOKEN_HEADER]: state.bridgeToken || "probe"
            }
          },
          2500
        );
        if (!health.ok || !health.data?.ok) {
          throw new Error("桌面端桥接服务未响应");
        }
        await persistState({
          desktopVersion: health.data.appVersion || "",
          configVersion: Number(health.data.configVersion) || state.configVersion
        });

        // 1. 若用户手动输入了配对码，直接执行配对
        if (manualNonce && manualNonce.trim()) {
          return await pairWithNonce(manualNonce.trim(), false);
        }

        // 2. 若已有本地持久化令牌，直接拉取配置并建立 SSE
        if (state.bridgeToken) {
          const pulled = await pullConfig();
          if (pulled.ok) {
            startSse();
            return { ok: true, state: publicState() };
          }
          // 令牌失效时尝试一次内置 .lucid-pair.json 静默续签
          const bundled = await readBundledPairNonce();
          if (bundled) {
            return await pairWithNonce(bundled, true);
          }
          return { ok: false, error: pulled.error || "授权已失效", state: publicState() };
        }

        // 3. 首次连接：自动检测离线解压包内的 .lucid-pair.json 完成免手输一键握手
        const bundledNonce = await readBundledPairNonce();
        if (bundledNonce) {
          return await pairWithNonce(bundledNonce, true);
        }

        await persistState({
          status: "disconnected",
          lastError: silent ? "" : "桌面端已运行，请在桌面「多端协同」复制配对码完成授权"
        });
        return {
          ok: false,
          error: "桌面端已运行，请在桌面「多端协同」获取配对码完成首次配对",
          state: publicState()
        };
      } catch (_) {
        await persistState({
          status: state.status === "revoked" ? "revoked" : "disconnected",
          lastError: silent ? state.lastError : "未检测到知微桌面端（127.0.0.1:18766 未启动）"
        });
        scheduleReconnect();
        return {
          ok: false,
          error: "未检测到知微桌面端（请先启动桌面端）",
          state: publicState()
        };
      } finally {
        connectPromise = null;
      }
    })();

    if (!manualNonce) connectPromise = run;
    return run;
  }

  function isConnected() {
    return state.status === "connected" && Boolean(state.bridgeToken);
  }

  function isProxyActive() {
    return state.status === "connected" && state.syncMode === "desktop_proxy" && Boolean(state.bridgeToken);
  }

  function isProxyModeConfigured() {
    return state.syncMode === "desktop_proxy" && Boolean(state.bridgeToken);
  }

  async function proxySolve(payload) {
    await ensureHydrated();
    if (!state.bridgeToken) {
      throw new Error("尚未与知微桌面端配对，请先在桌面端完成扩展授权。");
    }
    const res = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/bridge/solve`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          [TOKEN_HEADER]: state.bridgeToken
        },
        body: JSON.stringify(payload)
      },
      65000
    );
    if (res.status === 401 || res.status === 403) {
      stopSse();
      await persistState({
        status: "revoked",
        bridgeToken: "",
        lastError: "桌面端已吊销授权"
      });
      throw new Error("知微桌面端授权已吊销，请重新配对。");
    }
    if (!res.ok || !res.data?.ok) {
      throw new Error(res.data?.error || `桌面端代理识题失败（HTTP ${res.status}）`);
    }
    return res.data;
  }

  async function reportResult(payload) {
    await ensureHydrated();
    if (!isConnected()) return false;
    try {
      const res = await fetchJsonWithTimeout(
        `${BRIDGE_BASE}/bridge/report`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            [TOKEN_HEADER]: state.bridgeToken
          },
          body: JSON.stringify(payload)
        },
        5000
      );
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  async function testDesktopProxyHealth() {
    await ensureHydrated();
    const start = Date.now();
    const health = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/bridge/health`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          [TOKEN_HEADER]: state.bridgeToken || "probe"
        }
      },
      3000
    );
    const latencyMs = Date.now() - start;
    if (!health.ok || !health.data?.ok) {
      return { success: false, error: "无法连接知微桌面端（127.0.0.1:18766）" };
    }
    return {
      success: true,
      visionSupported: true,
      latencyMs,
      reply: `桌面代理就绪（v${health.data.configVersion || 1}）`
    };
  }

  function init() {
    void ensureHydrated().then(() => probeAndConnect({ silent: true }));
  }

  globalScope.lucidDesktopBridge = {
    init,
    probeAndConnect,
    pullConfig,
    getState: async () => {
      await ensureHydrated();
      return publicState();
    },
    isConnected,
    isProxyActive,
    isProxyModeConfigured,
    proxySolve,
    reportResult,
    testDesktopProxyHealth
  };
})(globalThis);
