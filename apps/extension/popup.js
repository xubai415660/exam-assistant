const { presets: PRESETS, chatUrl, sameOrigin, routeFor, routeError, visionOrder, flashGlm } = examModelProviders;
const { defaults: DEFAULT_SHORTCUTS, format: formatShortcutLabel, signature: shortcutSignature } = examShortcuts;

const ACTION_NAMES = {
  solve: "识题",
  crop: "框选",
  toggle: "一键清屏",
  mode: "切模式",
  auto: "自动识别",
  badge: "通道 B 角标",
  icon: "工具栏图标显隐"
};
const IS_EDGE = /Edg\//i.test(navigator.userAgent || "");
const BAR_LABEL = IS_EDGE ? "收藏夹栏" : "书签栏";

const EFFORT_META = {
  "": { label: "默认", desc: "默认：由中转站或模型决定推理深度（考场推荐「低」或「极低」）。" },
  none: { label: "关闭 (none)", desc: "关闭思考：速度最快，适合简单单选题。" },
  minimal: { label: "极低 (minimal)", desc: "极低思考：极速响应并保留轻量校验。" },
  low: { label: "低 (low)", desc: "低档推理（考试推荐）：兼顾 1~3 秒出字与高准确率。" },
  medium: { label: "中 (medium)", desc: "中档推理：适合多选题、代码推演与规范细节题。" },
  high: { label: "高 (high)", desc: "高档推理：深度思考复杂题，耗时较长（注意 30s 无操作提醒）。" },
  xhigh: { label: "极高 (xhigh)", desc: "极高档推理：最高思考深度（适配支持 xhigh 的模型）。" }
};

const DETAIL_META = { auto: "自动 (auto)", low: "极速 (low)", high: "高清代码 (high)" };

const SYLLABUS_HINTS = {
  frontend: "当前：内置前端开发 11 大考点与高频易错判分口径。",
  general: "当前：通用全科模式（单选/多选/判断/简答均适用，支持任意学科）。",
  custom: "当前：使用下方自定义考纲与判分要求。"
};

const SOLVE_MODE_META = {
  bank_only: { label: "仅题库", hint: "仅检索本地与同步题库，绝不消耗模型额度" },
  hybrid: { label: "混合·题库优先", hint: "题库优先 0 Token 秒出，未命中自动回退大模型" },
  model_only: { label: "纯大模型", hint: "跳过题库直连多模态视觉大模型" }
};

const THEME_MODES = ["system", "light", "dark"];
const THEME_ICONS = { system: "◐", light: "☀", dark: "☾" };
const THEME_TITLES = { system: "主题：跟随系统（点击切浅色）", light: "主题：浅色（点击切深色）", dark: "主题：深色（点击跟随系统）" };

// DOM Refs
const popupShell = document.getElementById("popupShell");
const popupBody = document.getElementById("popupBody");
const globalStatus = document.getElementById("globalStatus");
const healthCheckBtn = document.getElementById("healthCheckBtn");
const themeToggleBtn = document.getElementById("themeToggleBtn");
const hApiDot = document.getElementById("hApiDot");
const hApiTxt = document.getElementById("hApiTxt");
const hPageDot = document.getElementById("hPageDot");
const hPageTxt = document.getElementById("hPageTxt");
const hChanDot = document.getElementById("hChanDot");
const hChanTxt = document.getElementById("hChanTxt");
const hBakDot = document.getElementById("hBakDot");
const hBakTxt = document.getElementById("hBakTxt");

const autoRecognizeBar = document.getElementById("autoRecognizeBar");
const autoRecognizeToggle = document.getElementById("autoRecognizeToggle");
const autoRulesNotice = document.getElementById("autoRulesNotice");
const autoRuleClickRow = document.getElementById("autoRuleClickRow");
const autoRuleScrollRow = document.getElementById("autoRuleScrollRow");

const solveModeHint = document.getElementById("solveModeHint");
const fullSyncBtn = document.getElementById("fullSyncBtn");
const syncSummaryPrimary = document.getElementById("syncSummaryPrimary");
const syncSummaryMode = document.getElementById("syncSummaryMode");
const syncFeedbackText = document.getElementById("syncFeedbackText");
const desktopBridgeCapsule = document.getElementById("desktopBridgeCapsule");
const desktopBridgeCapsuleText = document.getElementById("desktopBridgeCapsuleText");

const latestQtypeBadge = document.getElementById("latestQtypeBadge");
const latestSourceBadge = document.getElementById("latestSourceBadge");
const latestTimeMeta = document.getElementById("latestTimeMeta");
const copyLatestBtn = document.getElementById("copyLatestBtn");
const latestMapBar = document.getElementById("latestMapBar");
const latestMissBar = document.getElementById("latestMissBar");
const fallbackModelBtn = document.getElementById("fallbackModelBtn");
const latestDetailsFold = document.getElementById("latestDetailsFold");
const latestReasonWrap = document.getElementById("latestReasonWrap");
const latestReasonText = document.getElementById("latestReasonText");
const latestQuestionWrap = document.getElementById("latestQuestionWrap");
const latestQuestionText = document.getElementById("latestQuestionText");

const accChannelsBadge = document.getElementById("accChannelsBadge");
const accModelsBadge = document.getElementById("accModelsBadge");
const accSyllabusBadge = document.getElementById("accSyllabusBadge");
const accHistory = document.getElementById("accHistory");
const jumpHistoryBtn = document.getElementById("jumpHistoryBtn");

const endpointInput = document.getElementById("endpointInput");
const apiKeyInput = document.getElementById("apiKeyInput");
const modelInput = document.getElementById("modelInput");
const resolvedHint = document.getElementById("resolvedHint");
const fetchModelsBtn = document.getElementById("fetchModelsBtn");
const modelPickerBox = document.getElementById("modelPickerBox");
const modelSearchInput = document.getElementById("modelSearchInput");
const visionOnlyCheck = document.getElementById("visionOnlyCheck");
const modelSelect = document.getElementById("modelSelect");
const modelCountTag = document.getElementById("modelCountTag");
const modelRawHint = document.getElementById("modelRawHint");
const effortBadge = document.getElementById("effortBadge");
const effortDesc = document.getElementById("effortDesc");
const detailBadge = document.getElementById("detailBadge");
const saveBtn = document.getElementById("saveBtn");
const testBtn = document.getElementById("testBtn");

const backupEnabledToggle = document.getElementById("backupEnabledToggle");
const backupBox = document.getElementById("backupBox");
const backupModelInput = document.getElementById("backupModelInput");
const backupModelSearchInput = document.getElementById("backupModelSearchInput");
const backupVisionOnlyCheck = document.getElementById("backupVisionOnlyCheck");
const backupModelRawHint = document.getElementById("backupModelRawHint");
const backupModelCountTag = document.getElementById("backupModelCountTag");
const backupResolvedHint = document.getElementById("backupResolvedHint");
const backupEffortSelect = document.getElementById("backupEffortSelect");
const backupEndpointInput = document.getElementById("backupEndpointInput");
const backupKeyInput = document.getElementById("backupKeyInput");
const testBackupBtn = document.getElementById("testBackupBtn");

const webhookConfigBox = document.getElementById("webhookConfigBox");
const webhookUrlInput = document.getElementById("webhookUrlInput");
const testWebhookBtn = document.getElementById("testWebhookBtn");
const { keys: outputKeys, validChannels, read: readResultOutput, hasChannel: hasOutputChannel, phoneUrl } = examOutputSettings;
const displayInExtensionToggle = document.getElementById("displayInExtensionToggle");
const pushToPhoneToggle = document.getElementById("pushToPhoneToggle");
const pushToMacToggle = document.getElementById("pushToMacToggle");
const latestResultBox = document.getElementById("latestResultBox");
const latestResultText = document.getElementById("latestResult");
const pageUiSettingsSec = document.getElementById("pageUiSettingsSec");

const bookmarkChannelTitle = document.getElementById("bookmarkChannelTitle");
const bookmarkBarTitleLabel = document.getElementById("bookmarkBarTitleLabel");
const bookmarkFormatPreview = document.getElementById("bookmarkFormatPreview");
const bookmarkOutputBox = document.getElementById("bookmarkOutputBox");
const bookmarkStandbyInput = document.getElementById("bookmarkStandbyInput");
const saveBookmarkTitleBtn = document.getElementById("saveBookmarkTitleBtn");
const answerBookmarkSelect = document.getElementById("answerBookmarkSelect");
const removeManagedBookmarkBtn = document.getElementById("removeManagedBookmarkBtn");
const bookmarkOutputHint = document.getElementById("bookmarkOutputHint");
const newFolderNameInput = document.getElementById("newFolderNameInput");
const newFolderParentSelect = document.getElementById("newFolderParentSelect");
const createFolderBtn = document.getElementById("createFolderBtn");
const bookmarkTreeList = document.getElementById("bookmarkTreeList");
const bookmarkTreeCount = document.getElementById("bookmarkTreeCount");

const clickAutoSolveToggle = document.getElementById("clickAutoSolveToggle");
const multiScrollAutoSolveToggle = document.getElementById("multiScrollAutoSolveToggle");
const smartCropToggle = document.getElementById("smartCropToggle");
const useCacheToggle = document.getElementById("useCacheToggle");
const keepAliveToggle = document.getElementById("keepAliveToggle");
const examOnlyToggle = document.getElementById("examOnlyToggle");
const opacityRange = document.getElementById("opacityRange");
const opacityVal = document.getElementById("opacityVal");
const autoHideSelect = document.getElementById("autoHideSelect");
const hoverRevealToggle = document.getElementById("hoverRevealToggle");
const showFabToggle = document.getElementById("showFabToggle");

const customPromptBox = document.getElementById("customPromptBox");
const customPromptInput = document.getElementById("customPromptInput");
const syllabusHint = document.getElementById("syllabusHint");
const doubleOptToggle = document.getElementById("doubleOptToggle");
const keyTester = document.getElementById("keyTester");
const importFileInput = document.getElementById("importFileInput");
const historyList = document.getElementById("historyList");
const historyCount = document.getElementById("historyCount");
const exportHistoryMarkdown = document.getElementById("exportHistoryMarkdown");
const exportHistoryJson = document.getElementById("exportHistoryJson");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");
const healthCheckBtnOrigHtml = healthCheckBtn.innerHTML;

// 按浏览器调整书签栏 / 收藏夹栏文案
bookmarkChannelTitle.textContent = `通道 D · ${BAR_LABEL}`;
bookmarkBarTitleLabel.textContent = `${BAR_LABEL}答案展示`;

// State
const modelFields = {
  primary: { endpoint: endpointInput, key: apiKeyInput, model: modelInput, fetch: fetchModelsBtn,
    picker: modelPickerBox, select: modelSelect, search: modelSearchInput, visionOnly: visionOnlyCheck,
    hint: modelRawHint, count: modelCountTag, storageKey: "modelCatalog" },
  backup: { endpoint: backupEndpointInput, key: backupKeyInput, model: backupModelInput,
    fetch: document.getElementById("fetchBackupModelsBtn"), picker: document.getElementById("backupModelPickerBox"),
    select: document.getElementById("backupModelSelect"), search: backupModelSearchInput, visionOnly: backupVisionOnlyCheck,
    hint: backupModelRawHint, count: backupModelCountTag, storageKey: "backupModelCatalog" }
};
const modelCatalogs = {};
let autoRecognizeEnabled = false;
let currentSolveMode = "hybrid";
let currentUiThemeMode = "system";
let localBankStats = { bankCount: 0, questionCount: 0 };
let currentReasoningEffort = "";
let currentImageDetail = "auto";
let resultOutput = readResultOutput();
let latestResult = null;
let currentDisplayMode = "answer_only";
let currentQuestionLayout = "auto";
let currentTheme = "auto";
let currentSyllabus = "frontend";
let currentShortcuts = JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS));
let recordingAction = null;
let solveHistory = [];
let editingBookmarkId = null;
let lastBookmarkTree = null;
let bookmarkRefreshSeq = 0;
let bookmarkSyncTimer = null;
let outputSyncSeq = 0;
let syncFeedbackTimer = null;

function applyUiTheme(mode) {
  currentUiThemeMode = THEME_MODES.includes(mode) ? mode : "system";
  const resolved = currentUiThemeMode === "system"
    ? (window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark")
    : currentUiThemeMode;
  document.documentElement.dataset.theme = resolved;
  if (themeToggleBtn) {
    themeToggleBtn.textContent = THEME_ICONS[currentUiThemeMode];
    themeToggleBtn.title = THEME_TITLES[currentUiThemeMode];
  }
}

window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", () => {
  if (currentUiThemeMode === "system") applyUiTheme("system");
});

themeToggleBtn?.addEventListener("click", async () => {
  const next = THEME_MODES[(THEME_MODES.indexOf(currentUiThemeMode) + 1) % THEME_MODES.length];
  applyUiTheme(next);
  await chrome.storage.local.set({ uiThemeMode: next }).catch(() => {});
});

