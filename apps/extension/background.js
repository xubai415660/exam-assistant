importScripts("output-settings.js", "model-providers.js", "shortcuts.js", "bookmark-output.js", "question-bank-matcher.js", "desktop-bridge.js");

const { chatUrl, modelsUrls, routeFor, routeError, requestBody, modelEntries, visionOrder } = examModelProviders;

const { keys: outputKeys, validChannels, read: readResultOutput, hasChannel: hasOutputChannel, phoneUrl, macUrl } = examOutputSettings;

const DEFAULT_CONFIG = {
  endpoint: "",
  apiKey: "",
  model: "",
  reasoningEffort: "",
  imageDetail: "auto",
  backupEnabled: false,
  backupEndpoint: "",
  backupApiKey: "",
  backupModel: "",
  backupEffort: "low"
};

const DEFAULT_ACTION_TITLE = "知微 · Lucid";
const DEFAULT_ICON_PATHS = {
  16: "icons/icon16.png",
  32: "icons/icon32.png",
  48: "icons/icon48.png",
  128: "icons/icon128.png"
};
const HISTORY_LIMIT = 200;
const MAC_NATIVE_HOST = "com.examassistant.macwindow";
const macBaseUrl = macUrl.replace(/\/answer$/, "");
let historyQueue = Promise.resolve();
let badgeQueue = Promise.resolve();
let captureQueue = Promise.resolve();
let lastCaptureAt = 0;
let lastDeliveryStartedAt = 0;
let macLaunchPromise = null;
let autoToggleQueue = Promise.resolve();
let lastAutoToggle = { source: "", at: 0 };
let badgeToggleQueue = Promise.resolve();
let lastBadgeToggle = { source: "", at: 0 };
let iconToggleQueue = Promise.resolve();
let lastIconToggle = { source: "", at: 0 };
let autoBadgeFlashSeq = 0;
let badgeFlashUntil = 0;
let badgeFlashTabId = null;
let badgeStatesHydrated = false;
let badgeStatesHydratePromise = null;
const BADGE_SESSION_KEY = "lastBadgeStatesByTab";
let cachedTransparentIcon = null;
let cachedBaseIconBitmapsPromise = null;
let cachedBankIndexState = null;
const lastBadgeStateByTab = new Map();
const removedTabIds = new Set();
const isMac = chrome.runtime.getPlatformInfo().then(({ os }) => os === "mac").catch(() => false);
const deliveryQueues = new Map();
const activeAutoSolves = new Set();

function detectBrowserName() {
  const ua = typeof navigator !== "undefined" ? (navigator.userAgent || "") : "";
  if (/Edg\//i.test(ua)) return "Microsoft Edge";
  if (/OPR\//i.test(ua)) return "Opera";
  if (/Vivaldi\//i.test(ua)) return "Vivaldi";
  if (typeof navigator !== "undefined" && navigator.brave) return "Brave";
  if (/Chrome\//i.test(ua)) return "Chrome";
  return "Chromium";
}

function isInternalUrl(url = "") {
  const value = String(url || "");
  return (
    !value ||
    value.startsWith("chrome://") ||
    value.startsWith("edge://") ||
    value.startsWith("brave://") ||
    value.startsWith("opera://") ||
    value.startsWith("vivaldi://") ||
    value.startsWith("devtools://") ||
    value.startsWith("view-source:") ||
    value.startsWith("about:") ||
    value.startsWith("chrome-extension://") ||
    value.startsWith("extension://") ||
    value.startsWith("edge-extension://") ||
    value.startsWith("moz-extension://") ||
    value.startsWith("https://chromewebstore.google.com") ||
    value.startsWith("https://chrome.google.com/webstore") ||
    value.startsWith("https://microsoftedge.microsoft.com/addons")
  );
}

async function isAutoRecognizeEnabled() {
  const { autoRecognizeEnabled } = await chrome.storage.local.get("autoRecognizeEnabled");
  return autoRecognizeEnabled === true;
}

async function isToolbarIconHidden() {
  const { toolbarIconHidden } = await chrome.storage.local.get("toolbarIconHidden");
  return toolbarIconHidden === true;
}

function invalidateQuestionBankIndex() {
  cachedBankIndexState = null;
}

function readQuestionBanksFromIndexedDB() {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve([]);
      return;
    }
    try {
      const request = indexedDB.open("question-bank", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("banks")) {
          db.createObjectStore("banks", { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        if (!db.objectStoreNames.contains("banks")) {
          db.close();
          resolve([]);
          return;
        }
        const tx = db.transaction("banks", "readonly");
        const getAll = tx.objectStore("banks").getAll();
        getAll.onsuccess = () => {
          const rows = Array.isArray(getAll.result) ? getAll.result : [];
          db.close();
          resolve(rows);
        };
        getAll.onerror = () => {
          db.close();
          resolve([]);
        };
      };
      request.onerror = () => resolve([]);
    } catch (_) {
      resolve([]);
    }
  });
}

async function getQuestionBankIndex() {
  const { questionBankRevision } = await chrome.storage.local.get("questionBankRevision").catch(() => ({}));
  const rev = Number(questionBankRevision) || 0;
  if (cachedBankIndexState && cachedBankIndexState.revision === rev) {
    return cachedBankIndexState.index;
  }
  const banks = await readQuestionBanksFromIndexedDB();
  const index = examQuestionBankMatcher.buildQuestionBankIndex(banks);
  cachedBankIndexState = { revision: rev, index };
  return index;
}

function abortActiveAutoSolves() {
  for (const cancel of [...activeAutoSolves]) {
    try { cancel(); } catch (_) {}
  }
}

function receiverSubpathUrl(webhookUrl, subpath) {
  const raw = (webhookUrl || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.pathname.endsWith("/answer")) {
      parsed.pathname = parsed.pathname.slice(0, -"/answer".length) + subpath;
      return parsed.toString();
    }
  } catch (_) {}
  return "";
}

function statusUrlForReceiver(webhookUrl) {
  return receiverSubpathUrl(webhookUrl, "/status");
}

function buildExtensionStatusPayload(settings) {
  return {
    autoRecognizeEnabled: settings.autoRecognizeEnabled === true,
    displayMode: settings.displayMode || "answer_only",
    displayChannels: settings.resultOutput?.displayInExtension
      ? [...(settings.resultOutput.displayChannels || [])]
      : [],
    pushToPhone: Boolean(settings.resultOutput?.pushToPhone),
    browser: detectBrowserName(),
    version: chrome.runtime.getManifest?.().version || "2.5",
    updatedAt: Date.now()
  };
}

async function clearReceiverHistories(existingSettings) {
  const settings = existingSettings || await getDeliverySettings();
  const clearUrls = [];
  if (settings.resultOutput?.pushToPhone) {
    const phoneClearUrl = receiverSubpathUrl(settings.webhookUrl, "/clear-history");
    if (phoneClearUrl) clearUrls.push(phoneClearUrl);
  }
  if (settings.resultOutput?.pushToMac && settings.isMac) {
    const macClearUrl = receiverSubpathUrl(macUrl, "/clear-history");
    if (macClearUrl && !clearUrls.includes(macClearUrl)) clearUrls.push(macClearUrl);
  }
  if (!clearUrls.length) return;
  await Promise.allSettled(clearUrls.map(url => pushToExternalReceiver(url, {})));
}

async function syncExtensionStatusToReceiver(existingSettings) {
  const settings = existingSettings || await getFullSettings();
  const statusUrls = [];
  if (settings.resultOutput?.pushToPhone) {
    const phoneStatusUrl = statusUrlForReceiver(settings.webhookUrl);
    if (phoneStatusUrl) statusUrls.push(phoneStatusUrl);
  }
  if (settings.resultOutput?.pushToMac && settings.isMac) {
    const macStatusUrl = statusUrlForReceiver(macUrl);
    if (macStatusUrl && !statusUrls.includes(macStatusUrl)) statusUrls.push(macStatusUrl);
  }
  if (!statusUrls.length) return;
  const payload = buildExtensionStatusPayload(settings);
  await Promise.allSettled(statusUrls.map(url => pushToExternalReceiver(url, payload)));
}

async function isMacNativeWindowAlive(timeoutMs = 500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${macBaseUrl}/health`, {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal
    });
    return resp.ok;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function sendMacNativeHostMessage(payload) {
  if (!chrome.runtime?.sendNativeMessage) {
    return Promise.resolve({ ok: false, notInstalled: true, error: "当前浏览器未提供 Native Messaging 能力" });
  }
  return new Promise(resolve => {
    try {
      chrome.runtime.sendNativeMessage(MAC_NATIVE_HOST, payload, response => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) {
          resolve({ ok: false, notInstalled: true, error: lastErr.message || String(lastErr) });
          return;
        }
        resolve(response && typeof response === "object" ? response : { ok: false, error: "本地宿主未返回有效响应" });
      });
    } catch (err) {
      resolve({ ok: false, notInstalled: true, error: err?.message || String(err) });
    }
  });
}

function ensureMacNativeWindowRunning({ showIfHidden = true, syncStatus = true } = {}) {
  if (macLaunchPromise) return macLaunchPromise;
  const task = (async () => {
    if (!(await isMac)) return { ok: false, error: "仅支持 macOS" };
    if (await isMacNativeWindowAlive(450)) {
      if (showIfHidden) {
        await pushToExternalReceiver(`${macBaseUrl}/window`, { visible: true }).catch(() => {});
      }
      if (syncStatus) void syncExtensionStatusToReceiver().catch(() => {});
      return { ok: true, alreadyRunning: true };
    }
    const res = await sendMacNativeHostMessage({ action: "start" });
    if (res?.ok) {
      // 若启动耗时期间用户已关闭 Mac 原生窗开关，立即回收刚拉起的窗口。
      const latestOutput = readResultOutput(await chrome.storage.local.get(outputKeys).catch(() => ({})));
      if (!latestOutput.pushToMac) {
        await pushToExternalReceiver(`${macBaseUrl}/quit`, {}).catch(() => {});
        return { ok: true, cancelled: true };
      }
      if (syncStatus) void syncExtensionStatusToReceiver().catch(() => {});
      return { ok: true, started: true };
    }
    return {
      ok: false,
      notInstalled: res?.notInstalled === true,
      error: res?.error || "未能自动启动 Mac 原生窗"
    };
  })().finally(() => {
    if (macLaunchPromise === task) macLaunchPromise = null;
  });
  macLaunchPromise = task;
  return task;
}

async function stopMacNativeWindow() {
  if (!(await isMac)) return { ok: true };
  if (macLaunchPromise) {
    await macLaunchPromise.catch(() => {});
  }
  const quitRes = await pushToExternalReceiver(`${macBaseUrl}/quit`, {});
  if (quitRes.ok) return { ok: true, stopped: true };
  if (await isMacNativeWindowAlive(350)) {
    const res = await sendMacNativeHostMessage({ action: "stop" });
    return { ok: Boolean(res?.ok), error: res?.error };
  }
  return { ok: true, alreadyStopped: true };
}

const TEST_IMAGE_DATA_URL = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAgAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0/wAZeMtR8Oaxomk6ToH9s32ref5cX2xbfb5Sqx5ZSDwSeSOnfNZ//CW/EP8A6Jh/5X7f/Cjxb/yV74df9xP/ANJ1rqPFXiG38KeF9R1y6XfHaRFwmSPMcnCJkA43MVGccZyeKAOX/wCEt+If/RMP/K/b/wCFH/CW/EP/AKJh/wCV+3/wqvY+BfEuv2ceo+K/GGuWGpy5Y2WiXa20FshJKx4CnewycsSewy2Nx0PB2t67b+IdR8IeKriC61O2iF7Z30KBPtlqzldzIo2oythSOM54BxuYAr/8Jb8Q/wDomH/lft/8KP8AhLfiH/0TD/yv2/8AhVf4h+KovCnjvwVdX+pz2WkN9u+2BC5STESBNyJndhmGODjOajstN8R/Ea9k1DXm1LQPDcNxG9hpMZ8i6naJ8iWdgN6AkcICOQpBBUOwBc/4S34h/wDRMP8Ayv2/+FaHg3xlqPiPWNb0nVtA/sa+0nyPMi+2LcbvNVmHKqAOADwT17YrsK8/8Jf8le+Iv/cM/wDSdqADxb/yV74df9xP/wBJ1roPHHhv/hLvBeqaGJPLkuov3TlsASKQ6bjg/LuVc4GcZxzWf4y8G6j4j1jRNW0nX/7GvtJ8/wAuX7Gtxu81VU8MwA4BHIPXtis//hEviH/0U/8A8oFv/jQBXsfi/pOm2cdr43in8P67HlZ7WS1ldJMEjzImVWDRsQcHJ6EZIAY2PB1tqniDxlqPjfVtKn0mNrQaZptncfLMYBIXaSZCPlYtjAyMDPBGGJ/wiXxD/wCin/8AlAt/8aP+ES+If/RT/wDygW/+NAGX8T9Dh8R/EPwBpc91d2qSPfOJ7SQJLGyRxyKVYg4O5RzirkXi3xB4FlW08eR/bdMPmOniOygYoo3AIlxEi/u2OQARkHcoGcMwsf8ACJfEP/op/wD5QLf/ABqOfwX49ureW3uPiVHNBKhSSOTw9bMrqRgggnBBHGKAPQIJ4bq3iuLeWOaCVA8ckbBldSMggjggjnNcH4S/5K98Rf8AuGf+k7Uf8Il8Q/8Aop//AJQLf/GtDwb4N1Hw5rGt6tq2v/2zfat5HmS/Y1t9vlKyjhWIPBA4A6d80Af/2Q==";

const FRONTEND_CALIBRATION = `【前端考纲范围】
HTML5语义化与script加载(defer/async/module)、CSS盒模型/定位/BFC/Flex/Grid/层叠上下文、JS核心(数据类型/作用域/变量提升与TDZ/闭包/原型链/this/深浅拷贝)、ES6+与异步(Promise/事件循环)、DOM事件流与委托、浏览器渲染与网络(DNS/TCP/UDP/CORS)、HTTP状态码/强协商缓存/鉴权、Vue2&Vue3(Proxy/Composition API/slot插槽/生命周期/Vue Router/Diff)、React Hooks(useState/useEffect/useRef)、工程化(Webpack Loader&Plugin/Vite/TS/性能优化)、前端安全(XSS/CSRF/CSP)与跨端技术。

【高频易错判分口径】
1. 严格区分标准版本：“ES6新增”仅指ES2015（Symbol、Set、Map等），不包含ES2020的BigInt。
2. 变量提升口径：let 和 const 存在变量提升，但不会被初始化为 undefined（存在暂时性死区 TDZ）。
3. 精准核对缩写与默认值：flex: 1 等价于 1 1 0% 而非仅 flex-grow: 1；addEventListener 第三个参数默认 false（冒泡阶段）；z-index 对定位元素及 flex/grid 子项生效；align-items 控制交叉轴对齐。
4. 多选题必须逐项校验所有选项，确保不漏选、不错选。
5. 判断题通常 A=对、B=错，请同时给出选项字母与对错结论。`;

const GENERAL_CALIBRATION = `【通用全科作答准则】
1. 仔细识别题型（单选题、多选题、判断题、填空题、简答题）。
2. 多选题逐项验证每个选项的正误，宁准勿漏。
3. 判断题通常 A=对、B=错，请同时写明选项字母与“对/错”。
4. 遇到计算、逻辑或代码推演题，先严谨核对每一步再给最终结论。`;

const TRUNCATION_GUARD = `【完整性校验（防瞎猜）】
如果截图中某道题的选项明显被屏幕上下边缘截断不全（例如只能看到A、B看不到完整C、D），不要强行瞎猜该题：单题时直接回复「题目不完整或被遮挡，请滚动页面后重识」；多题同屏时仅对完整可见的题作答，被截断的那道题标注「选项不全」。`;

function normalizeTruncatedAnswer(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s === "滚屏重识" || s === "滚屏" || s === "请滚屏重识" || s.startsWith("滚屏重识")) {
    return "题目不完整或被遮挡，请滚动页面后重识";
  }
  return s;
}

// 判定模型返回是否属于「无有效考题 / 画面截断 / 无法作答」类无效结果（M11 BUG-022 / BUG-023）
function isInvalidOrNonQuestionSummary(summary) {
  if (!summary || typeof summary !== "object") return true;
  if (summary.source === "invalid") return true;
  const ans = normalizeTruncatedAnswer(summary.answer || "");
  if (!ans) return true;
  const compactChoice = ans.toUpperCase().replace(/[\s,，、]/g, "");
  if (
    (/^[A-F]{1,6}$/.test(compactChoice)) ||
    ans === "正确" || ans === "错误" || ans === "对" || ans === "错"
  ) {
    return false;
  }
  const invalidMarkers = [
    "滚屏重识",
    "题目不完整或被遮挡",
    "题目不完整",
    "选项不全",
    "无题目可答",
    "没有题目",
    "未发现考题",
    "未包含考题",
    "未检测到考题",
    "未识别出有效答案",
    "无法作答",
    "无法识别",
    "非考题",
    "截图为手机桌面",
    "截图未包含",
    "不是题目",
    "无有效考题"
  ];
  if (invalidMarkers.some((m) => ans.includes(m))) return true;
  const rsn = String(summary.reason || "").trim();
  if ((ans === "无" || ans === "无答案" || ans.startsWith("无法确定")) && (!rsn || invalidMarkers.some((m) => rsn.includes(m)))) {
    return true;
  }
  return false;
}

// 支持“单题页”与“同屏多题页（如 1. ... 2. ... 3. ...）”自适应提示词
function buildSystemPrompt(mode, syllabusMode, customPrompt, questionLayout) {
  let domainBlock = FRONTEND_CALIBRATION;
  if (syllabusMode === "general") {
    domainBlock = GENERAL_CALIBRATION;
  } else if (syllabusMode === "custom" && (customPrompt || "").trim()) {
    domainBlock = `【自定义考试大纲与判分要求】\n${customPrompt.trim()}`;
  }

  const layoutHint =
    questionLayout === "multi"
      ? "当前截图包含【同屏多道题目】（如 1. / 2. / 3.），请按题号顺序把截图中所有完整可见的题目一次性全部作答！"
      : questionLayout === "single"
      ? "当前截图为【单题页面】，请精准识别主答题区的这一道当前题目并作答（忽略倒计时、水印、答题卡）。"
      : "请先自动判断截图中有几道完整题目：若只有 1 道题，按单题格式输出；若同屏有 2 道及以上带编号的题目（如 1. 2. 3.），按多题汇总格式一次性全部作答！（忽略顶部导航、倒计时、水印和侧边答题卡）";

  if (mode === "answer_only") {
    return `你是资深在线考试极速答题专家。${layoutHint}

${domainBlock}

${TRUNCATION_GUARD}

【极其严格的极速输出格式（不要任何多余废话）】
- 若只有 1 道题，只输出一行：
  单选示例：C（单选）
  多选示例：ABCD（多选）
  判断示例：A 对（判断）
  选项不全：题目不完整或被遮挡，请滚动页面后重识
- 若同屏有多道题（2道及以上），只输出一行用空格分隔的题号+答案：
  示例：1:A  2:A  3:C
  （多选如 2:ABC，判断如 3:A对，截断如 4:选项不全）`;
  }

  return `你是资深在线考试答题专家。${layoutHint}

${domainBlock}

${TRUNCATION_GUARD}

【严格输出格式（必须保留以下4个标签，且【答案】必须在第一行；代码或HTML标签可用反引号包裹）】
【答案】单题写最终选项字母（如：C 或 ABC 或 A（对））；若同屏多题则写在一行（如：1:A  2:A  3:C）
【题型】单选题 / 多选题 / 判断题 / 同屏多题(N道)
【解析】单题1~2句直击考点；多题则按题号逐行用半句话说明理由（如 1: ... \n 2: ...）
【题目】还原识别出的题干与选项（多题时每题简明列出题号与题干核心即可）`;
}

function isParamRejectError(status, text) {
  if (status !== 400 && status !== 422) return false;
  return /(reasoning_effort|reasoning|enable_thinking|thinking|temperature|max_tokens|vl_high_resolution_images|unsupported parameter|unknown parameter|invalid.*effort)/i.test(text || "");
}

function fetchModelChat(route, input, withOptions, signal) {
  return fetch(chatUrl(route.endpoint), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${route.apiKey}` },
    signal,
    body: JSON.stringify(requestBody(route, input, withOptions))
  });
}

