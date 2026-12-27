// 知微 · Lucid 桌面端 127.0.0.1:18766 全量安全配置、题库与解析双向同步模块（零新增 manifest 权限）
// 协议字段严格对齐 packages/protocol/src/index.ts

(function initLucidDesktopBridge(globalScope) {
  const BRIDGE_DEFAULT_PORT = 18766;
  const BRIDGE_BASE = `http://127.0.0.1:${BRIDGE_DEFAULT_PORT}`;
  const TOKEN_HEADER = "X-Lucid-Bridge-Token";
  const EXTENSION_ORIGIN_HEADER = "X-Lucid-Extension-Origin";
  const STORAGE_KEY = "desktopBridgeState";
  const BANK_DB_NAME = "question-bank";
  const BANK_STORE_NAME = "banks";
  const HISTORY_LIMIT = 200;

  const DEFAULT_STATE = {
    status: "disconnected", // disconnected | pairing | connected | revoked
    bridgeToken: "",
    clientId: "",
    syncMode: "desktop_proxy", // desktop_proxy | full_offline
    solveMode: "hybrid", // bank_only | hybrid | model_only
    solveModeUpdatedAt: 0,
    configVersion: 0,
    banksVersion: 0,
    desktopVersion: "",
    primarySummary: "",
    backupSummary: "",
    enabledBankCount: 0,
    totalEnabledQuestions: 0,
    syncedBankCount: 0,
    syncedQuestionCount: 0,
    receiverRunning: false,
    receiverPort: 18765,
    receiverAnswerUrl: "http://127.0.0.1:18765/answer",
    receiverLanUrl: "",
    receiverPublicUrl: "",
    receiverOnlineClients: 0,
    lastSyncAt: 0,
    lastBankSyncAt: 0,
    lastError: "",
    consumedPairNonce: ""
  };

  let state = { ...DEFAULT_STATE };
  let hydrated = false;
  let hydratePromise = null;
  let connectPromise = null;
  let sseAbortController = null;
  let sseActive = false;
  let lastWakePingAt = 0;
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

  function normalizeSolveMode(raw) {
    if (raw === "bank_only" || raw === "model_only") return raw;
    return "hybrid";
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
      solveMode: state.solveMode,
      configVersion: state.configVersion,
      banksVersion: state.banksVersion,
      desktopVersion: state.desktopVersion,
      primarySummary: state.primarySummary,
      backupSummary: state.backupSummary,
      enabledBankCount: state.enabledBankCount,
      totalEnabledQuestions: state.totalEnabledQuestions,
      syncedBankCount: state.syncedBankCount,
      syncedQuestionCount: state.syncedQuestionCount,
      receiverRunning: Boolean(state.receiverRunning),
      receiverPort: Number(state.receiverPort) || 18765,
      receiverAnswerUrl: state.receiverAnswerUrl || "http://127.0.0.1:18765/answer",
      receiverLanUrl: state.receiverLanUrl || "",
      receiverPublicUrl: state.receiverPublicUrl || "",
      receiverOnlineClients: Number(state.receiverOnlineClients) || 0,
      lastSyncAt: state.lastSyncAt,
      lastBankSyncAt: state.lastBankSyncAt,
      lastError: state.lastError
    };
  }

  function getExtensionOriginValue() {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime?.getURL) {
        return new URL(chrome.runtime.getURL("")).origin;
      }
      if (typeof chrome !== "undefined" && chrome.runtime?.id) {
        return `chrome-extension://${chrome.runtime.id}`;
      }
    } catch (_) {
      // 忽略异常
    }
    return "";
  }

  function buildBridgeHeaders(extra = {}) {
    const headers = { ...extra };
    const extOrigin = getExtensionOriginValue();
    if (extOrigin) {
      headers[EXTENSION_ORIGIN_HEADER] = extOrigin;
    }
    return headers;
  }

  async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        cache: "no-store",
        ...options,
        headers: buildBridgeHeaders(options.headers || {}),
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

  // ========== IndexedDB 题库同步写入（保留浏览器本地导入题库，仅更新桌面同步题库）==========

  function openBankDatabase() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("当前环境不支持 IndexedDB"));
        return;
      }
      const req = indexedDB.open(BANK_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BANK_STORE_NAME)) {
          db.createObjectStore(BANK_STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error("打开题库数据库失败"));
    });
  }

  function computeBankCounts(questions) {
    const counts = { 单选题: 0, 多选题: 0, 判断题: 0 };
    for (const q of Array.isArray(questions) ? questions : []) {
      if (q?.type === "单选题") counts.单选题 += 1;
      else if (q?.type === "多选题") counts.多选题 += 1;
      else if (q?.type === "判断题") counts.判断题 += 1;
    }
    return counts;
  }

  async function replaceDesktopBanksInIndexedDB(desktopBanks) {
    const db = await openBankDatabase();
    try {
      const existing = await new Promise((resolve, reject) => {
        const tx = db.transaction(BANK_STORE_NAME, "readonly");
        const req = tx.objectStore(BANK_STORE_NAME).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });

      const syncedIds = new Set();
      const now = Date.now();
      const prepared = (Array.isArray(desktopBanks) ? desktopBanks : []).map((bank) => {
        const id = `desktop:${bank.id}`;
        syncedIds.add(id);
        const questions = (Array.isArray(bank.questions) ? bank.questions : []).map((q, idx) => ({
          id: q.id,
          number: String(q.number || idx + 1),
          type: String(q.type || "单选题"),
          category: String(q.category || ""),
          prompt: String(q.prompt || ""),
          options: Array.isArray(q.options) ? q.options.map(o => String(o ?? "")) : [],
          answer: String(q.answer || ""),
          judgeValue: q.judgeValue ?? null,
          explanation: String(q.explanation || "")
        }));
        return {
          id,
          desktopBankId: String(bank.id),
          name: String(bank.name || "桌面题库"),
          description: String(bank.description || ""),
          source: "desktop",
          enabled: bank.enabled !== false,
          priority: typeof bank.priority === "number" ? bank.priority : 100,
          counts: computeBankCounts(questions),
          questions,
          importedAt: Number(bank.updatedAt) || now,
          syncedAt: now
        };
      });

      await new Promise((resolve, reject) => {
        const tx = db.transaction(BANK_STORE_NAME, "readwrite");
        const store = tx.objectStore(BANK_STORE_NAME);
        // 仅清理已从桌面端删除或停用的旧桌面同步库，完整保留用户本地导入的题库
        for (const old of existing) {
          if (old && old.source === "desktop" && !syncedIds.has(old.id)) {
            store.delete(old.id);
          }
        }
        for (const item of prepared) {
          store.put(item);
        }
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error("写入同步题库失败"));
        tx.onerror = () => reject(tx.error || new Error("写入同步题库失败"));
      });

      const totalQuestions = prepared.reduce((acc, b) => acc + b.questions.length, 0);
      await chrome.storage.local.set({ questionBankRevision: Date.now() }).catch(() => {});
      return { bankCount: prepared.length, questionCount: totalQuestions };
    } finally {
      db.close();
    }
  }

  // ========== 配置快照同步（严守 desktop_proxy 零明文 Key 红线）==========

  async function applyConfigSnapshot(snapshot, { forceAlign = false } = {}) {
    if (!snapshot || typeof snapshot !== "object") return;
    const syncMode = snapshot.syncMode === "full_offline" ? "full_offline" : "desktop_proxy";
    const stored = await chrome.storage.local
      .get(["apiConfig", "syllabusMode", "customPrompt", "solveMode", "webhookUrl", "resultOutput", "outputChannel", "alsoPushWebhook"])
      .catch(() => ({}));
    const currentApiCfg = stored?.apiConfig && typeof stored.apiConfig === "object" ? stored.apiConfig : {};
    const primary = snapshot.primary || {};
    const backup = snapshot.backup || null;

    const nextApiCfg = { ...currentApiCfg };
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
      // 仅用户二次确认启用完整离线模式时，同步完整兼容配置以支持桌面关闭后离线降级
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

    // 同步 solveMode：首次初始化、一键全量同步、配置版本递增或模式时间戳更新时对齐（BUG-021 修复）
    const incomingConfigVer = Number(snapshot.configVersion) || 0;
    const incomingModeUpdatedAt = Number(snapshot.solveModeUpdatedAt) || 0;
    const desktopSolveMode = normalizeSolveMode(snapshot.solveMode);
    const shouldAlignMode =
      forceAlign ||
      !stored.solveMode ||
      incomingConfigVer > state.configVersion ||
      (incomingModeUpdatedAt > 0 && incomingModeUpdatedAt > (Number(state.solveModeUpdatedAt) || 0));
    if (shouldAlignMode) {
      storagePatch.solveMode = desktopSolveMode;
    }

    // 同步内置手机 / APK 接收服务地址与推送状态
    const receiver = snapshot.receiver && typeof snapshot.receiver === "object" ? snapshot.receiver : null;
    if (receiver && typeof receiver.answerUrl === "string" && receiver.answerUrl.trim()) {
      const currentWebhook = typeof stored.webhookUrl === "string" ? stored.webhookUrl.trim() : "";
      const isDefaultOrLocal = !currentWebhook || /^http:\/\/127\.0\.0\.1:\d+\/answer$/i.test(currentWebhook);
      if (forceAlign || isDefaultOrLocal) {
        storagePatch.webhookUrl = receiver.answerUrl.trim();
      }
      if (forceAlign && receiver.running && typeof globalScope.examOutputSettings?.read === "function") {
        const currentOutput = globalScope.examOutputSettings.read(stored);
        if (receiver.pushRecommended && !currentOutput.pushToPhone) {
          storagePatch.resultOutput = { ...currentOutput, pushToPhone: true };
        }
      }
    }

    await chrome.storage.local.set(storagePatch);
    await persistState({
      status: "connected",
      syncMode,
      solveMode: storagePatch.solveMode || stored.solveMode || desktopSolveMode,
      solveModeUpdatedAt: Math.max(Number(state.solveModeUpdatedAt) || 0, incomingModeUpdatedAt),
      configVersion: incomingConfigVer,
      banksVersion: Number(snapshot.banksVersion) || state.banksVersion,
      primarySummary: formatRouteSummary(primary),
      backupSummary: snapshot.backupEnabled && backup ? formatRouteSummary(backup) : "",
      enabledBankCount: Number(snapshot.enabledBankCount) || 0,
      totalEnabledQuestions: Number(snapshot.totalEnabledQuestions) || 0,
      receiverRunning: Boolean(receiver?.running),
      receiverPort: Number(receiver?.port) || 18765,
      receiverAnswerUrl: receiver?.answerUrl || "http://127.0.0.1:18765/answer",
      receiverLanUrl: receiver?.lanUrl || "",
      receiverPublicUrl: receiver?.publicUrl || "",
      receiverOnlineClients: Number(receiver?.onlineClients) || 0,
      lastSyncAt: Date.now(),
      lastError: ""
    });
  }

  async function pullConfig({ forceAlign = false } = {}) {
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
    await applyConfigSnapshot(res.data, { forceAlign });
    return { ok: true, snapshot: res.data };
  }

  // ========== 题库全量 / 增量同步 ==========

  async function syncBanks({ force = false } = {}) {
    await ensureHydrated();
    if (!state.bridgeToken) return { ok: false, error: "尚未与桌面端配对" };
    const since = force ? 0 : Math.max(0, Number(state.banksVersion) || 0);
    const url = since > 0
      ? `${BRIDGE_BASE}/bridge/banks?sinceVersion=${encodeURIComponent(String(since))}`
      : `${BRIDGE_BASE}/bridge/banks`;
    const res = await fetchJsonWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          [TOKEN_HEADER]: state.bridgeToken
        }
      },
      15000
    );
    if (res.status === 401 || res.status === 403) {
      stopSse();
      await persistState({
        status: "revoked",
        bridgeToken: "",
        lastError: res.data?.error || "桌面端授权已吊销"
      });
      return { ok: false, error: res.data?.error || "授权失效" };
    }
    if (!res.ok || !res.data?.ok) {
      return { ok: false, error: res.data?.error || `同步题库失败（HTTP ${res.status}）` };
    }

    if (res.data.unchanged && !force) {
      await persistState({
        banksVersion: Number(res.data.banksVersion) || state.banksVersion,
        enabledBankCount: Number(res.data.totalBanks) || state.enabledBankCount,
        totalEnabledQuestions: Number(res.data.totalQuestions) || state.totalEnabledQuestions,
        lastBankSyncAt: Date.now()
      });
      return {
        ok: true,
        unchanged: true,
        bankCount: state.syncedBankCount || Number(res.data.totalBanks) || 0,
        questionCount: state.syncedQuestionCount || Number(res.data.totalQuestions) || 0,
        banksVersion: Number(res.data.banksVersion) || state.banksVersion
      };
    }

    const written = await replaceDesktopBanksInIndexedDB(res.data.banks || []);
    await persistState({
      banksVersion: Number(res.data.banksVersion) || state.banksVersion,
      enabledBankCount: written.bankCount,
      totalEnabledQuestions: written.questionCount,
      syncedBankCount: written.bankCount,
      syncedQuestionCount: written.questionCount,
      lastBankSyncAt: Date.now(),
      lastError: ""
    });
    return {
      ok: true,
      unchanged: false,
      bankCount: written.bankCount,
      questionCount: written.questionCount,
      banksVersion: Number(res.data.banksVersion) || state.banksVersion
    };
  }

  async function pushLocalBankToDesktop(bank) {
    await ensureHydrated();
    if (!state.bridgeToken) return { ok: false, error: "尚未与桌面端配对" };
    if (!bank || !Array.isArray(bank.questions) || !bank.questions.length) {
      return { ok: false, error: "无可推送的有效题库" };
    }
    const res = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/bridge/banks/push`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          [TOKEN_HEADER]: state.bridgeToken
        },
        body: JSON.stringify({
          id: bank.desktopBankId || undefined,
          name: bank.name || "插件本地题库",
          description: bank.description || "来自浏览器插件本地导入",
          questions: bank.questions.map((q, idx) => ({
            number: String(q.number || idx + 1),
            type: q.type || "单选题",
            category: q.category || "",
            prompt: q.prompt || "",
            options: Array.isArray(q.options) ? q.options : [],
            answer: q.answer || "",
            judgeValue: q.judgeValue ?? null,
            explanation: q.explanation || ""
          }))
        })
      },
      15000
    );
    if (!res.ok || !res.data?.ok) {
      return { ok: false, error: res.data?.error || `推送题库失败（HTTP ${res.status}）` };
    }
    return { ok: true, ...res.data };
  }

  // ========== 答案、考点解析与历史记录双向同步 ==========

  function normalizeSyncedHistoryEntry(item) {
    if (!item || typeof item !== "object") return null;
    const answer = String(item.answer || "").trim();
    if (!answer) return null;
    const recordId = String(item.recordId || item.id || "");
    const timestamp = Number(item.timestamp || item.createdAt) || Date.now();
    return {
      id: recordId || crypto.randomUUID(),
      recordId: recordId || undefined,
      timestamp,
      label: item.triggerSource === "bridge" ? "多端同步" : `桌面端 · ${item.qtype || "识题"}`,
      qtype: String(item.qtype || "").slice(0, 160),
      answer: answer.slice(0, 2000),
      reason: String(item.reason || "").slice(0, 1800),
      question: String(item.questionText || item.question || "").slice(0, 1800),
      model: String(item.displayModel || item.model || "知微桌面端").slice(0, 160),
      source: String(item.resultSource || item.source || "model"),
      usedBackup: Boolean(item.usedBackup),
      reordered: Boolean(item.reordered),
      mappedOptions: Array.isArray(item.mappedOptions) ? item.mappedOptions : [],
      durationMs: Number(item.durationMs || item.totalDurationMs) || 0,
      fromDesktop: item.triggerSource !== "bridge"
    };
  }

  async function mergeDesktopHistoryEntries(entries, { updateLatest = false } = {}) {
    const valid = (Array.isArray(entries) ? entries : [])
      .map(normalizeSyncedHistoryEntry)
      .filter(Boolean);
    if (!valid.length) return 0;

    const stored = await chrome.storage.local.get("solveHistory").catch(() => ({}));
    const existing = Array.isArray(stored?.solveHistory) ? stored.solveHistory : [];
    const seenIds = new Set();
    const merged = [];

    for (const row of [...valid, ...existing]) {
      const dedupeKey = row.recordId || row.id || `${row.timestamp}|${row.answer.slice(0, 40)}`;
      if (seenIds.has(dedupeKey)) continue;
      seenIds.add(dedupeKey);
      merged.push(row);
    }
    merged.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
    await chrome.storage.local.set({ solveHistory: merged.slice(0, HISTORY_LIMIT) }).catch(() => {});

    if (updateLatest && chrome.storage?.session?.set) {
      // 无效/未命中/报错记录不得覆盖弹窗最新有效答案卡（BUG-022 / BUG-023）
      const newest = valid.find((row) => !["invalid", "error", "miss"].includes(row.source));
      if (newest) {
        const curSession = await chrome.storage.session.get("latestSolveResult").catch(() => ({}));
        const curTs = Number(curSession?.latestSolveResult?.timestamp) || 0;
        if (!curTs || newest.timestamp >= curTs) {
          await chrome.storage.session.set({
            latestSolveResult: {
              recordId: newest.recordId || newest.id,
              answer: newest.answer,
              qtype: newest.qtype,
              reason: newest.reason,
              question: newest.question,
              source: newest.source,
              model: newest.model,
              usedBackup: newest.usedBackup,
              reordered: newest.reordered,
              mappedOptions: newest.mappedOptions,
              latencyMs: newest.durationMs,
              timestamp: newest.timestamp,
              fromDesktop: newest.fromDesktop
            }
          }).catch(() => {});
        }
      }
    }
    return valid.length;
  }

  async function syncHistory({ limit = 40 } = {}) {
    await ensureHydrated();
    if (!state.bridgeToken) return { ok: false, error: "尚未与桌面端配对", count: 0 };
    const res = await fetchJsonWithTimeout(
      `${BRIDGE_BASE}/bridge/history?limit=${encodeURIComponent(String(limit))}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          [TOKEN_HEADER]: state.bridgeToken
        }
      },
      6000
    );
    if (!res.ok || !res.data?.ok) {
      return { ok: false, error: res.data?.error || `拉取历史失败（HTTP ${res.status}）`, count: 0 };
    }
    const count = await mergeDesktopHistoryEntries(res.data.items || [], { updateLatest: true });
    return { ok: true, count, total: Number(res.data.total) || count };
  }

  async function applyIncomingSolveSynced(payload) {
    if (!payload || typeof payload !== "object") return;
    if (payload.originClientId && state.clientId && payload.originClientId === state.clientId) {
      return;
    }
    if (payload.status !== "done" || !payload.answer) return;
    await mergeDesktopHistoryEntries([payload], { updateLatest: true });
  }

  // ========== 一键全量同步（配置 + Key + APK 状态 + 题库 + 答案解析历史）==========

  async function fullSyncNow() {
    await ensureHydrated();
    if (!state.bridgeToken || state.status !== "connected") {
      const conn = await probeAndConnect({ silent: false });
      if (!conn.ok) {
        return { ok: false, error: conn.error || "未连接到知微桌面端", state: publicState() };
      }
    }
    const cfgRes = await pullConfig({ forceAlign: true });
    if (!cfgRes.ok) {
      return { ok: false, error: cfgRes.error || "配置同步失败", state: publicState() };
    }
    const [bankRes, histRes] = await Promise.all([
      syncBanks({ force: true }),
      syncHistory({ limit: 40 })
    ]);
    startSse();
    return {
      ok: true,
      primarySummary: state.primarySummary,
      syncMode: state.syncMode,
      solveMode: state.solveMode,
      bankCount: bankRes.ok ? bankRes.bankCount : state.syncedBankCount,
      questionCount: bankRes.ok ? bankRes.questionCount : state.syncedQuestionCount,
      historyCount: histRes.ok ? histRes.count : 0,
      receiverRunning: state.receiverRunning,
      receiverOnlineClients: state.receiverOnlineClients,
      syncedAt: Date.now(),
      state: publicState()
    };
  }

  // ========== 配对与 SSE 实时通道 ==========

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
    const pulled = await pullConfig({ forceAlign: true });
    if (pulled.ok) {
      void syncBanks({ force: true }).catch(() => {});
      void syncHistory({ limit: 30 }).catch(() => {});
      startSse();
    }
    return { ok: true, state: publicState() };
  }

  function stopSse() {
    sseActive = false;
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
          headers: buildBridgeHeaders({
            Accept: "text/event-stream",
            [TOKEN_HEADER]: tokenSnapshot
          }),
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

        sseActive = true;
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
          if (evt === "config_updated") {
            await pullConfig();
            return false;
          }
          if (evt === "bank_updated") {
            await pullConfig();
            await syncBanks({ force: false });
            return false;
          }
          if (evt === "solve_synced" && payload) {
            await applyIncomingSolveSynced(payload);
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
          sseActive = false;
          await persistState({ status: "disconnected" });
          scheduleReconnect(3000);
        }
      } catch (_) {
        sseActive = false;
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
        // 显式携带自定义头（兼容 Chrome MV3 省略 Origin 的 GET 请求）并返回 paired 状态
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
          const reason = health.data?.error || `桌面端拒绝连接（HTTP ${health.status}）`;
          await persistState({
            status: state.status === "revoked" ? "revoked" : "disconnected",
            lastError: silent ? state.lastError : reason
          });
          scheduleReconnect();
          return {
            ok: false,
            error: reason,
            state: publicState()
          };
        }
        const remoteBanksVersion = Number(health.data.banksVersion) || 0;
        // 严禁在 pullConfig() 之前覆写 state.configVersion，否则会吞掉桌面端 solveMode/配置变更（BUG-021）
        await persistState({
          desktopVersion: health.data.appVersion || ""
        });

        // 1. 若用户手动输入了配对码，直接执行配对
        if (manualNonce && manualNonce.trim()) {
          return await pairWithNonce(manualNonce.trim(), false);
        }

        // 2. 若已有本地持久化令牌，直接拉取配置并按需增量同步题库、补拉休眠期间历史并建立 SSE
        if (state.bridgeToken) {
          const pulled = await pullConfig();
          if (pulled.ok) {
            if (!state.lastBankSyncAt || remoteBanksVersion > state.banksVersion) {
              void syncBanks({ force: !state.lastBankSyncAt }).catch(() => {});
            }
            void syncHistory({ limit: 40 }).catch(() => {});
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
      return {
        success: false,
        error: health.data?.error || `无法连接知微桌面端（HTTP ${health.status || "网络错误"}）`
      };
    }
    return {
      success: true,
      visionSupported: true,
      latencyMs,
      reply: `桌面代理就绪（v${health.data.configVersion || 1}）`
    };
  }

  async function pushSolveModeToDesktop(mode) {
    await ensureHydrated();
    const normalized = normalizeSolveMode(mode);
    if (!state.bridgeToken) {
      await persistState({ solveMode: normalized });
      return { ok: false, offline: true, solveMode: normalized };
    }
    try {
      const res = await fetchJsonWithTimeout(
        `${BRIDGE_BASE}/bridge/solve-mode`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            [TOKEN_HEADER]: state.bridgeToken
          },
          body: JSON.stringify({ solveMode: normalized })
        },
        4000
      );
      if (res.status === 401 || res.status === 403) {
        stopSse();
        await persistState({
          status: "revoked",
          bridgeToken: "",
          lastError: res.data?.error || "桌面端授权已吊销"
        });
        return { ok: false, error: res.data?.error || "授权失效" };
      }
      if (!res.ok || !res.data?.ok) {
        return { ok: false, error: res.data?.error || `同步模式失败（HTTP ${res.status}）` };
      }
      await persistState({
        solveMode: normalizeSolveMode(res.data.solveMode || normalized),
        solveModeUpdatedAt: Date.now(),
        configVersion: Number(res.data.configVersion) || state.configVersion
      });
      return { ok: true, solveMode: state.solveMode, configVersion: state.configVersion };
    } catch (_) {
      return { ok: false, offline: true, solveMode: normalized };
    }
  }

  async function wakePing() {
    await ensureHydrated();
    if (sseActive && state.status === "connected" && state.bridgeToken) {
      return { ok: true, alreadyOnline: true, state: publicState() };
    }
    const now = Date.now();
    if (now - lastWakePingAt < 25000) {
      return { ok: true, throttled: true, state: publicState() };
    }
    lastWakePingAt = now;
    return probeAndConnect({ silent: true });
  }

  function init() {
    void ensureHydrated().then(() => probeAndConnect({ silent: true }));
  }

  globalScope.lucidDesktopBridge = {
    init,
    probeAndConnect,
    wakePing,
    pullConfig,
    syncBanks,
    pushLocalBankToDesktop,
    pushSolveModeToDesktop,
    syncHistory,
    fullSyncNow,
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