function renderSolveModeControls() {
  document.querySelectorAll("#solveModeGroup .strategy-btn").forEach((btn) => {
    const active = btn.dataset.solveMode === currentSolveMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  const meta = SOLVE_MODE_META[currentSolveMode] || SOLVE_MODE_META.hybrid;
  if (solveModeHint) solveModeHint.textContent = meta.hint;
}

document.querySelectorAll("#solveModeGroup .strategy-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const next = btn.dataset.solveMode;
    if (!SOLVE_MODE_META[next]) return;
    currentSolveMode = next;
    renderSolveModeControls();
    await chrome.storage.local.set({ solveMode: next }).catch(() => {});
    // 若已与桌面端配对，同步回推至桌面端确保双端策略实时一致（BUG-021）
    let syncedDesktop = false;
    try {
      const pushRes = await chrome.runtime.sendMessage({
        action: "DESKTOP_BRIDGE_SET_SOLVE_MODE",
        solveMode: next
      });
      syncedDesktop = Boolean(pushRes?.ok);
    } catch (_) {}
    setStatus(
      syncedDesktop
        ? `识题策略已切换为「${SOLVE_MODE_META[next].label}」并同步至桌面端。`
        : `识题策略已切换为「${SOLVE_MODE_META[next].label}」。`,
      "ok"
    );
  });
});

function refreshLocalBankStats() {
  if (typeof indexedDB === "undefined") return Promise.resolve(localBankStats);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open("question-bank", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("banks")) {
          req.result.createObjectStore("banks", { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("banks")) {
          db.close();
          resolve(localBankStats);
          return;
        }
        const tx = db.transaction("banks", "readonly");
        const allReq = tx.objectStore("banks").getAll();
        allReq.onsuccess = () => {
          const rows = Array.isArray(allReq.result) ? allReq.result : [];
          const enabledRows = rows.filter(b => b && b.enabled !== false);
          localBankStats = {
            bankCount: enabledRows.length,
            questionCount: enabledRows.reduce((sum, b) => sum + (Array.isArray(b.questions) ? b.questions.length : 0), 0)
          };
          db.close();
          if (typeof renderDesktopBridgeStatus === "function") {
            renderDesktopBridgeStatus(lastDesktopBridgeState);
          }
          resolve(localBankStats);
        };
        allReq.onerror = () => {
          db.close();
          resolve(localBankStats);
        };
      };
      req.onerror = () => resolve(localBankStats);
    } catch (_) {
      resolve(localBankStats);
    }
  });
}

function setStatus(text, type = "info") {
  globalStatus.textContent = text;
  globalStatus.className = `global-status status-${type}`;
}

function setHealthLight(dotEl, txtEl, state, text) {
  dotEl.className = `h-dot ${state || ""}`;
  txtEl.textContent = text;
}

function renderAutoRecognizeControls() {
  autoRecognizeToggle.checked = autoRecognizeEnabled;
  autoRecognizeBar.classList.toggle("is-on", autoRecognizeEnabled);
  autoRulesNotice.hidden = autoRecognizeEnabled;
  autoRuleClickRow.classList.toggle("dimmed", !autoRecognizeEnabled);
  autoRuleScrollRow.classList.toggle("dimmed", !autoRecognizeEnabled);
}

// === 卡片尺寸持久化与边缘/角落拖拽调整（默认 392px 宽，对齐 02-Design 7.1）===
const POPUP_SIZE_KEY = "lucidPopupSizeV2";
const POPUP_SIZE_DEFAULTS = {
  defaultWidth: 392,
  defaultHeight: 594,
  minWidth: 360,
  minHeight: 420,
  browserMaxWidth: 800,
  browserMaxHeight: 600
};
let isExtensionPopupContext = typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);
let popupTargetSize = {
  width: POPUP_SIZE_DEFAULTS.defaultWidth,
  height: POPUP_SIZE_DEFAULTS.defaultHeight
};
let activeResizeDrag = null;
let resizeSettleTimer = null;

function getPopupSizeLimits() {
  const screenAvailW = Number(window.screen?.availWidth) || POPUP_SIZE_DEFAULTS.browserMaxWidth;
  const screenAvailH = Number(window.screen?.availHeight) || POPUP_SIZE_DEFAULTS.browserMaxHeight;
  const viewportW = Math.floor(window.visualViewport?.width || window.innerWidth || POPUP_SIZE_DEFAULTS.defaultWidth);
  const viewportH = Math.floor(window.visualViewport?.height || window.innerHeight || POPUP_SIZE_DEFAULTS.defaultHeight);

  let maxWidth;
  let maxHeight;
  if (isExtensionPopupContext) {
    // 浏览器扩展弹窗受 Chrome/Edge 800x600 上限及当前屏幕可用区域约束。
    maxWidth = Math.min(POPUP_SIZE_DEFAULTS.browserMaxWidth, Math.max(240, screenAvailW - 24));
    maxHeight = Math.min(POPUP_SIZE_DEFAULTS.browserMaxHeight, Math.max(240, screenAvailH - 80));
  } else {
    // 独立标签页或嵌入式可视区域受浏览器上限和当前可视区域共同约束。
    maxWidth = Math.min(POPUP_SIZE_DEFAULTS.browserMaxWidth, viewportW);
    maxHeight = Math.min(POPUP_SIZE_DEFAULTS.browserMaxHeight, viewportH);
  }

  const minWidth = Math.min(POPUP_SIZE_DEFAULTS.minWidth, maxWidth);
  const minHeight = Math.min(POPUP_SIZE_DEFAULTS.minHeight, maxHeight);
  return { minWidth, minHeight, maxWidth, maxHeight };
}

function clampPopupSize(width, height) {
  const { minWidth, minHeight, maxWidth, maxHeight } = getPopupSizeLimits();
  const w = Math.round(Math.min(maxWidth, Math.max(minWidth, Number(width) || POPUP_SIZE_DEFAULTS.defaultWidth)));
  const h = Math.round(Math.min(maxHeight, Math.max(minHeight, Number(height) || POPUP_SIZE_DEFAULTS.defaultHeight)));
  return { width: w, height: h };
}

function savePopupSize(size) {
  try {
    window.localStorage?.setItem(POPUP_SIZE_KEY, JSON.stringify({ width: size.width, height: size.height }));
  } catch (_) {}
}

function loadSavedPopupSize() {
  try {
    const raw = window.localStorage?.getItem(POPUP_SIZE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
      return { width: parsed.width, height: parsed.height };
    }
  } catch (_) {}
  return null;
}

function scheduleGrantedSizeSync(persist) {
  if (!isExtensionPopupContext) return;
  if (resizeSettleTimer) clearTimeout(resizeSettleTimer);
  resizeSettleTimer = setTimeout(() => {
    resizeSettleTimer = null;
    if (activeResizeDrag || !isExtensionPopupContext) return;
    const grantedW = Math.floor(window.innerWidth || 0);
    const grantedH = Math.floor(window.innerHeight || 0);
    const nextW = grantedW > 0 && popupTargetSize.width > grantedW + 2 ? grantedW : popupTargetSize.width;
    const nextH = grantedH > 0 && popupTargetSize.height > grantedH + 2 ? grantedH : popupTargetSize.height;
    if (nextW !== popupTargetSize.width || nextH !== popupTargetSize.height) {
      applyPopupSize(nextW, nextH, { persist, syncGranted: false });
    }
  }, 180);
}

function applyPopupSize(width, height, { persist = false, syncGranted = false } = {}) {
  const next = clampPopupSize(width, height);
  popupTargetSize = next;
  document.documentElement.style.setProperty("--popup-w", `${next.width}px`);
  document.documentElement.style.setProperty("--popup-h", `${next.height}px`);
  if (persist) savePopupSize(next);
  if (syncGranted) scheduleGrantedSizeSync(persist);
  return next;
}

function initPopupResize() {
  if (!popupShell) return;

  const saved = loadSavedPopupSize();
  applyPopupSize(
    saved?.width ?? POPUP_SIZE_DEFAULTS.defaultWidth,
    saved?.height ?? POPUP_SIZE_DEFAULTS.defaultHeight,
    { syncGranted: true }
  );

  // Manifest V3 中：工具栏弹窗内 chrome.tabs.getCurrent 返回 undefined，独立标签页返回 Tab 对象。
  if (isExtensionPopupContext && chrome.tabs?.getCurrent) {
    try {
      chrome.tabs.getCurrent((tab) => {
        if (chrome.runtime?.lastError) return;
        if (tab) {
          isExtensionPopupContext = false;
          if (resizeSettleTimer) {
            clearTimeout(resizeSettleTimer);
            resizeSettleTimer = null;
          }
          applyPopupSize(popupTargetSize.width, popupTargetSize.height);
        }
      });
    } catch (_) {}
  }

  const cursorByDir = {
    w: "ew-resize",
    e: "ew-resize",
    s: "ns-resize",
    sw: "nesw-resize",
    se: "nwse-resize"
  };

  const endActiveDrag = (persist) => {
    if (!activeResizeDrag) return;
    const drag = activeResizeDrag;
    activeResizeDrag = null;
    document.body.classList.remove("is-resizing");
    document.body.style.cursor = "";
    try {
      if (drag.handle.hasPointerCapture?.(drag.pointerId)) {
        drag.handle.releasePointerCapture(drag.pointerId);
      }
    } catch (_) {}
    applyPopupSize(popupTargetSize.width, popupTargetSize.height, { persist, syncGranted: true });
  };

  popupShell.querySelectorAll(".resize-handle").forEach((handle) => {
    const dir = handle.dataset.resize || "";
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !dir) return;
      e.preventDefault();
      if (resizeSettleTimer) {
        clearTimeout(resizeSettleTimer);
        resizeSettleTimer = null;
      }
      const rect = popupShell.getBoundingClientRect();
      activeResizeDrag = {
        dir,
        pointerId: e.pointerId,
        handle,
        startScreenX: e.screenX,
        startScreenY: e.screenY,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startWidth: Math.round(rect.width) || popupTargetSize.width,
        startHeight: Math.round(rect.height) || popupTargetSize.height
      };
      document.body.classList.add("is-resizing");
      document.body.style.cursor = cursorByDir[dir] || "";
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (_) {}
    });

    handle.addEventListener("pointermove", (e) => {
      if (!activeResizeDrag || activeResizeDrag.pointerId !== e.pointerId) return;
      const useClient =
        !isExtensionPopupContext ||
        (e.screenX === activeResizeDrag.startScreenX &&
          e.screenY === activeResizeDrag.startScreenY &&
          (e.clientX !== activeResizeDrag.startClientX || e.clientY !== activeResizeDrag.startClientY));
      const dx = useClient ? e.clientX - activeResizeDrag.startClientX : e.screenX - activeResizeDrag.startScreenX;
      const dy = useClient ? e.clientY - activeResizeDrag.startClientY : e.screenY - activeResizeDrag.startScreenY;

      let nextW = activeResizeDrag.startWidth;
      let nextH = activeResizeDrag.startHeight;
      if (activeResizeDrag.dir.includes("e")) nextW = activeResizeDrag.startWidth + dx;
      if (activeResizeDrag.dir.includes("w")) nextW = activeResizeDrag.startWidth - dx;
      if (activeResizeDrag.dir.includes("s")) nextH = activeResizeDrag.startHeight + dy;

      applyPopupSize(nextW, nextH, { persist: false, syncGranted: false });
    });

    handle.addEventListener("pointerup", (e) => {
      if (activeResizeDrag && activeResizeDrag.pointerId === e.pointerId) endActiveDrag(true);
    });
    handle.addEventListener("pointercancel", (e) => {
      if (activeResizeDrag && activeResizeDrag.pointerId === e.pointerId) endActiveDrag(true);
    });

    if (dir === "se") {
      handle.addEventListener("dblclick", (e) => {
        e.preventDefault();
        applyPopupSize(POPUP_SIZE_DEFAULTS.defaultWidth, POPUP_SIZE_DEFAULTS.defaultHeight, {
          persist: true,
          syncGranted: true
        });
      });
    }
  });

  window.addEventListener("blur", () => endActiveDrag(true));

  window.addEventListener("resize", () => {
    if (activeResizeDrag) return;
    if (!isExtensionPopupContext) {
      applyPopupSize(popupTargetSize.width, popupTargetSize.height);
    }
  });
}

initPopupResize();

// 历史快捷展开跳转
jumpHistoryBtn?.addEventListener("click", () => {
  if (!accHistory) return;
  accHistory.open = true;
  accHistory.scrollIntoView({ behavior: "smooth", block: "start" });
});

// 自动识别总开关
autoRecognizeToggle.addEventListener("change", async () => {
  const next = autoRecognizeToggle.checked;
  autoRecognizeEnabled = next;
  renderAutoRecognizeControls();
  try {
    await chrome.storage.local.set({ autoRecognizeEnabled: next });
    void chrome.runtime.sendMessage({ action: "SYNC_EXTENSION_STATUS" }).catch(() => {});
    setStatus(
      next
        ? "自动识别已开启，按现有切题/滚动规则自动识题。"
        : "自动识别已关闭，未完成的自动任务已中止；手动识题仍可使用。",
      next ? "ok" : "info"
    );
  } catch (_) {
    await loadAllSettings();
    setStatus("未能保存自动识别开关状态，请重试。", "err");
  }
});