function extractErrorMessage(rawText, status) {
  try {
    const j = JSON.parse(rawText);
    const msg = j.error?.message || j.message || j.msg || rawText;
    return `HTTP ${status}: ${String(msg).slice(0, 220)}`;
  } catch (_) {
    return `HTTP ${status}: ${String(rawText).slice(0, 220)}`;
  }
}

function modelText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => typeof part?.text === "string" ? part.text : "").join("");
}

function parseAnswerSummary(rawText) {
  const clean = (rawText || "").replace(/\r\n/g, "\n").trim();
  const out = { answer: "", qtype: "", reason: "", question: "", raw: clean };
  if (!clean) return out;

  const tagRegex = /【(答案|题型|解析|题目)】\s*/g;
  const matches = [];
  let m;
  while ((m = tagRegex.exec(clean)) !== null) {
    matches.push({ tag: m[1], index: m.index, end: tagRegex.lastIndex });
  }

  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].end;
      const end = i + 1 < matches.length ? matches[i + 1].index : clean.length;
      const val = clean.slice(start, end).trim();
      if (matches[i].tag === "答案") out.answer = val;
      else if (matches[i].tag === "题型") out.qtype = val;
      else if (matches[i].tag === "解析") out.reason = val;
      else if (matches[i].tag === "题目") out.question = val;
    }
    return normalizeNumberedAnswers(out);
  }

  const nonEmptyLines = clean.split("\n").map((l) => l.trim()).filter(Boolean);
  const numbered = normalizeNumberedAnswers({ ...out, answer: clean });
  if (numbered.qtype) return numbered;

  const firstLine = nonEmptyLines[0] || "";
  const dm = firstLine.match(/^((?:[A-Fa-f]{1,6}(?:\s*(?:正确|错误|[对错]))?)|(?:正确|错误|[对错]))\s*[（(]([^）)]+)[）)]/);
  if (dm) {
    out.answer = dm[1].trim();
    out.qtype = dm[2].trim();
  } else {
    out.answer = firstLine;
    if (/\d+\s*[:：]\s*[A-Fa-f]/i.test(firstLine)) {
      out.qtype = "多题";
    }
  }
  return out;
}

function normalizeNumberedAnswers(summary) {
  const matches = summary.answer.matchAll(/(?:^|[\s,，;；、])(\d{1,3})\s*[:：.、．]\s*([A-F]{1,8}(?:[ \t]*(?:正确|错误|[对错]))?|(?:正确|错误|[对错])|滚屏(?:重识)?)(?:\s*[（(][^）)\r\n]{1,8}[）)])?(?=$|[\s,，;；。、])/gi);
  const answers = new Map();
  for (const [, number, answer] of matches) {
    answers.set(Number(number), answer.toUpperCase().replace(/\s+/g, ""));
  }
  if (answers.size < 2) return summary;
  const ordered = [...answers].sort(([a], [b]) => a - b);
  return {
    ...summary,
    answer: ordered.map(([number, answer]) => `${number}:${answer}`).join("  "),
    qtype: summary.qtype || `多题(${ordered.length})`
  };
}

function toCompactBadgeText(answerText) {
  const s = String(answerText || "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
  if (!s) return "";
  if (s.includes("滚屏")) return "滚屏";
  // 多题如 "1:A 2:E 3:F" -> 提取字母串联（最多4字）
  const multiMatches = [...s.matchAll(/\d+\s*[:：.、．]\s*([A-Fa-f]{1,6}|正确|错误|[对错])/g)];
  if (multiMatches.length >= 2) {
    return multiMatches.map((x) => {
      const token = x[1].toUpperCase();
      if (token === "正确") return "对";
      if (token === "错误") return "错";
      return token;
    }).join("").slice(0, 4);
  }
  // 兼容 "A、B、E、F" / "A, B, E" / "A B C" / "ABEF（多选）" / "正确答案：E"
  const body = s.replace(/^(?:答案|正确答案|选项)\s*[:：]?\s*/i, "").trim();
  const tf = (body.includes("错误") || body.includes("错")) ? "错" : (body.includes("正确") || body.includes("对")) ? "对" : "";
  const head = body.replace(/[（(][^）)]*[）)]/g, " ").trim();
  let letters = "";
  const separated = head.match(/^([A-Fa-f](?:[\s,，、/|&+]+[A-Fa-f]){0,5})(?=$|[\s，,。；;])/i);
  if (separated) {
    const unique = [];
    for (const ch of separated[1].toUpperCase().replace(/[^A-F]/g, "")) {
      if (!unique.includes(ch)) unique.push(ch);
    }
    letters = unique.join("");
  } else {
    const m = head.match(/\b([A-Fa-f]{1,6})\b/) || s.match(/([A-Fa-f]{1,6})/);
    if (m) letters = m[1].toUpperCase();
  }
  if (letters && tf) return letters.length === 1 ? `${letters}${tf}` : letters.slice(0, 4);
  if (letters) return letters.slice(0, 4);
  if (tf) return tf;
  return Array.from(s).slice(0, 4).join("");
}

function getTransparentIconData() {
  if (cachedTransparentIcon) return cachedTransparentIcon;
  const result = {};
  for (const size of [16, 32, 48]) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);
    result[size] = ctx.getImageData(0, 0, size, size);
  }
  cachedTransparentIcon = result;
  return result;
}

function getBaseIconBitmaps() {
  if (cachedBaseIconBitmapsPromise) return cachedBaseIconBitmapsPromise;
  cachedBaseIconBitmapsPromise = (async () => {
    const bitmaps = {};
    for (const size of [16, 32, 48]) {
      try {
        const url = chrome.runtime.getURL(DEFAULT_ICON_PATHS[size]);
        const resp = await fetch(url);
        if (!resp.ok) continue;
        const blob = await resp.blob();
        bitmaps[size] = await createImageBitmap(blob);
      } catch (_) {}
    }
    if (!Object.keys(bitmaps).length) {
      cachedBaseIconBitmapsPromise = null;
    }
    return bitmaps;
  })().catch(() => {
    cachedBaseIconBitmapsPromise = null;
    return {};
  });
  return cachedBaseIconBitmapsPromise;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawFallbackBaseIcon(ctx, size) {
  const r = Math.max(3, size * 0.24);
  drawRoundedRectPath(ctx, 0.25, 0.25, size - 0.5, size - 0.5, r);
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, "#212C4A");
  grad.addColorStop(1, "#0B0F1A");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "rgba(155, 180, 255, 0.85)";
  ctx.lineWidth = Math.max(1.5, size * 0.11);
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.34, Math.PI * 0.85, Math.PI * 1.85);
  ctx.stroke();
  ctx.fillStyle = "#E8F0FF";
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.13, 0, Math.PI * 2);
  ctx.fill();
}

function isLightBadgeColor(color) {
  const c = String(color || "").trim().toLowerCase();
  return c === "#fff" || c === "#ffffff" || c === "#f8fafc" || c === "white";
}

// 保留原插件图标底图，在右下角/底边叠加高对比文字角标，避免替换原图标且杜绝 A/B/C/D 截断。
async function renderBadgeIconData(text, bgColor = "#ffffff") {
  const chars = Array.from(String(text || "").trim()).slice(0, 4);
  const family = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  const bitmaps = await getBaseIconBitmaps();
  const hasCjk = chars.some(c => /[\u3400-\u9fff]/.test(c));
  const count = chars.length;
  const pillBg = bgColor || "#ffffff";
  const textColor = isLightBadgeColor(pillBg) ? "#0b1220" : "#ffffff";
  const result = {};

  for (const size of [16, 32, 48]) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, size, size);

    const baseBitmap = bitmaps[size] || bitmaps[48] || bitmaps[32] || bitmaps[16];
    if (baseBitmap) {
      ctx.drawImage(baseBitmap, 0, 0, size, size);
    } else {
      drawFallbackBaseIcon(ctx, size);
    }

    if (count > 0) {
      const useTwoRow16 = size <= 16 && count === 4;
      const edgePad = size >= 32 ? 0.5 : 0;
      let pillW, pillH, pillX, pillY, radius;

      if (useTwoRow16) {
        pillW = 15;
        pillH = 11.5;
        pillX = size - pillW - 0.5;
        pillY = size - pillH - 0.5;
        radius = 2.5;
      } else if (count === 1) {
        pillW = Math.round(size * 0.56);
        pillH = Math.round(size * 0.54);
        pillX = size - pillW - edgePad;
        pillY = size - pillH - edgePad;
        radius = Math.max(2.5, size * 0.14);
      } else if (count === 2) {
        pillW = Math.round(size * (hasCjk ? 0.84 : 0.78));
        pillH = Math.round(size * 0.52);
        pillX = size - pillW - edgePad;
        pillY = size - pillH - edgePad;
        radius = Math.max(2.5, size * 0.13);
      } else if (count === 3) {
        pillW = size - edgePad * 2;
        pillH = Math.round(size * 0.48);
        pillX = (size - pillW) / 2;
        pillY = size - pillH - edgePad;
        radius = Math.max(2.5, size * 0.12);
      } else {
        // 32/48px 下 4 字符（如 ABCD）使用底边单行角标，上方完整保留原图标上半部弯月与光球。
        pillW = size - edgePad * 2;
        pillH = Math.round(size * 0.46);
        pillX = edgePad;
        pillY = size - pillH - edgePad;
        radius = Math.max(2.5, size * 0.11);
      }

      // 先画外描边再填充角标底色，保证外圈清晰分离且不挤压内部文字空间。
      ctx.save();
      drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, radius);
      ctx.lineWidth = size >= 32 ? 2.4 : 1.4;
      ctx.strokeStyle = "rgba(11, 15, 26, 0.92)";
      ctx.stroke();
      ctx.fillStyle = pillBg;
      ctx.fill();

      ctx.fillStyle = textColor;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const fitFont = (lines, startPx, maxW) => {
        let px = startPx;
        const minPx = size >= 48 ? 11 : size >= 32 ? 8 : 5;
        while (px > minPx) {
          ctx.font = `800 ${px}px ${family}`;
          if (lines.every(line => ctx.measureText(line).width <= maxW)) break;
          px -= 0.5;
        }
        ctx.font = `800 ${px}px ${family}`;
        return px;
      };

      if (useTwoRow16) {
        const lines = [chars.slice(0, 2).join(""), chars.slice(2, 4).join("")];
        fitFont(lines, 6, pillW - 1.5);
        ctx.fillText(lines[0], pillX + pillW / 2, pillY + pillH * 0.28);
        ctx.fillText(lines[1], pillX + pillW / 2, pillY + pillH * 0.74);
      } else {
        const line = chars.join("");
        const padX = count >= 4 ? (size >= 32 ? 2 : 1) : (size >= 32 ? 3 : 1.5);
        const startRatio = count === 1 ? 0.84 : count === 2 ? 0.78 : count === 3 ? 0.76 : 0.74;
        fitFont([line], pillH * startRatio, pillW - padX);
        ctx.fillText(line, pillX + pillW / 2, pillY + pillH * 0.53);
      }
      ctx.restore();
    }

    result[size] = ctx.getImageData(0, 0, size, size);
  }
  return result;
}

function callActionApi(fn, details) {
  return new Promise((resolve) => {
    try {
      fn(details, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch (_) {
      resolve();
    }
  });
}

function isTabAlive(tabId) {
  if (!Number.isInteger(tabId)) return Promise.resolve(true);
  if (removedTabIds.has(tabId)) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          removedTabIds.add(tabId);
          resolve(false);
        } else {
          resolve(true);
        }
      });
    } catch (_) {
      resolve(false);
    }
  });
}

async function applyActionIcon(target, { text = "", bgColor = "#ffffff", tooltip = DEFAULT_ACTION_TITLE, hidden = false } = {}) {
  try {
    if (Number.isInteger(target?.tabId) && !(await isTabAlive(target.tabId))) return;
    await callActionApi(chrome.action.setBadgeText.bind(chrome.action), { ...target, text: "" });
    if (hidden) {
      await callActionApi(chrome.action.setIcon.bind(chrome.action), { ...target, imageData: getTransparentIconData() });
      await callActionApi(chrome.action.setTitle.bind(chrome.action), { ...target, title: " " });
      return;
    }
    const cleanText = Array.from(String(text || "").trim()).slice(0, 4).join("");
    if (cleanText) {
      const imageData = await renderBadgeIconData(cleanText, bgColor);
      if (Number.isInteger(target?.tabId) && !(await isTabAlive(target.tabId))) return;
      await callActionApi(chrome.action.setIcon.bind(chrome.action), { ...target, imageData });
      await callActionApi(chrome.action.setTitle.bind(chrome.action), { ...target, title: String(tooltip || DEFAULT_ACTION_TITLE).slice(0, 320) });
    } else {
      await callActionApi(chrome.action.setIcon.bind(chrome.action), { ...target, path: DEFAULT_ICON_PATHS });
      await callActionApi(chrome.action.setTitle.bind(chrome.action), { ...target, title: DEFAULT_ACTION_TITLE });
    }
  } catch (_) {}
}

async function updateActionBadge(tabId, text = "", bgColor = "#ffffff", tooltip = DEFAULT_ACTION_TITLE) {
  const target = Number.isInteger(tabId) ? { tabId } : {};
  const hidden = await isToolbarIconHidden();
  await applyActionIcon(target, { text, bgColor, tooltip, hidden });
}

function queueBadgeUpdate(update) {
  badgeQueue = badgeQueue.then(update).catch(() => {});
  return badgeQueue;
}

async function renderBadgeStateForTabUnlocked(tabId, state) {
  if (!Number.isInteger(tabId)) return;
  const { status, rawText, statusText, badgeExtra, summary } = state || {};
  if (status === "done") {
    const parsed = summary?.answer || summary?.source === "miss" ? summary : parseAnswerSummary(rawText);
    const { answer, qtype, reason, question, source, missDetail } = parsed;
    if (source === "miss" && !answer) {
      const title = [
        "仅题库模式未命中（0 Token）",
        missDetail && `原因：${missDetail}`,
        question && `题目：${question}`
      ].filter(Boolean).join("\n");
      await updateActionBadge(tabId, "未中", "#d97706", title);
      return;
    }
    // 无效/非考题/截断结果严禁覆写浏览器工具栏标题（BUG-023）
    if (isInvalidOrNonQuestionSummary(parsed)) {
      return;
    }
    const caption = [badgeExtra, qtype].filter(Boolean).join(" · ");
    const title = [`答案：${answer || "—"}`, caption, reason && `解析：${reason}`, question && `题目：${question}`]
      .filter(Boolean).join("\n");
    await updateActionBadge(tabId, toCompactBadgeText(answer) || "OK", "#ffffff", title);
  } else if (status === "loading") {
    await updateActionBadge(tabId, "...", "#475569", statusText || "识题中…");
  } else if (status === "error") {
    await updateActionBadge(tabId, "!", "#dc2626", statusText || "识题失败");
  } else {
    await updateActionBadge(tabId);
  }
}

async function ensureBadgeStatesHydrated() {
  if (badgeStatesHydrated) return;
  if (badgeStatesHydratePromise) return badgeStatesHydratePromise;
  badgeStatesHydratePromise = (async () => {
    try {
      if (!chrome.storage?.session?.get) return;
      const data = await chrome.storage.session.get(BADGE_SESSION_KEY);
      const saved = data?.[BADGE_SESSION_KEY];
      if (saved && typeof saved === "object") {
        for (const [key, val] of Object.entries(saved)) {
          const tabId = Number(key);
          if (Number.isInteger(tabId) && !removedTabIds.has(tabId) && !lastBadgeStateByTab.has(tabId) && val && typeof val === "object") {
            lastBadgeStateByTab.set(tabId, val);
          }
        }
      }
    } catch (_) {
    } finally {
      badgeStatesHydrated = true;
      badgeStatesHydratePromise = null;
    }
  })();
  return badgeStatesHydratePromise;
}

function persistBadgeStatesSoon() {
  if (!chrome.storage?.session?.set) return;
  const serialized = {};
  for (const [tabId, state] of lastBadgeStateByTab.entries()) {
    if (Number.isInteger(tabId) && state) serialized[String(tabId)] = state;
  }
  void chrome.storage.session.set({ [BADGE_SESSION_KEY]: serialized }).catch(() => {});
}

function presentBadge(tabId, { status, rawText, statusText, badgeExtra, summary }) {
  if (!Number.isInteger(tabId)) return Promise.resolve();
  return queueBadgeUpdate(async () => {
    await ensureBadgeStatesHydrated();
    const hadSavedState = lastBadgeStateByTab.has(tabId);
    if (status === "done" || status === "loading" || status === "error") {
      ++autoBadgeFlashSeq;
      badgeFlashUntil = 0;
      badgeFlashTabId = null;
      lastBadgeStateByTab.set(tabId, { status, rawText, statusText, badgeExtra, summary });
      persistBadgeStatesSoon();
    } else {
      lastBadgeStateByTab.delete(tabId);
      persistBadgeStatesSoon();
      // 无旧答案可清且正在显示短暂状态提示（如「自开」「B开」）时，忽略通道切换触发的冗余 idle 同步。
      if (!hadSavedState && Date.now() < badgeFlashUntil && (badgeFlashTabId === null || badgeFlashTabId === tabId)) {
        return;
      }
      ++autoBadgeFlashSeq;
      badgeFlashUntil = 0;
      badgeFlashTabId = null;
    }
    // 消息到达后台时再次核对通道，快速切换时忽略已经排队的旧角标。
    const output = readResultOutput(await chrome.storage.local.get(outputKeys));
    if (!hasOutputChannel(output, "badge")) return;
    await renderBadgeStateForTabUnlocked(tabId, { status, rawText, statusText, badgeExtra, summary });
  });
}

function flashTransientBadge(tabId, text, bgColor, tooltip, durationMs = 1400) {
  const flashSeq = ++autoBadgeFlashSeq;
  badgeFlashUntil = Date.now() + durationMs;
  void queueBadgeUpdate(async () => {
    await ensureBadgeStatesHydrated();
    if (await isToolbarIconHidden()) return;
    const output = readResultOutput(await chrome.storage.local.get(outputKeys));
    if (!hasOutputChannel(output, "badge")) return;
    let targetTabId = Number.isInteger(tabId) ? tabId : undefined;
    if (!Number.isInteger(targetTabId)) {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
      targetTabId = active?.id;
    }
    badgeFlashTabId = Number.isInteger(targetTabId) ? targetTabId : null;
    await updateActionBadge(targetTabId, text, bgColor, tooltip);
    setTimeout(() => {
      if (flashSeq !== autoBadgeFlashSeq) return;
      if (Number.isInteger(targetTabId) && removedTabIds.has(targetTabId)) return;
      void queueBadgeUpdate(async () => {
        await ensureBadgeStatesHydrated();
        if (flashSeq !== autoBadgeFlashSeq) return;
        if (Number.isInteger(targetTabId) && removedTabIds.has(targetTabId)) return;
        badgeFlashUntil = 0;
        badgeFlashTabId = null;
        const curOutput = readResultOutput(await chrome.storage.local.get(outputKeys));
        if (!hasOutputChannel(curOutput, "badge")) return;
        const saved = Number.isInteger(targetTabId) ? lastBadgeStateByTab.get(targetTabId) : null;
        if (saved) await renderBadgeStateForTabUnlocked(targetTabId, saved);
        else await updateActionBadge(targetTabId);
      });
    }, durationMs);
  });
}