function updateResolvedHint() {
  const endpoint = endpointInput.value.trim();
  resolvedHint.textContent = "请求地址 " + (chatUrl(endpoint) || (endpoint ? "地址无效" : "等待输入链接"));
  const backupRaw = backupEndpointInput.value.trim();
  const backupEffective = backupRaw || endpoint;
  backupResolvedHint.textContent = backupRaw
    ? "请求地址 " + (chatUrl(backupRaw) || "地址无效")
    : "请求地址 " + (chatUrl(backupEffective) ? `复用主线 · ${chatUrl(backupEffective)}` : "留空复用主线地址");
  updateModelHints();
}

function catalogFor(target, endpoint) {
  const targetUrl = chatUrl(endpoint);
  if (!targetUrl) return null;
  const ownCatalog = modelCatalogs[target];
  const otherCatalog = modelCatalogs[target === "backup" ? "primary" : "backup"];
  if (ownCatalog?.endpoint === targetUrl) return ownCatalog;
  if (otherCatalog?.endpoint === targetUrl) return otherCatalog;
  return null;
}

function updateModelHints() {
  const cfg = collectApiConfig();
  const primary = routeFor(cfg);
  const backup = routeFor(cfg, true);
  const primaryError = primary.model && !primary.apiKey ? "" : routeError(primary, catalogFor("primary", primary.endpoint));
  const backupError = backup.model ? routeError(backup, catalogFor("backup", backup.endpoint)) : "";
  document.getElementById("primaryModelHint").textContent = primaryError && primary.model ? primaryError : "";
  document.getElementById("backupModelHint").textContent = backupError;
  document.getElementById("backupThinkingHint").textContent = thinkingHint(backup);
  effortDesc.textContent = thinkingHint(primary) || (EFFORT_META[currentReasoningEffort] || EFFORT_META[""]).desc;
}

function thinkingHint(route) {
  const provider = examModelProviders.providerOf(examModelProviders.parseEndpoint(route.endpoint));
  if (provider === "zhipu" && flashGlm.test(route.model)) {
    return "此模型始终开启思考。关、极低、低映射为 low，中、高映射为 high，极高映射为 max。";
  }
  if (provider === "deepseek") return "关档关闭思考。极低、低映射为 low，中、高映射为 high，极高映射为 max。";
  if (provider === "qwen") return "支持切换思考的模型可用关档关闭思考，其余显式档位开启思考。默认档沿用模型设置。";
  return "";
}

function collectApiConfig() {
  return {
    endpoint: endpointInput.value.trim(),
    apiKey: apiKeyInput.value.trim(),
    model: modelInput.value.trim(),
    reasoningEffort: currentReasoningEffort,
    imageDetail: currentImageDetail,
    backupEnabled: backupEnabledToggle.checked,
    backupEndpoint: backupEndpointInput.value.trim(),
    backupApiKey: backupKeyInput.value.trim(),
    backupModel: backupModelInput.value.trim(),
    backupEffort: backupEffortSelect.value
  };
}

function renderTierPills() {
  document.querySelectorAll("#effortGroup .pill").forEach((b) => {
    b.classList.toggle("active", (b.dataset.effort || "") === currentReasoningEffort);
  });
  const m = EFFORT_META[currentReasoningEffort] || EFFORT_META[""];
  effortBadge.textContent = m.label;
  updateModelHints();

  document.querySelectorAll("#detailGroup .pill").forEach((b) => {
    b.classList.toggle("active", (b.dataset.detail || "auto") === currentImageDetail);
  });
  detailBadge.textContent = DETAIL_META[currentImageDetail] || DETAIL_META.auto;
}

function renderExamControls({ syncBookmarks = true } = {}) {
  document.querySelectorAll("#channelGroup .ch-card").forEach((c) => {
    const active = resultOutput.displayChannels.includes(c.dataset.channel);
    c.classList.toggle("active", active);
    c.setAttribute("aria-pressed", String(active));
    const stateEl = c.querySelector(".ch-state");
    if (stateEl) stateEl.textContent = active ? "已开启" : "未开启";
  });
  displayInExtensionToggle.checked = resultOutput.displayInExtension;
  pushToPhoneToggle.checked = resultOutput.pushToPhone;
  pushToMacToggle.checked = resultOutput.pushToMac;
  document.getElementById("channelGroup").hidden = !resultOutput.displayInExtension;
  webhookConfigBox.hidden = !resultOutput.pushToPhone;
  const showBookmark = hasOutputChannel(resultOutput, "bookmark");
  const shouldSyncBookmark = syncBookmarks && showBookmark && (bookmarkOutputBox.hidden || !lastBookmarkTree);
  bookmarkOutputBox.hidden = !showBookmark;
  if (shouldSyncBookmark) void listAnswerBookmarks(true);
  const showPage = hasOutputChannel(resultOutput, "page");
  pageUiSettingsSec.style.display = showPage ? "block" : "none";
  document.getElementById("togglePanelBtn").hidden = !showPage;
  renderLatestResult();

  document.querySelectorAll("#layoutGroup .pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.layout === currentQuestionLayout);
  });
  document.querySelectorAll("#displayModeGroup .pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === currentDisplayMode);
  });
  document.querySelectorAll("#themeGroup .pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.theme === currentTheme);
  });
  document.querySelectorAll("#syllabusGroup .pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.syllabus === currentSyllabus);
  });
  customPromptBox.style.display = currentSyllabus === "custom" ? "block" : "none";
  syllabusHint.textContent = SYLLABUS_HINTS[currentSyllabus] || SYLLABUS_HINTS.frontend;

  backupBox.style.display = backupEnabledToggle.checked ? "block" : "none";
  const backupRoute = routeFor(collectApiConfig(), true);
  const hasBackup = backupEnabledToggle.checked && !routeError(backupRoute, catalogFor("backup", backupRoute.endpoint));
  setHealthLight(hBakDot, hBakTxt, hasBackup ? "ok" : "", hasBackup ? "备线就绪" : "备线");

  if (accChannelsBadge) {
    const chLabels = { badge: "B", page: "C", bookmark: "D" };
    const chList = resultOutput.displayInExtension
      ? resultOutput.displayChannels.map(c => chLabels[c]).filter(Boolean)
      : [];
    if (resultOutput.pushToPhone) chList.push("手机");
    accChannelsBadge.textContent = chList.length ? chList.join("+") : "已关";
  }
  if (accModelsBadge) {
    const m = modelInput.value.trim();
    accModelsBadge.textContent = m ? m.slice(0, 18) : "未配置";
  }
  if (accSyllabusBadge) {
    accSyllabusBadge.textContent = currentSyllabus === "general" ? "通用" : currentSyllabus === "custom" ? "自定义" : "前端";
  }
}

function renderModelOptions(target = "primary") {
  const fields = modelFields[target];
  const route = routeFor(collectApiConfig(), target === "backup");
  const catalog = catalogFor(target, route.endpoint);
  const models = Array.isArray(catalog?.models)
    ? catalog.models.filter(item => typeof item?.id === "string" && item.id.trim()) : [];
  fields.picker.style.display = models.length ? "block" : "none";
  const keyword = fields.search?.value.trim().toLowerCase() || "";
  const filtered = models.filter(item => (!fields.visionOnly?.checked || visionOrder(item) <= 1) && item.id.toLowerCase().includes(keyword));
  if (fields.count) fields.count.textContent = models.length ? `${filtered.length}/${models.length} 个` : "";
  if (fields.hint) fields.hint.textContent = "[视觉] 已知支持图片，[~] 按模型名推测。接口未标明能力的模型可用识图测试确认。";
  fields.select.replaceChildren(new Option(filtered.length ? "选择视觉模型" : "无匹配模型", ""));
  for (const item of filtered) {
    const prefix = ["[视觉] ", "[~] ", "", "[仅文本] "][visionOrder(item)];
    fields.select.add(new Option(prefix + item.id, item.id));
  }
  fields.select.value = filtered.some(item => item.id === route.model) ? route.model : "";
}

function renderShortcutButtons() {
  Object.keys(DEFAULT_SHORTCUTS).forEach((act) => {
    const btn = document.getElementById(`keyBtn_${act}`);
    if (!btn) return;
    if (recordingAction === act) {
      btn.textContent = "请按键...";
      btn.classList.add("recording");
    } else {
      const sc = currentShortcuts[act] || DEFAULT_SHORTCUTS[act];
      btn.textContent = formatShortcutLabel(sc);
      btn.classList.remove("recording");
    }
  });
}

async function loadAllSettings() {
  const data = await chrome.storage.local.get([
    "apiConfig",
    "cachedModels",
    "modelCatalog",
    "backupModelCatalog",
    ...outputKeys,
    "autoRecognizeEnabled",
    "solveMode",
    "uiThemeMode",
    "displayMode",
    "questionLayout",
    "stealthTheme",
    "stealthOpacity",
    "autoHideSec",
    "hoverReveal",
    "showFab",
    "clickAutoSolve",
    "multiScrollAutoSolve",
    "smartCrop",
    "useCache",
    "keepAlive",
    "examOnly",
    "syllabusMode",
    "customPrompt",
    "doubleOption",
    "shortcuts",
    "solveHistory"
  ]);

  const cfg = data.apiConfig || {};
  endpointInput.value = cfg.endpoint || "";
  apiKeyInput.value = cfg.apiKey || "";
  modelInput.value = cfg.model || "";
  currentReasoningEffort = typeof cfg.reasoningEffort === "string" ? cfg.reasoningEffort : "";
  currentImageDetail = ["auto", "low", "high"].includes(cfg.imageDetail) ? cfg.imageDetail : "auto";

  backupEnabledToggle.checked = cfg.backupEnabled === true;
  backupModelInput.value = cfg.backupModel || "";
  backupEffortSelect.value = typeof cfg.backupEffort === "string" ? cfg.backupEffort : "low";
  backupEndpointInput.value = cfg.backupEndpoint || "";
  backupKeyInput.value = cfg.backupApiKey || "";
  Object.values(modelFields).forEach(fields => fields.syncOrigin());

  autoRecognizeEnabled = data.autoRecognizeEnabled === true;
  currentSolveMode = SOLVE_MODE_META[data.solveMode] ? data.solveMode : "hybrid";
  applyUiTheme(data.uiThemeMode || "system");
  resultOutput = readResultOutput(data);
  webhookUrlInput.value = data.webhookUrl || phoneUrl;

  currentDisplayMode = data.displayMode === "qa" ? "qa" : "answer_only";
  currentQuestionLayout = ["auto", "single", "multi"].includes(data.questionLayout) ? data.questionLayout : "auto";
  currentTheme = ["auto", "light", "footer"].includes(data.stealthTheme) ? data.stealthTheme : "auto";
  const op = typeof data.stealthOpacity === "number" ? data.stealthOpacity : 72;
  opacityRange.value = String(op);
  opacityVal.textContent = `${op}%`;
  autoHideSelect.value = String(Number(data.autoHideSec) || 0);
  hoverRevealToggle.checked = data.hoverReveal === true;
  showFabToggle.checked = data.showFab !== false;

  clickAutoSolveToggle.checked = data.clickAutoSolve !== false;
  multiScrollAutoSolveToggle.checked = data.multiScrollAutoSolve === true;
  smartCropToggle.checked = data.smartCrop !== false;
  useCacheToggle.checked = data.useCache !== false;
  keepAliveToggle.checked = data.keepAlive !== false;
  examOnlyToggle.checked = data.examOnly === true;

  currentSyllabus = ["frontend", "general", "custom"].includes(data.syllabusMode) ? data.syllabusMode : "frontend";
  customPromptInput.value = data.customPrompt || "";
  doubleOptToggle.checked = data.doubleOption !== false;
  if (data.shortcuts && typeof data.shortcuts === "object") {
    currentShortcuts = { ...DEFAULT_SHORTCUTS, ...data.shortcuts };
  }

  modelCatalogs.primary = data.modelCatalog;
  if (!modelCatalogs.primary && Array.isArray(data.cachedModels)) {
    modelCatalogs.primary = { endpoint: chatUrl(endpointInput.value), models: data.cachedModels
      .filter(id => typeof id === "string").map(id => ({ id, vision: null })) };
  }
  modelCatalogs.backup = data.backupModelCatalog;
  renderModelOptions();
  renderModelOptions("backup");

  renderSolveModeControls();
  renderAutoRecognizeControls();
  updateResolvedHint();
  renderTierPills();
  renderExamControls();
  renderShortcutButtons();
  renderHistory(data.solveHistory);
  if (!latestResult && Array.isArray(data.solveHistory) && data.solveHistory.length > 0) {
    latestResult = data.solveHistory[0];
    renderLatestResult();
  }
}