function flashAutoRecognizeBadge(tabId, enabled) {
  flashTransientBadge(
    tabId,
    enabled ? "自开" : "自关",
    enabled ? "#16a34a" : "#4b5563",
    enabled ? "自动识别已开启（再按快捷键可关闭）" : "自动识别已关闭（仍可手动识题）"
  );
}

function syncToolbarIconAppearance() {
  return queueBadgeUpdate(async () => {
    await ensureBadgeStatesHydrated();
    const hidden = await isToolbarIconHidden();
    const output = readResultOutput(await chrome.storage.local.get(outputKeys));
    const badgeEnabled = hasOutputChannel(output, "badge");
    if (hidden || !badgeEnabled) {
      ++autoBadgeFlashSeq;
      badgeFlashUntil = 0;
      badgeFlashTabId = null;
    }
    const tabs = await chrome.tabs.query({}).catch(() => []);
    await applyActionIcon({}, { hidden });
    const now = Date.now();
    for (const tab of tabs) {
      if (!Number.isInteger(tab.id)) continue;
      if (hidden || !badgeEnabled) {
        await applyActionIcon({ tabId: tab.id }, { hidden });
      } else {
        const saved = lastBadgeStateByTab.get(tab.id);
        if (saved) {
          await renderBadgeStateForTabUnlocked(tab.id, saved);
        } else if (now < badgeFlashUntil && (badgeFlashTabId === null || badgeFlashTabId === tab.id)) {
          continue;
        } else {
          await applyActionIcon({ tabId: tab.id }, { hidden: false });
        }
      }
    }
  });
}

function toggleAutoRecognizeGlobal(source = "chromeShortcut", tabId) {
  // 跨来源 180ms 去重，防止同一按键同时绑定浏览器全局快捷键与页内快捷键时发生双切换。
  const now = Date.now();
  if (lastAutoToggle.source && lastAutoToggle.source !== source && now - lastAutoToggle.at < 180) {
    return autoToggleQueue;
  }
  lastAutoToggle = { source, at: now };
  autoToggleQueue = autoToggleQueue.then(async () => {
    const next = !(await isAutoRecognizeEnabled());
    await chrome.storage.local.set({ autoRecognizeEnabled: next });
    if (!next) abortActiveAutoSolves();
    flashAutoRecognizeBadge(tabId, next);
    return next;
  }).catch(() => false);
  return autoToggleQueue;
}

function toggleBadgeChannelGlobal(source = "chromeShortcut", tabId) {
  const now = Date.now();
  if (lastBadgeToggle.source && lastBadgeToggle.source !== source && now - lastBadgeToggle.at < 180) {
    return badgeToggleQueue;
  }
  lastBadgeToggle = { source, at: now };
  badgeToggleQueue = badgeToggleQueue.then(async () => {
    const stored = await chrome.storage.local.get(outputKeys);
    const output = readResultOutput(stored);
    const currentlyOn = hasOutputChannel(output, "badge");
    let nextOutput;
    if (currentlyOn) {
      const remaining = output.displayChannels.filter(ch => ch !== "badge");
      nextOutput = remaining.length
        ? { ...output, displayChannels: remaining, displayChannel: remaining[0] }
        : { ...output, displayInExtension: false, displayChannels: ["badge"], displayChannel: "badge" };
    } else if (output.displayInExtension) {
      const merged = validChannels.filter(ch => ch === "badge" || output.displayChannels.includes(ch));
      nextOutput = { ...output, displayInExtension: true, displayChannels: merged, displayChannel: merged[0] };
    } else {
      nextOutput = { ...output, displayInExtension: true, displayChannels: ["badge"], displayChannel: "badge" };
    }
    const nextEnabled = hasOutputChannel(nextOutput, "badge");
    await chrome.storage.local.set({ resultOutput: nextOutput });
    const iconHidden = await isToolbarIconHidden();
    if (nextEnabled && !iconHidden) {
      let targetTabId = Number.isInteger(tabId) ? tabId : undefined;
      if (!Number.isInteger(targetTabId)) {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
        targetTabId = active?.id;
      }
      const saved = Number.isInteger(targetTabId) ? lastBadgeStateByTab.get(targetTabId) : null;
      if (saved) {
        void presentBadge(targetTabId, saved);
      } else {
        flashTransientBadge(targetTabId, "B开", "#16a34a", "通道 B（浏览器图标角标）已开启", 1100);
      }
    }
    return { ok: true, enabled: nextEnabled, iconHidden };
  }).catch(() => ({ ok: false }));
  return badgeToggleQueue;
}

function toggleToolbarIconGlobal(source = "chromeShortcut") {
  const now = Date.now();
  if (lastIconToggle.source && lastIconToggle.source !== source && now - lastIconToggle.at < 180) {
    return iconToggleQueue;
  }
  lastIconToggle = { source, at: now };
  iconToggleQueue = iconToggleQueue.then(async () => {
    const nextHidden = !(await isToolbarIconHidden());
    await chrome.storage.local.set({ toolbarIconHidden: nextHidden });
    await syncToolbarIconAppearance();
    return { ok: true, hidden: nextHidden };
  }).catch(() => ({ ok: false }));
  return iconToggleQueue;
}

chrome.tabs.onRemoved?.addListener((tabId) => {
  lastBadgeStateByTab.delete(tabId);
  persistBadgeStatesSoon();
  removedTabIds.add(tabId);
  if (removedTabIds.size > 200) {
    const oldest = removedTabIds.values().next().value;
    removedTabIds.delete(oldest);
  }
});

chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  if (lastBadgeStateByTab.delete(tabId)) {
    persistBadgeStatesSoon();
  }
});

chrome.runtime.onStartup?.addListener(() => {
  void syncToolbarIconAppearance();
  lucidDesktopBridge.init();
});

// 扩展安装或重载后自动向已打开的普通网页注入内容脚本，避免必须手动刷新页面才能响应快捷键。
chrome.runtime.onInstalled.addListener(() => {
  void syncToolbarIconAppearance();
  lucidDesktopBridge.init();
  void chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).then((tabs) => {
    for (const tab of tabs) {
      if (!Number.isInteger(tab.id) || tab.discarded || removedTabIds.has(tab.id) || isInternalUrl(tab.url)) continue;
      void chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["output-settings.js", "shortcuts.js", "content.js"]
      }).catch(() => {});
    }
  }).catch(() => {});
});

// 冷启动唤醒仅恢复会话角标并按需同步隐藏态，避免擦除正在展示的通道 B 答案角标。
void ensureBadgeStatesHydrated().then(async () => {
  if (await isToolbarIconHidden()) {
    await syncToolbarIconAppearance();
  }
}).catch(() => {});
lucidDesktopBridge.init();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.autoRecognizeEnabled && changes.autoRecognizeEnabled.newValue !== true) {
    abortActiveAutoSolves();
  }
  if (changes.autoRecognizeEnabled || changes.resultOutput || changes.outputChannel || changes.displayMode || changes.webhookUrl) {
    void syncExtensionStatusToReceiver().catch(() => {});
  }
  if (changes.questionBankRevision) {
    invalidateQuestionBankIndex();
  }
  if (changes.toolbarIconHidden) {
    void syncToolbarIconAppearance();
  }
  if (!(changes.resultOutput || changes.outputChannel)) return;
  refreshAnswerBookmark();
  void syncToolbarIconAppearance();
});

async function pushToExternalReceiver(webhookUrl, payload, { test = false } = {}) {
  const url = (webhookUrl || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) return { ok: false, error: "推送地址无效" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: controller.signal,
      body: JSON.stringify(payload)
    });
    const state = test && resp.ok ? await resp.json().catch(() => null) : null;
    return { ok: resp.ok, status: resp.status, notification: state?.notification };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function queueDelivery(url, payload, isAllowed = () => true) {
  async function send() {
    if (await isAllowed()) await pushToExternalReceiver(url, payload);
  }
  // 本机手机服务按 startedAt 排序，终态可立即发出。旧接收端仍按原协议依序收到状态。
  if (url === phoneUrl) {
    void send().catch(() => {});
    return;
  }
  const queued = (deliveryQueues.get(url) || Promise.resolve()).then(send).catch(() => {});
  deliveryQueues.set(url, queued);
  void queued.finally(() => {
    if (deliveryQueues.get(url) === queued) deliveryQueues.delete(url);
  });
}

function enabledReceiverUrls(settings) {
  const urls = new Set();
  if (settings.resultOutput.pushToPhone) urls.add(settings.webhookUrl);
  if (settings.resultOutput.pushToMac && settings.isMac) urls.add(macUrl);
  return urls;
}

function createDelivery(label, model, isCurrent) {
  const base = { label, model };
  const targets = new Map();
  let finished = false;
  const idle = (url, identity) => queueDelivery(url, { ...identity, status: "idle" });

  return {
    sync(settings, terminal) {
      if (finished) return;
      const next = enabledReceiverUrls(settings);
      for (const [url, identity] of targets) {
        if (next.has(url)) continue;
        targets.delete(url);
        idle(url, identity);
      }
      for (const url of next) {
        if (targets.has(url)) continue;
        lastDeliveryStartedAt = Math.max(Date.now(), lastDeliveryStartedAt + 1);
        const identity = { requestId: crypto.randomUUID(), startedAt: lastDeliveryStartedAt };
        targets.set(url, identity);
        if (!terminal) {
          queueDelivery(url, {
            ...base, ...identity, status: "loading", answer: "···", qtype: "识题中…", timestamp: Date.now()
          }, () => (isCurrent() || finished) && targets.get(url) === identity);
        }
      }
      if (!terminal) return;
      finished = true;
      for (const [url, identity] of targets) {
        queueDelivery(url, { ...base, ...terminal, ...identity }, async () => {
          const current = await getDeliverySettings().catch(() => settings);
          if (enabledReceiverUrls(current).has(url)) return true;
          idle(url, identity);
          return false;
        });
      }
    },
    cancel() {
      if (finished) return;
      finished = true;
      for (const [url, identity] of targets) idle(url, identity);
      targets.clear();
    }
  };
}

function showLatestResult(summary, timestamp, model, extra = {}) {
  if (!chrome.storage?.session?.set) return Promise.resolve();
  const payload = {
    answer: summary?.answer || "",
    qtype: summary?.qtype || "",
    reason: summary?.reason || "",
    question: summary?.question || "",
    source: extra.source || summary?.source || (String(model || "").includes("题库+") ? "hybrid" : String(model || "").includes("题库") ? "bank" : "model"),
    model: model || "",
    usedBackup: Boolean(extra.usedBackup),
    reordered: Boolean(extra.reordered ?? summary?.reordered),
    mappedOptions: Array.isArray(extra.mappedOptions ?? summary?.mappedOptions) ? (extra.mappedOptions ?? summary?.mappedOptions) : [],
    bankName: extra.bankName || summary?.bankName || "",
    missReason: extra.missReason || summary?.missReason || "",
    missDetail: extra.missDetail || summary?.missDetail || "",
    latencyMs: Number(extra.latencyMs) || 0,
    recordId: extra.recordId || "",
    timestamp: timestamp || Date.now()
  };
  return chrome.storage.session.set({ latestSolveResult: payload })
    .catch(() => console.warn("未能更新扩展的最新结果"));
}

function saveResult(summary, metadata) {
  // 所有标签页在后台依次更新历史，避免多个请求同时完成时覆盖记录。
  historyQueue = historyQueue.then(async () => {
    const { solveHistory } = await chrome.storage.local.get("solveHistory");
    const history = Array.isArray(solveHistory) ? solveHistory : [];
    const entry = {
      id: metadata?.recordId || crypto.randomUUID(),
      ...metadata,
      source: metadata?.source || summary?.source || (String(metadata?.model || "").includes("题库+") ? "hybrid" : String(metadata?.model || "").includes("题库") ? "bank" : "model"),
      reordered: Boolean(metadata?.reordered ?? summary?.reordered),
      mappedOptions: Array.isArray(metadata?.mappedOptions ?? summary?.mappedOptions)
        ? (metadata?.mappedOptions ?? summary?.mappedOptions)
        : []
    };
    // 为 200 条记录留出存储空间，移动端和本次显示仍接收完整模型输出。
    for (const [field, limit] of Object.entries({ answer: 2000, qtype: 160, reason: 1800, question: 1800 })) {
      entry[field] = String(summary?.[field] ?? "").slice(0, limit);
    }
    const deduped = history.filter(item => item && item.id !== entry.id);
    await chrome.storage.local.set({ solveHistory: [entry, ...deduped].slice(0, HISTORY_LIMIT) });
  }).catch(() => console.warn("识题结果未能保存到扩展历史"));
  return historyQueue;
}

async function getDeliverySettings() {
  const stored = await chrome.storage.local.get(outputKeys);
  return {
    resultOutput: readResultOutput(stored),
    webhookUrl: (typeof stored.webhookUrl === "string" && stored.webhookUrl.trim()) || phoneUrl,
    isMac: await isMac
  };
}

async function getFullSettings() {
  const stored = await chrome.storage.local.get([
    "apiConfig",
    "modelCatalog",
    "backupModelCatalog",
    "displayMode",
    "solveMode",
    "uiThemeMode",
    ...outputKeys,
    "autoRecognizeEnabled",
    "syllabusMode",
    "customPrompt",
    "questionLayout"
  ]);
  return {
    apiConfig: normalizeApiConfig(stored.apiConfig),
    modelCatalog: stored.modelCatalog,
    backupModelCatalog: stored.backupModelCatalog,
    displayMode: stored.displayMode === "qa" ? "qa" : "answer_only",
    solveMode: ["bank_only", "hybrid", "model_only"].includes(stored.solveMode) ? stored.solveMode : "hybrid",
    uiThemeMode: ["system", "light", "dark"].includes(stored.uiThemeMode) ? stored.uiThemeMode : "system",
    resultOutput: readResultOutput(stored),
    autoRecognizeEnabled: stored.autoRecognizeEnabled === true,
    webhookUrl: (typeof stored.webhookUrl === "string" && stored.webhookUrl.trim()) || phoneUrl,
    isMac: await isMac,
    syllabusMode: ["frontend", "general", "custom"].includes(stored.syllabusMode) ? stored.syllabusMode : "frontend",
    customPrompt: typeof stored.customPrompt === "string" ? stored.customPrompt : "",
    questionLayout: ["auto", "single", "multi"].includes(stored.questionLayout) ? stored.questionLayout : "auto"
  };
}

function normalizeApiConfig(value) {
  return Object.fromEntries(Object.entries(DEFAULT_CONFIG).map(([key, fallback]) => {
    const stored = value?.[key];
    const normalized = typeof fallback === "boolean" ? stored === true : typeof stored === "string" ? stored.trim() : fallback;
    return [key, normalized];
  }));
}

function catalogForRoute(route, settings) {
  const targetUrl = chatUrl(route?.endpoint);
  if (!targetUrl) return null;
  const primaryFirst = route?.name !== "备线"
    ? [settings.modelCatalog, settings.backupModelCatalog]
    : [settings.backupModelCatalog, settings.modelCatalog];
  return primaryFirst.find(catalog => catalog?.endpoint === targetUrl) || null;
}

async function blobToDataUrl(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return `data:${blob.type};base64,${btoa(binary)}`;
}

function captureSolveTab(tab, isCurrent) {
  const capture = captureQueue.then(async () => {
    // Chrome 每秒最多截两次图，快速重触发时只截仍在等待的有效标签页。
    const wait = 525 - (Date.now() - lastCaptureAt);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    if (!isCurrent()) throw new DOMException("截图已取消", "AbortError");
    const query = { active: true, windowId: tab.windowId };
    const checkSourceTab = async () => {
      const [active] = await chrome.tabs.query(query);
      if (active?.id !== tab.id) throw new Error("当前标签页已切换，请回到原网页重试。");
    };
    await checkSourceTab();
    lastCaptureAt = Date.now();
    const screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    await checkSourceTab();
    if (!isCurrent()) throw new DOMException("截图已取消", "AbortError");
    return screenshot;
  });
  captureQueue = capture.catch(() => {});
  return capture;
}

async function captureAndProcessImage(tab, cropInfo, isCurrent, onCaptured) {
  const rawDataUrl = await captureSolveTab(tab, isCurrent);
  if (typeof onCaptured === "function") onCaptured();

  const blob = await (await fetch(rawDataUrl)).blob();
  const bitmap = await createImageBitmap(blob);

  let sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height;
  let isCropped = false;

  if (
    cropInfo &&
    cropInfo.width > 16 &&
    cropInfo.height > 16 &&
    cropInfo.viewportWidth > 0 &&
    cropInfo.viewportHeight > 0
  ) {
    const scaleX = bitmap.width / cropInfo.viewportWidth;
    const scaleY = bitmap.height / cropInfo.viewportHeight;
    sx = Math.max(0, Math.min(bitmap.width - 2, Math.round(cropInfo.x * scaleX)));
    sy = Math.max(0, Math.min(bitmap.height - 2, Math.round(cropInfo.y * scaleY)));
    sw = Math.max(2, Math.min(bitmap.width - sx, Math.round(cropInfo.width * scaleX)));
    sh = Math.max(2, Math.min(bitmap.height - sy, Math.round(cropInfo.height * scaleY)));
    isCropped = true;
  }

  const maxWidth = isCropped ? 1360 : 1280;
  const ratio = sw > maxWidth ? maxWidth / sw : 1;
  const targetW = Math.max(1, Math.round(sw * ratio));
  const targetH = Math.max(1, Math.round(sh * ratio));

  const canvas = new OffscreenCanvas(targetW, targetH);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, targetW, targetH);
  bitmap.close();

  const compressedBlob = await canvas.convertToBlob({
    type: "image/jpeg",
    quality: isCropped ? 0.84 : 0.76
  });
  const dataUrl = await blobToDataUrl(compressedBlob);
  return { dataUrl, isCropped, width: targetW, height: targetH };
}

async function dispatchToActiveTab(command, source) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) throw new Error("未找到当前活动标签页。");
  if (isInternalUrl(tab.url)) {
    throw new Error("浏览器内部页不支持，请先切换到考试或刷题网页。");
  }

  const sendCmd = () =>
    new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tab.id, { action: command, source }, (res) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(res);
      });
    });

  try {
    return await sendCmd();
  } catch (_) {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["output-settings.js", "shortcuts.js", "content.js"]
    });
    await new Promise((r) => setTimeout(r, 90));
    return await sendCmd();
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle_auto") {
    await toggleAutoRecognizeGlobal("chromeShortcut");
    return;
  }
  if (command === "toggle_badge") {
    await toggleBadgeChannelGlobal("chromeShortcut");
    return;
  }
  if (command === "toggle_icon") {
    await toggleToolbarIconGlobal("chromeShortcut");
    return;
  }
  const pageAction = examShortcuts.actions[command]?.message;
  if (!pageAction) return;
  try {
    await dispatchToActiveTab(pageAction, "chromeShortcut");
  } catch (_) {}
});