// === 考前一键体检 ===
healthCheckBtn.addEventListener("click", async () => {
  if (healthCheckBtn.disabled) return;
  healthCheckBtn.disabled = true;
  healthCheckBtn.textContent = "体检中...";
  const apiConfig = collectApiConfig();
  try {
    await chrome.storage.local.set({ apiConfig, webhookUrl: webhookUrlInput.value.trim() });
  } catch (_) {
    healthCheckBtn.disabled = false;
    healthCheckBtn.innerHTML = healthCheckBtnOrigHtml;
    setStatus("保存体检配置失败，请重试。", "err");
    return;
  }

  setHealthLight(hApiDot, hApiTxt, "warn", "检测API...");
  setHealthLight(hPageDot, hPageTxt, "warn", "检测网页...");
  setHealthLight(hChanDot, hChanTxt, "warn", "检测通道...");
  setStatus("正在并发执行考前体检（API 识图测速 + 网页注入 + 输出通道）...", "info");

  chrome.runtime.sendMessage(
    {
      action: "RUN_HEALTH_CHECK",
      config: apiConfig,
      webhookUrl: webhookUrlInput.value.trim()
    },
    (res) => {
      healthCheckBtn.disabled = false;
      healthCheckBtn.innerHTML = healthCheckBtnOrigHtml;

      if (chrome.runtime.lastError || !res) {
        setStatus("体检异常：" + (chrome.runtime.lastError?.message || "无响应"), "err");
        return;
      }

      setHealthLight(
        hApiDot,
        hApiTxt,
        res.api.ok ? (res.api.slow ? "warn" : "ok") : "err",
        res.api.text
      );
      setHealthLight(hPageDot, hPageTxt, res.page.ok ? "ok" : "warn", res.page.text);
      setHealthLight(hChanDot, hChanTxt, res.channel.ok ? "ok" : "err", res.channel.text);
      setHealthLight(hBakDot, hBakTxt, res.backup.ok ? "ok" : "", res.backup.ok ? "备线就绪" : "备线 未开");

      if (res.api.ok && res.page.ok && res.channel.ok) {
        setStatus(
          res.api.slow
            ? `体检通过，但响应较慢 (${res.api.latencyMs}ms)，建议将推理档位降到「低」或「极低」。`
            : `全部体检通过（耗时 ${res.api.latencyMs}ms，${res.page.text}，${res.channel.text}）。`,
          res.api.slow ? "warn" : "ok"
        );
      } else {
        setStatus("体检发现待处理项，请查看顶部指标提示并完善配置。", "warn");
      }
    }
  );
});

// === TAB 1 事件 ===
modelSearchInput.addEventListener("input", () => renderModelOptions("primary"));
visionOnlyCheck.addEventListener("change", () => renderModelOptions("primary"));
backupModelSearchInput.addEventListener("input", () => renderModelOptions("backup"));
backupVisionOnlyCheck.addEventListener("change", () => renderModelOptions("backup"));

for (const [target, fields] of Object.entries(modelFields)) {
  const backup = target === "backup";
  let keyOrigin = examModelProviders.parseEndpoint(routeFor(collectApiConfig(), backup).endpoint)?.origin;
  let endpointOrigin;
  const currentOrigin = () => examModelProviders.parseEndpoint(routeFor(collectApiConfig(), backup).endpoint)?.origin;
  const syncOrigin = () => { keyOrigin = endpointOrigin = currentOrigin(); };
  fields.syncOrigin = syncOrigin;
  fields.key.addEventListener("input", () => { keyOrigin = currentOrigin(); updateModelHints(); });
  fields.model.addEventListener("input", () => {
    const typed = fields.model.value.trim();
    fields.select.value = [...fields.select.options].some(opt => opt.value === typed) ? typed : "";
    updateModelHints();
  });
  fields.select.addEventListener("change", () => {
    if (fields.select.value) fields.model.value = fields.select.value;
    updateModelHints();
  });
  fields.resetMismatchedKey = () => {
    const origin = currentOrigin();
    if (!origin || origin === endpointOrigin) return;
    endpointOrigin = origin;
    if (fields.key.value && keyOrigin && keyOrigin !== origin) {
      fields.key.value = "";
    } else if (fields.key.value && !keyOrigin) {
      keyOrigin = origin;
    }
  };
  fields.fetch.addEventListener("click", async () => {
    const route = routeFor(collectApiConfig(), backup);
    if (!chatUrl(route.endpoint) || !route.apiKey) {
      setStatus(route.crossOrigin && !route.apiKey ? "备线与主线不同源，请单独填写备用 API Key。" : "请填写有效的 API 链接和 API Key。", "err");
      return;
    }
    fields.fetch.disabled = true;
    fields.fetch.textContent = "获取中...";
    setStatus(`正在获取${route.name}模型列表…`);
    try {
      const res = await chrome.runtime.sendMessage({ action: "FETCH_MODELS", endpoint: route.endpoint, apiKey: route.apiKey });
      const current = routeFor(collectApiConfig(), backup);
      if (current.endpoint !== route.endpoint || current.apiKey !== route.apiKey) return;
      if (!res?.success) throw new Error(res?.error || "接口无响应");
      modelCatalogs[target] = { endpoint: chatUrl(route.endpoint), models: res.models };
      await chrome.storage.local.set({ [fields.storageKey]: modelCatalogs[target] });
      if (fields.search) fields.search.value = "";
      if (!fields.model.value.trim()) fields.model.value = res.models.find(item => visionOrder(item) <= 1)?.id || "";
      renderModelOptions("primary");
      renderModelOptions("backup");
      if (backup) await persistBackup();
      else updateModelHints();
      setStatus(`已获取${route.name} ${res.models.length} 个模型，可在下方列表搜索选择。`, "ok");
    } catch (err) {
      setStatus(`获取${route.name}模型失败：${err.message}。可继续使用预设或手填模型。`, "err");
    } finally {
      fields.fetch.disabled = false;
      fields.fetch.textContent = "获取模型";
    }
  });
}

function refreshModelEndpoints() {
  for (const [target, fields] of Object.entries(modelFields)) {
    fields.resetMismatchedKey();
    renderModelOptions(target);
  }
  updateResolvedHint();
}

endpointInput.addEventListener("input", refreshModelEndpoints);
backupEndpointInput.addEventListener("input", refreshModelEndpoints);
document.querySelectorAll(".preset-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const preset = PRESETS[btn.dataset.preset];
    if (!preset) return;
    const target = btn.dataset.target || "primary";
    const fields = modelFields[target];
    const oldEndpoint = routeFor(collectApiConfig(), target === "backup").endpoint;
    const originChanged = !sameOrigin(oldEndpoint, preset.endpoint);
    fields.endpoint.value = preset.endpoint;
    if (preset.model) fields.model.value = preset.model;
    else if (originChanged) fields.model.value = "";
    refreshModelEndpoints();
    if (target === "backup") void persistBackup();
    const note = originChanged ? "请填写该接口的 API Key。" : "地址和模型可编辑。";
    setStatus(`已填入 ${btn.textContent} 预设。${note}`);
  });
});

document.getElementById("toggleKeyBtn").addEventListener("click", () => {
  apiKeyInput.type = apiKeyInput.type === "password" ? "text" : "password";
});
document.getElementById("toggleBackupKeyBtn").addEventListener("click", () => {
  backupKeyInput.type = backupKeyInput.type === "password" ? "text" : "password";
});

document.querySelectorAll("#effortGroup .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    currentReasoningEffort = btn.dataset.effort || "";
    renderTierPills();
    await chrome.storage.local.set({ apiConfig: collectApiConfig() });
    setStatus(`推理档位已设为：${(EFFORT_META[currentReasoningEffort] || EFFORT_META[""]).label}`, "ok");
  });
});

document.querySelectorAll("#detailGroup .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    currentImageDetail = btn.dataset.detail || "auto";
    renderTierPills();
    await chrome.storage.local.set({ apiConfig: collectApiConfig() });
    setStatus(`识图清晰度已设为：${DETAIL_META[currentImageDetail]}`, "ok");
  });
});

let backupSaveTimer = null;
const persistBackup = async () => {
  if (backupSaveTimer) {
    clearTimeout(backupSaveTimer);
    backupSaveTimer = null;
  }
  updateModelHints();
  renderExamControls();
  await chrome.storage.local.set({ apiConfig: collectApiConfig() });
};
const persistBackupSoon = () => {
  if (backupSaveTimer) clearTimeout(backupSaveTimer);
  backupSaveTimer = setTimeout(() => { void persistBackup(); }, 180);
};
backupEnabledToggle.addEventListener("change", persistBackup);
backupModelInput.addEventListener("input", persistBackupSoon);
backupModelInput.addEventListener("change", persistBackup);
backupEffortSelect.addEventListener("change", persistBackup);
modelFields.backup.select.addEventListener("change", persistBackup);
backupEndpointInput.addEventListener("input", persistBackupSoon);
backupEndpointInput.addEventListener("change", persistBackup);
backupKeyInput.addEventListener("input", persistBackupSoon);
backupKeyInput.addEventListener("change", persistBackup);

saveBtn.addEventListener("click", async () => {
  const apiConfig = collectApiConfig();
  if (!apiConfig.endpoint || !apiConfig.apiKey || !apiConfig.model) {
    setStatus("请确保 API 链接、密钥和主力模型名均已填写。", "err");
    return;
  }
  await chrome.storage.local.set({ apiConfig });
  renderExamControls();
  setStatus(`已保存配置：主力 ${apiConfig.model}（${(EFFORT_META[currentReasoningEffort] || EFFORT_META[""]).label}）。`, "ok");
});

testBtn.addEventListener("click", async () => {
  if (testBtn.disabled) return;
  const apiConfig = collectApiConfig();
  const isDesktopManaged =
    lastDesktopBridgeState?.status === "connected" &&
    lastDesktopBridgeState?.syncMode === "desktop_proxy";
  if (!isDesktopManaged && (!apiConfig.endpoint || !apiConfig.apiKey || !apiConfig.model)) {
    setStatus("请先填好 API 链接、密钥并选择模型。", "err");
    return;
  }
  testBtn.disabled = true;
  testBtn.textContent = "测试中...";
  try {
    await chrome.storage.local.set({ apiConfig });
  } catch (_) {
    testBtn.disabled = false;
    testBtn.textContent = "测试主线（含识图）";
    setStatus("保存主线配置失败，请重试。", "err");
    return;
  }
  setStatus(`正在测试主线 ${apiConfig.model} 识图连通性...`, "info");

  chrome.runtime.sendMessage({ action: "TEST_CONNECTION", config: apiConfig, target: "primary" }, (res) => {
    testBtn.disabled = false;
    testBtn.textContent = "测试主线（含识图）";
    if (chrome.runtime.lastError || !res) {
      setStatus("测试失败：" + (chrome.runtime.lastError?.message || "无响应"), "err");
      return;
    }
    if (res.success && res.visionSupported) {
      setHealthLight(hApiDot, hApiTxt, res.latencyMs > 8500 ? "warn" : "ok", `${res.latencyMs}ms · 识图OK`);
      const fbNote = res.effortFallback ? "（不支持档位参数已自动兼容）" : "";
      setStatus(`主线识图通过（${res.latencyMs}ms${fbNote}，回复：${res.reply}）。`, "ok");
    } else if (res.success) {
      setHealthLight(hApiDot, hApiTxt, "err", "识图未通过");
      setStatus(`接口已连通，识图未通过：${res.visionError || "请检查模型是否支持图片。"}`, "warn");
    } else {
      setHealthLight(hApiDot, hApiTxt, "err", "连接失败");
      setStatus(`主线失败：${res.error}`, "err");
    }
  });
});

testBackupBtn.addEventListener("click", async () => {
  if (testBackupBtn.disabled) return;
  const apiConfig = collectApiConfig();
  if (!apiConfig.backupModel) {
    setStatus("请先填写备用视觉模型名称。", "err");
    return;
  }
  testBackupBtn.disabled = true;
  testBackupBtn.textContent = "测试中...";
  try {
    await chrome.storage.local.set({ apiConfig });
  } catch (_) {
    testBackupBtn.disabled = false;
    testBackupBtn.textContent = "测试备用线路";
    setStatus("保存备线配置失败，请重试。", "err");
    return;
  }
  setStatus(`正在测试备线 ${apiConfig.backupModel}...`, "info");

  chrome.runtime.sendMessage({ action: "TEST_CONNECTION", config: apiConfig, target: "backup" }, (res) => {
    const connectionError = chrome.runtime.lastError?.message;
    testBackupBtn.disabled = false;
    testBackupBtn.textContent = "测试备用线路";
    if (res && res.success && res.visionSupported) {
      setStatus(`备用容灾线路正常（${res.latencyMs}ms，回复：${res.reply}）。`, "ok");
    } else {
      setStatus(`备线测试失败：${res?.visionError || res?.error || connectionError || "未知错误"}`, "err");
    }
  });
});

function formatShortTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatMappedBarText(mappedOptions, reordered) {
  if (!Array.isArray(mappedOptions) || !mappedOptions.length) return "";
  const items = mappedOptions.map(opt => {
    const txt = String(opt?.text || "").replace(/\s+/g, " ").trim().slice(0, 26);
    const orig = opt?.bankLetter && opt.bankLetter !== opt.pageLetter ? `（原题库 ${opt.bankLetter}）` : "";
    return `选 ${opt.pageLetter}「${txt}」${orig}`;
  });
  return reordered
    ? `⇄ 已重映射：${items.join("；")}`
    : `选项核对：${items.join("；")}`;
}