async function runSingleModelTest(route, imgDetail, catalog) {
  const error = routeError(route, catalog);
  if (error) return { success: false, error };
  const usedUrl = chatUrl(route.endpoint);
  const detail = ["auto", "low", "high"].includes(imgDetail) ? imgDetail : "auto";
  const startTs = Date.now();

  const sendChat = async (input, withOptions, timeoutMs = 28000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchModelChat(route, { ...input, stream: false, maxTokens: 32, temperature: 0 }, withOptions, controller.signal);
      const text = await resp.text();
      if (!resp.ok) {
        const err = new Error(extractErrorMessage(text, resp.status));
        err.status = resp.status;
        err.rawText = text;
        throw err;
      }
      const json = JSON.parse(text);
      const msgObj = json?.choices?.[0]?.message || {};
      const answer = modelText(msgObj.content).trim();
      if (!answer || json?.error) throw new Error("模型未返回有效内容");
      return answer.slice(0, 50);
    } catch (err) {
      if (err.name === "AbortError") throw new Error(`请求超时（${timeoutMs / 1000}秒），请检查网络或调低档位`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  const visionInput = { text: "请只回复图片框内的两个英文字母。", image: TEST_IMAGE_DATA_URL, detail };

  const verifyVision = async useEffort => {
    const reply = await sendChat(visionInput, useEffort);
    // 固定测试图内容是 OK，清掉格式标记后验证实际识图结果。
    if (reply.normalize("NFKC").toUpperCase().replace(/[\s`*_.,，。!！"'“”‘’]/g, "") !== "OK") {
      throw new Error("模型未识别出测试图中的字母");
    }
    return reply;
  };

  try {
    const reply = await verifyVision(true);
    return { success: true, visionSupported: true, effortFallback: false, latencyMs: Date.now() - startTs, reply, usedUrl };
  } catch (visionErr) {
    if (isParamRejectError(visionErr.status, visionErr.rawText)) {
      try {
        const replyFb = await verifyVision(false);
        return { success: true, visionSupported: true, effortFallback: true, latencyMs: Date.now() - startTs, reply: replyFb, usedUrl };
      } catch (_) {}
    }
    try {
      const textReply = await sendChat({ text: "请仅回复OK" }, false, 15000);
      return {
        success: true,
        visionSupported: false,
        latencyMs: Date.now() - startTs,
        reply: textReply,
        visionError: visionErr.message || String(visionErr)
      };
    } catch (textErr) {
      return { success: false, error: visionErr.message || textErr.message || "连接失败" };
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "GET_DESKTOP_BRIDGE_STATUS") {
    lucidDesktopBridge.getState()
      .then((bridgeState) => sendResponse({ ok: true, state: bridgeState }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "DESKTOP_BRIDGE_RECONNECT") {
    lucidDesktopBridge.probeAndConnect({ silent: false })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "DESKTOP_BRIDGE_PAIR_WITH_NONCE") {
    lucidDesktopBridge.probeAndConnect({ manualNonce: msg.pairNonce || "", silent: false })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "DESKTOP_BRIDGE_FULL_SYNC") {
    lucidDesktopBridge.fullSyncNow()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "DESKTOP_BRIDGE_SYNC_BANKS") {
    lucidDesktopBridge.syncBanks({ force: msg.force !== false })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "DESKTOP_BRIDGE_PUSH_BANK") {
    lucidDesktopBridge.pushLocalBankToDesktop(msg.bank)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "DESKTOP_BRIDGE_SET_SOLVE_MODE") {
    lucidDesktopBridge.pushSolveModeToDesktop(msg.solveMode)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "BRIDGE_WAKE_PING") {
    lucidDesktopBridge.wakePing()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.action === "SOLVE_WITH_MODEL_FALLBACK") {
    (async () => {
      try {
        await dispatchToActiveTab("FORCE_SOLVE_MODEL", "popupFallback");
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: err.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.action === "FETCH_MODELS") {
    (async () => {
      const candidates = modelsUrls(msg.endpoint);
      if (!candidates.length) {
        sendResponse({ success: false, error: "接口链接格式无效" });
        return;
      }

      let lastError = "无法连接到接口";
      for (const candidate of candidates) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const url = new URL(candidate);
          const paged = examModelProviders.providerOf(url) === "qwen";
          if (paged) url.searchParams.set("page_size", "100");
          const entries = new Map();
          for (let page = 1; ; page++) {
            if (paged) url.searchParams.set("page_no", String(page));
            const resp = await fetch(url, {
              cache: "no-store",
              headers: { Authorization: `Bearer ${msg.apiKey}`, Accept: "application/json" },
              signal: controller.signal
            });
            const text = await resp.text();
            if (!resp.ok) throw new Error(extractErrorMessage(text, resp.status));
            const json = JSON.parse(text);
            if (json?.success === false || json?.error) throw new Error(extractErrorMessage(text, resp.status));
            const rows = modelEntries(json);
            for (const row of rows) entries.set(row.id, row.vision === null ? entries.get(row.id) || row : row);
            const { total, page_size: pageSize } = json?.output || {};
            if (!paged || !rows.length || !(pageSize > 0 && page * pageSize < total)) break;
          }
          const models = [...entries.values()].sort((a, b) => visionOrder(a) - visionOrder(b) || a.id.localeCompare(b.id));
          if (!models.length) throw new Error("接口返回的模型列表为空。");
          sendResponse({ success: true, models, usedUrl: candidate });
          return;
        } catch (err) {
          lastError = err.name === "AbortError" ? "拉取模型超时（15秒）" : (err.message || String(err));
        } finally {
          clearTimeout(timer);
        }
      }
      sendResponse({ success: false, error: lastError });
    })();
    return true;
  }

  if (msg.action === "TEST_CONNECTION") {
    (async () => {
      try {
        const settings = await getFullSettings();
        const cfg = msg.config ? normalizeApiConfig(msg.config) : settings.apiConfig;
        if (!msg.target || msg.target === "primary") {
          if (lucidDesktopBridge.isProxyActive() && !cfg.apiKey) {
            const proxyRes = await lucidDesktopBridge.testDesktopProxyHealth();
            sendResponse(proxyRes);
            return;
          }
        }
        const isBackup = msg.target === "backup";
        const route = routeFor(cfg, isBackup);
        const catalog = catalogForRoute(route, settings);
        const res = await runSingleModelTest(route, cfg.imageDetail, catalog);
        sendResponse(res);
      } catch (err) {
        sendResponse({ success: false, error: err.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.action === "TEST_WEBHOOK") {
    (async () => {
      const settings = await getFullSettings();
      const url = (msg.webhookUrl || phoneUrl).trim();
      const res = await pushToExternalReceiver(url, {
        status: "ping",
        answer: "C",
        qtype: "连通测试",
        label: "测试",
        requestId: crypto.randomUUID(),
        testNotification: true,
        extensionStatus: buildExtensionStatusPayload(settings),
        timestamp: Date.now()
      }, { test: true });
      sendResponse(res);
    })();
    return true;
  }

  if (msg.action === "ENSURE_MAC_NATIVE_WINDOW" && sender.url === chrome.runtime.getURL("popup.html")) {
    void ensureMacNativeWindowRunning({ showIfHidden: true, syncStatus: true }).then(
      res => sendResponse(res),
      err => sendResponse({ ok: false, error: err?.message || String(err) })
    );
    return true;
  }

  if (msg.action === "STOP_MAC_NATIVE_WINDOW" && sender.url === chrome.runtime.getURL("popup.html")) {
    void stopMacNativeWindow().then(
      res => sendResponse(res),
      err => sendResponse({ ok: false, error: err?.message || String(err) })
    );
    return true;
  }

  if (msg.action === "TOGGLE_AUTO_RECOGNIZE") {
    void toggleAutoRecognizeGlobal(msg.source || "pageShortcut", sender.tab?.id).then(
      enabled => sendResponse({ ok: true, enabled }),
      () => sendResponse({ ok: false })
    );
    return true;
  }

  if (msg.action === "TOGGLE_BADGE_CHANNEL") {
    void toggleBadgeChannelGlobal(msg.source || "pageShortcut", sender.tab?.id).then(
      res => sendResponse(res),
      () => sendResponse({ ok: false })
    );
    return true;
  }

  if (msg.action === "TOGGLE_TOOLBAR_ICON") {
    void toggleToolbarIconGlobal(msg.source || "pageShortcut").then(
      res => sendResponse(res),
      () => sendResponse({ ok: false })
    );
    return true;
  }

  if (msg.action === "QUESTION_BANK_UPDATED") {
    invalidateQuestionBankIndex();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "SYNC_EXTENSION_STATUS") {
    void syncExtensionStatusToReceiver().then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false })
    );
    return true;
  }

  if (msg.action === "SYNC_CACHED_OUTPUT") {
    (async () => {
      if (msg.isAuto && !(await isAutoRecognizeEnabled())) {
        sendResponse({ ok: false, skipped: true });
        return;
      }
      const timestamp = Date.now();
      const summary = msg.summary?.answer ? msg.summary : parseAnswerSummary(msg.rawText || "");
      const cachedModel = msg.badgeExtra === "题库" ? "本地题库" : (msg.badgeExtra === "题库+模型" ? "题库+模型" : "cache");
      const settings = await getDeliverySettings();
      if (settings.resultOutput.pushToMac && settings.isMac) {
        await ensureMacNativeWindowRunning({ showIfHidden: true, syncStatus: false }).catch(() => {});
      }
      void showLatestResult(summary, timestamp, cachedModel);
      const deliver = createDelivery(msg.label || "缓存", cachedModel, () => true);
      deliver.sync(settings, { ...summary, status: "done", model: cachedModel, cached: true, timestamp });
      if (sender.tab?.active) refreshAnswerBookmark(undefined, sender.tab.id, summary.answer);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.action === "REFRESH_ANSWER_BOOKMARK" && Number.isInteger(sender.tab?.id)) {
    if (sender.tab.active) refreshAnswerBookmark(undefined, sender.tab.id);
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "GET_BOOKMARK_BAR_TREE" && sender.url === chrome.runtime.getURL("popup.html")) {
    void getBookmarksBarTree().then(
      tree => sendResponse({ ok: true, tree }),
      error => sendResponse({ error: error.message })
    );
    return true;
  }

  if (msg.action === "CREATE_BOOKMARK_FOLDER" && sender.url === chrome.runtime.getURL("popup.html")) {
    void createBookmarkFolder(msg.parentId, msg.title).then(
      folder => sendResponse({ ok: true, folder }),
      error => sendResponse({ error: error.message })
    );
    return true;
  }

  if (msg.action === "RENAME_BOOKMARK_NODE" && sender.url === chrome.runtime.getURL("popup.html")) {
    void renameBookmarkNode(msg.id, msg.title).then(
      node => sendResponse({ ok: true, node }),
      error => sendResponse({ error: error.message })
    );
    return true;
  }

  if (msg.action === "BIND_ANSWER_BOOKMARK" && sender.url === chrome.runtime.getURL("popup.html")) {
    void bindAnswerBookmark(msg.id).then(() => sendResponse({ ok: true }), error => sendResponse({ error: error.message }));
    return true;
  }

  if (msg.action === "ENSURE_DEFAULT_BOOKMARK" && sender.url === chrome.runtime.getURL("popup.html")) {
    void ensureDefaultAnswerBookmark(msg.title).then(
      info => sendResponse({ ok: true, ...info }),
      error => sendResponse({ error: error.message })
    );
    return true;
  }

  if (msg.action === "UPDATE_BOOKMARK_DEFAULT_TITLE" && sender.url === chrome.runtime.getURL("popup.html")) {
    void updateBookmarkStandbyTitle(msg.title).then(
      info => sendResponse({ ok: true, ...info }),
      error => sendResponse({ error: error.message })
    );
    return true;
  }

  if (msg.action === "REMOVE_MANAGED_BOOKMARK" && sender.url === chrome.runtime.getURL("popup.html")) {
    void removeManagedBookmark().then(() => sendResponse({ ok: true }), error => sendResponse({ error: error.message }));
    return true;
  }

  if (msg.action === "CLEAR_HISTORY" && sender.url === chrome.runtime.getURL("popup.html")) {
    historyQueue = historyQueue.then(async () => {
      await chrome.storage.local.set({ solveHistory: [] });
      await clearReceiverHistories();
    }).catch(() => {});
    void historyQueue.then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === "PRESENT_BADGE" || msg.action === "CLEAR_BADGE") {
    const state = msg.action === "CLEAR_BADGE" ? { status: "idle" } : msg;
    void presentBadge(sender.tab?.id, state).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === "RUN_HEALTH_CHECK") {
    (async () => {
      const settings = await getFullSettings();
      const cfg = msg.config ? normalizeApiConfig({ ...settings.apiConfig, ...msg.config }) : settings.apiConfig;
      const backupRoute = routeFor(cfg, true);
      const backupReady = cfg.backupEnabled && !routeError(backupRoute, catalogForRoute(backupRoute, settings));
      const result = {
        api: { ok: false, text: "未配置", latencyMs: 0 },
        page: { ok: false, text: "未检测" },
        channel: { ok: true, text: "" },
        backup: {
          ok: backupReady,
          text: backupReady ? `备线:${cfg.backupModel}` : (cfg.backupEnabled ? "备线未完善" : "未配备线")
        }
      };

      if (lucidDesktopBridge.isProxyActive() && !cfg.apiKey) {
        const proxyRes = await lucidDesktopBridge.testDesktopProxyHealth();
        result.api = proxyRes.success
          ? { ok: true, latencyMs: proxyRes.latencyMs, slow: false, text: `${proxyRes.latencyMs}ms · 桌面代理OK` }
          : { ok: false, text: (proxyRes.error || "桌面代理不可达").slice(0, 38) };
      } else if (cfg.endpoint && cfg.apiKey && cfg.model) {
        const primaryRoute = routeFor(cfg);
        const t = await runSingleModelTest(primaryRoute, cfg.imageDetail, catalogForRoute(primaryRoute, settings));
        if (t.success && t.visionSupported) {
          result.api = {
            ok: true,
            latencyMs: t.latencyMs,
            slow: t.latencyMs > 8500,
            text: `${t.latencyMs}ms · 识图OK`
          };
        } else if (t.success && !t.visionSupported) {
          result.api = { ok: false, text: (t.visionError || "模型未通过识图测试").slice(0, 38) };
        } else {
          result.api = { ok: false, text: (t.error || "连接失败").slice(0, 38) };
        }
      }

      try {
        const ping = await dispatchToActiveTab("PING_READY");
        const modeDesc = ping?.detectedMulti ? "多题页就绪" : (ping?.isExamSite ? "考试宝就绪" : "网页已就绪");
        result.page = { ok: !!(ping && ping.ok), text: modeDesc };
      } catch (_) {
        result.page = { ok: false, text: "请切到考场网页" };
      }

      const targets = [...enabledReceiverUrls(settings)];
      if (settings.resultOutput.pushToMac && settings.isMac) {
        await ensureMacNativeWindowRunning({ showIfHidden: true, syncStatus: false }).catch(() => {});
      }
      if (targets.length) {
        const extensionStatus = buildExtensionStatusPayload(settings);
        const checks = await Promise.all(targets.map(url => pushToExternalReceiver(url, {
          status: "ping", answer: "就绪", qtype: "体检", label: "体检", extensionStatus, timestamp: Date.now()
        })));
        const reachable = checks.filter(check => check.ok).length;
        result.channel = { ok: reachable === targets.length, text: `接收端 ${reachable}/${targets.length} 在线` };
      } else {
        const names = { badge: "角标", page: "浮窗", bookmark: "书签栏" };
        const activeList = settings.resultOutput.displayInExtension
          ? settings.resultOutput.displayChannels.map(ch => names[ch]).filter(Boolean)
          : [];
        result.channel = {
          ok: true,
          text: activeList.length ? `${activeList.join("+")}就绪` : "输出已关闭"
        };
      }

      sendResponse(result);
    })();
    return true;
  }

  if (msg.action === "DISPATCH_TO_ACTIVE_TAB") {
    (async () => {
      try {
        await dispatchToActiveTab(msg.command);
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: err.message || String(err) });
      }
    })();
    return true;
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "EXAM_SOLVE_STREAM") return;

  let activeAbort = null;
  let disconnected = false;
  let abortedByAutoOff = false;
  let started = false;
  let resultCommitted = false;
  let delivery = null;
  let cancelAutoHandle = null;

  const safePost = (data) => {
    if (!disconnected && !abortedByAutoOff) {
      try { port.postMessage(data); } catch (_) {}
    }
  };

  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    disconnected = true;
    if (cancelAutoHandle) activeAutoSolves.delete(cancelAutoHandle);
    if (!resultCommitted) delivery?.cancel();
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  });

  async function runStreamRoute({ routeCfg, systemPrompt, userText, imageDataUrl, imgDetail, mode, isMultiLayout, firstTokenTimeoutMs, totalTimeoutMs, onThinking, onFirstToken, onDelta }) {
    const controller = new AbortController();
    activeAbort = controller;
    let firstChunkReceived = false;
    let timedOutReason = "";

    const totalTimer = setTimeout(() => {
      timedOutReason = "请求总超时";
      controller.abort();
    }, totalTimeoutMs);

    const firstTokenTimer = firstTokenTimeoutMs
      ? setTimeout(() => {
          if (!firstChunkReceived) {
            timedOutReason = `超过 ${Math.round(firstTokenTimeoutMs / 1000)} 秒无首字`;
            controller.abort();
          }
        }, firstTokenTimeoutMs)
      : null;

    const clearTimers = () => {
      clearTimeout(totalTimer);
      if (firstTokenTimer) clearTimeout(firstTokenTimer);
    };

    try {
      const input = {
        systemPrompt,
        text: userText,
        image: imageDataUrl,
        detail: imgDetail,
        stream: true,
        maxTokens: mode === "answer_only" ? (isMultiLayout ? 160 : 64) : 0,
        temperature: 0.05
      };
      let response = await fetchModelChat(routeCfg, input, true, controller.signal);
      if (!response.ok) {
        const errorText = await response.text();
        if (!isParamRejectError(response.status, errorText)) throw new Error(extractErrorMessage(errorText, response.status));
        response = await fetchModelChat(routeCfg, input, false, controller.signal);
        if (!response.ok) throw new Error(extractErrorMessage(await response.text(), response.status));
      }

      const contentType = response.headers.get("content-type")?.toLowerCase() || "";
      if (contentType.includes("application/json")) {
        const json = await response.json();
        const fullText = modelText(json?.choices?.[0]?.message?.content);
        if (!fullText.trim() || json?.error) throw new Error("接口未返回有效内容");
        const finishReason = json.choices?.[0]?.finish_reason;
        if (finishReason && finishReason !== "stop") throw new Error("模型未完成输出");
        firstChunkReceived = true;
        onFirstToken();
        onDelta(fullText);
        return fullText;
      }

      if (!response.body) throw new Error("接口未返回有效内容");
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let fullAccumulated = "";
      let notifiedThinking = false;
      let streamCompleted = false;

      const consumeLine = rawLine => {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) return false;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") return true;
        if (!payload) return false;

        let json;
        try { json = JSON.parse(payload); } catch (_) { return false; }
        const choice = json?.choices?.[0];
        if (json?.error || (choice?.finish_reason && choice.finish_reason !== "stop")) {
          throw new Error("模型未完成输出");
        }
        if (choice?.finish_reason === "stop") streamCompleted = true;
        const deltaObj = choice?.delta || {};
        if ((deltaObj.reasoning_content || deltaObj.reasoning) && !firstChunkReceived && !notifiedThinking) {
          notifiedThinking = true;
          onThinking();
        }
        const delta = modelText(deltaObj.content);
        if (!delta) return false;
        if (!firstChunkReceived && delta.trim()) {
          firstChunkReceived = true;
          if (firstTokenTimer) clearTimeout(firstTokenTimer);
          onFirstToken();
        }
        fullAccumulated += delta;
        if (firstChunkReceived) onDelta(delta);
        return false;
      };

      // 显式完成标记可以先于网络连接关闭，流末尾也可能没有换行。
      try {
        while (true) {
          const { done, value } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          const lines = buffer.split("\n");
          buffer = done ? "" : lines.pop();
          if (lines.some(consumeLine)) {
            streamCompleted = true;
            break;
          }
          if (done) break;
        }
      } finally {
        void reader.cancel().catch(() => {});
      }

      if (!firstChunkReceived || !fullAccumulated.trim()) {
        throw new Error("未收到模型输出，请确认模型支持图片");
      }
      if (!streamCompleted) throw new Error("模型输出中断，请重试。");
      return fullAccumulated;
    } catch (err) {
      if (err.name === "AbortError") {
        if (timedOutReason) throw new Error(timedOutReason);
        throw err;
      }
      throw err;
    } finally {
      clearTimers();
      if (activeAbort === controller) activeAbort = null;
    }
  }

  port.onMessage.addListener(async (msg) => {
    if (msg?.action !== "START_SOLVE" || started || disconnected) return;
    started = true;
    const isAutoTask = msg.isAuto === true;

    let settings;
    try {
      settings = await getFullSettings();
    } catch (_) {
      safePost({ type: "ERROR", error: "无法读取扩展设置，请重试。" });
      return;
    }
    if (disconnected) return;
    if (isAutoTask && !settings.autoRecognizeEnabled) {
      abortedByAutoOff = true;
      try { port.disconnect(); } catch (_) {}
      return;
    }

    if (isAutoTask) {
      cancelAutoHandle = () => {
        if (abortedByAutoOff || resultCommitted) return;
        abortedByAutoOff = true;
        delivery?.cancel();
        if (activeAbort) {
          activeAbort.abort();
          activeAbort = null;
        }
        try { port.postMessage({ type: "CANCELLED" }); } catch (_) {}
        try { port.disconnect(); } catch (_) {}
      };
      activeAutoSolves.add(cancelAutoHandle);
    }

    const cfg = settings.apiConfig;
    const mode = msg.displayMode || settings.displayMode || "answer_only";
    const imgDetail = ["auto", "low", "high"].includes(cfg.imageDetail) ? cfg.imageDetail : "auto";
    const effortShortMap = { none: "关", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高" };

    // 手动框选只识别所选的一道题，其余触发遵循布局设置和页面检测。
    const effectiveLayout = msg.cropSource === "manual" ? "single"
      : settings.questionLayout !== "auto" ? settings.questionLayout : (msg.detectedMulti ? "multi" : "auto");

    const primaryRoute = routeFor(cfg);
    const backupRoute = cfg.backupEnabled ? routeFor(cfg, true) : null;
    const routes = backupRoute ? [primaryRoute, backupRoute] : [primaryRoute];
    if (msg.preferBackup && backupRoute) routes.reverse();
    const isCurrent = () => !disconnected && !abortedByAutoOff;
    const ensureMacTask = settings.resultOutput.pushToMac && settings.isMac
      ? ensureMacNativeWindowRunning({ showIfHidden: true, syncStatus: false }).catch(() => {})
      : null;
    delivery = createDelivery(msg.triggerLabel || "", routes[0].model, isCurrent);
    let deliveryStarted = false;
    const syncDeliverySettings = (changes, area) => {
      if (deliveryStarted && area === "local" && outputKeys.some(key => key in changes)) {
        void getDeliverySettings().then(current => {
          if (isCurrent()) delivery.sync(current);
        }).catch(() => {});
      }
    };
    chrome.storage.onChanged.addListener(syncDeliverySettings);
    const finishDelivery = async result => {
      if (ensureMacTask) await ensureMacTask;
      const current = await getDeliverySettings().catch(() => settings);
      delivery.sync(current, result);
    };

    const toStructuredOptions = (opts) =>
      Array.isArray(opts)
        ? opts
            .map((opt) => {
              if (typeof opt === "string") return { letter: "", text: opt.trim() };
              return {
                letter: String(opt?.letter || "").trim().toUpperCase(),
                text: String(opt?.text || "").trim()
              };
            })
            .filter((o) => o.text)
        : [];

    const toBridgeQuestions = (list) =>
      Array.isArray(list)
        ? list
            .map((q, idx) => ({
              pageNumber: Number.isInteger(q?.pageNumber) ? q.pageNumber : idx + 1,
              type: q?.type ? String(q.type) : undefined,
              stem: String(q?.stem || "").trim(),
              options: toStructuredOptions(q?.options),
              complete: q?.complete !== false
            }))
            .filter((q) => q.stem || q.options.length > 0)
        : [];

    const formatExtractedPreview = (list) => {
      if (!Array.isArray(list) || !list.length) return "";
      const first = list[0];
      const lines = [String(first?.stem || "").trim()];
      for (const opt of Array.isArray(first?.options) ? first.options : []) {
        const txt = String(opt?.text || "").trim();
        if (!txt) continue;
        lines.push(opt?.letter ? `${opt.letter}. ${txt}` : txt);
      }
      return lines.filter(Boolean).join("\n");
    };

    try {
      const tab = port.sender?.tab;
      if (!tab) throw new Error("未找到发起识题的标签页。");

      const solveStartedAt = Date.now();
      const forceModelOverride = msg.forceModelOverride === true || msg.preferBackup === true;
      const effectiveSolveMode = forceModelOverride
        ? "model_only"
        : (["bank_only", "hybrid", "model_only"].includes(msg.solveMode)
            ? msg.solveMode
            : settings.solveMode);

      const extractedList = Array.isArray(msg.extractedQuestions) ? msg.extractedQuestions : [];
      const structuredQuestions = toBridgeQuestions(extractedList);

      // === 阶段 1：本地 + 桌面同步题库优先严检（非 model_only 时执行，0 Token 秒出）===
      let mixedBankReport = null;
      let bankMissDiag = null;
      if (effectiveSolveMode !== "model_only") {
        if (extractedList.length > 0) {
          const bankIndex = await getQuestionBankIndex();
          if (!isCurrent()) return;
          if (bankIndex && bankIndex.total > 0) {
            const bankReport = examQuestionBankMatcher.matchPageQuestions(bankIndex, extractedList, {
              ocrTolerance: true
            });
            if (bankReport.allHit) {
              if (isAutoTask && !(await isAutoRecognizeEnabled())) {
                abortedByAutoOff = true;
                delivery?.cancel();
                return;
              }
              const summary = bankReport.total === 1 && effectiveLayout !== "multi"
                ? examQuestionBankMatcher.buildSingleBankSummary(bankReport.hits[0], mode)
                : examQuestionBankMatcher.buildMultiBankSummary(bankReport, mode);
              const model = "本地题库";
              const timestamp = Date.now();
              const latencyMs = Math.max(1, timestamp - solveStartedAt);
              const reportReqId = crypto.randomUUID();
              resultCommitted = true;
              safePost({ type: "CAPTURED" });
              safePost({ type: "DONE", mode, usedModel: model, usedBackup: false, badgeExtra: "题库", summary });
              refreshAnswerBookmark(undefined, tab.id, summary.answer);
              const latestSettings = await getFullSettings().catch(() => settings);
              await Promise.allSettled([
                showLatestResult(summary, timestamp, model, {
                  source: "bank",
                  latencyMs,
                  reordered: summary.reordered,
                  mappedOptions: summary.mappedOptions,
                  bankName: summary.bankName
                }),
                finishDelivery({
                  ...summary,
                  requestId: reportReqId,
                  status: "done",
                  model,
                  usedBackup: false,
                  extensionStatus: buildExtensionStatusPayload(latestSettings),
                  timestamp
                }),
                saveResult(summary, {
                  timestamp,
                  label: (msg.triggerLabel || "").slice(0, 160),
                  model,
                  source: "bank",
                  usedBackup: false,
                  layout: effectiveLayout,
                  reordered: summary.reordered,
                  mappedOptions: summary.mappedOptions
                }),
                lucidDesktopBridge.reportResult({
                  requestId: reportReqId,
                  status: "done",
                  answer: summary.answer || "",
                  reason: summary.reason || "",
                  questionText: summary.question || "",
                  options: extractedList.length === 1 ? toStructuredOptions(extractedList[0]?.options) : undefined,
                  qtype: summary.qtype || "",
                  resultSource: "bank",
                  displayModel: model,
                  reordered: Boolean(summary.reordered),
                  mappedOptions: Array.isArray(summary.mappedOptions) ? summary.mappedOptions : [],
                  durationMs: latencyMs,
                  timestamp
                })
              ]);
              return;
            }
            if ((effectiveLayout === "multi" || bankReport.total >= 2) && bankReport.anyHit && !bankReport.allHit) {
              mixedBankReport = bankReport;
            }
            const firstMiss = bankReport.misses[0]?.match;
            bankMissDiag = examQuestionBankMatcher.describeMissReason(firstMiss?.reason || "stem_not_found", firstMiss);
          } else {
            bankMissDiag = examQuestionBankMatcher.describeMissReason("empty_index");
          }
        } else {
          bankMissDiag = examQuestionBankMatcher.describeMissReason("empty_stem");
        }
      }

      // === 阶段 2：仅题库模式（bank_only）严格绝不调用大模型 ===
      if (effectiveSolveMode === "bank_only") {
        // 若桌面端在线且本地未命中，允许做一次桌面端纯题库查询（桌面端同样严格绝不调模型）
        if (lucidDesktopBridge.isConnected() && structuredQuestions.length > 0) {
          try {
            const solveReqId = crypto.randomUUID();
            const bankOnlyResp = await lucidDesktopBridge.proxySolve({
              requestId: solveReqId,
              questionText: structuredQuestions.length === 1 ? structuredQuestions[0].stem : undefined,
              options: structuredQuestions.length === 1 ? structuredQuestions[0].options : undefined,
              questions: structuredQuestions,
              layout: effectiveLayout === "multi" || structuredQuestions.length > 1 ? "multi" : "single",
              solveMode: "bank_only",
              forceModel: false
            });
            if (!isCurrent()) return;
            if (bankOnlyResp.source === "bank" && bankOnlyResp.answer) {
              const summary = {
                answer: bankOnlyResp.answer,
                qtype: bankOnlyResp.qtype || "",
                reason: bankOnlyResp.reason || "",
                question: bankOnlyResp.question || formatExtractedPreview(extractedList),
                raw: bankOnlyResp.answer,
                source: "bank",
                reordered: Boolean(bankOnlyResp.reordered),
                mappedOptions: Array.isArray(bankOnlyResp.mappedOptions) ? bankOnlyResp.mappedOptions : [],
                bankName: bankOnlyResp.bankName || "桌面题库"
              };
              const timestamp = Date.now();
              resultCommitted = true;
              safePost({ type: "CAPTURED" });
              safePost({ type: "DONE", mode, usedModel: "本地题库", usedBackup: false, badgeExtra: "题库", summary });
              refreshAnswerBookmark(undefined, tab.id, summary.answer);
              const latestSettings = await getFullSettings().catch(() => settings);
              await Promise.allSettled([
                showLatestResult(summary, timestamp, "本地题库", {
                  source: "bank",
                  latencyMs: bankOnlyResp.latencyMs || (timestamp - solveStartedAt),
                  recordId: bankOnlyResp.recordId || ""
                }),
                finishDelivery({
                  ...summary,
                  requestId: solveReqId,
                  status: "done",
                  model: "本地题库",
                  usedBackup: false,
                  extensionStatus: buildExtensionStatusPayload(latestSettings),
                  timestamp
                }),
                saveResult(summary, {
                  recordId: bankOnlyResp.recordId || undefined,
                  timestamp,
                  label: (msg.triggerLabel || "").slice(0, 160),
                  model: "本地题库",
                  source: "bank",
                  usedBackup: false,
                  layout: effectiveLayout
                })
              ]);
              return;
            }
            if (bankOnlyResp.missReason || bankOnlyResp.missDetail) {
              bankMissDiag = {
                code: bankOnlyResp.missReason || "stem_not_found",
                label: examQuestionBankMatcher.describeMissReason(bankOnlyResp.missReason || "stem_not_found").label,
                detail: bankOnlyResp.missDetail || bankMissDiag?.detail || "桌面与本地题库均未命中"
              };
            }
          } catch (_) {
            // 桌面不可达时仍严格遵守 bank_only 不调模型，返回本地诊断
          }
        }

        const diag = bankMissDiag || examQuestionBankMatcher.describeMissReason("stem_not_found");
        const partialSummary = mixedBankReport
          ? examQuestionBankMatcher.buildMultiBankSummary(mixedBankReport, mode)
          : null;
        const missSummary = {
          answer: partialSummary?.answer || "",
          qtype: partialSummary ? "仅题库部分命中" : "仅题库未命中",
          reason: `仅题库模式（零模型消耗）：${diag.detail}。如需大模型解答，请点击「改用大模型解答此题」。`,
          question: partialSummary?.question || formatExtractedPreview(extractedList),
          raw: partialSummary?.raw || "",
          source: "miss",
          missReason: diag.code,
          missDetail: diag.detail,
          reordered: Boolean(partialSummary?.reordered),
          mappedOptions: Array.isArray(partialSummary?.mappedOptions) ? partialSummary.mappedOptions : [],
          canFallbackModel: true
        };
        const timestamp = Date.now();
        resultCommitted = true;
        safePost({ type: "CAPTURED" });
        safePost({
          type: "MISS",
          mode,
          usedModel: "仅题库模式",
          badgeExtra: "未命中",
          summary: missSummary
        });
        await showLatestResult(missSummary, timestamp, "仅题库模式", {
          source: "miss",
          missReason: diag.code,
          missDetail: diag.detail,
          latencyMs: Math.max(1, timestamp - solveStartedAt)
        });
        return;
      }

      // === 阶段 3：知微桌面端安全代理模式（默认 desktop_proxy，零明文 Key 落浏览器）===
      if (lucidDesktopBridge.isProxyActive()) {
        deliveryStarted = true;
        delivery.sync(settings);
        const statusText = msg.triggerLabel
          ? `${msg.triggerLabel} 桌面代理识题中...`
          : (effectiveSolveMode === "model_only" ? "桌面纯模型识题中..." : "桌面代理识题中...");
        const captured = await captureAndProcessImage(tab, msg.cropInfo, isCurrent, () => {
          safePost({ type: "CAPTURED" });
          safePost({ type: "STATUS", text: statusText });
        });
        if (!isCurrent()) return;
        const singleStructured = structuredQuestions.length === 1 ? structuredQuestions[0] : null;
        const solveReqId = crypto.randomUUID();
        // 严格对齐 packages/protocol/src/index.ts BridgeSolveRequest：透传真实 { letter, text }[] 与多题 questions[]
        const proxyResp = await lucidDesktopBridge.proxySolve({
          requestId: solveReqId,
          imageDataUrl: captured.dataUrl,
          questionText: singleStructured?.stem || undefined,
          options: singleStructured?.options?.length ? singleStructured.options : undefined,
          questions: structuredQuestions.length ? structuredQuestions : undefined,
          layout: effectiveLayout === "multi" || structuredQuestions.length > 1 ? "multi" : "single",
          solveMode: effectiveSolveMode,
          forceModel: effectiveSolveMode === "model_only"
        });
        if (!isCurrent()) return;
        if (isAutoTask && !(await isAutoRecognizeEnabled())) {
          abortedByAutoOff = true;
          delivery?.cancel();
          return;
        }
        const resolvedSource = proxyResp.source || "model";
        const resolvedMissReason = resolvedSource !== "bank"
          ? (proxyResp.missReason || (effectiveSolveMode === "hybrid" ? bankMissDiag?.code : "") || "")
          : "";
        const resolvedMissDetail = resolvedSource !== "bank"
          ? (proxyResp.missDetail || (effectiveSolveMode === "hybrid" ? bankMissDiag?.detail : "") || "")
          : "";
        const normalizedProxyAnswer = normalizeTruncatedAnswer(proxyResp.answer || "");
        const summary = {
          answer: normalizedProxyAnswer,
          qtype: proxyResp.qtype || "",
          reason: proxyResp.reason || "",
          question: proxyResp.question || formatExtractedPreview(extractedList),
          raw: normalizedProxyAnswer,
          source: resolvedSource,
          reordered: Boolean(proxyResp.reordered),
          mappedOptions: Array.isArray(proxyResp.mappedOptions) ? proxyResp.mappedOptions : [],
          bankName: proxyResp.bankName || "",
          missReason: resolvedMissReason,
          missDetail: resolvedMissDetail
        };
        const invalidProxy = resolvedSource === "invalid" || isInvalidOrNonQuestionSummary(summary);
        if (invalidProxy) {
          summary.source = "invalid";
        }
        const model = proxyResp.displayModel || proxyResp.model || "知微桌面端";
        const usedBackup = Boolean(proxyResp.usedBackup);
        const badgeExtra =
          invalidProxy ? "无考题"
          : resolvedSource === "bank" ? "题库"
          : resolvedSource === "hybrid" ? "混合"
          : usedBackup ? "备线" : "模型";
        const timestamp = Date.now();
        resultCommitted = true;
        safePost({ type: "DONE", mode, usedModel: model, usedBackup, badgeExtra, summary });
        if (!invalidProxy) {
          refreshAnswerBookmark(undefined, tab.id, summary.answer);
        }
        const latestSettings = await getFullSettings().catch(() => settings);
        const tasks = [
          showLatestResult(summary, timestamp, model, {
            source: invalidProxy ? "invalid" : resolvedSource,
            usedBackup,
            latencyMs: proxyResp.latencyMs || (timestamp - solveStartedAt),
            recordId: proxyResp.recordId || ""
          }),
          saveResult(summary, {
            recordId: proxyResp.recordId || undefined,
            timestamp,
            label: (msg.triggerLabel || "").slice(0, 160),
            model: model.slice(0, 160),
            source: invalidProxy ? "invalid" : resolvedSource,
            usedBackup,
            layout: effectiveLayout
          })
        ];
        if (!invalidProxy) {
          tasks.push(
            finishDelivery({
              ...summary,
              requestId: solveReqId,
              status: "done",
              model,
              usedBackup,
              extensionStatus: buildExtensionStatusPayload(latestSettings),
              timestamp
            })
          );
        }
        await Promise.allSettled(tasks);
        return;
      }

      const errors = routes.map(route => routeError(route, catalogForRoute(route, settings)));
      if (errors.every(Boolean)) {
        if (lucidDesktopBridge.isProxyModeConfigured()) {
          throw new Error("知微桌面端未运行（当前为桌面代理模式，请启动桌面端或在桌面端切换为完整离线模式）。");
        }
        throw new Error(errors.join(" "));
      }
      deliveryStarted = true;
      delivery.sync(settings);
      const modelLayout = mixedBankReport ? "multi" : effectiveLayout;
      const tierSuffix = primaryRoute.effort ? `[${effortShortMap[primaryRoute.effort] || ""}]` : "";
      const layoutTag = modelLayout === "multi" ? "多题" : "";
      const statusText = msg.triggerLabel
        ? `${msg.triggerLabel}${tierSuffix} 识题中...`
        : `${layoutTag || "识题"}${tierSuffix}...`;

      const captured = await captureAndProcessImage(tab, msg.cropInfo, isCurrent, () => {
        safePost({ type: "CAPTURED" });
        safePost({ type: "STATUS", text: statusText });
      });

      const systemPrompt = buildSystemPrompt(mode, settings.syllabusMode, settings.customPrompt, modelLayout);
      const userText =
        msg.cropSource === "manual"
          ? "以下是用户手动框选的一道考题区域，请精准识别并严格按格式给出答案："
          : modelLayout === "multi"
          ? "以下是同屏包含多道题目的页面截图，请按题号一次性识别并给出所有完整可见题目的答案："
          : "请识别截图中的考试题目并严格按规定格式给出答案：";

      let finalResult = "";
      let usedRoute = routes[0];
      let lastErr = null;

      for (let i = 0; i < routes.length; i++) {
        if (!isCurrent()) return;
        const route = routes[i];
        usedRoute = route;
        const isHighEffort = route.effort === "high" || route.effort === "xhigh";
        const hasFallbackNext = errors.slice(i + 1).some(e => !e);
        const firstTokenTimeoutMs = hasFallbackNext ? (isHighEffort ? 24000 : 12000) : 0;
        const totalTimeoutMs = isHighEffort ? 45000 : 28000;

        if (i > 0 && !errors[i]) {
          const failMsg = `${lastErr?.message || `${routes[i - 1].name}异常`} 切换${route.name}（${route.model}）…`;
          safePost({ type: "STATUS", text: failMsg });
        }

        try {
          if (errors[i]) throw new Error(errors[i]);
          finalResult = await runStreamRoute({
            routeCfg: route,
            systemPrompt,
            userText,
            imageDataUrl: captured.dataUrl,
            imgDetail,
            mode,
            isMultiLayout: modelLayout === "multi",
            firstTokenTimeoutMs,
            totalTimeoutMs,
            onThinking: () => {
              const tText = route.effort ? `思考[${effortShortMap[route.effort]}]...` : "思考中...";
              safePost({ type: "STATUS", text: tText });
            },
            onFirstToken: () => {
              safePost({ type: "CLEAR", mode, usedModel: route.model, usedBackup: route.name === "备线" });
            },
            onDelta: (delta) => {
              safePost({ type: "CHUNK", text: delta, mode });
            }
          });
          lastErr = null;
          break;
        } catch (err) {
          if (!isCurrent() || (err.name === "AbortError" && !err.message)) return;
          lastErr = lastErr ? new Error(`${lastErr.message} ${err.message}`) : err;
        }
      }

      if (lastErr) throw lastErr;
      if (!isCurrent()) return;
      if (isAutoTask && !(await isAutoRecognizeEnabled())) {
        abortedByAutoOff = true;
        delivery?.cancel();
        return;
      }

      let summary = parseAnswerSummary(finalResult);
      let model = usedRoute.model;
      let resultSource = "model";
      let badgeExtra = usedRoute.name === "备线" ? "备线" : "模型";
      if (mixedBankReport) {
        summary = examQuestionBankMatcher.mergeMultiQuestionAnswers(mixedBankReport, summary, mode);
        model = `题库+${usedRoute.model}`;
        resultSource = "hybrid";
        badgeExtra = "混合";
      } else {
        summary.source = "model";
      }
      summary.answer = normalizeTruncatedAnswer(summary.answer || "");
      const invalidDirect = !mixedBankReport && isInvalidOrNonQuestionSummary(summary);
      if (invalidDirect) {
        resultSource = "invalid";
        summary.source = "invalid";
        badgeExtra = "无考题";
      }
      if (effectiveSolveMode === "hybrid" && bankMissDiag) {
        summary.missReason = bankMissDiag.code;
        summary.missDetail = bankMissDiag.detail;
      }
      const usedBackup = usedRoute.name === "备线";
      const timestamp = Date.now();
      const latencyMs = Math.max(1, timestamp - solveStartedAt);
      const reportReqId = crypto.randomUUID();
      resultCommitted = true;
      safePost({ type: "DONE", mode, usedModel: model, usedBackup, badgeExtra, summary });
      if (!invalidDirect) {
        refreshAnswerBookmark(undefined, tab.id, summary.answer);
      }
      const latestSettings = await getFullSettings().catch(() => settings);
      const finalizeTasks = [
        showLatestResult(summary, timestamp, model, {
          source: resultSource,
          usedBackup,
          latencyMs,
          missReason: summary.missReason || "",
          missDetail: summary.missDetail || ""
        }),
        saveResult(summary, {
          timestamp,
          label: (msg.triggerLabel || "").slice(0, 160),
          model: model.slice(0, 160),
          source: resultSource,
          usedBackup,
          layout: effectiveLayout
        })
      ];
      // 非考题/无法作答结果严禁覆写桌面浮窗、手机推送与工具栏（BUG-023）
      if (!invalidDirect) {
        finalizeTasks.push(
          finishDelivery({
            ...summary,
            requestId: reportReqId,
            status: "done",
            model,
            usedBackup,
            extensionStatus: buildExtensionStatusPayload(latestSettings),
            timestamp
          }),
          lucidDesktopBridge.reportResult({
            requestId: reportReqId,
            status: "done",
            answer: summary.answer || "",
            reason: summary.reason || "",
            questionText: summary.question || formatExtractedPreview(extractedList),
            options: extractedList.length === 1 ? toStructuredOptions(extractedList[0]?.options) : undefined,
            qtype: summary.qtype || "",
            resultSource,
            displayModel: model.slice(0, 160),
            reordered: Boolean(summary.reordered),
            mappedOptions: Array.isArray(summary.mappedOptions) ? summary.mappedOptions : [],
            durationMs: latencyMs,
            timestamp
          })
        );
      }
      await Promise.allSettled(finalizeTasks);
    } catch (err) {
      if (disconnected || abortedByAutoOff || err.name === "AbortError") return;
      if (isAutoTask && !(await isAutoRecognizeEnabled())) {
        abortedByAutoOff = true;
        delivery?.cancel();
        return;
      }
      const errMsg = err.message || String(err);
      resultCommitted = true;
      safePost({ type: "CAPTURED" });
      safePost({ type: "ERROR", error: errMsg });
      await finishDelivery({
        status: "error", answer: "识题失败", qtype: "错误", reason: errMsg, timestamp: Date.now()
      });
    } finally {
      if (cancelAutoHandle) activeAutoSolves.delete(cancelAutoHandle);
      chrome.storage.onChanged.removeListener(syncDeliverySettings);
    }
  });
});