function renderLatestResult() {
  if (!latestResultBox) return;
  const r = latestResult && typeof latestResult === "object" ? latestResult : null;
  const hasAnswer = Boolean(r && typeof r.answer === "string" && r.answer.trim());
  const isMiss = r?.source === "miss";

  if (!r || (!hasAnswer && !isMiss)) {
    if (latestQtypeBadge) latestQtypeBadge.textContent = "就绪";
    if (latestSourceBadge) {
      latestSourceBadge.textContent = "等待识题";
      latestSourceBadge.className = "badge badge-idle";
    }
    if (latestTimeMeta) latestTimeMeta.textContent = "";
    if (copyLatestBtn) copyLatestBtn.hidden = true;
    latestResultText.textContent = "按快捷键或点下方「立即识题」开始";
    latestResultText.className = "result-answer is-idle";
    if (latestMapBar) latestMapBar.hidden = true;
    if (latestMissBar) latestMissBar.hidden = true;
    if (fallbackModelBtn) fallbackModelBtn.hidden = true;
    if (latestDetailsFold) latestDetailsFold.hidden = true;
    return;
  }

  const src = r.source || (String(r.model || "").includes("题库+") ? "hybrid" : String(r.model || "").includes("题库") ? "bank" : "model");
  if (latestQtypeBadge) {
    latestQtypeBadge.textContent = r.qtype || (isMiss ? "仅题库" : "识题结果");
  }
  if (latestSourceBadge) {
    if (src === "bank") {
      latestSourceBadge.textContent = "本地题库 · 0 Token";
      latestSourceBadge.className = "badge badge-bank";
    } else if (src === "hybrid") {
      latestSourceBadge.textContent = `混合 · ${r.model || "题库+模型"}`;
      latestSourceBadge.className = "badge badge-hybrid";
    } else if (src === "miss") {
      latestSourceBadge.textContent = "仅题库未命中 · 0 Token";
      latestSourceBadge.className = "badge badge-miss";
    } else {
      const mLabel = r.model ? `${r.model.slice(0, 20)}` : "视觉模型";
      latestSourceBadge.textContent = r.fromDesktop ? `桌面同步 · ${mLabel}` : mLabel;
      latestSourceBadge.className = "badge badge-model";
    }
  }

  if (latestTimeMeta) {
    const parts = [formatShortTime(r.timestamp)];
    if (r.latencyMs > 0) parts.push(`${r.latencyMs}ms`);
    latestTimeMeta.textContent = parts.filter(Boolean).join(" · ");
  }
  if (copyLatestBtn) copyLatestBtn.hidden = !hasAnswer;

  const ansStr = hasAnswer ? r.answer.trim() : "仅题库模式未命中";
  latestResultText.textContent = ansStr;
  latestResultText.className = `result-answer${ansStr.length > 14 ? " is-compact" : ""}`;

  // 换序核对条（命中题库且换序或携带 mappedOptions 时透明展示）
  const mapText = (r.reordered || (src === "bank" && Array.isArray(r.mappedOptions) && r.mappedOptions.length > 0))
    ? formatMappedBarText(r.mappedOptions, Boolean(r.reordered))
    : "";
  if (latestMapBar) {
    latestMapBar.textContent = mapText;
    latestMapBar.hidden = !mapText;
  }

  // 未命中诊断与改用大模型兜底按钮
  if (latestMissBar) {
    if (isMiss) {
      latestMissBar.textContent = `本地/同步题库未命中 · 原因：${r.missDetail || "题库未收录此题"}`;
      latestMissBar.className = "miss-diag-bar is-miss";
      latestMissBar.hidden = false;
    } else if (r.missDetail && (src === "model" || src === "hybrid")) {
      latestMissBar.textContent = `题库未命中（${r.missDetail}）→ 已由 ${r.model || "大模型"} 补答`;
      latestMissBar.className = "miss-diag-bar";
      latestMissBar.hidden = false;
    } else {
      latestMissBar.hidden = true;
    }
  }
  if (fallbackModelBtn) {
    fallbackModelBtn.hidden = !isMiss;
  }

  const reasonStr = String(r.reason || "").trim();
  const questionStr = String(r.question || r.questionText || "").trim();
  if (latestReasonWrap && latestReasonText) {
    latestReasonText.textContent = reasonStr;
    latestReasonWrap.hidden = !reasonStr;
  }
  if (latestQuestionWrap && latestQuestionText) {
    latestQuestionText.textContent = questionStr;
    latestQuestionWrap.hidden = !questionStr;
  }
  if (latestDetailsFold) {
    latestDetailsFold.hidden = !reasonStr && !questionStr;
  }
}

copyLatestBtn?.addEventListener("click", () => {
  const ans = String(latestResult?.answer || "").trim();
  if (!ans) return;
  navigator.clipboard?.writeText(ans).then(() => {
    const orig = copyLatestBtn.textContent;
    copyLatestBtn.textContent = "已复制 ✓";
    setTimeout(() => { copyLatestBtn.textContent = orig; }, 1400);
  }).catch(() => setStatus("复制失败，请手动选中复制。", "warn"));
});

fallbackModelBtn?.addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "SOLVE_WITH_MODEL_FALLBACK" }, (res) => {
    const runtimeErr = chrome.runtime.lastError;
    if (!runtimeErr && res?.success) window.close();
    else setStatus(runtimeErr?.message || res?.error || "请先切换到考试或刷题网页。", "err");
  });
});

async function updateResultOutput(patch, { silentStatus = false } = {}) {
  const seq = ++outputSyncSeq;
  const wasBookmarkShown = !bookmarkOutputBox.hidden;
  const next = { ...resultOutput, ...patch };
  resultOutput = next;
  renderExamControls({ syncBookmarks: false });
  try {
    await chrome.storage.local.set({ resultOutput: next });
    if (seq !== outputSyncSeq) return false;
    if ((!wasBookmarkShown || !lastBookmarkTree) && hasOutputChannel(next, "bookmark")) {
      void listAnswerBookmarks(true);
    }
    setHealthLight(hChanDot, hChanTxt, "", "通道 待检");
    if (!silentStatus) setStatus("已保存输出设置。", "ok");
    return true;
  } catch (_) {
    if (seq === outputSyncSeq) await loadAllSettings();
    setStatus("未能保存输出设置，请重试。", "err");
    return false;
  }
}

// === 书签栏与文件夹树形管理 ===
function createSvgIcon(kind) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  if (kind === "folder") {
    path.setAttribute("d", "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z");
    svg.style.color = "#93c5fd";
  } else {
    path.setAttribute("d", "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z");
    svg.style.color = "#94a3b8";
  }
  svg.appendChild(path);
  return svg;
}

function updateBookmarkPreview(baseName, separator = "") {
  const clean = (baseName || "").trim() || "学习笔记";
  bookmarkFormatPreview.textContent = `展示效果：${clean}${separator}A`;
}

function renderBookmarkTree(tree) {
  lastBookmarkTree = tree;
  const separator = typeof tree.separator === "string" ? tree.separator : "";
  const baseTitle = tree.binding?.baseTitle || tree.standbyTitle || "学习笔记";
  updateBookmarkPreview(baseTitle, separator);

  // 1. 答案展示位下拉框（分组：书签栏书签 / 文件夹内书签 / 书签栏文件夹）
  answerBookmarkSelect.replaceChildren(new Option("请选择答案展示位", ""));
  const rootBookmarks = tree.items.filter(item => !item.isFolder && item.depth === 0 && !item.unmodifiable);
  const nestedBookmarks = tree.items.filter(item => !item.isFolder && item.depth > 0 && !item.unmodifiable);
  const editableFolders = tree.folders.filter(folder => !folder.unmodifiable);

  const appendGroup = (label, list, formatter) => {
    if (!list.length) return;
    const group = document.createElement("optgroup");
    group.label = label;
    for (const item of list) {
      group.appendChild(new Option(formatter(item), item.id, false, item.isBound));
    }
    answerBookmarkSelect.appendChild(group);
  };

  appendGroup(`${BAR_LABEL}直接书签`, rootBookmarks, item => (
    item.managed ? `${item.title}（默认答案位）` : `${item.title}`
  ));
  appendGroup("文件夹内书签", nestedBookmarks, item => (
    `${item.path} / ${item.title}`
  ));
  appendGroup(`${BAR_LABEL}文件夹`, editableFolders, folder => (
    folder.path ? `${folder.path} / ${folder.title}（文件夹）` : `${folder.title}（文件夹）`
  ));

  const selectableCount = rootBookmarks.length + nestedBookmarks.length + editableFolders.length;
  answerBookmarkSelect.value = tree.binding?.id || "";
  answerBookmarkSelect.disabled = selectableCount === 0;

  if (document.activeElement !== bookmarkStandbyInput) {
    bookmarkStandbyInput.value = baseTitle;
  }
  removeManagedBookmarkBtn.hidden = !tree.binding?.managed;

  // 2. 新建文件夹父级位置下拉框
  const prevParent = newFolderParentSelect.value;
  newFolderParentSelect.replaceChildren(new Option(`${BAR_LABEL}根目录`, tree.barId));
  for (const folder of editableFolders) {
    const label = folder.path ? `${folder.path} / ${folder.title}` : folder.title;
    newFolderParentSelect.add(new Option(label, folder.id));
  }
  if ([...newFolderParentSelect.options].some(opt => opt.value === prevParent)) {
    newFolderParentSelect.value = prevParent;
  } else {
    newFolderParentSelect.value = tree.barId;
  }
  createFolderBtn.disabled = tree.barUnmodifiable && !editableFolders.length;

  // 3. 树形管理列表
  const folderCount = tree.folders.length;
  const bookmarkCount = tree.items.length - folderCount;
  bookmarkTreeCount.textContent = `${folderCount} 文件夹 · ${bookmarkCount} 书签`;

  const frag = document.createDocumentFragment();
  if (!tree.items.length) {
    const empty = document.createElement("div");
    empty.className = "bm-empty";
    empty.textContent = `${BAR_LABEL}暂无书签或文件夹，可在上方新建文件夹或刷新初始化默认项。`;
    frag.appendChild(empty);
  } else {
    for (const item of tree.items) {
      const row = document.createElement("div");
      row.className = `bm-row${item.isFolder ? " is-folder" : ""}${item.isBound ? " is-bound" : ""}`;
      row.dataset.id = item.id;
      row.style.paddingLeft = `${8 + Math.min(item.depth, 4) * 14}px`;

      if (editingBookmarkId === item.id) {
        const form = document.createElement("form");
        form.className = "bm-rename-form";
        const input = document.createElement("input");
        input.type = "text";
        input.maxLength = 40;
        input.value = item.title;
        input.setAttribute("aria-label", `重命名 ${item.title}`);

        const saveEditBtn = document.createElement("button");
        saveEditBtn.type = "submit";
        saveEditBtn.className = "bm-act-btn primary";
        saveEditBtn.textContent = "保存";

        const cancelEditBtn = document.createElement("button");
        cancelEditBtn.type = "button";
        cancelEditBtn.className = "bm-act-btn";
        cancelEditBtn.textContent = "取消";
        cancelEditBtn.addEventListener("click", () => {
          editingBookmarkId = null;
          if (lastBookmarkTree) renderBookmarkTree(lastBookmarkTree);
        });

        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            editingBookmarkId = null;
            if (lastBookmarkTree) renderBookmarkTree(lastBookmarkTree);
          }
        });

        form.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const nextName = input.value.trim();
          if (!nextName) {
            setStatus("名称不能为空。", "err");
            return;
          }
          saveEditBtn.disabled = true;
          try {
            const res = await chrome.runtime.sendMessage({ action: "RENAME_BOOKMARK_NODE", id: item.id, title: nextName });
            if (!res?.ok) throw new Error(res?.error || "重命名失败");
            editingBookmarkId = null;
            setStatus(`已将${item.isFolder ? "文件夹" : "书签"}名称修改为「${res.node.title}」。`, "ok");
            await listAnswerBookmarks(false);
          } catch (err) {
            saveEditBtn.disabled = false;
            setStatus(`重命名失败：${err.message}`, "err");
          }
        });

        form.append(input, saveEditBtn, cancelEditBtn);
        row.appendChild(form);
        frag.appendChild(row);
        setTimeout(() => { input.focus(); input.select(); }, 0);
        continue;
      }

      const main = document.createElement("div");
      main.className = "bm-row-main";
      main.appendChild(createSvgIcon(item.isFolder ? "folder" : "bookmark"));

      const nameEl = document.createElement("span");
      nameEl.className = "bm-name";
      nameEl.textContent = item.title;
      nameEl.title = item.path ? `${item.path} / ${item.title}` : item.title;
      main.appendChild(nameEl);

      if (item.isFolder) {
        const countEl = document.createElement("span");
        countEl.className = "bm-meta";
        countEl.textContent = `${item.childCount} 项`;
        main.appendChild(countEl);
      }

      if (item.isBound) {
        const tag = document.createElement("span");
        tag.className = "bm-tag";
        tag.textContent = "答案位";
        main.appendChild(tag);
      } else if (item.unmodifiable) {
        const tag = document.createElement("span");
        tag.className = "bm-tag readonly";
        tag.textContent = "受策略保护";
        main.appendChild(tag);
      }

      const actions = document.createElement("div");
      actions.className = "bm-actions";
      if (!item.unmodifiable) {
        const renameBtn = document.createElement("button");
        renameBtn.type = "button";
        renameBtn.className = "bm-act-btn";
        renameBtn.textContent = "重命名";
        renameBtn.addEventListener("click", () => {
          editingBookmarkId = item.id;
          if (lastBookmarkTree) renderBookmarkTree(lastBookmarkTree);
        });
        actions.appendChild(renameBtn);

        if (!item.isBound) {
          const bindBtn = document.createElement("button");
          bindBtn.type = "button";
          bindBtn.className = "bm-act-btn primary";
          bindBtn.textContent = "设为答案位";
          bindBtn.addEventListener("click", async () => {
            bindBtn.disabled = true;
            try {
              const res = await chrome.runtime.sendMessage({ action: "BIND_ANSWER_BOOKMARK", id: item.id });
              if (!res?.ok) throw new Error(res?.error || "绑定失败");
              setStatus(`已将「${item.title}」设为答案展示位（效果：${item.title}${separator}A）。`, "ok");
              await listAnswerBookmarks(false);
            } catch (err) {
              bindBtn.disabled = false;
              setStatus(`设置答案位失败：${err.message}`, "err");
            }
          });
          actions.appendChild(bindBtn);
        }
      }

      row.append(main, actions);
      frag.appendChild(row);
    }
  }
  bookmarkTreeList.replaceChildren(frag);

  bookmarkOutputHint.textContent = tree.binding
    ? `当前绑定：${tree.binding.path ? `${tree.binding.path} / ` : ""}${tree.binding.baseTitle}。出答案后显示为「${tree.binding.baseTitle}${separator}答案」，不丢失原名。`
    : `点击「刷新列表」可初始化默认展示位，或直接在下方列表选择任意书签/文件夹。`;
}

async function listAnswerBookmarks(ensureDefault = false) {
  const reqSeq = ++bookmarkRefreshSeq;
  answerBookmarkSelect.disabled = true;
  try {
    if (!chrome.bookmarks) {
      const granted = await chrome.permissions?.request({ permissions: ["bookmarks"] }).catch(() => false);
      if (reqSeq !== bookmarkRefreshSeq) return;
      if (!granted || !chrome.bookmarks) {
        bookmarkOutputHint.textContent = "未能获取书签权限，请在扩展管理页重新加载扩展。";
        return;
      }
    }
    if (ensureDefault) {
      const ensured = await chrome.runtime.sendMessage({ action: "ENSURE_DEFAULT_BOOKMARK" });
      if (reqSeq !== bookmarkRefreshSeq) return;
      if (!ensured?.ok) throw new Error(ensured?.error || "无法初始化默认书签");
    }
    const res = await chrome.runtime.sendMessage({ action: "GET_BOOKMARK_BAR_TREE" });
    if (reqSeq !== bookmarkRefreshSeq) return;
    if (!res?.ok || !res.tree) throw new Error(res?.error || `读取${BAR_LABEL}失败`);
    renderBookmarkTree(res.tree);
  } catch (error) {
    if (reqSeq !== bookmarkRefreshSeq) return;
    bookmarkOutputHint.textContent = `读取${BAR_LABEL}失败：${error.message}`;
    const empty = document.createElement("div");
    empty.className = "bm-empty";
    empty.textContent = `无法读取${BAR_LABEL}，请点击「刷新列表」重试。`;
    bookmarkTreeList.replaceChildren(empty);
  }
}

bookmarkStandbyInput.addEventListener("input", () => {
  updateBookmarkPreview(bookmarkStandbyInput.value, typeof lastBookmarkTree?.separator === "string" ? lastBookmarkTree.separator : "");
});

document.getElementById("refreshBookmarksBtn").addEventListener("click", () => {
  editingBookmarkId = null;
  void listAnswerBookmarks(true);
});

saveBookmarkTitleBtn.addEventListener("click", async () => {
  saveBookmarkTitleBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      action: "UPDATE_BOOKMARK_DEFAULT_TITLE",
      title: bookmarkStandbyInput.value
    });
    if (!res?.ok) throw new Error(res?.error || "保存失败");
    bookmarkStandbyInput.value = res.title;
    const sep = typeof lastBookmarkTree?.separator === "string" ? lastBookmarkTree.separator : "";
    setStatus(`已保存自定义名称「${res.title}」（展示效果：${res.title}${sep}A）。`, "ok");
  } catch (error) {
    setStatus(`保存名称失败：${error.message}`, "err");
  } finally {
    saveBookmarkTitleBtn.disabled = false;
    await listAnswerBookmarks(false);
  }
});

createFolderBtn.addEventListener("click", async () => {
  const title = newFolderNameInput.value.trim();
  if (!title) {
    setStatus("请输入要创建的文件夹名称。", "err");
    newFolderNameInput.focus();
    return;
  }
  createFolderBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({
      action: "CREATE_BOOKMARK_FOLDER",
      parentId: newFolderParentSelect.value,
      title
    });
    if (!res?.ok) throw new Error(res?.error || "创建文件夹失败");
    newFolderNameInput.value = "";
    setStatus(`已创建文件夹「${res.folder.title}」。`, "ok");
    await listAnswerBookmarks(false);
  } catch (error) {
    setStatus(`创建文件夹失败：${error.message}`, "err");
  } finally {
    createFolderBtn.disabled = false;
  }
});

newFolderNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    createFolderBtn.click();
  }
});

removeManagedBookmarkBtn.addEventListener("click", async () => {
  removeManagedBookmarkBtn.disabled = true;
  try {
    const nextChannels = resultOutput.displayChannels.filter(ch => ch !== "bookmark");
    await updateResultOutput(nextChannels.length
      ? { displayChannels: nextChannels, displayChannel: nextChannels[0] }
      : { displayInExtension: false, displayChannels: ["page"], displayChannel: "page" });
    const res = await chrome.runtime.sendMessage({ action: "REMOVE_MANAGED_BOOKMARK" });
    if (!res?.ok) throw new Error(res?.error || "移除失败");
    setStatus(`已从${BAR_LABEL}移除默认书签并关闭通道 D。`, "ok");
  } catch (error) {
    setStatus(`移除默认书签失败：${error.message}`, "err");
  } finally {
    removeManagedBookmarkBtn.disabled = false;
  }
});

answerBookmarkSelect.addEventListener("change", async () => {
  const id = answerBookmarkSelect.value;
  answerBookmarkSelect.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ action: "BIND_ANSWER_BOOKMARK", id });
    if (!result?.ok) throw new Error(result?.error || "请重试。");
    setStatus(id ? "已更新答案展示位。" : "已取消绑定。", "ok");
  } catch (error) {
    setStatus(`更新答案展示位失败：${error.message}`, "err");
  } finally {
    await listAnswerBookmarks(false);
  }
});

document.querySelectorAll("#channelGroup .ch-card").forEach(card => {
  card.addEventListener("click", async () => {
    const ch = card.dataset.channel;
    const current = resultOutput.displayChannels;
    const enabled = current.includes(ch);
    let nextChannels;
    if (enabled) {
      if (current.length <= 1) {
        setStatus("至少保留一个显示通道；如需全部关闭，请关闭「插件内显示结果」。", "warn");
        return;
      }
      nextChannels = current.filter(item => item !== ch);
    } else {
      nextChannels = validChannels.filter(item => item === ch || current.includes(item));
    }
    await updateResultOutput({ displayChannels: nextChannels, displayChannel: nextChannels[0] });
  });
});

for (const [key, checkbox] of Object.entries({
  displayInExtension: displayInExtensionToggle,
  pushToPhone: pushToPhoneToggle
})) {
  checkbox.addEventListener("change", () => updateResultOutput({ [key]: checkbox.checked }));
}

pushToMacToggle.addEventListener("change", async () => {
  const enabled = pushToMacToggle.checked;
  const saved = await updateResultOutput({ pushToMac: enabled }, { silentStatus: true });
  if (!saved) return;
  if (enabled) {
    setStatus("正在自动启动 Mac 原生窗…", "info");
    try {
      const res = await chrome.runtime.sendMessage({ action: "ENSURE_MAC_NATIVE_WINDOW" });
      if (resultOutput.pushToMac !== true) return;
      if (res?.ok) {
        setHealthLight(hChanDot, hChanTxt, "ok", "Mac 原生窗在线");
        setStatus(res.alreadyRunning ? "Mac 原生窗已在线并置前显示。" : "Mac 原生窗已自动启动。", "ok");
      } else {
        setHealthLight(hChanDot, hChanTxt, "warn", "待完成本机注册");
        setStatus(
          res?.notInstalled
            ? "未能自动拉起：请双击运行一次 anti-record-receiver/安装Mac原生窗自动拉起.command 完成本机注册。"
            : `未能自动启动 Mac 原生窗：${res?.error || "请重试"}`,
          "warn"
        );
      }
    } catch (_) {
      setStatus("未能联系后台启动 Mac 原生窗，请重新加载扩展后重试。", "err");
    }
  } else {
    try {
      await chrome.runtime.sendMessage({ action: "STOP_MAC_NATIVE_WINDOW" });
    } catch (_) {}
    if (resultOutput.pushToMac !== false) return;
    setStatus("已关闭 Mac 原生窗。", "info");
  }
});

webhookUrlInput.addEventListener("change", () => chrome.storage.local.set({ webhookUrl: webhookUrlInput.value.trim() }));

testWebhookBtn.addEventListener("click", async () => {
  if (testWebhookBtn.disabled) return;
  testWebhookBtn.disabled = true;
  const url = webhookUrlInput.value.trim();
  try {
    await chrome.storage.local.set({ webhookUrl: url });
  } catch (_) {
    testWebhookBtn.disabled = false;
    setStatus("保存接收端地址失败，请重试。", "err");
    return;
  }
  setStatus("正在向接收端发送测试消息...", "info");
  chrome.runtime.sendMessage({ action: "TEST_WEBHOOK", webhookUrl: url }, (res) => {
    testWebhookBtn.disabled = false;
    if (res?.ok) {
      setHealthLight(hChanDot, hChanTxt, "ok", "接收端在线");
      const text = {
        queued: "测试通知已进入小米推送队列，请查看手机和手环。",
        not_configured: "接收端在线，已同步当前自动识别状态。配置小米推送后可测试系统通知。",
        busy: "接收端在线。通知队列已满，请稍后再试。"
      };
      setStatus(text[res.notification] || "接收端已收到测试消息。", "ok");
    } else {
      const runtimeError = chrome.runtime.lastError;
      setHealthLight(hChanDot, hChanTxt, "err", "接收端未连接");
      setStatus(runtimeError?.message || "推送失败：请先启动知微桌面端并确认「多端协同」18765 手机接收服务处于运行中。", "err");
    }
  });
});

document.querySelectorAll("#layoutGroup .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    currentQuestionLayout = btn.dataset.layout;
    renderExamControls();
    await chrome.storage.local.set({ questionLayout: currentQuestionLayout });
    setStatus(`已切换题型布局：${btn.textContent}`, "ok");
  });
});

document.querySelectorAll("#displayModeGroup .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    currentDisplayMode = btn.dataset.mode;
    renderExamControls();
    await chrome.storage.local.set({ displayMode: currentDisplayMode });
  });
});

document.querySelectorAll("#themeGroup .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    currentTheme = btn.dataset.theme;
    renderExamControls();
    await chrome.storage.local.set({ stealthTheme: currentTheme });
  });
});

opacityRange.addEventListener("input", () => {
  const v = Number(opacityRange.value);
  opacityVal.textContent = `${v}%`;
  chrome.storage.local.set({ stealthOpacity: v });
});
autoHideSelect.addEventListener("change", () => chrome.storage.local.set({ autoHideSec: Number(autoHideSelect.value) || 0 }));
hoverRevealToggle.addEventListener("change", () => chrome.storage.local.set({ hoverReveal: hoverRevealToggle.checked }));
showFabToggle.addEventListener("change", () => chrome.storage.local.set({ showFab: showFabToggle.checked }));
clickAutoSolveToggle.addEventListener("change", () => chrome.storage.local.set({ clickAutoSolve: clickAutoSolveToggle.checked }));
multiScrollAutoSolveToggle.addEventListener("change", () => chrome.storage.local.set({ multiScrollAutoSolve: multiScrollAutoSolveToggle.checked }));
smartCropToggle.addEventListener("change", () => chrome.storage.local.set({ smartCrop: smartCropToggle.checked }));
useCacheToggle.addEventListener("change", () => chrome.storage.local.set({ useCache: useCacheToggle.checked }));
keepAliveToggle.addEventListener("change", () => chrome.storage.local.set({ keepAlive: keepAliveToggle.checked }));
examOnlyToggle.addEventListener("change", () => chrome.storage.local.set({ examOnly: examOnlyToggle.checked }));

document.getElementById("resetPosBtn").addEventListener("click", async () => {
  await chrome.storage.local.remove(["uiPositionsV90"]);
  setStatus("已重置悬浮窗与灰点位置。", "ok");
});

document.getElementById("clearCacheBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "DISPATCH_TO_ACTIVE_TAB", command: "CLEAR_CACHE" }, res => {
    if (res?.success) setStatus("已清空当前标签页的会话答案缓存。", "ok");
    else setStatus(chrome.runtime.lastError?.message || res?.error || "无法清空当前页缓存。", "err");
  });
});

function sendPageCommand(command) {
  chrome.runtime.sendMessage({ action: "DISPATCH_TO_ACTIVE_TAB", command }, (res) => {
    const runtimeErr = chrome.runtime.lastError;
    if (!runtimeErr && res && res.success) window.close();
    else setStatus(runtimeErr?.message || res?.error || "请先切换到考试或刷题网页。", "err");
  });
}
document.getElementById("togglePanelBtn").addEventListener("click", () => sendPageCommand("TOGGLE_PANEL"));
document.getElementById("quickSolveBtn").addEventListener("click", () => sendPageCommand("TRIGGER_SOLVE"));
document.getElementById("quickCropBtn").addEventListener("click", () => sendPageCommand("START_CROP"));

// === TAB 3 事件（考纲、快捷键、配置导入导出）===
document.querySelectorAll("#syllabusGroup .pill").forEach((btn) => {
  btn.addEventListener("click", async () => {
    currentSyllabus = btn.dataset.syllabus;
    renderExamControls();
    await chrome.storage.local.set({ syllabusMode: currentSyllabus });
    setStatus(`已切换考纲模式：${btn.textContent}`, "ok");
  });
});

document.getElementById("saveSyllabusBtn").addEventListener("click", async () => {
  await chrome.storage.local.set({ syllabusMode: "custom", customPrompt: customPromptInput.value.trim() });
  setStatus("自定义考纲提示词已保存。", "ok");
});

doubleOptToggle.addEventListener("change", () => chrome.storage.local.set({ doubleOption: doubleOptToggle.checked }));
function shortcutsSettingsUrl() {
  const ua = navigator.userAgent || "";
  if (/Edg\//i.test(ua)) return "edge://extensions/shortcuts";
  if (/OPR\//i.test(ua)) return "opera://extensions/shortcuts";
  if (/Vivaldi\//i.test(ua)) return "vivaldi://extensions/shortcuts";
  if (navigator.brave) return "brave://extensions/shortcuts";
  return "chrome://extensions/shortcuts";
}
document.getElementById("openChromeShortcutsBtn").addEventListener("click", () => {
  chrome.tabs.create({ url: shortcutsSettingsUrl() });
});

document.querySelectorAll(".key-rec-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const act = btn.dataset.action;
    recordingAction = recordingAction === act ? null : act;
    renderShortcutButtons();
    setStatus(recordingAction ? `请按下「${ACTION_NAMES[act]}」的新组合键（按 Esc 取消）` : "已取消录制。", "info");
  });
});

window.addEventListener(
  "keydown",
  async (e) => {
    if (e.repeat || examShortcuts.isComposing(e)) return;
    if (!recordingAction) {
      if (document.activeElement === keyTester) return;
      const tag = document.activeElement?.tagName;
      const inField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
      const hasModOrFn = e.altKey || e.ctrlKey || e.metaKey || /^F([1-9]|1[0-2])$/.test(e.code || "");
      const allowTrigger = !inField || hasModOrFn;
      if (!allowTrigger) return;

      const popupShortcuts = [
        ["auto", "TOGGLE_AUTO_RECOGNIZE"],
        ["badge", "TOGGLE_BADGE_CHANNEL"],
        ["icon", "TOGGLE_TOOLBAR_ICON"]
      ];
      for (const [keyName, actionName] of popupShortcuts) {
        const sc = currentShortcuts[keyName] || DEFAULT_SHORTCUTS[keyName];
        if (!sc || !examShortcuts.match(e, sc)) continue;
        e.preventDefault();
        e.stopPropagation();
        try {
          const res = await chrome.runtime.sendMessage({ action: actionName, source: "popupShortcut" });
          if (actionName === "TOGGLE_AUTO_RECOGNIZE" && res?.ok) {
            autoRecognizeEnabled = res.enabled === true;
            renderAutoRecognizeControls();
            setStatus(
              autoRecognizeEnabled
                ? "快捷键已开启自动识别，按现有规则自动识题。"
                : "快捷键已关闭自动识别，未完成的自动任务已中止。",
              autoRecognizeEnabled ? "ok" : "info"
            );
          } else if (actionName === "TOGGLE_BADGE_CHANNEL" && res?.ok) {
            const stored = await chrome.storage.local.get(outputKeys);
            resultOutput = readResultOutput(stored);
            renderExamControls({ syncBookmarks: false });
            setStatus(
              res.enabled
                ? (res.iconHidden ? "已开启通道 B（当前工具栏图标处于隐身态，按图标隐身键可恢复显示）。" : "快捷键已开启通道 B（浏览器图标角标）。")
                : "快捷键已关闭通道 B（浏览器图标角标）。",
              res.enabled ? "ok" : "info"
            );
          } else if (actionName === "TOGGLE_TOOLBAR_ICON" && res?.ok) {
            setStatus(
              res.hidden
                ? "工具栏图标已切换为透明隐身（保留点击位，再按可恢复显示）。"
                : "工具栏图标已恢复显示。",
              res.hidden ? "info" : "ok"
            );
          }
        } catch (_) {}
        return;
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      recordingAction = null;
      renderShortcutButtons();
      return;
    }
    const modCodes = ["AltLeft", "AltRight", "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"];
    if (modCodes.includes(e.code)) return;

    const isSingleOk = /^F([1-9]|1[0-2])$/.test(e.code) || e.code === "Backquote";
    if (!isSingleOk && !e.altKey && !e.ctrlKey && !e.metaKey) {
      setStatus(`请搭配 ${examShortcuts.names.alt} 或 ${examShortcuts.names.ctrl}，也可直接按反引号或 F1–F12。`, "err");
      return;
    }
    if (e.metaKey && ["KeyQ", "KeyW", "KeyH", "KeyR", "KeyT", "KeyN", "Tab"].includes(e.code)) {
      setStatus("该系统组合键可能关闭或切换浏览器窗口，请使用其他组合键。", "err");
      return;
    }
    const cand = examShortcuts.fromEvent(e);
    const label = formatShortcutLabel(cand);
    const sig = shortcutSignature(cand);
    for (const [act, ex] of Object.entries(currentShortcuts)) {
      if (act !== recordingAction && shortcutSignature(ex) === sig) {
        setStatus(`按键冲突：${label} 已被「${ACTION_NAMES[act]}」占用。`, "err");
        return;
      }
    }
    const act = recordingAction;
    currentShortcuts[act] = cand;
    recordingAction = null;
    await chrome.storage.local.set({ shortcuts: currentShortcuts });
    renderShortcutButtons();
    setStatus(`「${ACTION_NAMES[act]}」快捷键已设为 ${label}。`, "ok");
  },
  true
);

document.getElementById("resetKeysBtn").addEventListener("click", async () => {
  recordingAction = null;
  currentShortcuts = JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS));
  await chrome.storage.local.set({ shortcuts: currentShortcuts });
  renderShortcutButtons();
  setStatus("已恢复默认页内快捷键。", "ok");
});

document.getElementById("doubleOptLabel").textContent = `双击${examShortcuts.doubleKey}立即识题`;
keyTester.textContent = `点击测试，按 ${formatShortcutLabel(DEFAULT_SHORTCUTS.solve)} 或双击${examShortcuts.doubleKey}`;
const doubleTest = examShortcuts.doubleTap(
  () => { keyTester.textContent = `已收到双击${examShortcuts.doubleKey}`; },
  () => { keyTester.textContent = `已收到${examShortcuts.doubleKey}，请再快按一次`; }
);
keyTester.addEventListener("blur", doubleTest.reset);
keyTester.addEventListener("keyup", doubleTest.keyup);
keyTester.addEventListener("keydown", e => {
  if (recordingAction || e.repeat || examShortcuts.isComposing(e)) return;
  e.preventDefault();
  doubleTest.keydown(e);
  if (!examShortcuts.isDoubleKey(e)) keyTester.textContent = `已收到 ${formatShortcutLabel(examShortcuts.fromEvent(e))} (${e.code})`;
});

async function renderChromeShortcuts() {
  const list = document.getElementById("registeredShortcuts");
  const registered = await chrome.commands.getAll().catch(() => null);
  list.textContent = registered ? Object.entries(examShortcuts.actions).map(([name, action]) => {
    const shortcut = registered.find(command => command.name === name)?.shortcut;
    return `${action.label} ${shortcut ? examShortcuts.formatChrome(shortcut) : "未分配"}`;
  }).join(" ｜ ") : "暂时无法读取浏览器键位。";
}
window.addEventListener("focus", renderChromeShortcuts);
void renderChromeShortcuts();

function downloadText(content, type, filename) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatHistoryTime(timestamp) {
  const time = new Date(timestamp);
  return Number.isFinite(time.getTime()) ? time.toLocaleString("zh-CN", { hour12: false }) : "";
}

function renderHistory(records) {
  solveHistory = Array.isArray(records)
    ? records.filter(record => record && typeof record.answer === "string").slice(0, 200) : [];
  const opened = new Set([...historyList.querySelectorAll("details[open]")].map(item => item.dataset.id));
  const fragment = document.createDocumentFragment();
  historyCount.textContent = `${solveHistory.length} 条`;
  exportHistoryMarkdown.disabled = exportHistoryJson.disabled = clearHistoryBtn.disabled = solveHistory.length === 0;
  for (const record of solveHistory) {
    const item = document.createElement("details");
    item.className = "history-record";
    item.dataset.id = record.id;
    item.open = opened.has(record.id);
    const summary = document.createElement("summary");
    summary.textContent = [record.label || record.qtype || "识题结果", record.answer?.slice(0, 80), formatHistoryTime(record.timestamp)]
      .filter(Boolean).join(" · ");
    item.appendChild(summary);
    for (const [title, value] of [["答案", record.answer], ["模型", record.model], ["解析", record.reason], ["题目", record.question]]) {
      if (!value) continue;
      const text = document.createElement("p");
      text.textContent = `${title}　${value}`;
      item.appendChild(text);
    }
    fragment.appendChild(item);
  }
  if (!solveHistory.length) {
    const empty = document.createElement("p");
    empty.className = "sub-hint";
    empty.textContent = "暂无识题记录";
    fragment.appendChild(empty);
  }
  historyList.replaceChildren(fragment);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.solveHistory) {
    renderHistory(changes.solveHistory.newValue);
    const first = Array.isArray(changes.solveHistory.newValue) ? changes.solveHistory.newValue[0] : null;
    if (first && (!latestResult || (first.timestamp || 0) >= (latestResult.timestamp || 0))) {
      latestResult = first;
      renderLatestResult();
    }
  }
  if (area === "local" && changes.solveMode) {
    currentSolveMode = SOLVE_MODE_META[changes.solveMode.newValue] ? changes.solveMode.newValue : "hybrid";
    renderSolveModeControls();
  }
  if (area === "local" && changes.uiThemeMode) {
    applyUiTheme(changes.uiThemeMode.newValue || "system");
  }
  if (area === "local" && changes.questionBankRevision) {
    void refreshLocalBankStats();
  }
  if (area === "local" && changes.autoRecognizeEnabled) {
    autoRecognizeEnabled = changes.autoRecognizeEnabled.newValue === true;
    renderAutoRecognizeControls();
  }
  if (area === "local" && (changes.resultOutput || changes.outputChannel)) {
    const seenSeq = outputSyncSeq;
    void chrome.storage.local.get(outputKeys).then(data => {
      if (seenSeq !== outputSyncSeq) return;
      const wasBookmarkShown = !bookmarkOutputBox.hidden;
      resultOutput = readResultOutput(data);
      renderExamControls({ syncBookmarks: !wasBookmarkShown || !lastBookmarkTree });
    }).catch(() => {});
  }
  if (area === "local" && changes.desktopBridgeState) {
    renderDesktopBridgeStatus(changes.desktopBridgeState.newValue);
  }
  if (area === "local" && changes.apiConfig) {
    const activeTag = document.activeElement?.tagName;
    if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
      void loadAllSettings().catch(() => {});
    }
  }
  if (area === "session" && changes.latestSolveResult) {
    latestResult = changes.latestSolveResult.newValue;
    renderLatestResult();
  }
});

exportHistoryJson.addEventListener("click", () => {
  downloadText(JSON.stringify(solveHistory, null, 2), "application/json;charset=utf-8", "识题历史.json");
  setStatus("已导出 JSON 历史记录。", "ok");
});

exportHistoryMarkdown.addEventListener("click", () => {
  const sections = solveHistory.map(record => {
    const title = String(record.label || record.qtype || "识题结果").replace(/\s+/g, " ");
    const meta = [formatHistoryTime(record.timestamp), record.model].filter(Boolean).join(" · ");
    return ["## " + title, meta, record.answer && "**答案**\n\n" + record.answer,
      record.reason && "**解析**\n\n" + record.reason, record.question && "**题目**\n\n" + record.question]
      .filter(Boolean).join("\n\n");
  });
  downloadText(["# 识题历史", ...sections].join("\n\n") + "\n", "text/markdown;charset=utf-8", "识题历史.md");
  setStatus("已导出 Markdown 历史记录。", "ok");
});

clearHistoryBtn.addEventListener("click", async () => {
  if (clearHistoryBtn.disabled || !solveHistory.length) return;
  const count = solveHistory.length;
  clearHistoryBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ action: "CLEAR_HISTORY" }).catch(() => null);
    if (!res?.ok) {
      await chrome.storage.local.set({ solveHistory: [] });
    }
    renderHistory([]);
    setStatus(`已清空 ${count} 条识题历史。`, "ok");
  } catch (_) {
    renderHistory(solveHistory);
    setStatus("清空识题历史失败，请重试。", "err");
  }
});

// 配置导出与导入
document.getElementById("exportCfgBtn").addEventListener("click", async () => {
  const {
    solveHistory: _history,
    answerBookmark: _bookmark,
    bookmarkBaseTitles: _bookmarkBaseTitles,
    questionBankRevision: _bankRev,
    desktopBridgeState: _desktopBridgeState,
    ...settings
  } = await chrome.storage.local.get(null);
  downloadText(JSON.stringify(settings, null, 2), "application/json", "exam-assistant-v9-config.json");
  setStatus("配置已导出为 JSON 文件。", "ok");
});

document.getElementById("importCfgBtn").addEventListener("click", () => importFileInput.click());
importFileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("配置需为对象");
    const {
      solveHistory: _history,
      answerBookmark: _bookmark,
      bookmarkBaseTitles: _bookmarkBaseTitles,
      questionBankRevision: _bankRev,
      ...settings
    } = data;
    if (outputKeys.some(key => key !== "webhookUrl" && Object.hasOwn(settings, key))) {
      settings.resultOutput = readResultOutput(settings);
    }
    if (Object.hasOwn(settings, "autoRecognizeEnabled")) {
      settings.autoRecognizeEnabled = settings.autoRecognizeEnabled === true;
    }
    await chrome.storage.local.set(settings);
    await loadAllSettings();
    setStatus("配置导入成功并已生效。", "ok");
  } catch (err) {
    setStatus("导入失败：JSON 格式无效。", "err");
  }
  importFileInput.value = "";
});

void chrome.runtime.getPlatformInfo().then(({ os }) => {
  document.getElementById("pushToMacRow").hidden = os !== "mac";
}).catch(() => {});
if (chrome.storage.session?.get) {
  void chrome.storage.session.get("latestSolveResult").then(data => {
    latestResult ??= data.latestSolveResult;
    renderLatestResult();
  }).catch(() => {});
}
if (chrome.bookmarks) {
  const scheduleBookmarkSync = () => {
    if (bookmarkOutputBox.hidden || editingBookmarkId) return;
    if (bookmarkSyncTimer) clearTimeout(bookmarkSyncTimer);
    bookmarkSyncTimer = setTimeout(() => {
      bookmarkSyncTimer = null;
      if (!bookmarkOutputBox.hidden && !editingBookmarkId) void listAnswerBookmarks(false);
    }, 180);
  };
  chrome.bookmarks.onCreated?.addListener(scheduleBookmarkSync);
  chrome.bookmarks.onRemoved?.addListener(scheduleBookmarkSync);
  chrome.bookmarks.onChanged?.addListener(scheduleBookmarkSync);
  chrome.bookmarks.onMoved?.addListener(scheduleBookmarkSync);
}
const desktopBridgeDot = document.getElementById("desktopBridgeDot");
const desktopPairToggleBtn = document.getElementById("desktopPairToggleBtn");
const desktopReconnectBtn = document.getElementById("desktopReconnectBtn");
const desktopPairBox = document.getElementById("desktopPairBox");
const desktopPairInput = document.getElementById("desktopPairInput");
const desktopPairSubmitBtn = document.getElementById("desktopPairSubmitBtn");
const desktopKeyManagedHint = document.getElementById("desktopKeyManagedHint");
let lastDesktopBridgeState = null;

function flashSyncFeedback(text) {
  if (!syncFeedbackText) return;
  syncFeedbackText.textContent = text;
  syncFeedbackText.hidden = !text;
  if (syncFeedbackTimer) clearTimeout(syncFeedbackTimer);
  if (text) {
    syncFeedbackTimer = setTimeout(() => {
      syncFeedbackTimer = null;
      syncFeedbackText.hidden = true;
    }, 6000);
  }
}

function renderDesktopBridgeStatus(bridge) {
  const st = bridge && typeof bridge === "object" ? bridge : { status: "disconnected" };
  lastDesktopBridgeState = st;

  const isConnected = st.status === "connected";
  const isRevoked = st.status === "revoked";
  const isPairing = st.status === "pairing";
  const isFullOffline = st.syncMode === "full_offline";

  if (desktopBridgeDot) {
    desktopBridgeDot.className = `h-dot ${isConnected ? "ok" : isRevoked ? "err" : isPairing ? "warn" : ""}`;
  }
  if (desktopBridgeCapsule) {
    desktopBridgeCapsule.classList.toggle("is-connected", isConnected);
    desktopBridgeCapsule.classList.toggle("is-revoked", isRevoked);
  }
  if (desktopBridgeCapsuleText) {
    desktopBridgeCapsuleText.textContent = isConnected
      ? "已连桌面"
      : isRevoked
      ? "已吊销"
      : isPairing
      ? "配对中"
      : "桌面离线";
  }

  const bankCnt = Math.max(localBankStats.bankCount, Number(st.syncedBankCount || st.enabledBankCount) || 0);
  const qCnt = Math.max(localBankStats.questionCount, Number(st.syncedQuestionCount || st.totalEnabledQuestions) || 0);
  const bankLabel = bankCnt > 0 ? `${bankCnt}库(${qCnt.toLocaleString("zh-CN")}题)` : "0库";
  const phoneLabel = st.receiverRunning
    ? (st.receiverOnlineClients > 0 ? `手机在线(${st.receiverOnlineClients})` : "手机待扫")
    : "手机未启";

  if (syncSummaryPrimary) {
    if (isConnected) {
      const modelShort = st.primarySummary || modelInput.value.trim() || "未设模型";
      syncSummaryPrimary.textContent = `${modelShort} · ${bankLabel} · ${phoneLabel}`;
    } else if (isRevoked) {
      syncSummaryPrimary.textContent = `桌面授权已吊销 · 本地 ${bankLabel}`;
    } else {
      const localModel = modelInput.value.trim();
      const offlineTag = isFullOffline && apiKeyInput.value.trim() ? "离线独立可用" : "离线模式";
      syncSummaryPrimary.textContent = `${offlineTag}${localModel ? ` · ${localModel}` : ""} · ${bankLabel}`;
    }
  }

  if (syncSummaryMode) {
    if (isConnected) {
      syncSummaryMode.textContent = isFullOffline
        ? `模式：完整离线 (含Key · v${st.configVersion || 1})`
        : `模式：安全代理 (零Key · v${st.configVersion || 1})`;
    } else {
      syncSummaryMode.textContent = isFullOffline && apiKeyInput.value.trim()
        ? "桌面离线 · 已缓存离线 Key"
        : "未连桌面 · 点「配对码」或启动桌面端";
    }
  }

  if (desktopPairToggleBtn) desktopPairToggleBtn.hidden = isConnected;
  if (desktopPairBox && isConnected) desktopPairBox.hidden = true;
  if (desktopKeyManagedHint) {
    desktopKeyManagedHint.hidden = !(isConnected && !isFullOffline);
  }
  if (apiKeyInput && !apiKeyInput.value) {
    apiKeyInput.placeholder = isConnected && !isFullOffline
      ? "由知微桌面端系统钥匙串安全托管（无需填写）"
      : "sk-...";
  }
}

async function refreshDesktopBridgeStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ action: "GET_DESKTOP_BRIDGE_STATUS" });
    if (res?.ok) renderDesktopBridgeStatus(res.state);
  } catch (_) {}
}

desktopBridgeCapsule?.addEventListener("click", () => {
  if (lastDesktopBridgeState?.status === "connected") {
    fullSyncBtn?.click();
  } else if (desktopPairBox) {
    desktopPairBox.hidden = !desktopPairBox.hidden;
    if (!desktopPairBox.hidden) desktopPairInput?.focus();
  }
});

desktopPairToggleBtn?.addEventListener("click", () => {
  if (!desktopPairBox) return;
  desktopPairBox.hidden = !desktopPairBox.hidden;
  if (!desktopPairBox.hidden) desktopPairInput?.focus();
});

fullSyncBtn?.addEventListener("click", async () => {
  if (fullSyncBtn.disabled) return;
  fullSyncBtn.disabled = true;
  fullSyncBtn.textContent = "同步中…";
  setStatus("正在一键全量同步桌面模型、路由、APK 状态、题库与解析…", "info");
  try {
    const res = await chrome.runtime.sendMessage({ action: "DESKTOP_BRIDGE_FULL_SYNC" });
    if (res?.state) renderDesktopBridgeStatus(res.state);
    if (res?.ok) {
      await Promise.all([loadAllSettings(), refreshLocalBankStats()]);
      const summaryTxt = `已同步 ${res.bankCount || 0} 库 / ${(res.questionCount || 0).toLocaleString("zh-CN")} 题 · 刚刚`;
      flashSyncFeedback(summaryTxt);
      setStatus(`全量同步完成：${summaryTxt}${res.historyCount ? `，同步历史 ${res.historyCount} 条` : ""}。`, "ok");
    } else {
      if (desktopPairBox && res?.error?.includes("配对码")) {
        desktopPairBox.hidden = false;
        desktopPairInput?.focus();
      }
      setStatus(res?.error || "未检测到知微桌面端，请确认桌面端已启动。", "warn");
    }
  } finally {
    fullSyncBtn.disabled = false;
    fullSyncBtn.textContent = "↻ 全量同步";
  }
});

desktopReconnectBtn?.addEventListener("click", async () => {
  if (!desktopReconnectBtn) return;
  desktopReconnectBtn.disabled = true;
  desktopReconnectBtn.textContent = "连接中...";
  try {
    const res = await chrome.runtime.sendMessage({ action: "DESKTOP_BRIDGE_RECONNECT" });
    if (res?.state) renderDesktopBridgeStatus(res.state);
    if (res?.ok) {
      await Promise.all([loadAllSettings(), refreshLocalBankStats()]);
      setStatus("已连接知微桌面端并完成配置同步。", "ok");
    } else {
      setStatus(res?.error || "未检测到知微桌面端。", "warn");
    }
  } finally {
    desktopReconnectBtn.disabled = false;
    desktopReconnectBtn.textContent = "重连桌面";
  }
});

desktopPairSubmitBtn?.addEventListener("click", async () => {
  const nonce = (desktopPairInput?.value || "").trim();
  if (!nonce) {
    setStatus("请先粘贴桌面端生成的配对码。", "warn");
    return;
  }
  desktopPairSubmitBtn.disabled = true;
  desktopPairSubmitBtn.textContent = "配对中...";
  try {
    const res = await chrome.runtime.sendMessage({
      action: "DESKTOP_BRIDGE_PAIR_WITH_NONCE",
      pairNonce: nonce
    });
    if (res?.state) renderDesktopBridgeStatus(res.state);
    if (res?.ok) {
      if (desktopPairInput) desktopPairInput.value = "";
      if (desktopPairBox) desktopPairBox.hidden = true;
      await Promise.all([loadAllSettings(), refreshLocalBankStats()]);
      flashSyncFeedback("配对并同步完成 · 刚刚");
      setStatus("配对成功！已同步知微桌面端模型、题库与解析。", "ok");
    } else {
      setStatus(res?.error || "配对失败，请检查配对码是否有效或已过期。", "err");
    }
  } finally {
    desktopPairSubmitBtn.disabled = false;
    desktopPairSubmitBtn.textContent = "配对";
  }
});

function isRestrictedPageUrl(url) {
  if (!url || typeof url !== "string") return true;
  const lower = url.trim().toLowerCase();
  if (
    lower.startsWith("chrome://") ||
    lower.startsWith("edge://") ||
    lower.startsWith("brave://") ||
    lower.startsWith("vivaldi://") ||
    lower.startsWith("opera://") ||
    lower.startsWith("arc://") ||
    lower.startsWith("about:") ||
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("moz-extension://") ||
    lower.startsWith("devtools://") ||
    lower.startsWith("view-source:")
  ) {
    return true;
  }
  if (
    lower.includes("://chromewebstore.google.com") ||
    lower.includes("://chrome.google.com/webstore") ||
    lower.includes("://microsoftedge.microsoft.com/addons")
  ) {
    return true;
  }
  return false;
}

async function checkActiveTabRestriction() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && isRestrictedPageUrl(tab.url || "")) {
      setStatus("当前页面受浏览器限制，无法注入识题脚本；请切回考题网页（不影响桌面连接）。", "info");
    }
  } catch (_) {}
}

void loadAllSettings().catch(() => setStatus("读取扩展设置失败，请重新打开。", "err"));
void refreshLocalBankStats();
void refreshDesktopBridgeStatus().then(async () => {
  try {
    const wake = await chrome.runtime.sendMessage({ action: "BRIDGE_WAKE_PING" });
    if (wake?.state) renderDesktopBridgeStatus(wake.state);
    if (wake?.ok && !wake?.alreadyOnline && !wake?.throttled) {
      await Promise.all([loadAllSettings(), refreshLocalBankStats()]);
    }
  } catch (_) {}
});
void checkActiveTabRestriction();
