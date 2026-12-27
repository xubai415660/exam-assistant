(() => {
  const { read: readResultOutput, hasChannel: hasOutputChannel } = examOutputSettings;
  const GUARD_SYM = Symbol.for("__ui_viewport_helper_v90_multi__");
  if (window[GUARD_SYM]) return;
  window[GUARD_SYM] = true;

  let contextInvalidated = false;

  function isExtensionContextAlive() {
    if (contextInvalidated) return false;
    try {
      return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      contextInvalidated = true;
      return false;
    }
  }

  function handleInvalidatedContext() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    try {
      stopQuestionObserver();
      stopKeepAliveLoops();
      if (clickSolveTimer) { clearTimeout(clickSolveTimer); clickSolveTimer = null; }
      if (autoHideTimer) { clearTimeout(autoHideTimer); autoHideTimer = null; }
      if (scrollStaleTimer) { clearTimeout(scrollStaleTimer); scrollStaleTimer = null; }
      if (transientHintTimer) { clearTimeout(transientHintTimer); transientHintTimer = null; }
      if (isSelecting) cancelCropSelection?.();
      destroyPageUI();
      closeSolvePort();
      ["mousemove", "mousedown", "keydown", "wheel", "touchstart"].forEach((evt) => {
        window.removeEventListener(evt, markRealActivity, { capture: true });
      });
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("scroll", handleWindowScroll, { capture: true });
      window.removeEventListener("click", handleExamNavClick, { capture: true });
      window.removeEventListener("keydown", handleGlobalKeydown, true);
      window.removeEventListener("keyup", handleGlobalKeyup, true);
      window.removeEventListener("blur", doubleTap.reset);
      window.removeEventListener("compositionstart", doubleTap.reset, true);
      window.removeEventListener("pagehide", handlePageHide);
    } catch (_) {}
  }

  function isContextInvalidError(err) {
    return /Extension context invalidated/i.test(String(err?.message || err || ""));
  }

  function safeSendMessage(payload) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return Promise.resolve(null);
    }
    try {
      const p = chrome.runtime.sendMessage(payload);
      if (p && typeof p.catch === "function") {
        return p.catch((err) => {
          if (isContextInvalidError(err)) handleInvalidatedContext();
          return null;
        });
      }
      return Promise.resolve(p ?? null);
    } catch (err) {
      if (isContextInvalidError(err)) handleInvalidatedContext();
      return Promise.resolve(null);
    }
  }

  function safeStorageGet(keys) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return Promise.resolve({});
    }
    try {
      const p = chrome.storage.local.get(keys);
      if (p && typeof p.catch === "function") {
        return p.catch((err) => {
          if (isContextInvalidError(err)) handleInvalidatedContext();
          return {};
        });
      }
      return Promise.resolve(p || {});
    } catch (err) {
      if (isContextInvalidError(err)) handleInvalidatedContext();
      return Promise.resolve({});
    }
  }

  function safeStorageSet(items) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return Promise.resolve();
    }
    try {
      const p = chrome.storage.local.set(items);
      if (p && typeof p.catch === "function") {
        return p.catch((err) => {
          if (isContextInvalidError(err)) handleInvalidatedContext();
        });
      }
      return Promise.resolve();
    } catch (err) {
      if (isContextInvalidError(err)) handleInvalidatedContext();
      return Promise.resolve();
    }
  }

  function closeSolvePort() {
    if (!currentPort) return;
    const p = currentPort;
    currentPort = null;
    try { p.disconnect(); } catch (_) {}
  }

  function handlePageHide() {
    closeSolvePort();
  }

  const HOST = location.hostname.toLowerCase();
  const IS_EXAM_SITE =
    HOST.includes("zaixiankaoshi.com") || HOST.includes("kaoshibao.com");

  const { defaults: DEFAULT_SHORTCUTS, format: formatShortcut, doubleKey } = examShortcuts;

  const TIER_CYCLE = ["", "none", "minimal", "low", "medium", "high", "xhigh"];
  const TIER_SHORT = { "": "默认", none: "关", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高" };

  // DOM 引用（在非 page 通道如 badge/external 模式下保持完全为空，实现零网页 DOM）
  let hostEl = null;
  let shadow = null;
  let rootWrapEl = null;
  let qaPanelEl = null;
  let directPanelEl = null;
  let fabEl = null;
  let cropOverlayEl = null;
  let cropBoxEl = null;
  let cropSizeEl = null;

  let qaAnswerCardEl = null;
  let qaAnswerValEl = null;
  let qaTypeBadgeEl = null;
  let qaSourcePillEl = null;
  let qaCopyBtnEl = null;
  let qaMapBarEl = null;
  let qaMissBarEl = null;
  let qaFallbackBtnEl = null;
  let qaReasonEl = null;
  let qaQuestionEl = null;
  let qaStatusEl = null;
  let qaIdleTipEl = null;
  let qaShortcutHintEl = null;
  let qaAutoBtnEl = null;
  let qaTierBtnEl = null;
  let qaBackupBtnEl = null;

  let directAnswerEl = null;
  let directSubEl = null;
  let directSourcePillEl = null;
  let directMapBarEl = null;
  let directFallbackBtnEl = null;
  let directCopyBtnEl = null;
  let directAutoBtnEl = null;
  let directTierBtnEl = null;
  let directBackupBtnEl = null;
  let directDotEl = null;
  let idleDotEl = null;

  let isVisible = false;
  let isBossHidden = false;
  let isSelecting = false;
  let isSolving = false;
  let capturePending = false;
  let cancelCropSelection = null;
  let currentPort = null;

  // 配置状态
  let cfgOutput = readResultOutput();
  let outputSettings = {};
  let cfgDisplayMode = "answer_only"; // "answer_only" | "qa"
  let cfgSolveMode = "hybrid"; // "bank_only" | "hybrid" | "model_only"
  let cfgQuestionLayout = "auto"; // "auto" | "single" | "multi"
  let cfgTheme = "auto"; // "auto" | "light" | "footer"
  let cfgOpacity = 72;
  let cfgHoverReveal = false;
  let cfgAutoHideSec = 0;
  let cfgDoubleOption = true;
  let cfgShowFab = true;
  let cfgKeepAlive = true;
  let cfgSmartCrop = true;
  let cfgUseCache = true;
  let cfgExamOnly = false;
  let cfgAutoRecognize = false;
  let cfgClickAutoSolve = true;
  let cfgDetectSwitch = true;
  let cfgAutoSolve = false;
  let cfgMultiScrollAutoSolve = false;
  let cfgReasoningEffort = "";
  let cfgBackupEnabled = false;
  let cfgShortcuts = JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS));
  let savedPositions = {};

  // 会话级答案缓存（P0: 切回旧题或滚回旧位置 0ms 秒出）
  const sessionAnswerCache = new Map();
  let cacheGeneration = 0;
  let lastOutput = { status: "idle" };
  let previousCommittedOutput = null;
  let activeSolveIsAuto = false;
  let lastMultiBatch = [];
  let scrollStartPosition = 0;
  let scrollPositionsByTarget = new WeakMap();
  let activeScrollTarget = null;
  let transientHintTimer = null;
  let lastAutoSolveAt = 0;
  let lastSolvedKey = "";
  let activeSolveKey = "";
  let solveSeq = 0;
  let clickSolveTimer = null;
  let autoHideTimer = null;
  let scrollStaleTimer = null;

  // 随机化保活状态（P0: 消除固定周期特征）
  let lastRealActivity = Date.now();
  let lastSyntheticMoveAt = 0;
  let nextSyntheticGapMs = 7000;
  let lastMouseX = Math.round(window.innerWidth / 2);
  let lastMouseY = Math.round(window.innerHeight / 2);
  let keepAliveWatcher = null;

  // SPA 切题感知
  let questionObserver = null;
  let observerDebounceTimer = null;
  let lastQuestionState = null;

  const shortcutTriggers = new Map();
  const doubleTap = examShortcuts.doubleTap(() => runShortcut("TRIGGER_SOLVE", "doubleTap"));

  function isActiveOnSite() {
    if (document.querySelector('meta[name="exam-assistant-receiver"]')) return false;
    if (cfgExamOnly && !IS_EXAM_SITE) return false;
    return true;
  }

  function isPageUIMode() {
    return hasOutputChannel(cfgOutput, "page");
  }

  function isBadgeMode() {
    return hasOutputChannel(cfgOutput, "badge");
  }

  function isBookmarkMode() {
    return hasOutputChannel(cfgOutput, "bookmark");
  }

  function activeChannelsKey(output = cfgOutput) {
    return output.displayInExtension ? output.displayChannels.join(",") : "external";
  }

  function applyModelSettings(config) {
    cfgReasoningEffort = typeof config?.reasoningEffort === "string" ? config.reasoningEffort : "";
    cfgBackupEnabled = config?.backupEnabled === true && typeof config.backupModel === "string" && !!config.backupModel.trim();
  }

  function clearAnswerCache() {
    ++cacheGeneration;
    sessionAnswerCache.clear();
    lastSolvedKey = "";
    previousCommittedOutput = null;
  }

  function isExamFinishedState() {
    const root = getActiveExamRoot();
    const txt = (root?.innerText || document.body?.innerText || "").slice(0, 1600);
    if (/(交卷成功|考试已结束|考试成绩|本次得分|恭喜您完成|答题报告|重新考试)/.test(txt)) {
      if (!/下\s*一\s*题/.test(txt)) return true;
    }
    return false;
  }

  function isEditableTarget(e) {
    const checkEl = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (tag === "INPUT") {
          const type = (el.type || "text").toLowerCase();
          if (["radio", "checkbox", "button", "submit", "reset"].includes(type)) return false;
        }
        return true;
      }
      return !!el.isContentEditable;
    };
    if (checkEl(document.activeElement)) return true;
    if (e && typeof e.composedPath === "function") {
      const path = e.composedPath();
      for (let i = 0; i < Math.min(path.length, 6); i++) {
        if (checkEl(path[i])) return true;
      }
    }
    return false;
  }

  // === P0: 随机化保活（静止超 12s 后才按 5.5~11.5s 随机微动 1~3px，18s 橙点提醒）===
  function randomKeepAliveGap() {
    return 5500 + Math.floor(Math.random() * 6000);
  }

  function markRealActivity(e) {
    if (!e || e.isTrusted) {
      lastRealActivity = Date.now();
      if (e && typeof e.clientX === "number" && e.clientX > 0) {
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
      }
      updateIdleIndicator();
    }
  }

  ["mousemove", "mousedown", "keydown", "wheel", "touchstart"].forEach((evt) => {
    window.addEventListener(evt, markRealActivity, { passive: true, capture: true });
  });

  function startKeepAliveLoops() {
    stopKeepAliveLoops();
    if (!cfgKeepAlive || !isActiveOnSite()) return;
    nextSyntheticGapMs = randomKeepAliveGap();

    keepAliveWatcher = setInterval(() => {
      if (document.hidden || isExamFinishedState()) return;
      updateIdleIndicator();

      const now = Date.now();
      if (now - lastRealActivity >= 12000 && now - lastSyntheticMoveAt >= nextSyntheticGapMs) {
        lastSyntheticMoveAt = now;
        nextSyntheticGapMs = randomKeepAliveGap();
        const dx = (Math.random() < 0.5 ? -1 : 1) * (1 + Math.floor(Math.random() * 3));
        const dy = Math.floor(Math.random() * 3) - 1;
        const nx = Math.max(4, Math.min(window.innerWidth - 4, lastMouseX + dx));
        const ny = Math.max(4, Math.min(window.innerHeight - 4, lastMouseY + dy));
        try {
          document.dispatchEvent(
            new MouseEvent("mousemove", {
              bubbles: true,
              cancelable: false,
              view: window,
              clientX: nx,
              clientY: ny
            })
          );
        } catch (_) {}
      }
    }, 1000);
  }

  function stopKeepAliveLoops() {
    if (keepAliveWatcher) {
      clearInterval(keepAliveWatcher);
      keepAliveWatcher = null;
    }
  }

  function updateIdleIndicator() {
    const elapsedSec = Math.floor((Date.now() - lastRealActivity) / 1000);
    const isWarn = cfgKeepAlive && elapsedSec >= 18;
    [idleDotEl, directDotEl].forEach((dot) => {
      if (dot) dot.classList.toggle("warn", isWarn);
    });
    if (qaIdleTipEl) {
      qaIdleTipEl.textContent = isWarn
        ? `轻动鼠标 (${elapsedSec}s)`
        : cfgKeepAlive
        ? "随机保活中"
        : "保活关闭";
      qaIdleTipEl.classList.toggle("warn-text", isWarn);
    }
  }

  // === 多平台自动亮度采样（支持考试宝白底、考试宝黑页脚、以及截图类全黑深色刷题平台）===
  function parseRgbColor(cssColor) {
    if (!cssColor) return null;
    const m = cssColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const a = m[4] !== undefined ? parseFloat(m[4]) : 1;
    if (a < 0.15) return null; // 透明层继续向上找
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }

  function isDarkRgb(rgb) {
    if (!rgb) return false;
    const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    return lum < 128;
  }

  function detectSurfaceIsDarkAtPoint(x, y) {
    try {
      const stack = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
      for (const el of stack) {
        if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
        const rgb = parseRgbColor(getComputedStyle(el).backgroundColor);
        if (rgb) return isDarkRgb(rgb);
      }
      const bodyRgb = parseRgbColor(getComputedStyle(document.body).backgroundColor);
      if (bodyRgb) return isDarkRgb(bodyRgb);
      const htmlRgb = parseRgbColor(getComputedStyle(document.documentElement).backgroundColor);
      if (htmlRgb) return isDarkRgb(htmlRgb);
    } catch (_) {}
    return y >= window.innerHeight - 84;
  }

  // === 多平台题型与同屏多题智能感知（兼容考试宝、面试鸭与新版 Ant Design 弹窗单题页）===
  const STATIC_LINE_NOISE =
    /^(考试宝|kaoshibao\.com|学员专用|开始测试|开始考试|开始答题|单选题|多选题|判断题|姓名|学员|答题卡|字号|字号调节|交\s*卷|上\s*一\s*题|下\s*一\s*题|提交试卷|参考说明|推荐答案|测试一下|面试问答|开始面试|标记本题|取消标记|已标记|当前)$|(考试题数|考试时间|满分[：:]|及格分[：:]|共\s*\d+\s*题|Copyright|All\s*Rights\s*Reserved|ICP备|巨闲网络|倒计时|剩余时间|无操作|强制交卷|切屏|A较小|A正常|A较大)/i;
  const QUESTION_COUNTER_RE = /(?:^|[\s第(\[（【])(\d{1,3})\s*\/\s*(\d{1,3})(?=\s*(?:题|[、.．:：)\]）】\s]|$))/;
  const EXAM_OVERLAY_CUE_RE = /(?:上\s*一\s*题|下\s*一\s*题|答题卡|交\s*卷|标记本题|第\s*\d{1,3}\s*\/\s*\d{1,3}\s*题)/;

  // 优先定位顶层可见的考试弹窗/抽屉（如 Ant Design Drawer/Modal Portal），避免读取到底层背景页。
  function getActiveExamRoot() {
    try {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      const candidates = new Set(document.querySelectorAll(
        '.ant-drawer-content, .ant-modal-content, [role="dialog"], [aria-modal="true"], .el-dialog, .el-drawer'
      ));
      for (const child of document.body?.children || []) {
        if (child !== hostEl && getComputedStyle(child).position === "fixed") candidates.add(child);
      }
      let best = null;
      let bestScore = -1;
      for (const el of candidates) {
        if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") < 0.1) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 360 || r.height < 260 || r.bottom <= 20 || r.top >= vh - 20 || r.right <= 20 || r.left >= vw - 20) continue;
        const txt = (el.innerText || "").trim();
        if (txt.length < 20) continue;
        const hasExamCue = EXAM_OVERLAY_CUE_RE.test(txt);
        const areaRatio = (r.width * r.height) / Math.max(1, vw * vh);
        if (!hasExamCue && areaRatio < 0.35) continue;
        const score = (hasExamCue ? 10 : 0) + areaRatio;
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
      if (best) return best;
    } catch (_) {}
    return document.querySelector("main, #app, .app-main, .exam-main") || document.body;
  }

  const SECTION_HEADER_RE = /^(?:[一二三四五六七八九十]+|\d{1,2})\s*[、.．]\s*(?:单项选择题|多项选择题|单选题|多选题|判断题|是非题)(?:\s*[（(][^）)]*[）)])?\s*$/;

  function detectVisibleMultiQuestions() {
    // 扫描当前可视区域内独立的编号题干（如 "1. 关于Vue中的slot..."、"2. 关于具名插槽..."、"3. 关于slot的默认内容..."）
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const seenNums = new Set();
    const visibleStems = [];
    const scanRoot = getActiveExamRoot() || document.body || document.documentElement;

    try {
      const walker = document.createTreeWalker(scanRoot, NodeFilter.SHOW_TEXT);
      let node;
      let checked = 0;
      while ((node = walker.nextNode()) && checked < 1200) {
        checked++;
        const txt = (node.nodeValue || "").replace(/\s+/g, " ").trim();
        if (txt.length < 7 || txt.length > 260) continue;
        if (SECTION_HEADER_RE.test(txt)) continue;
        const m = txt.match(/^(\d{1,3})\s*[\.、．]\s*(.{4,})/);
        if (!m) continue;
        const qNum = parseInt(m[1], 10);
        if (qNum < 1 || qNum > 200 || seenNums.has(qNum)) continue;
        // 排除 "1.0" 等小数或纯版本号
        if (/^\d+\.\d+/.test(txt)) continue;

        const el = node.parentElement;
        if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 100 || r.height < 12 || r.bottom < 10 || r.top > vh - 10 || r.left > vw) continue;

        seenNums.add(qNum);
        visibleStems.push({ num: qNum, text: txt.slice(0, 60), top: Math.round(r.top) });
        if (visibleStems.length >= 8) break;
      }
    } catch (_) {}

    // 兜底：若题号 "1." 与题干被拆在不同 <span> 内，补扫块级元素合并文本
    if (visibleStems.length < 2) {
      try {
        const blocks = scanRoot.querySelectorAll("h1, h2, h3, h4, h5, p, div, li, dt");
        const limit = Math.min(blocks.length, 450);
        for (let i = 0; i < limit; i++) {
          const el = blocks[i];
          if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
          if (el.childElementCount > 4) continue;
          const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
          if (txt.length < 7 || txt.length > 240) continue;
          if (SECTION_HEADER_RE.test(txt)) continue;
          const m = txt.match(/^(\d{1,3})\s*[\.、．]\s*(.{4,})/);
          if (!m || /^\d+\.\d+/.test(txt)) continue;
          const qNum = parseInt(m[1], 10);
          if (qNum < 1 || qNum > 200 || seenNums.has(qNum)) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 100 || r.height < 12 || r.height > 140 || r.bottom < 10 || r.top > vh - 10 || r.left > vw) continue;
          seenNums.add(qNum);
          visibleStems.push({ num: qNum, text: txt.slice(0, 60), top: Math.round(r.top) });
          if (visibleStems.length >= 8) break;
        }
      } catch (_) {}
    }

    visibleStems.sort((a, b) => a.top - b.top);
    return visibleStems;
  }

  function extractQuestionState() {
    const cleanLine = (str) =>
      (str || "")
        .replace(/\d{1,2}\s*[:：]\s*\d{2}(?:\s*[:：]\s*\d{2})?/g, "")
        .replace(/\b\d+\s*秒\b/g, "")
        .replace(/\s+/g, " ")
        .trim();

    let index = null;
    let total = null;
    let stem = "";
    let isMultiVisible = false;

    const root = getActiveExamRoot();
    const rawText = root ? (root.innerText || "") : "";
    const allLines = rawText
      .split("\n")
      .map((l) => cleanLine(l))
      .filter((l) => l.length > 0);

    // 1. 优先匹配单题格式（如考试宝 "18/40、题干..." 或新版 "第 1 / 50 题（2分）"）
    for (let i = 0; i < allLines.length; i++) {
      const line = allLines[i];
      if (STATIC_LINE_NOISE.test(line)) continue;
      const m = line.match(QUESTION_COUNTER_RE);
      if (m) {
        const idxNum = parseInt(m[1], 10);
        const totNum = parseInt(m[2], 10);
        if (idxNum >= 1 && totNum >= 2 && idxNum <= totNum && totNum <= 500) {
          index = idxNum;
          total = totNum;
          const tail = line.slice(m.index).trim();
          const extras = [tail];
          for (let j = i + 1; j < Math.min(allLines.length, i + 10); j++) {
            const nl = allLines[j];
            if (STATIC_LINE_NOISE.test(nl) || /^\d{1,3}$/.test(nl) || /^[A-D]$/.test(nl)) continue;
            extras.push(nl);
            if (extras.join(" ").length >= 140) break;
          }
          stem = extras.join(" | ").slice(0, 180);
          break;
        }
      }
    }

    // 2. 若未命中单题 N/M，检测是否为同屏多题滚动列表（如截图里的 1. / 2. / 3.）
    if (!stem) {
      const multi = detectVisibleMultiQuestions();
      if (multi.length >= 2) {
        isMultiVisible = true;
        const nums = multi.map((q) => q.num).join(",");
        stem = multi.map((q) => q.text).join(" | ").slice(0, 180);
        // 加入可视题号集合作为缓存键（滚动到下一屏 4,5,6 时缓存键自动变化）
        const key = `multi:${nums}|${multi.map(q => q.text).join("|")}`;
        return { index: multi[0].num, total: null, stem, key, isMultiVisible: true, multiNums: multi.map((q) => q.num) };
      } else if (multi.length === 1) {
        index = multi[0].num;
        stem = multi[0].text;
      }
    }

    // 3. 通用兜底
    if (!stem) {
      const dynamicLines = allLines.filter((l) => {
        if (l.length < 4 || /^\d{1,3}$/.test(l) || /^[A-D]$/.test(l)) return false;
        if (/^[一二三四五六七八九十]+、/.test(l)) return false;
        if (STATIC_LINE_NOISE.test(l)) return false;
        return true;
      });
      stem = dynamicLines.slice(0, 5).join(" | ").slice(0, 180);
    }

    const scrollBucket = Math.round(window.scrollY / 260);
    const key =
      index !== null && total !== null
        ? `${index}/${total}|${stem}`
        : `${scrollBucket}|${stem}`;
    return { index, total, stem, key, isMultiVisible, multiNums: [] };
  }

  function hasQuestionChanged(prev, next) {
    if (!next || !next.key || !prev || !prev.key) return false;
    if (prev.isMultiVisible !== next.isMultiVisible) return true;
    if (prev.isMultiVisible) return prev.key !== next.key;
    if (prev.index !== null && next.index !== null && prev.index !== next.index) return true;
    if (prev.key === next.key) return false;
    if (prev.stem && next.stem) {
      const a = prev.stem.slice(0, 100);
      const b = next.stem.slice(0, 100);
      if (a === b) return false;
      const setA = new Set(a);
      const setB = new Set(b);
      let inter = 0;
      for (const ch of setA) if (setB.has(ch)) inter++;
      return inter / Math.max(1, Math.min(setA.size, setB.size)) < 0.82;
    }
    return true;
  }

  // === P0: 智能主答题区自动裁剪（仅单题页启用，同屏多题页自动保留完整可视区！）===
  function findQuestionCounterElement(scanRoot, vh) {
    // 1. 先查单文本节点
    const walker = document.createTreeWalker(scanRoot, NodeFilter.SHOW_TEXT);
    let node;
    let checked = 0;
    while ((node = walker.nextNode()) && checked < 1200) {
      checked++;
      const val = (node.nodeValue || "").trim();
      if (val.length < 3 || val.length > 260) continue;
      if (!QUESTION_COUNTER_RE.test(val)) continue;
      const p = node.parentElement;
      if (!p || (hostEl && (p === hostEl || hostEl.contains(p)))) continue;
      const r = p.getBoundingClientRect();
      if (r.width >= 30 && r.height >= 12 && r.top >= 0 && r.top < vh * 0.75) {
        return p;
      }
    }
    // 2. 兜底查被 React 拆成多个子节点的题号标签（如 <span>第 <span>1</span> / <span>50</span> 题</span>）
    const candidates = scanRoot.querySelectorAll("span, div, p, h1, h2, h3, h4, header");
    const limit = Math.min(candidates.length, 450);
    for (let i = 0; i < limit; i++) {
      const el = candidates[i];
      if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
      if (el.childElementCount > 6) continue;
      const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (txt.length < 3 || txt.length > 120) continue;
      if (!QUESTION_COUNTER_RE.test(txt)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 30 && r.height >= 12 && r.height <= 90 && r.top >= 0 && r.top < vh * 0.75) {
        return el;
      }
    }
    return null;
  }

  function detectMainQuestionCardRect(snapState) {
    if (!cfgSmartCrop) return null;
    if (snapState && snapState.isMultiVisible) return null; // 多题同屏不裁，确保全部题目入镜
    if (cfgQuestionLayout === "multi") return null;

    try {
      const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
      const vh = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
      if (vw < 420 || vh < 280) return null;

      const scanRoot = getActiveExamRoot() || document.body || document.documentElement;
      const stemEl = findQuestionCounterElement(scanRoot, vh);
      if (!stemEl) return null;

      let bestRect = null;
      let cur = stemEl.parentElement;
      for (let d = 0; d < 10 && cur && cur !== document.body && cur !== document.documentElement; d++) {
        const r = cur.getBoundingClientRect();
        const txt = cur.innerText || "";
        const compact = txt.replace(/\s+/g, "");
        // 要求候选容器同时包含至少 A/B 选项（或判断题对/错），避免只裁到标题栏或按钮栏触发「滚屏重识」。
        const hasOptionAB = /(?:^|\n)\s*A(?:[\s、.．]|$)/.test(txt) && /(?:^|\n)\s*B(?:[\s、.．]|$)/.test(txt);
        const hasJudgeAB = /(?:^|\n)\s*(?:正确|对)(?:\s|$)/.test(txt) && /(?:^|\n)\s*(?:错误|错)(?:\s|$)/.test(txt);
        const hasOptions = hasOptionAB || hasJudgeAB;
        const includesAnswerSheet = compact.includes("答题卡") || (compact.includes("交卷") && compact.includes("字号"));
        if (!includesAnswerSheet && hasOptions && r.width >= 340 && r.width <= vw * 0.86 && r.height >= 180 && r.height <= vh * 0.94) {
          bestRect = r;
        }
        if (cur === scanRoot) break;
        cur = cur.parentElement;
      }
      if (!bestRect) return null;

      const pad = 14;
      const x = Math.max(0, Math.round(bestRect.left - pad));
      const y = Math.max(0, Math.round(bestRect.top - pad));
      const right = Math.min(vw, Math.round(bestRect.right + pad));
      const bottom = Math.min(vh, Math.round(bestRect.bottom + pad));
      const width = right - x;
      const height = bottom - y;
      if (width >= 300 && height >= 160) {
        return { x, y, width, height, viewportWidth: vw, viewportHeight: vh };
      }
    } catch (_) {}
    return null;
  }

  // === 通用页面题目结构抽取（供本地题库优先匹配，覆盖单题页、同屏多题页、2×2双列网格与手动框选）===
  const JUDGE_OPTION_RE = /^(?:[A-Fa-f]\s*(?:[.、．:：)）]\s*|\s+))?(?:正确|错误|对|错|是的?|否|真|假|√|✓|✔|×|✕|✖|✗|true|false|yes|no)$/i;
  const TYPE_TAG_ONLY_RE = /^(?:[\[【(（]\s*)?(?:单项选择题|多项选择题|单选题|多选题|判断题|是非题)(?:\s*[\]】)）])?$/;
  const LEADING_TYPE_PREFIX_RE = /^(?:(?:第\s*)?\d{1,3}\s*(?:\/\s*\d{1,3})?\s*(?:题\s*)?[.、．:：)）]?\s*)?(?:[\[【(（]\s*)?(单项选择题|多项选择题|单选题|多选题|判断题|是非题)(?:\s*[\]】)）]|\s*[:：、.．])/;
  const OPTION_LINE_RE = /^([A-Fa-f])\s*(?:[.、．:：)）]\s*|\s+)(.+)$/;
  const FONT_SIZE_BTN_RE = /^A(?:较小|正常|较大)$/;
  const INTERACTIVE_CHOICE_SELECTOR = "button, label, [role='radio'], [role='checkbox'], [role='option'], [role='button'], .ant-radio-wrapper, .ant-checkbox-wrapper, .el-radio, .el-checkbox";
  const SEMANTIC_OPTION_SELECTOR = [
    "label",
    "[role='radio']",
    "[role='checkbox']",
    "[role='option']",
    ".ant-radio-wrapper",
    ".ant-checkbox-wrapper",
    ".el-radio",
    ".el-checkbox",
    "[class*='option-item']",
    "[class*='choice-item']",
    "[class*='answer-item']",
    "[class*='select-item']",
    "[data-option]",
    "[data-choice]"
  ].join(", ");

  function normalizeExtractedType(raw) {
    const clean = String(raw || "").replace(/\s+/g, "");
    if (/单选/.test(clean)) return "单选题";
    if (/多选/.test(clean)) return "多选题";
    if (/判断|是非/.test(clean)) return "判断题";
    return "";
  }

  function isWatermarkOrHiddenElement(el, scanRoot) {
    if (!el || el.nodeType !== 1) return true;
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE" || tag === "SVG") return true;
    let cur = el;
    for (let depth = 0; depth < 10 && cur && cur.nodeType === 1; depth++) {
      if (cur.getAttribute("aria-hidden") === "true") return true;
      const style = getComputedStyle(cur);
      if (style.display === "none" || style.visibility === "hidden") return true;
      const opacity = parseFloat(style.opacity || "1");
      if (Number.isFinite(opacity) && opacity < 0.25) return true;
      if (style.pointerEvents === "none" && style.transform && style.transform !== "none" && style.transform.includes("matrix")) {
        return true;
      }
      if (cur === scanRoot || cur === document.body) break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isExcludedSidebarOrNav(el, scanRoot) {
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    let cur = el;
    for (let depth = 0; depth < 5 && cur && cur !== scanRoot && cur !== document.body; depth++) {
      const txt = (cur.innerText || "").replace(/\s+/g, "");
      if (txt.length > 0 && txt.length < 480) {
        const hasMainNav = txt.includes("上一题") || txt.includes("下一题");
        if (txt.includes("上一题") && txt.includes("下一题") && txt.length < 20) return true;
        if (!hasMainNav && txt.includes("字号调节") && txt.includes("A正常") && txt.length < 60) return true;
        if (!hasMainNav && txt.includes("剩余时间") && /\d{1,2}:\d{2}/.test(txt) && txt.length < 40) return true;
        if (!hasMainNav && txt.includes("答题卡") && /(?:单选题|多选题|判断题|\d{1,2}\d{1,2}\d{1,2})/.test(txt)) {
          const rect = cur.getBoundingClientRect();
          if (rect.width > 0 && rect.width <= vw * 0.45) return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function collectVisibleTextLines(scanRoot, cropBounds) {
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const lines = [];
    const seen = new Set();

    const intersectsBounds = (rect) => {
      if (rect.width < 2 || rect.height < 2) return false;
      if (rect.bottom < 0 || rect.top > vh + 96 || rect.right < 0 || rect.left > vw + 24) return false;
      if (!cropBounds) return true;
      const pad = 8;
      return !(
        rect.right < cropBounds.x - pad ||
        rect.left > cropBounds.x + cropBounds.width + pad ||
        rect.bottom < cropBounds.y - pad ||
        rect.top > cropBounds.y + cropBounds.height + pad
      );
    };

    try {
      const walker = document.createTreeWalker(scanRoot, NodeFilter.SHOW_TEXT);
      let node;
      let checked = 0;
      const rawSegments = [];
      while ((node = walker.nextNode()) && checked < 2400) {
        checked++;
        const val = (node.nodeValue || "").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
        if (!val) continue;
        const el = node.parentElement;
        if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
        if (isWatermarkOrHiddenElement(el, scanRoot)) continue;
        if (isExcludedSidebarOrNav(el, scanRoot)) continue;

        let rect;
        try {
          const range = document.createRange();
          range.selectNodeContents(node);
          rect = range.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) rect = el.getBoundingClientRect();
        } catch (_) {
          rect = el.getBoundingClientRect();
        }
        if (!intersectsBounds(rect)) continue;
        rawSegments.push({
          text: val,
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          el
        });
      }

      // 先按纵向中心排序并聚类为视觉行（兼容 align-items: center/flex-start/flex-end 的多行折行选项），
      // 每行内严格按 left 从左到右排序，再合并相邻片段；同时防止并排按钮/单选框被误拼成同一行。
      const getChoiceControl = (el) => {
        try { return el && typeof el.closest === "function" ? el.closest(INTERACTIVE_CHOICE_SELECTOR) : null; } catch (_) { return null; }
      };
      rawSegments.sort((a, b) => {
        const aMid = (a.top + a.bottom) / 2;
        const bMid = (b.top + b.bottom) / 2;
        return aMid - bMid || a.left - b.left;
      });
      const visualRows = [];
      for (const seg of rawSegments) {
        const segMid = (seg.top + seg.bottom) / 2;
        const segH = Math.max(1, seg.bottom - seg.top);
        let matchedRow = null;
        for (let i = visualRows.length - 1; i >= 0; i--) {
          const row = visualRows[i];
          const rowMid = (row.top + row.bottom) / 2;
          const rowH = Math.max(1, row.bottom - row.top);
          const overlap = Math.min(row.bottom, seg.bottom) - Math.max(row.top, seg.top);
          if (Math.abs(rowMid - segMid) <= 10 || overlap >= Math.min(rowH, segH) * 0.55) {
            matchedRow = row;
            break;
          }
          if (seg.top > row.bottom + 14) break;
        }
        if (matchedRow) {
          matchedRow.items.push(seg);
          matchedRow.top = Math.min(matchedRow.top, seg.top);
          matchedRow.bottom = Math.max(matchedRow.bottom, seg.bottom);
        } else {
          visualRows.push({ top: seg.top, bottom: seg.bottom, items: [seg] });
        }
      }
      const grouped = [];
      for (const row of visualRows) {
        row.items.sort((a, b) => a.left - b.left || a.top - b.top);
        const rowGrouped = [];
        for (const seg of row.items) {
          const prev = rowGrouped[rowGrouped.length - 1];
          const maxGap = prev && /^[A-Fa-f][.、．:：)）]?$/.test(prev.text) ? 64 : 36;
          const isShortPair = prev && seg.left >= prev.right - 6 && seg.left - prev.right <= maxGap;
          const prevCtrl = prev ? getChoiceControl(prev.el) : null;
          const segCtrl = getChoiceControl(seg.el);
          const distinctControls = (prevCtrl || segCtrl) && prevCtrl !== segCtrl;
          const startsNewOption = OPTION_LINE_RE.test(seg.text) || /^[A-Fa-f]$/.test(seg.text);
          const adjacentJudgeTokens = prev && JUDGE_OPTION_RE.test(prev.text) && JUDGE_OPTION_RE.test(seg.text);
          const canMerge = prev && !distinctControls && !startsNewOption && !adjacentJudgeTokens && (prev.el === seg.el || isShortPair);
          if (canMerge) {
            const sep = /^[A-Fa-f]$/.test(prev.text) ? " " : (/[A-Za-z0-9]$/.test(prev.text) && /^[A-Za-z0-9]/.test(seg.text) ? " " : "");
            prev.text = `${prev.text}${sep}${seg.text}`.replace(/\s+/g, " ").trim();
            prev.right = Math.max(prev.right, seg.right);
            prev.top = Math.min(prev.top, seg.top);
            prev.bottom = Math.max(prev.bottom, seg.bottom);
          } else {
            rowGrouped.push({ ...seg });
          }
        }
        grouped.push(...rowGrouped);
      }

      for (const item of grouped) {
        const key = `${Math.round(item.top)}|${item.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push({ text: item.text, top: item.top, bottom: item.bottom, left: item.left, el: item.el });
      }
    } catch (_) {}

    return lines;
  }

  // 优先按语义选项 DOM 容器成组提取真实字母（A–F）与正文，根治双列/2×2 网格选项乱序串行问题
  function parseOptionFromElementText(rawText) {
    const clean = String(rawText || "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean || FONT_SIZE_BTN_RE.test(clean) || clean.length > 420) return null;

    const optMatch = clean.match(OPTION_LINE_RE);
    if (optMatch) {
      const letter = optMatch[1].toUpperCase();
      const text = optMatch[2].trim();
      if (text && !FONT_SIZE_BTN_RE.test(`${letter}${text}`)) {
        return { letter, text };
      }
    }

    if (JUDGE_OPTION_RE.test(clean)) {
      const letterMatch = clean.match(/^([A-Fa-f])\s*(?:[.、．:：)）]\s*|\s+)/);
      const text = clean.replace(/^([A-Fa-f])\s*(?:[.、．:：)）]\s*|\s+)/, "").trim();
      if (text) {
        return { letter: letterMatch ? letterMatch[1].toUpperCase() : "", text };
      }
    }
    return null;
  }

  function extractSemanticContainerOptions(scanRoot, cropBounds) {
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const candidates = [];
    try {
      const nodes = [...scanRoot.querySelectorAll(SEMANTIC_OPTION_SELECTOR)];
      const filtered = [];
      for (const el of nodes) {
        if (!el || (hostEl && (el === hostEl || hostEl.contains(el)))) continue;
        if (isWatermarkOrHiddenElement(el, scanRoot) || isExcludedSidebarOrNav(el, scanRoot)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) continue;
        if (rect.bottom < 0 || rect.top > vh + 110 || rect.right < 0 || rect.left > vw + 24) continue;
        if (cropBounds) {
          const pad = 10;
          const outOfCrop =
            rect.right < cropBounds.x - pad ||
            rect.left > cropBounds.x + cropBounds.width + pad ||
            rect.bottom < cropBounds.y - pad ||
            rect.top > cropBounds.y + cropBounds.height + pad;
          if (outOfCrop) continue;
        }
        filtered.push({ el, rect });
      }

      // 去除外层包裹其他候选选项节点的容器，确保每个选项只提取一次
      const leafNodes = filtered.filter(
        ({ el }) => !filtered.some(other => other.el !== el && el.contains(other.el))
      );

      for (const { el, rect } of leafNodes) {
        // 先检查是否通过 data-option / data-value / input[value] 标注了真实字母
        let attrLetter = "";
        const dataLetter = (
          el.getAttribute("data-option") ||
          el.getAttribute("data-choice") ||
          el.querySelector("input[type='radio'], input[type='checkbox']")?.getAttribute("value") ||
          ""
        ).trim().toUpperCase();
        if (/^[A-F]$/.test(dataLetter)) attrLetter = dataLetter;

        const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        let parsed = parseOptionFromElementText(text);
        if (!parsed && attrLetter && text && text.length <= 420 && !FONT_SIZE_BTN_RE.test(text)) {
          parsed = { letter: attrLetter, text };
        }
        if (!parsed) continue;
        candidates.push({
          letter: parsed.letter || attrLetter,
          text: parsed.text,
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          el
        });
      }
    } catch (_) {}

    if (candidates.length < 2 || candidates.length > 6) return null;

    // 校验全部带字母且无重复，或者恰好为 2 个判断题选项
    const labeled = candidates.filter(c => c.letter);
    const uniqueLetters = new Set(labeled.map(c => c.letter));
    const allLabeledUnique = labeled.length === candidates.length && uniqueLetters.size === candidates.length;
    const allJudgePair = candidates.length === 2 && candidates.every(c => JUDGE_OPTION_RE.test(c.text));
    if (!allLabeledUnique && !allJudgePair) return null;

    // 按视觉阅读序（行优先，同行从左到右）或字母本身稳定排序，绝不覆盖真实 letter
    candidates.sort((a, b) => (Math.abs(a.top - b.top) <= 14 ? a.left - b.left : a.top - b.top));
    return candidates;
  }

  function parseQuestionFromLines(rawLines, fallbackNumber = null, inheritedType = "", semanticOptions = null) {
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    let detectedType = inheritedType || "";
    let pageNumber = fallbackNumber;
    const stemParts = [];
    const options = [];
    let pendingLetter = "";
    let optionsStarted = false;
    let lastOptionBottom = 0;

    // 优先使用语义容器提取到的无串行选项（仅提取题干行，彻底隔绝双列/网格干扰）
    if (Array.isArray(semanticOptions) && semanticOptions.length >= 2) {
      const optionEls = semanticOptions.map(o => o.el).filter(Boolean);
      const minOptTop = Math.min(...semanticOptions.map(o => o.top));
      for (const lineObj of rawLines) {
        if (lineObj.el && optionEls.some(oEl => oEl === lineObj.el || oEl.contains(lineObj.el))) continue;
        const text = (lineObj.text || "").trim();
        if (!text || FONT_SIZE_BTN_RE.test(text)) continue;
        if (TYPE_TAG_ONLY_RE.test(text)) {
          const t = normalizeExtractedType(text);
          if (t) detectedType = t;
          continue;
        }
        if (QUESTION_COUNTER_RE.test(text) && text.length <= 40) {
          const cm = text.match(QUESTION_COUNTER_RE);
          if (cm && pageNumber === null) pageNumber = parseInt(cm[1], 10);
          const inlineT = normalizeExtractedType(text);
          if (inlineT && !detectedType) detectedType = inlineT;
          continue;
        }
        if (/^(?:上一题|下一题|交\s*卷|提交试卷|标记本题|取消标记|已标记|字号调节|答题卡|学员|姓名|剩余时间)$/.test(text.replace(/\s+/g, ""))) {
          continue;
        }
        if (STATIC_LINE_NOISE.test(text) || /^\d{1,3}$/.test(text)) continue;
        if (lineObj.top <= minOptTop + 10) {
          const leadMatch = text.match(LEADING_TYPE_PREFIX_RE);
          if (leadMatch) detectedType = normalizeExtractedType(leadMatch[1]) || detectedType;
          stemParts.push(text);
        }
      }
      const stem = stemParts.join(" ").replace(/\s+/g, " ").trim();
      if (stem) {
        const cleanOpts = semanticOptions.map(o => ({ letter: o.letter, text: o.text }));
        const maxBottom = Math.max(...semanticOptions.map(o => o.bottom));
        const allTopVisible = semanticOptions.every(o => o.top < vh + 16);
        const complete = maxBottom <= vh + 110 || (allTopVisible && cleanOpts.length >= 2);
        return {
          pageNumber: Number.isInteger(pageNumber) ? pageNumber : null,
          type: detectedType,
          stem,
          options: cleanOpts,
          complete
        };
      }
    }

    for (let i = 0; i < rawLines.length; i++) {
      const lineObj = rawLines[i];
      const text = (lineObj.text || "").trim();
      if (!text || FONT_SIZE_BTN_RE.test(text)) continue;

      if (TYPE_TAG_ONLY_RE.test(text)) {
        const t = normalizeExtractedType(text);
        if (t && !optionsStarted) detectedType = t;
        continue;
      }

      if (QUESTION_COUNTER_RE.test(text) && text.length <= 40) {
        const cm = text.match(QUESTION_COUNTER_RE);
        if (cm && pageNumber === null) pageNumber = parseInt(cm[1], 10);
        const inlineT = normalizeExtractedType(text);
        if (inlineT && !detectedType) detectedType = inlineT;
        continue;
      }

      // 优先承接拆行独立字母后的选项正文（支持 A–F，避免把 HTTP 200 等纯数字选项当成噪音跳过）
      if (pendingLetter && !/^[A-Fa-f]$/.test(text) && !OPTION_LINE_RE.test(text)) {
        options.push({ letter: pendingLetter, text });
        lastOptionBottom = lineObj.bottom;
        pendingLetter = "";
        optionsStarted = true;
        continue;
      }

      if (/^(?:上一题|下一题|交\s*卷|提交试卷|标记本题|取消标记|已标记|字号调节|答题卡|学员|姓名|剩余时间)$/.test(text.replace(/\s+/g, ""))) {
        continue;
      }
      if (STATIC_LINE_NOISE.test(text) && !OPTION_LINE_RE.test(text) && !JUDGE_OPTION_RE.test(text)) {
        continue;
      }
      if (/^\d{1,3}$/.test(text)) continue;

      // 独立选项字母行（如圆圈 A–F 与正文折成两行）
      if (/^[A-Fa-f]$/.test(text)) {
        pendingLetter = text.toUpperCase();
        optionsStarted = true;
        continue;
      }

      const optMatch = text.match(OPTION_LINE_RE);
      if (optMatch) {
        const letter = optMatch[1].toUpperCase();
        const optText = optMatch[2].trim();
        if (optText && !FONT_SIZE_BTN_RE.test(`${letter}${optText}`)) {
          options.push({ letter, text: optText });
          lastOptionBottom = lineObj.bottom;
          pendingLetter = "";
          optionsStarted = true;
          continue;
        }
      }

      if (JUDGE_OPTION_RE.test(text) && (stemParts.length > 0 || optionsStarted)) {
        const cleanJudge = text.replace(/^([A-Fa-f])\s*(?:[.、．:：)）]\s*|\s+)/, "").trim();
        const letterMatch = text.match(/^([A-Fa-f])\s*(?:[.、．:：)）]\s*|\s+)/);
        options.push({ letter: letterMatch ? letterMatch[1].toUpperCase() : "", text: cleanJudge });
        lastOptionBottom = lineObj.bottom;
        pendingLetter = "";
        optionsStarted = true;
        continue;
      }

      if (!optionsStarted) {
        const leadMatch = text.match(LEADING_TYPE_PREFIX_RE);
        if (leadMatch) detectedType = normalizeExtractedType(leadMatch[1]) || detectedType;
        stemParts.push(text);
      } else if (options.length > 0 && !/^(?:解析|参考答案|考点)/.test(text)) {
        // 长选项折行续接
        const last = options[options.length - 1];
        const joiner = /[A-Za-z0-9]$/.test(last.text) && /^[A-Za-z0-9]/.test(text) ? " " : "";
        last.text = `${last.text}${joiner}${text}`;
        lastOptionBottom = lineObj.bottom;
      }
    }

    const stem = stemParts.join(" ").replace(/\s+/g, " ").trim();
    if (!stem || options.length < 2) return null;

    // 校验选项字母不重复，合理放宽底部视口容差避免完整题目被误判为残缺
    const labeled = options.filter(o => o.letter);
    const hasUniqueLetters = labeled.length === 0 || new Set(labeled.map(o => o.letter)).size === labeled.length;
    const isLikelyFullJudge = options.length === 2 && options.every(o => JUDGE_OPTION_RE.test(o.text));
    const bottomTolerance = (labeled.length >= 4 || isLikelyFullJudge) ? 120 : 88;
    const complete = hasUniqueLetters && lastOptionBottom <= vh + bottomTolerance;
    return {
      pageNumber: Number.isInteger(pageNumber) ? pageNumber : null,
      type: detectedType,
      stem,
      options,
      complete
    };
  }

  function extractStructuredQuestions(manualCropInfo, autoCropInfo, snapState) {
    try {
      const scanRoot = getActiveExamRoot() || document.body || document.documentElement;
      if (!scanRoot) return [];
      const isMulti = !manualCropInfo && (cfgQuestionLayout === "multi" || (cfgQuestionLayout === "auto" && !!snapState?.isMultiVisible));
      const cropBounds = manualCropInfo || (!isMulti ? autoCropInfo : null);
      const allLines = collectVisibleTextLines(scanRoot, cropBounds);
      if (!allLines.length) return [];

      if (isMulti) {
        const blocks = [];
        let currentSectionType = "";
        let currentBlock = null;
        for (const line of allLines) {
          const text = line.text;
          if (SECTION_HEADER_RE.test(text)) {
            currentSectionType = normalizeExtractedType(text);
            continue;
          }
          const numMatch = text.match(/^(?:第\s*)?(\d{1,3})\s*(?:题\s*[.、．:：)）]?|[.、．:：)）])\s*(.*)$/);
          const isQuestionStart = numMatch && !/^\d+\.\d+/.test(text) && (numMatch[2].trim().length >= 2 || /^第\s*\d{1,3}\s*题/.test(text));
          if (isQuestionStart) {
            if (currentBlock) blocks.push(currentBlock);
            currentBlock = {
              pageNumber: parseInt(numMatch[1], 10),
              type: currentSectionType,
              lines: [line]
            };
          } else if (currentBlock) {
            currentBlock.lines.push(line);
          }
        }
        if (currentBlock) blocks.push(currentBlock);

        const parsed = [];
        const seenNums = new Set();
        for (const block of blocks) {
          const q = parseQuestionFromLines(block.lines, block.pageNumber, block.type);
          if (q) {
            parsed.push(q);
            if (Number.isInteger(q.pageNumber)) seenNums.add(q.pageNumber);
          } else {
            // 保留无法解析或截断的题块占位，防止同屏含纯图/残缺题时误判全命中跳过模型
            parsed.push({ pageNumber: block.pageNumber, type: block.type, stem: "", options: [], complete: false });
            seenNums.add(block.pageNumber);
          }
        }
        if (Array.isArray(snapState?.multiNums)) {
          for (const n of snapState.multiNums) {
            if (Number.isInteger(n) && !seenNums.has(n)) {
              parsed.push({ pageNumber: n, type: "", stem: "", options: [], complete: false });
              seenNums.add(n);
            }
          }
        }
        return parsed;
      }

      const semanticOpts = extractSemanticContainerOptions(scanRoot, cropBounds);
      const single = parseQuestionFromLines(allLines, snapState?.index ?? null, "", semanticOpts);
      return single ? [single] : [];
    } catch (_) {
      return [];
    }
  }

  function markAnswerStale() {
    if (lastOutput.status !== "done" || isSolving) return;
    lastOutput.stale = true;
    if (isBadgeMode() || isBookmarkMode()) {
      syncExternalExtensionOutputs();
    }
    if (!isPageUIMode()) return;
    if (qaAnswerCardEl) qaAnswerCardEl.classList.add("stale");
    if (qaTypeBadgeEl) qaTypeBadgeEl.textContent = "已切屏/切题";
    if (qaStatusEl) {
      qaStatusEl.style.display = "block";
      qaStatusEl.textContent = `题目区域已变化（${formatShortcut(cfgShortcuts.solve)} 或点「重搜」刷新）`;
    }
    if (directPanelEl) directPanelEl.classList.add("stale");
    if (directSubEl) directSubEl.textContent = "旧";
  }

  function clearStaleVisuals() {
    if (qaAnswerCardEl) qaAnswerCardEl.classList.remove("stale");
    if (directPanelEl) directPanelEl.classList.remove("stale");
  }

  function handlePossibleQuestionSwitch() {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return;
    }
    const canAuto = cfgAutoRecognize && (cfgClickAutoSolve || cfgAutoSolve);
    if ((!cfgDetectSwitch && !canAuto) || !isActiveOnSite() || isSelecting || document.hidden || isExamFinishedState()) {
      return;
    }
    const nextState = extractQuestionState();
    if (!nextState.key) return;

    if (!lastQuestionState || !lastQuestionState.key) {
      lastQuestionState = nextState;
      return;
    }

    if (hasQuestionChanged(lastQuestionState, nextState)) {
      lastQuestionState = nextState;
      markAnswerStale();

      // 仅当自动识别总开关开启时，按既有切题规则自动触发识题。
      const autoEnabled = cfgAutoRecognize && (nextState.isMultiVisible ? cfgAutoSolve : (cfgClickAutoSolve || cfgAutoSolve));
      const alreadyActive =
        (activeSolveKey && activeSolveKey === nextState.key) ||
        (lastSolvedKey && lastSolvedKey === nextState.key);

      if (autoEnabled && !alreadyActive && !clickSolveTimer && Date.now() - lastAutoSolveAt >= 1000) {
        const label = nextState.isMultiVisible
          ? `多题(${nextState.multiNums.join(",")})`
          : (nextState.index !== null ? `第${nextState.index}题` : "新题");
        triggerSolve(null, { isAuto: true, triggerLabel: label });
      }
    }
  }

  // 只在向下滚至全部更新的题号时续识，部分重叠与向上回滚只更新旧答案提示。
  function handleWindowScroll(event) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return;
    }
    const target = event.target;
    if (hostEl && (target === hostEl || hostEl.contains(target))) return;
    if (!isActiveOnSite() || isSelecting || document.hidden) return;
    const canMultiScroll = cfgAutoRecognize && cfgMultiScrollAutoSolve;
    if (lastOutput.status === "idle" && !canMultiScroll) return;
    const scrollKey = target === document || target === window ? window : target;
    const position = scrollKey === window ? window.scrollY : target.scrollTop;
    if (!Number.isFinite(position)) return;
    const prevPosition = scrollPositionsByTarget.has(scrollKey) ? scrollPositionsByTarget.get(scrollKey) : position;
    if (scrollStaleTimer === null || activeScrollTarget !== scrollKey) {
      activeScrollTarget = scrollKey;
      scrollStartPosition = prevPosition;
    }
    scrollPositionsByTarget.set(scrollKey, position);
    if (scrollStaleTimer) clearTimeout(scrollStaleTimer);
    scrollStaleTimer = setTimeout(() => {
      scrollStaleTimer = null;
      if (!isExtensionContextAlive()) {
        handleInvalidatedContext();
        return;
      }
      const cur = extractQuestionState();
      if (lastQuestionState && hasQuestionChanged(lastQuestionState, cur)) {
        lastQuestionState = cur;
        markAnswerStale();
      }
      const currentPos = scrollPositionsByTarget.get(scrollKey) ?? position;
      if (!cfgAutoRecognize || !cfgMultiScrollAutoSolve || cfgQuestionLayout === "single" || clickSolveTimer ||
          isExamFinishedState() || currentPos <= scrollStartPosition || cur.multiNums.length < 2 ||
          cur.key === activeSolveKey || cur.key === lastSolvedKey || cur.multiNums.some(num => lastMultiBatch.includes(num))) return;
      triggerSolve(null, { isAuto: true, triggerLabel: `多题(${cur.multiNums.join(",")})` });
    }, 500);
  }
  window.addEventListener("scroll", handleWindowScroll, { passive: true, capture: true });

  function startQuestionObserver() {
    stopQuestionObserver();
    const needAutoObserve = cfgAutoRecognize && (cfgClickAutoSolve || cfgAutoSolve);
    const needStaleObserve = cfgDetectSwitch && lastOutput.status === "done";
    if ((!needAutoObserve && !needStaleObserve) || !isActiveOnSite()) return;

    lastQuestionState = extractQuestionState();
    const target = document.body || document.documentElement;
    if (!target) return;

    questionObserver = new MutationObserver((mutations) => {
      let hasExternal = false;
      for (const m of mutations) {
        if (hostEl && (m.target === hostEl || hostEl.contains(m.target))) continue;
        hasExternal = true;
        break;
      }
      if (!hasExternal) return;
      if (observerDebounceTimer) clearTimeout(observerDebounceTimer);
      observerDebounceTimer = setTimeout(handlePossibleQuestionSwitch, 340);
    });

    questionObserver.observe(target, { childList: true, subtree: true, characterData: true });
  }

  function stopQuestionObserver() {
    if (observerDebounceTimer) {
      clearTimeout(observerDebounceTimer);
      observerDebounceTimer = null;
    }
    if (questionObserver) {
      questionObserver.disconnect();
      questionObserver = null;
    }
  }

  // 关闭自动识别总开关时，立即中止所有待触发定时器与在途自动识题任务，避免继续更新结果或修改书签。
  function cancelActiveAutoSolve() {
    if (clickSolveTimer) {
      clearTimeout(clickSolveTimer);
      clickSolveTimer = null;
    }
    if (observerDebounceTimer) {
      clearTimeout(observerDebounceTimer);
      observerDebounceTimer = null;
    }
    if (scrollStaleTimer) {
      clearTimeout(scrollStaleTimer);
      scrollStaleTimer = null;
    }
    if (isSolving && activeSolveIsAuto) {
      ++solveSeq;
      if (currentPort) {
        try { currentPort.disconnect(); } catch (_) {}
        currentPort = null;
      }
      isSolving = false;
      capturePending = false;
      activeSolveKey = "";
      activeSolveIsAuto = false;
      lastOutput = previousCommittedOutput ? { ...previousCommittedOutput } : { status: "idle" };
      if (isPageUIMode()) {
        if (lastOutput.status === "idle") {
          if (qaPanelEl) qaPanelEl.style.display = "none";
          if (directPanelEl) directPanelEl.style.display = "none";
          isVisible = false;
          syncVisibility();
        } else {
          syncVisibility();
          renderPageOutput();
        }
      }
      syncExternalExtensionOutputs();
    }
  }

  function triggerReadyPulse() {
    if (!isPageUIMode()) return;
    const pulse = (el) => {
      if (!el) return;
      el.classList.remove("ready-pulse");
      void el.offsetWidth;
      el.classList.add("ready-pulse");
    };
    pulse(directAnswerEl);
    pulse(qaAnswerCardEl);
  }

  function scheduleAutoHideIfNeeded() {
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }
    if (!isPageUIMode() || cfgAutoHideSec <= 0) return;
    autoHideTimer = setTimeout(() => {
      autoHideTimer = null;
      if ((directPanelEl && directPanelEl.matches(":hover")) || (qaPanelEl && qaPanelEl.matches(":hover"))) {
        scheduleAutoHideIfNeeded();
        return;
      }
      togglePanel(false);
    }, cfgAutoHideSec * 1000);
  }

  function renderSafeFormattedText(container, text) {
    container.textContent = "";
    const normalized = (text || "").replace(/\r\n/g, "\n");
    const blockRegex = /```(?:[a-zA-Z0-9_-]+)?\n?([\s\S]*?)```/g;
    let lastIdx = 0;
    let match;

    const appendInlinePart = (parent, segment) => {
      const inlineRegex = /`([^`\n]+)`/g;
      let prev = 0;
      let im;
      while ((im = inlineRegex.exec(segment)) !== null) {
        if (im.index > prev) parent.appendChild(document.createTextNode(segment.slice(prev, im.index)));
        const codeEl = document.createElement("code");
        codeEl.className = "inline-code";
        codeEl.textContent = im[1];
        parent.appendChild(codeEl);
        prev = inlineRegex.lastIndex;
      }
      if (prev < segment.length) parent.appendChild(document.createTextNode(segment.slice(prev)));
    };

    while ((match = blockRegex.exec(normalized)) !== null) {
      if (match.index > lastIdx) appendInlinePart(container, normalized.slice(lastIdx, match.index));
      const pre = document.createElement("pre");
      pre.className = "code-block";
      pre.textContent = match[1].trim();
      container.appendChild(pre);
      lastIdx = blockRegex.lastIndex;
    }

    if (lastIdx < normalized.length) appendInlinePart(container, normalized.slice(lastIdx));
  }

  function parseStructuredQA(text) {
    const clean = (text || "").replace(/\r\n/g, "\n").trim();
    const result = { answer: "", qtype: "", reason: "", question: "", fallback: "" };
    if (!clean) return result;

    const tagRegex = /【(答案|题型|解析|题目)】\s*/g;
    const matches = [];
    let m;
    while ((m = tagRegex.exec(clean)) !== null) {
      matches.push({ tag: m[1], index: m.index, end: tagRegex.lastIndex });
    }

    if (matches.length === 0) {
      const firstLine = clean.split("\n")[0].trim();
      result.answer = firstLine.length <= 48 ? firstLine : "见下方";
      result.fallback = clean;
      return result;
    }

    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].end;
      const end = i + 1 < matches.length ? matches[i + 1].index : clean.length;
      const val = clean.slice(start, end).trim();
      if (matches[i].tag === "答案") result.answer = val;
      else if (matches[i].tag === "题型") result.qtype = val;
      else if (matches[i].tag === "解析") result.reason = val;
      else if (matches[i].tag === "题目") result.question = val;
    }
    return result;
  }

  function formatMappedOptionsLine(mappedOptions, reordered) {
    if (!Array.isArray(mappedOptions) || !mappedOptions.length) return "";
    const parts = mappedOptions.slice(0, 4).map((item) => {
      const snippet = String(item?.text || "").replace(/\s+/g, " ").trim().slice(0, 22);
      const orig = item?.bankLetter && item.bankLetter !== item.pageLetter ? `（原${item.bankLetter}）` : "";
      return `${item.pageLetter}「${snippet}」${orig}`;
    });
    return reordered ? `⇄ 重映射：${parts.join(" · ")}` : `核对：${parts.join(" · ")}`;
  }

  function resolveSourceBadgeInfo(summary, badgeExtra) {
    const src = summary?.source || (badgeExtra === "题库" ? "bank" : badgeExtra === "混合" ? "hybrid" : badgeExtra === "未命中" ? "miss" : "model");
    if (src === "bank") return { kind: "bank", label: "题库" };
    if (src === "hybrid") return { kind: "hybrid", label: "混合" };
    if (src === "miss") return { kind: "miss", label: "未命中" };
    return { kind: "model", label: badgeExtra === "备线" ? "备线" : "模型" };
  }

  function renderOutput(rawText, mode, badgeExtra = "", summary = null) {
    if (!isPageUIMode() || !qaPanelEl || !directPanelEl) return;

    const srcInfo = resolveSourceBadgeInfo(summary, badgeExtra);
    const mapText = summary?.reordered && Array.isArray(summary?.mappedOptions) && summary.mappedOptions.length
      ? formatMappedOptionsLine(summary.mappedOptions, true)
      : "";
    const isMiss = srcInfo.kind === "miss";

    if (mode === "answer_only") {
      directAnswerEl.classList.remove("err-text");
      if (directSourcePillEl) {
        directSourcePillEl.textContent = srcInfo.label;
        directSourcePillEl.className = `src-pill src-${srcInfo.kind}`;
        directSourcePillEl.style.display = "inline-flex";
      }
      if (directMapBarEl) {
        directMapBarEl.textContent = mapText;
        directMapBarEl.style.display = mapText ? "block" : "none";
      }
      if (directFallbackBtnEl) {
        directFallbackBtnEl.style.display = isMiss ? "inline-flex" : "none";
      }
      if (isMiss) {
        directAnswerEl.textContent = summary?.answer || "未命中";
        directSubEl.textContent = summary?.missDetail ? String(summary.missDetail).slice(0, 22) : "仅题库";
        return;
      }
      if (summary?.answer) {
        directAnswerEl.textContent = summary.answer;
        directSubEl.textContent = [summary.qtype, summary.reordered ? "换序" : ""].filter(Boolean).join("·");
        return;
      }
      const parsed = parseStructuredQA(rawText);
      if (parsed.answer && !parsed.fallback) {
        directAnswerEl.textContent = parsed.answer;
        const t = parsed.qtype ? parsed.qtype.replace("题", "") : "";
        directSubEl.textContent = [t, badgeExtra].filter(Boolean).join("·");
      } else {
        const lines = (rawText || "").replace(/\r\n/g, "\n").trim().split("\n").map((l) => l.trim()).filter(Boolean);
        const multiLines = lines.filter((l) => /^\d{1,3}\s*[:：.、]\s*(?:[A-Fa-f]{1,6}|正确|错误|[对错]|滚屏)/i.test(l));
        if (multiLines.length >= 2) {
          directAnswerEl.textContent = multiLines
            .map((l) => l.replace(/^(\d{1,3})\s*[:：.、]\s*/, "$1:"))
            .join("  ");
          directSubEl.textContent = [`${multiLines.length}题`, badgeExtra].filter(Boolean).join("·");
        } else {
          const line = lines[0] || "·";
          const m = line.match(/^((?:[A-Fa-f]{1,6}(?:\s*(?:正确|错误|[对错]))?)|(?:正确|错误|[对错]))\s*[（(]([^）)]+)[）)]/);
          if (m) {
            directAnswerEl.textContent = m[1].trim();
            const t = m[2].trim().replace("题", "");
            directSubEl.textContent = [t, badgeExtra].filter(Boolean).join("·");
          } else {
            directAnswerEl.textContent = line;
            directSubEl.textContent = badgeExtra;
          }
        }
      }
      return;
    }

    qaStatusEl.style.display = "none";
    const parsed = summary?.answer || isMiss ? summary : parseStructuredQA(rawText);

    if (qaSourcePillEl) {
      qaSourcePillEl.textContent = srcInfo.label;
      qaSourcePillEl.className = `src-pill src-${srcInfo.kind}`;
      qaSourcePillEl.style.display = "inline-flex";
    }
    if (qaMapBarEl) {
      qaMapBarEl.textContent = mapText;
      qaMapBarEl.style.display = mapText ? "block" : "none";
    }
    if (qaMissBarEl) {
      if (isMiss) {
        qaMissBarEl.textContent = `未命中原因：${summary?.missDetail || "题库未收录"}`;
        qaMissBarEl.style.display = "block";
      } else if (summary?.missDetail && srcInfo.kind === "model") {
        qaMissBarEl.textContent = `题库未命中（${summary.missDetail}）→ 已由大模型补答`;
        qaMissBarEl.style.display = "block";
      } else {
        qaMissBarEl.style.display = "none";
      }
    }
    if (qaFallbackBtnEl) {
      qaFallbackBtnEl.style.display = isMiss ? "inline-flex" : "none";
    }

    if (parsed?.fallback) {
      qaAnswerValEl.textContent = parsed.answer || "...";
      qaTypeBadgeEl.textContent = badgeExtra || "结果";
      qaReasonEl.style.display = "none";
      renderSafeFormattedText(qaQuestionEl, parsed.fallback);
      return;
    }

    qaAnswerValEl.textContent = isMiss ? (parsed?.answer || "仅题库未命中") : (parsed?.answer || "...");
    qaTypeBadgeEl.textContent = parsed?.qtype || (isMiss ? "零模型消耗" : "识别中");

    if (parsed?.reason) {
      qaReasonEl.style.display = "block";
      renderSafeFormattedText(qaReasonEl, parsed.reason);
    } else {
      qaReasonEl.style.display = "none";
    }
    renderSafeFormattedText(qaQuestionEl, parsed?.question || (summary ? "" : "正在输出题干…"));
  }

  function renderStatus(text, isError = false) {
    if (!isPageUIMode() || !qaPanelEl || !directPanelEl) return;
    if (cfgDisplayMode === "answer_only") {
      directAnswerEl.textContent = isError ? "!" : "···";
      directAnswerEl.classList.toggle("err-text", isError);
      directSubEl.textContent = isError ? text.slice(0, 26) : "";
    } else {
      qaStatusEl.style.display = "block";
      qaStatusEl.textContent = text;
      qaStatusEl.classList.toggle("err-status", isError);
    }
  }

  function showTransientHint(text) {
    if (!isPageUIMode() || !isVisible || isBossHidden || !qaPanelEl || !directPanelEl) return;
    if (cfgDisplayMode === "answer_only") {
      if (directSubEl) directSubEl.textContent = text;
    } else if (qaStatusEl) {
      qaStatusEl.style.display = "block";
      qaStatusEl.textContent = text;
      qaStatusEl.classList.remove("err-status");
    }
    if (transientHintTimer) clearTimeout(transientHintTimer);
    transientHintTimer = setTimeout(() => {
      transientHintTimer = null;
      if (!isSolving && isPageUIMode() && isVisible && !isBossHidden) {
        renderPageOutput();
      }
    }, 1600);
  }

  function destroyPageUI() {
    if (transientHintTimer) {
      clearTimeout(transientHintTimer);
      transientHintTimer = null;
    }
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
      shadow = null;
      rootWrapEl = null;
      qaPanelEl = null;
      directPanelEl = null;
      fabEl = null;
      cropOverlayEl = null;
      cropBoxEl = null;
      cropSizeEl = null;
      qaAnswerCardEl = null;
      qaAnswerValEl = null;
      qaTypeBadgeEl = null;
      qaSourcePillEl = null;
      qaCopyBtnEl = null;
      qaMapBarEl = null;
      qaMissBarEl = null;
      qaFallbackBtnEl = null;
      qaReasonEl = null;
      qaQuestionEl = null;
      qaStatusEl = null;
      qaIdleTipEl = null;
      qaShortcutHintEl = null;
      qaAutoBtnEl = null;
      qaTierBtnEl = null;
      qaBackupBtnEl = null;
      directAnswerEl = null;
      directSubEl = null;
      directSourcePillEl = null;
      directMapBarEl = null;
      directFallbackBtnEl = null;
      directCopyBtnEl = null;
      directAutoBtnEl = null;
      directTierBtnEl = null;
      directBackupBtnEl = null;
      directDotEl = null;
      idleDotEl = null;
      cancelCropSelection = null;
      isVisible = false;
    }
  }

  function createPageHost() {
    hostEl = document.createElement("div");
    hostEl.className = "rr-ignore";
    hostEl.setAttribute("data-html2canvas-ignore", "true");
    hostEl.style.cssText = "position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;";
    (document.documentElement || document.body).appendChild(hostEl);
    shadow = hostEl.attachShadow({ mode: "closed" });
  }

  function createCropUI() {
    if (cropOverlayEl) return;
    if (!hostEl) createPageHost();
    const crop = document.createElement("div");
    crop.innerHTML = `
      <style>
        .crop-overlay {
          position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; display: none;
          z-index: 2147483647; background: rgba(0, 0, 0, 0.08); user-select: none; touch-action: none;
        }
        .crop-box {
          position: fixed; border: 1.5px solid #5d5fef; background: rgba(93, 95, 239, 0.06);
          box-shadow: 0 0 0 99999px rgba(0, 0, 0, 0.16); display: none;
          pointer-events: none; box-sizing: border-box;
        }
        .crop-size {
          position: absolute; right: 0; bottom: -20px; padding: 1px 5px;
          border-radius: 3px; background: rgba(55, 65, 81, 0.85); color: #fff;
          font-size: 10px; font-family: ui-monospace, Menlo, monospace; white-space: nowrap;
        }
      </style>
      <div class="crop-overlay" id="cropOverlay">
        <div class="crop-box" id="cropBox"><div class="crop-size" id="cropSize">0×0</div></div>
      </div>`;
    shadow.appendChild(crop);
    cropOverlayEl = shadow.getElementById("cropOverlay");
    cropBoxEl = shadow.getElementById("cropBox");
    cropSizeEl = shadow.getElementById("cropSize");
    setupCropEvents();
  }

  // 根据浮窗下方真实页面背景色自动切换深色/浅色伪装（完美适配考试宝白底+黑页脚 & 全黑刷题平台！）
  function updateAdaptiveSurface() {
    if (!rootWrapEl) return;
    let isDarkDirect = false;
    let isDarkPage = detectSurfaceIsDarkAtPoint(Math.round(window.innerWidth * 0.5), Math.round(window.innerHeight * 0.35));

    if (directPanelEl) {
      const rect = directPanelEl.getBoundingClientRect();
      const hasRect = rect.width > 0 && rect.height > 0;
      const cx = hasRect ? Math.round(rect.left + rect.width / 2) : Math.round(window.innerWidth * 0.6);
      const cy = hasRect ? Math.round(rect.top + rect.height / 2) : window.innerHeight - 32;

      const isLowerHalf = cy > window.innerHeight * 0.52;
      directPanelEl.classList.toggle("tools-up", isLowerHalf);
      directPanelEl.classList.toggle("tools-down", !isLowerHalf);

      if (cfgTheme === "auto") {
        isDarkDirect = detectSurfaceIsDarkAtPoint(cx, cy);
      } else {
        isDarkDirect = cfgTheme === "footer";
      }
      directPanelEl.classList.toggle("surface-dark", isDarkDirect);
      directPanelEl.classList.toggle("surface-light", !isDarkDirect);
    }

    const useDarkCard = cfgTheme === "footer" || (cfgTheme === "auto" && isDarkPage);
    rootWrapEl.classList.toggle("theme-footer", useDarkCard);
    rootWrapEl.classList.toggle("theme-light", !useDarkCard);
  }

  function applyStealthAppearance() {
    if (!rootWrapEl) return;
    rootWrapEl.classList.toggle("hover-reveal", cfgHoverReveal);
    const op = Math.max(0.12, Math.min(1, cfgOpacity / 100));
    rootWrapEl.style.setProperty("--idle-opacity", String(op));
    updateAdaptiveSurface();
  }

  function findFooterCopyrightAnchor() {
    try {
      const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
      let node, checked = 0;
      while ((node = walker.nextNode()) && checked < 600) {
        checked++;
        const txt = node.nodeValue || "";
        if (!/(Copyright|kaoshibao|zaixiankaoshi|ICP备|巨闲网络)/i.test(txt)) continue;
        const parent = node.parentElement;
        if (!parent || (hostEl && (parent === hostEl || hostEl.contains(parent)))) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 8 && rect.bottom >= window.innerHeight - 110 && rect.top <= window.innerHeight) {
          return {
            left: Math.min(window.innerWidth - 110, Math.round(rect.right + 18)),
            top: Math.max(8, Math.min(window.innerHeight - 36, Math.round(rect.top - 3)))
          };
        }
      }
    } catch (_) {}
    // 非考试宝通用平台默认停靠右下角微偏左，不遮挡选项
    return {
      left: Math.max(12, window.innerWidth - 190),
      top: Math.max(8, window.innerHeight - 42)
    };
  }

  function clampPosition(left, top, width, height) {
    const w = Math.max(36, width || 60);
    const h = Math.max(24, height || 28);
    const maxL = Math.max(4, window.innerWidth - w - 4);
    const maxT = Math.max(4, window.innerHeight - h - 4);
    return {
      left: Math.max(4, Math.min(maxL, Math.round(left))),
      top: Math.max(4, Math.min(maxT, Math.round(top)))
    };
  }

  function applySavedPositions() {
    if (!hostEl) return;
    const applyOne = (el, key, defaultSetter) => {
      if (!el) return;
      const pos = savedPositions[key];
      if (pos && typeof pos.left === "number" && typeof pos.top === "number") {
        const rect = el.getBoundingClientRect();
        const clamped = clampPosition(pos.left, pos.top, rect.width || 64, rect.height || 28);
        el.style.left = `${clamped.left}px`;
        el.style.top = `${clamped.top}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
      } else if (defaultSetter) {
        defaultSetter(el);
      }
    };

    applyOne(fabEl, "fab", (el) => {
      el.style.left = "auto";
      el.style.top = "auto";
      el.style.right = "14px";
      el.style.bottom = "14px";
    });
    applyOne(qaPanelEl, "qa", (el) => {
      el.style.left = "auto";
      el.style.top = "auto";
      el.style.right = "16px";
      el.style.bottom = "74px";
    });
    applyOne(directPanelEl, "direct", (el) => {
      const anchor = findFooterCopyrightAnchor();
      const rect = el.getBoundingClientRect();
      const clamped = clampPosition(anchor.left, anchor.top, rect.width || 72, rect.height || 28);
      el.style.left = `${clamped.left}px`;
      el.style.top = `${clamped.top}px`;
      el.style.right = "auto";
      el.style.bottom = "auto";
    });

    updateAdaptiveSurface();
  }

  function persistPosition(key, left, top) {
    savedPositions[key] = { left: Math.round(left), top: Math.round(top) };
    void safeStorageSet({ uiPositionsV90: savedPositions });
  }

  function handleWindowResize() {
    if (hostEl) applySavedPositions();
  }
  window.addEventListener("resize", handleWindowResize);

  function makeDraggable(panel, handle, storageKey, onMoveExtra) {
    let dragging = false, moved = false, pointerId = null;
    let startX = 0, startY = 0, offsetX = 0, offsetY = 0;

    const onMove = (e) => {
      if (!dragging || (pointerId !== null && e.pointerId !== pointerId)) return;
      if (!moved && Math.abs(e.clientX - startX) < 3 && Math.abs(e.clientY - startY) < 3) return;
      moved = true;
      e.preventDefault();
      e.stopImmediatePropagation();

      const rect = panel.getBoundingClientRect();
      const clamped = clampPosition(e.clientX - offsetX, e.clientY - offsetY, rect.width, rect.height);
      panel.style.left = `${clamped.left}px`;
      panel.style.top = `${clamped.top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      if (typeof onMoveExtra === "function") onMoveExtra();
    };

    const onUp = (e) => {
      if (!dragging || (pointerId !== null && e && e.pointerId !== undefined && e.pointerId !== pointerId)) return;
      dragging = false;
      panel.classList.remove("is-dragging");
      if (pointerId !== null) {
        try { handle.releasePointerCapture(pointerId); } catch (_) {}
        pointerId = null;
      }
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);

      if (moved && storageKey) {
        const rect = panel.getBoundingClientRect();
        persistPosition(storageKey, rect.left, rect.top);
        if (typeof onMoveExtra === "function") onMoveExtra();
      }
      moved = false;
    };

    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target && e.target.closest(".icon-btn, .fab-act"))) return;
      e.preventDefault();
      e.stopImmediatePropagation();

      dragging = true;
      moved = false;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;

      const rect = panel.getBoundingClientRect();
      panel.style.left = `${Math.round(rect.left)}px`;
      panel.style.top = `${Math.round(rect.top)}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      panel.classList.add("is-dragging");

      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onUp, true);
    });
  }

  function updateShortcutHints() {
    if (!qaShortcutHintEl) return;
    qaShortcutHintEl.textContent = cfgAutoRecognize
      ? "自动识别已开启"
      : `自动识别已关闭 · ${formatShortcut(cfgShortcuts.solve)} 手动识题`;
  }

  function updateTierButtons() {
    const label = TIER_SHORT[cfgReasoningEffort] || "默认";
    [qaTierBtnEl, directTierBtnEl].forEach((btn) => {
      if (!btn) return;
      btn.textContent = `档:${label}`;
      btn.classList.toggle("tier-active", cfgReasoningEffort !== "");
      btn.title = `当前推理档位：${label}（点击循环切换）`;
    });
    [qaBackupBtnEl, directBackupBtnEl].forEach((btn) => {
      if (!btn) return;
      btn.style.display = cfgBackupEnabled ? "inline-block" : "none";
    });
  }

  function updateAutoToggleButtons() {
    const isOn = cfgAutoRecognize;
    const keyHint = cfgShortcuts.auto ? `或按 ${formatShortcut(cfgShortcuts.auto)} ` : "";
    [qaAutoBtnEl, directAutoBtnEl].forEach((btn) => {
      if (!btn) return;
      btn.classList.toggle("on", isOn);
      btn.textContent = isOn ? "自动:开" : "自动:关";
      btn.title = isOn ? `自动识别已开启（点击${keyHint}关闭）` : `自动识别已关闭（点击${keyHint}开启）`;
    });
  }

  function initUI() {
    if (!isPageUIMode() || capturePending) return;
    if (rootWrapEl) return;

    if (!hostEl) createPageHost();
    rootWrapEl = document.createElement("div");
    rootWrapEl.className = "theme-light";
    rootWrapEl.innerHTML = `
      <style>
        * { box-sizing: border-box; }
        .theme-light {
          --idle-opacity: 0.72;
          --glass-bg: rgba(255, 255, 255, 0.86);
          --card-bg: #ffffff;
          --card-border: rgba(15, 23, 42, 0.11);
          --top-highlight: rgba(255, 255, 255, 0.92);
          --header-bg: rgba(248, 250, 252, 0.82);
          --text-main: #475569;
          --text-strong: #0f172a;
          --text-muted: #64748b;
          --accent: #3b5bdb;
          --accent-soft: rgba(59, 91, 219, 0.10);
          --hover-bg: rgba(15, 23, 42, 0.06);
          --code-bg: #f1f5f9;
          --code-text: #3730a3;
          --dot-bg: rgba(100, 116, 139, 0.45);
          --shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
          --bank-bg: rgba(16, 185, 129, 0.13);
          --bank-fg: #047857;
          --hybrid-bg: rgba(59, 91, 219, 0.13);
          --hybrid-fg: #1d4ed8;
          --model-bg: rgba(139, 92, 246, 0.13);
          --model-fg: #6d28d9;
          --miss-bg: rgba(245, 158, 11, 0.14);
          --miss-fg: #b45309;
        }
        .theme-footer {
          --idle-opacity: 0.72;
          --glass-bg: rgba(21, 24, 33, 0.84);
          --card-bg: #151821;
          --card-border: rgba(255, 255, 255, 0.13);
          --top-highlight: rgba(255, 255, 255, 0.16);
          --header-bg: rgba(255, 255, 255, 0.04);
          --text-main: #cbd5e1;
          --text-strong: #f8fafc;
          --text-muted: #94a3b8;
          --accent: #7c93ff;
          --accent-soft: rgba(124, 147, 255, 0.14);
          --hover-bg: rgba(255, 255, 255, 0.09);
          --code-bg: rgba(14, 16, 21, 0.75);
          --code-text: #c7d2fe;
          --dot-bg: rgba(148, 163, 184, 0.4);
          --shadow: 0 14px 36px rgba(0, 0, 0, 0.42);
          --bank-bg: rgba(16, 185, 129, 0.16);
          --bank-fg: #34d399;
          --hybrid-bg: rgba(91, 124, 250, 0.18);
          --hybrid-fg: #93c5fd;
          --model-bg: rgba(167, 139, 250, 0.18);
          --model-fg: #c4b5fd;
          --miss-bg: rgba(245, 158, 11, 0.18);
          --miss-fg: #fbbf24;
        }

        @keyframes subtlePulse {
          0% { opacity: 1; transform: scale(1.04); }
          100% { opacity: 1; transform: scale(1); }
        }
        .ready-pulse { animation: subtlePulse 0.3s ease-out; }

        .src-pill {
          display: none;
          align-items: center;
          padding: 1px 6px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 650;
          letter-spacing: 0.01em;
          white-space: nowrap;
        }
        .src-bank { background: var(--bank-bg); color: var(--bank-fg); }
        .src-hybrid { background: var(--hybrid-bg); color: var(--hybrid-fg); }
        .src-model { background: var(--model-bg); color: var(--model-fg); }
        .src-miss { background: var(--miss-bg); color: var(--miss-fg); }

        .stealth-fab {
          position: fixed;
          right: 14px;
          bottom: 14px;
          pointer-events: auto;
          display: flex;
          align-items: center;
          border-radius: 999px;
          padding: 4px;
          background: transparent;
          border: 1px solid transparent;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
          font-size: 11px;
          font-variant-numeric: tabular-nums;
          user-select: none;
          transition: all 0.18s ease;
        }
        .stealth-fab:hover {
          padding: 4px 8px;
          background: var(--glass-bg);
          backdrop-filter: blur(20px) saturate(165%);
          -webkit-backdrop-filter: blur(20px) saturate(165%);
          border-color: var(--card-border);
          box-shadow: var(--shadow), inset 0 1px 0 var(--top-highlight);
        }
        .idle-dot {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          background: var(--dot-bg);
          cursor: grab;
          flex-shrink: 0;
          transition: background 0.2s;
        }
        .idle-dot.warn {
          background: #f59e0b;
          box-shadow: 0 0 6px rgba(245, 158, 11, 0.7);
        }
        .fab-menu { display: none; align-items: center; gap: 3px; margin-left: 6px; }
        .stealth-fab:hover .fab-menu { display: flex; }
        .fab-act {
          padding: 2px 6px;
          border-radius: 6px;
          color: var(--text-main);
          cursor: pointer;
          white-space: nowrap;
        }
        .fab-act:hover { background: var(--hover-bg); color: var(--text-strong); }

        .direct-panel {
          position: fixed;
          pointer-events: auto;
          display: none;
          flex-direction: column;
          align-items: flex-start;
          min-width: 72px;
          max-width: 340px;
          padding: 6px 11px;
          border-radius: 12px;
          background: var(--glass-bg);
          backdrop-filter: blur(20px) saturate(165%);
          -webkit-backdrop-filter: blur(20px) saturate(165%);
          border: 1px solid var(--card-border);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.14), inset 0 1px 0 var(--top-highlight);
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif;
          font-variant-numeric: tabular-nums;
          user-select: none;
          touch-action: none;
          cursor: grab;
          opacity: var(--idle-opacity);
          transition: opacity 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
        }
        .direct-panel.surface-dark {
          --dp-text: #e2e8f0;
          --dp-text-hover: #ffffff;
          --dp-sub: #94a3b8;
          --dp-bg-hover: rgba(21, 24, 33, 0.94);
          --dp-border-hover: rgba(255, 255, 255, 0.18);
          --dp-btn: #cbd5e1;
          --dp-btn-hover-bg: rgba(255, 255, 255, 0.12);
          --dp-btn-hover-txt: #ffffff;
        }
        .direct-panel.surface-light {
          --dp-text: #1e293b;
          --dp-text-hover: #0f172a;
          --dp-sub: #64748b;
          --dp-bg-hover: rgba(255, 255, 255, 0.95);
          --dp-border-hover: rgba(15, 23, 42, 0.14);
          --dp-btn: #475569;
          --dp-btn-hover-bg: rgba(15, 23, 42, 0.06);
          --dp-btn-hover-txt: #0f172a;
        }
        .hover-reveal .direct-panel { opacity: 0.12; }
        .direct-panel:hover,
        .direct-panel.is-dragging {
          opacity: 1 !important;
          background: var(--dp-bg-hover);
          border-color: var(--dp-border-hover);
          box-shadow: var(--shadow), inset 0 1px 0 var(--top-highlight);
        }
        .direct-panel.is-dragging {
          cursor: grabbing !important;
          border-style: dashed !important;
          border-color: var(--accent) !important;
        }
        .direct-panel.stale .direct-answer { text-decoration: line-through; opacity: 0.5; }
        .direct-row {
          display: flex;
          align-items: center;
          gap: 6px;
          width: 100%;
          pointer-events: none;
        }
        .direct-dot {
          width: 5px;
          height: 5px;
          border-radius: 50%;
          background: transparent;
          flex-shrink: 0;
        }
        .direct-dot.warn { background: #f59e0b; }
        .direct-answer {
          font-size: 15px;
          font-weight: 700;
          color: var(--dp-text);
          letter-spacing: 0.4px;
          line-height: 1.3;
          font-variant-numeric: tabular-nums;
          overflow-wrap: anywhere;
        }
        .direct-panel:hover .direct-answer,
        .direct-panel.is-dragging .direct-answer { color: var(--dp-text-hover); }
        .direct-answer.err-text { color: #ef4444 !important; font-size: 12px; }
        .direct-sub { font-size: 10.5px; color: var(--dp-sub); white-space: nowrap; }
        .direct-map-bar {
          display: none;
          margin-top: 3px;
          padding: 2px 6px;
          border-radius: 6px;
          background: var(--miss-bg);
          color: var(--miss-fg);
          font-size: 10.5px;
          line-height: 1.35;
          max-width: 316px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .direct-fallback-btn {
          display: none;
          margin-top: 4px;
          padding: 2px 8px;
          border-radius: 6px;
          background: var(--accent);
          color: #ffffff;
          font-size: 10.5px;
          font-weight: 600;
          cursor: pointer;
        }
        .direct-tools {
          display: none;
          position: absolute;
          left: 50%;
          transform: translateX(-50%);
          align-items: center;
          gap: 2px;
          padding: 4px 7px;
          border-radius: 10px;
          background: var(--dp-bg-hover);
          backdrop-filter: blur(20px) saturate(165%);
          -webkit-backdrop-filter: blur(20px) saturate(165%);
          border: 1px solid var(--dp-border-hover);
          box-shadow: var(--shadow);
          white-space: nowrap;
          z-index: 5;
        }
        .direct-panel.tools-up .direct-tools { bottom: calc(100% + 5px); }
        .direct-panel.tools-down .direct-tools { top: calc(100% + 5px); }
        .direct-tools::after { content: ""; position: absolute; left: 0; right: 0; height: 8px; }
        .direct-panel.tools-up .direct-tools::after { top: 100%; }
        .direct-panel.tools-down .direct-tools::after { bottom: 100%; }
        .direct-panel:hover .direct-tools { display: flex; }
        .direct-panel.is-dragging .direct-tools { display: none !important; }
        .direct-tools .icon-btn { color: var(--dp-btn); }
        .direct-tools .icon-btn:hover { background: var(--dp-btn-hover-bg); color: var(--dp-btn-hover-txt); }

        .qa-panel {
          position: fixed;
          right: 16px;
          bottom: 74px;
          pointer-events: auto;
          width: 368px;
          max-width: calc(100vw - 24px);
          max-height: 74vh;
          background: var(--glass-bg);
          backdrop-filter: blur(20px) saturate(165%);
          -webkit-backdrop-filter: blur(20px) saturate(165%);
          color: var(--text-main);
          border: 1px solid var(--card-border);
          border-radius: 12px;
          box-shadow: var(--shadow), inset 0 1px 0 var(--top-highlight);
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif;
          font-size: 12.5px;
          font-variant-numeric: tabular-nums;
          line-height: 1.55;
          display: none;
          flex-direction: column;
          overflow: hidden;
          user-select: none;
          opacity: var(--idle-opacity);
          transition: opacity 0.18s ease;
        }
        .hover-reveal .qa-panel { opacity: 0.1; }
        .qa-panel:hover,
        .qa-panel.is-dragging { opacity: 1 !important; }
        .qa-panel.is-dragging { border: 1px dashed var(--accent) !important; }
        .header {
          padding: 7px 10px;
          background: var(--header-bg);
          border-bottom: 1px solid var(--card-border);
          display: flex;
          justify-content: space-between;
          align-items: center;
          cursor: grab;
          touch-action: none;
          gap: 6px;
        }
        .title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
        .title { font-weight: 650; font-size: 11.5px; color: var(--text-strong); white-space: nowrap; }
        .actions { display: flex; gap: 2px; align-items: center; }
        .icon-btn {
          cursor: pointer;
          color: var(--text-muted);
          padding: 2px 6px;
          border-radius: 6px;
          font-size: 11px;
          transition: background 0.15s, color 0.15s;
          white-space: nowrap;
        }
        .icon-btn:hover { color: var(--text-strong); background: var(--hover-bg); }
        .icon-btn.auto-btn.on { color: var(--bank-fg); background: var(--bank-bg); font-weight: 600; }
        .icon-btn.tier-active { color: var(--accent); background: var(--accent-soft); font-weight: 600; }
        .qa-content { padding: 10px 11px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
        .qa-status {
          font-size: 11px;
          color: var(--text-muted);
          padding: 5px 8px;
          border-radius: 8px;
          background: var(--card-bg);
          border: 1px solid var(--card-border);
          display: none;
          overflow-wrap: anywhere;
        }
        .qa-status.err-status { color: #ef4444; }
        .answer-card {
          padding: 10px 11px;
          border-radius: 10px;
          background: var(--card-bg);
          border: 1px solid var(--card-border);
          transition: opacity 0.2s;
        }
        .answer-card.stale { opacity: 0.45; }
        .card-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 5px; }
        .card-head-left { display: flex; align-items: center; gap: 5px; }
        .card-label { font-size: 11px; font-weight: 600; color: var(--text-muted); }
        .type-badge { font-size: 10px; color: var(--accent); background: var(--accent-soft); padding: 1px 7px; border-radius: 99px; font-weight: 600; }
        .answer-val {
          font-size: 20px;
          font-weight: 750;
          color: var(--text-strong);
          letter-spacing: 0.4px;
          line-height: 1.25;
          font-variant-numeric: tabular-nums;
          overflow-wrap: anywhere;
        }
        .map-verify-bar {
          display: none;
          margin-top: 6px;
          padding: 5px 8px;
          border-radius: 7px;
          background: var(--miss-bg);
          color: var(--miss-fg);
          font-size: 11px;
          font-weight: 600;
          line-height: 1.4;
          overflow-wrap: anywhere;
        }
        .miss-diag-bar {
          display: none;
          margin-top: 6px;
          padding: 5px 8px;
          border-radius: 7px;
          background: var(--header-bg);
          border: 1px solid var(--card-border);
          color: var(--text-main);
          font-size: 11px;
          line-height: 1.4;
        }
        .fallback-model-btn {
          display: none;
          margin-top: 7px;
          padding: 5px 10px;
          border-radius: 7px;
          background: var(--accent);
          color: #ffffff;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          align-items: center;
          gap: 4px;
        }
        .fallback-model-btn:hover { opacity: 0.92; }
        .answer-reason {
          margin-top: 6px;
          padding-top: 6px;
          border-top: 1px dashed var(--card-border);
          font-size: 11.5px;
          color: var(--text-main);
          line-height: 1.5;
          display: none;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          word-break: break-word;
        }
        .question-card { padding: 8px 10px; border-radius: 10px; background: var(--card-bg); border: 1px solid var(--card-border); }
        .question-body { margin-top: 3px; font-size: 11.5px; color: var(--text-main); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; max-height: 28vh; overflow-y: auto; }
        .inline-code {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 11px;
          background: var(--code-bg);
          color: var(--code-text);
          padding: 1px 4px;
          border-radius: 4px;
          overflow-wrap: anywhere;
          word-break: break-all;
        }
        .code-block {
          margin: 5px 0;
          padding: 6px 8px;
          border-radius: 6px;
          background: var(--code-bg);
          border: 1px solid var(--card-border);
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 11px;
          line-height: 1.45;
          color: var(--code-text);
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          word-break: break-word;
          overflow-x: auto;
        }
        .footer {
          padding: 5px 10px;
          font-size: 10px;
          color: var(--text-muted);
          border-top: 1px solid var(--card-border);
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 6px;
        }
        .warn-text { color: #d97706 !important; font-weight: 600; }

      </style>

      <div class="stealth-fab" id="fabCapsule">
        <span class="idle-dot" id="idleDot" title="拖拽移动 | 悬停展开操作"></span>
        <div class="fab-menu">
          <span class="fab-act" id="fabSolveBtn" title="识别当前屏幕题目（支持单题与同屏多题）">识题</span>
          <span class="fab-act" id="fabCropBtn" title="手动框选单题">框选</span>
          <span class="fab-act" id="fabToggleBtn" title="显隐弹窗">窗</span>
          <span class="fab-act" id="fabBossBtn" title="彻底清屏，再按清屏键恢复">清屏</span>
        </div>
      </div>

      <div class="direct-panel surface-dark tools-up" id="directPanel" title="按住左键可全屏自由拖动">
        <div class="direct-row" id="directDragHeader">
          <span class="direct-dot" id="directDot"></span>
          <span class="src-pill" id="directSourcePill"></span>
          <span class="direct-answer" id="directAnswer">·</span>
          <span class="direct-sub" id="directSub"></span>
        </div>
        <div class="direct-map-bar" id="directMapBar"></div>
        <span class="direct-fallback-btn icon-btn" id="directFallbackBtn" title="当前为仅题库模式未命中，点击改用大模型解答此题">改用大模型解答</span>
        <div class="direct-tools">
          <span class="icon-btn" id="directCopyBtn" title="复制答案">复制</span>
          <span class="icon-btn" id="directTierBtn">档:默认</span>
          <span class="icon-btn auto-btn" id="directAutoBtn">自动</span>
          <span class="icon-btn" id="directFullBtn" title="绕过缓存强制重搜">重搜</span>
          <span class="icon-btn" id="directBackupBtn" title="改用备用模型重搜" style="display:none;">备线</span>
          <span class="icon-btn" id="directCropBtn" title="框选单题">框选</span>
          <span class="icon-btn" id="directToQaBtn" title="切换题目+答案卡片">解析</span>
          <span class="icon-btn" id="directCloseBtn" title="隐藏">✕</span>
        </div>
      </div>

      <div class="qa-panel" id="qaPanel">
        <div class="header" id="qaDragHeader">
          <div class="title-wrap">
            <span class="title">知微 · 参考</span>
            <span class="src-pill" id="qaSourcePill"></span>
          </div>
          <div class="actions">
            <span class="icon-btn" id="qaTierBtn">档:默认</span>
            <span class="icon-btn auto-btn" id="qaAutoBtn">自动</span>
            <span class="icon-btn" id="qaFullBtn" title="绕过缓存强制重搜">重搜</span>
            <span class="icon-btn" id="qaBackupBtn" title="改用备用模型重搜" style="display:none;">备线</span>
            <span class="icon-btn" id="qaCropBtn" title="框选单题">框选</span>
            <span class="icon-btn" id="qaToDirectBtn" title="切换紧凑纯答案">精简</span>
            <span class="icon-btn" id="qaCloseBtn" title="隐藏">✕</span>
          </div>
        </div>
        <div class="qa-content">
          <div class="qa-status" id="qaStatus"></div>
          <div class="answer-card" id="qaAnswerCard">
            <div class="card-head">
              <div class="card-head-left">
                <span class="card-label">结果</span>
                <span class="type-badge" id="qaTypeBadge">就绪</span>
              </div>
              <span class="icon-btn" id="qaCopyBtn" title="复制当前答案">复制</span>
            </div>
            <div class="answer-val" id="qaAnswerVal">—</div>
            <div class="map-verify-bar" id="qaMapBar"></div>
            <div class="miss-diag-bar" id="qaMissBar"></div>
            <span class="fallback-model-btn icon-btn" id="qaFallbackBtn">改用大模型解答此题</span>
            <div class="answer-reason" id="qaReason"></div>
          </div>
          <div class="question-card">
            <div class="card-head"><span class="card-label">题干核对</span></div>
            <div class="question-body" id="qaQuestion">单题页点「上一题 / 下一题」自动识题；同屏多题页可按识题快捷键一次性识别。</div>
          </div>
        </div>
        <div class="footer">
          <span id="qaIdleTip">随机保活中</span>
          <span id="qaShortcutHint">切题自动识题已开</span>
        </div>
      </div>

    `;
    shadow.appendChild(rootWrapEl);

    qaPanelEl = shadow.getElementById("qaPanel");
    directPanelEl = shadow.getElementById("directPanel");
    fabEl = shadow.getElementById("fabCapsule");
    idleDotEl = shadow.getElementById("idleDot");
    directDotEl = shadow.getElementById("directDot");

    qaAnswerCardEl = shadow.getElementById("qaAnswerCard");
    qaAnswerValEl = shadow.getElementById("qaAnswerVal");
    qaTypeBadgeEl = shadow.getElementById("qaTypeBadge");
    qaSourcePillEl = shadow.getElementById("qaSourcePill");
    qaCopyBtnEl = shadow.getElementById("qaCopyBtn");
    qaMapBarEl = shadow.getElementById("qaMapBar");
    qaMissBarEl = shadow.getElementById("qaMissBar");
    qaFallbackBtnEl = shadow.getElementById("qaFallbackBtn");
    qaReasonEl = shadow.getElementById("qaReason");
    qaQuestionEl = shadow.getElementById("qaQuestion");
    qaStatusEl = shadow.getElementById("qaStatus");
    qaIdleTipEl = shadow.getElementById("qaIdleTip");
    qaShortcutHintEl = shadow.getElementById("qaShortcutHint");
    qaAutoBtnEl = shadow.getElementById("qaAutoBtn");
    qaTierBtnEl = shadow.getElementById("qaTierBtn");
    qaBackupBtnEl = shadow.getElementById("qaBackupBtn");

    directAnswerEl = shadow.getElementById("directAnswer");
    directSubEl = shadow.getElementById("directSub");
    directSourcePillEl = shadow.getElementById("directSourcePill");
    directMapBarEl = shadow.getElementById("directMapBar");
    directFallbackBtnEl = shadow.getElementById("directFallbackBtn");
    directCopyBtnEl = shadow.getElementById("directCopyBtn");
    directAutoBtnEl = shadow.getElementById("directAutoBtn");
    directTierBtnEl = shadow.getElementById("directTierBtn");
    directBackupBtnEl = shadow.getElementById("directBackupBtn");

    rootWrapEl.addEventListener("mousedown", (e) => e.preventDefault());

    let fabDragging = false, fabMoved = false, fabPointerId = null;
    let fabStartX = 0, fabStartY = 0, fabOffsetX = 0, fabOffsetY = 0;

    const onFabMove = (e) => {
      if (!fabDragging || (fabPointerId !== null && e.pointerId !== fabPointerId)) return;
      if (!fabMoved && Math.abs(e.clientX - fabStartX) <= 4 && Math.abs(e.clientY - fabStartY) <= 4) return;
      fabMoved = true;
      e.preventDefault();
      e.stopImmediatePropagation();
      const rect = fabEl.getBoundingClientRect();
      const clamped = clampPosition(e.clientX - fabOffsetX, e.clientY - fabOffsetY, rect.width, rect.height);
      fabEl.style.left = `${clamped.left}px`;
      fabEl.style.top = `${clamped.top}px`;
      fabEl.style.right = "auto";
      fabEl.style.bottom = "auto";
    };
    const onFabUp = (e) => {
      if (!fabDragging || (fabPointerId !== null && e && e.pointerId !== undefined && e.pointerId !== fabPointerId)) return;
      fabDragging = false;
      if (fabPointerId !== null) {
        try { fabEl.releasePointerCapture(fabPointerId); } catch (_) {}
        fabPointerId = null;
      }
      window.removeEventListener("pointermove", onFabMove, true);
      window.removeEventListener("pointerup", onFabUp, true);
      window.removeEventListener("pointercancel", onFabUp, true);
      if (fabMoved) {
        const rect = fabEl.getBoundingClientRect();
        persistPosition("fab", rect.left, rect.top);
        setTimeout(() => { fabMoved = false; }, 0);
      }
    };
    fabEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target && e.target.closest(".fab-act"))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      fabDragging = true;
      fabMoved = false;
      fabPointerId = e.pointerId;
      fabStartX = e.clientX;
      fabStartY = e.clientY;
      const rect = fabEl.getBoundingClientRect();
      fabOffsetX = e.clientX - rect.left;
      fabOffsetY = e.clientY - rect.top;
      try { fabEl.setPointerCapture(e.pointerId); } catch (_) {}
      window.addEventListener("pointermove", onFabMove, true);
      window.addEventListener("pointerup", onFabUp, true);
      window.addEventListener("pointercancel", onFabUp, true);
    });

    shadow.getElementById("fabSolveBtn").addEventListener("click", (e) => {
      e.preventDefault();
      if (!fabMoved) triggerSolve(null, { forceFresh: true });
    });
    shadow.getElementById("fabCropBtn").addEventListener("click", (e) => {
      e.preventDefault();
      if (!fabMoved) startAreaSelection();
    });
    shadow.getElementById("fabToggleBtn").addEventListener("click", (e) => {
      e.preventDefault();
      if (!fabMoved) togglePanel();
    });
    shadow.getElementById("fabBossBtn").addEventListener("click", (e) => {
      e.preventDefault();
      if (!fabMoved) toggleBossClear(true);
    });

    const toggleAutoSolve = async () => {
      const nextState = !cfgAutoRecognize;
      cfgAutoRecognize = nextState;
      if (!nextState) cancelActiveAutoSolve();
      await safeStorageSet({ autoRecognizeEnabled: nextState });
      updateAutoToggleButtons();
      updateShortcutHints();
      startQuestionObserver();
    };
    qaAutoBtnEl.addEventListener("click", toggleAutoSolve);
    directAutoBtnEl.addEventListener("click", toggleAutoSolve);

    const cycleTier = async () => {
      const idx = TIER_CYCLE.indexOf(cfgReasoningEffort);
      cfgReasoningEffort = TIER_CYCLE[(idx + 1) % TIER_CYCLE.length];
      updateTierButtons();
      const { apiConfig } = await safeStorageGet(["apiConfig"]);
      await safeStorageSet({ apiConfig: { ...(apiConfig || {}), reasoningEffort: cfgReasoningEffort } });
    };
    qaTierBtnEl.addEventListener("click", cycleTier);
    directTierBtnEl.addEventListener("click", cycleTier);

    const copyLatestAnswer = () => {
      const txt = lastOutput?.summary?.answer || directAnswerEl?.textContent || qaAnswerValEl?.textContent || "";
      const clean = String(txt).trim();
      if (!clean || clean === "·" || clean === "—") return;
      navigator.clipboard?.writeText(clean).then(() => showTransientHint("已复制答案")).catch(() => {});
    };
    qaCopyBtnEl?.addEventListener("click", copyLatestAnswer);
    directCopyBtnEl?.addEventListener("click", copyLatestAnswer);
    const triggerFallbackModel = () => triggerSolve(null, { forceFresh: true, forceModelOverride: true, triggerLabel: "大模型补答" });
    qaFallbackBtnEl?.addEventListener("click", triggerFallbackModel);
    directFallbackBtnEl?.addEventListener("click", triggerFallbackModel);

    shadow.getElementById("qaFullBtn").addEventListener("click", () => triggerSolve(null, { forceFresh: true }));
    shadow.getElementById("qaBackupBtn").addEventListener("click", () => triggerSolve(null, { forceFresh: true, preferBackup: true, triggerLabel: "备线" }));
    shadow.getElementById("qaCropBtn").addEventListener("click", () => startAreaSelection());
    shadow.getElementById("qaCloseBtn").addEventListener("click", () => togglePanel(false));
    shadow.getElementById("qaToDirectBtn").addEventListener("click", () => switchDisplayMode("answer_only"));

    shadow.getElementById("directFullBtn").addEventListener("click", () => triggerSolve(null, { forceFresh: true }));
    shadow.getElementById("directBackupBtn").addEventListener("click", () => triggerSolve(null, { forceFresh: true, preferBackup: true, triggerLabel: "备线" }));
    shadow.getElementById("directCropBtn").addEventListener("click", () => startAreaSelection());
    shadow.getElementById("directCloseBtn").addEventListener("click", () => togglePanel(false));
    shadow.getElementById("directToQaBtn").addEventListener("click", () => switchDisplayMode("qa"));

    makeDraggable(qaPanelEl, shadow.getElementById("qaDragHeader"), "qa");
    makeDraggable(directPanelEl, directPanelEl, "direct", updateAdaptiveSurface);

    createCropUI();
    applyStealthAppearance();
    applySavedPositions();
    updateShortcutHints();
    updateAutoToggleButtons();
    updateTierButtons();
    syncVisibility();
    updateIdleIndicator();
  }

  function toggleBossClear(forceHide) {
    isBossHidden = forceHide !== undefined ? forceHide : !isBossHidden;
    if (isBossHidden) {
      if (isSelecting) cancelCropSelection?.();
      if (autoHideTimer) clearTimeout(autoHideTimer);
      if (fabEl) fabEl.style.display = "none";
      if (qaPanelEl) qaPanelEl.style.display = "none";
      if (directPanelEl) directPanelEl.style.display = "none";
      isVisible = false;
    }
    if (!isBossHidden && isPageUIMode() && lastOutput.status === "idle") togglePanel(true);
    else presentOutput();
  }

  function switchDisplayMode(newMode) {
    cfgDisplayMode = newMode === "qa" ? "qa" : "answer_only";
    void safeStorageSet({ displayMode: cfgDisplayMode });
    if (isPageUIMode() && isVisible && qaPanelEl && directPanelEl) {
      qaPanelEl.style.display = cfgDisplayMode === "qa" ? "flex" : "none";
      directPanelEl.style.display = cfgDisplayMode === "answer_only" ? "flex" : "none";
      applySavedPositions();
      renderPageOutput();
    }
  }

  function syncVisibility() {
    if (!isPageUIMode()) {
      if (!isSelecting) destroyPageUI();
      return;
    }
    if (!fabEl || !qaPanelEl || !directPanelEl) return;
    if (!isActiveOnSite() || isBossHidden || capturePending || isSelecting) {
      fabEl.style.display = "none";
      qaPanelEl.style.display = "none";
      directPanelEl.style.display = "none";
      isVisible = false;
      return;
    }
    fabEl.style.display = cfgShowFab ? "flex" : "none";
  }

  function togglePanel(show) {
    if (!isActiveOnSite() || !isPageUIMode() || capturePending || isSelecting) return;
    isBossHidden = false;
    initUI();
    if (!qaPanelEl || !directPanelEl) return;
    isVisible = show !== undefined ? show : !isVisible;
    if (!isVisible) {
      qaPanelEl.style.display = "none";
      directPanelEl.style.display = "none";
    } else {
      qaPanelEl.style.display = cfgDisplayMode === "qa" ? "flex" : "none";
      directPanelEl.style.display = cfgDisplayMode === "answer_only" ? "flex" : "none";
      syncVisibility();
      applySavedPositions();
      renderPageOutput();
      requestAnimationFrame(() => applySavedPositions());
    }
  }

  function renderPageOutput() {
    const { rawText, status, statusText, badgeExtra, summary, stale } = lastOutput;
    clearStaleVisuals();
    if (rawText || summary?.answer || summary?.source === "miss") {
      renderOutput(rawText, cfgDisplayMode, badgeExtra, summary);
    } else if (status === "loading" || status === "error") {
      if (qaAnswerValEl) qaAnswerValEl.textContent = status === "error" ? "—" : "···";
      if (qaTypeBadgeEl) qaTypeBadgeEl.textContent = "";
      if (qaReasonEl) qaReasonEl.style.display = "none";
      if (qaQuestionEl) qaQuestionEl.textContent = "";
      renderStatus(statusText, status === "error");
    }
    if (stale) markAnswerStale();
  }

  function syncExternalExtensionOutputs() {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return;
    }
    if (isBookmarkMode()) {
      void safeSendMessage({ action: "REFRESH_ANSWER_BOOKMARK" });
    }
    if (isBadgeMode()) {
      const { status, rawText, statusText, badgeExtra, summary, stale } = lastOutput;
      const clear = isBossHidden || !isActiveOnSite() || stale;
      void safeSendMessage({ action: "PRESENT_BADGE", status: clear ? "idle" : status, rawText, statusText, badgeExtra, summary });
    }
  }

  function presentOutput(completed = false) {
    // 同一个标签页保留结果状态，多通道（如通道 C + 通道 D）并行同步输出。
    syncExternalExtensionOutputs();
    if (!isPageUIMode() || !isActiveOnSite() || capturePending || isSelecting || isBossHidden) return;
    initUI();
    syncVisibility();
    if (lastOutput.status === "idle") return;
    togglePanel(true);
    if (completed) triggerReadyPulse();
    if (lastOutput.status === "done") {
      scheduleAutoHideIfNeeded();
    }
  }

  function afterNextPaint(callback, delayMs = 65) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(callback, delayMs);
      });
    });
  }

  const NON_EXAM_AUTO_HOST_RE =
    /(?:^|\.)(?:github\.com|gitlab\.com|bitbucket\.org|npmjs\.com|google\.com|bing\.com|baidu\.com|zhihu\.com|bilibili\.com|youtube\.com|twitter\.com|x\.com|reddit\.com|stackoverflow\.com|npmjs\.org|taobao\.com|jd\.com|tmall\.com)$/i;

  function hasExamFeaturesForAutoSolve() {
    if (IS_EXAM_SITE) return true;
    const host = (location.hostname || "").toLowerCase();
    // 明显为代码托管/搜索引擎/视频社交等普通网页时，除非页面明确存在至少 2 个选择题单选/复选控件，否则禁止自动识别误抓（BUG-023）
    if (NON_EXAM_AUTO_HOST_RE.test(host)) {
      const choiceInputs = document.querySelectorAll('input[type="radio"], [role="radio"]').length;
      return choiceInputs >= 2;
    }
    const qs = extractVisibleQuestionsForBank(null, extractQuestionState());
    if (Array.isArray(qs) && qs.some((q) => q && (q.stem?.length >= 6 || (Array.isArray(q.options) && q.options.length >= 2)))) {
      return true;
    }
    const radioCount = document.querySelectorAll('input[type="radio"], [role="radio"]').length;
    return radioCount >= 2;
  }

  function triggerSolve(manualCropInfo, opts = {}) {
    if (!isActiveOnSite() || isSelecting) return;
    const isAuto = !!opts.isAuto;
    if (isAuto && !cfgAutoRecognize) return;
    if (isAuto && !manualCropInfo && !hasExamFeaturesForAutoSolve()) return;
    const forceFresh = !!opts.forceFresh;
    const preferBackup = !!opts.preferBackup;
    const forceModelOverride = !!opts.forceModelOverride;
    const triggerLabel = opts.triggerLabel || "";

    if (clickSolveTimer) {
      clearTimeout(clickSolveTimer);
      clickSolveTimer = null;
    }
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }

    const snapState = extractQuestionState();
    lastQuestionState = snapState;
    if (!manualCropInfo) lastMultiBatch = snapState.multiNums;

    const mySeq = ++solveSeq;
    if (currentPort) {
      try { currentPort.disconnect(); } catch (_) {}
      currentPort = null;
    }
    let finalCrop = manualCropInfo || null;
    let cropSource = manualCropInfo ? "manual" : "full";
    if (!finalCrop && cfgSmartCrop) {
      const autoCard = detectMainQuestionCardRect(snapState);
      if (autoCard) {
        finalCrop = autoCard;
        cropSource = "auto_card";
      }
    }

    const extractedQuestions = extractStructuredQuestions(manualCropInfo || null, finalCrop, snapState);
    const optionSig = extractedQuestions.length
      ? extractedQuestions.map(q => `${q.pageNumber ?? ""}:${(q.options || []).map(o => `${o.letter}=${o.text.slice(0, 12)}`).join(",")}`).join("|").slice(0, 200)
      : "";
    const activeMode = cfgDisplayMode;
    const activeCacheGeneration = cacheGeneration;
    const cacheKey = snapState.key ? `${cfgSolveMode}|${cfgQuestionLayout}|${activeMode}|${snapState.key}|${optionSig}` : "";

    // 缓存只复用同一策略、布局与选项顺序下的完整识题，手动框选和强制大模型有独立范围。
    if (!manualCropInfo && !forceFresh && !preferBackup && !forceModelOverride && cfgUseCache && cacheKey && sessionAnswerCache.has(cacheKey)) {
      const cached = sessionAnswerCache.get(cacheKey);
      isSolving = false;
      capturePending = false;
      activeSolveKey = "";
      activeSolveIsAuto = false;
      lastSolvedKey = snapState.key;
      lastAutoSolveAt = Date.now();
      lastOutput = { ...cached, status: "done", badgeExtra: cached.badgeExtra || "缓存" };
      previousCommittedOutput = { ...lastOutput };
      if (!questionObserver && cfgDetectSwitch) startQuestionObserver();
      presentOutput(true);
      void safeSendMessage({
        action: "SYNC_CACHED_OUTPUT",
        isAuto,
        rawText: cached.rawText,
        summary: cached.summary,
        badgeExtra: cached.badgeExtra,
        label: triggerLabel || (snapState.index !== null ? `第${snapState.index}题` : "缓存")
      });
      return;
    }

    if (lastOutput.status === "done") previousCommittedOutput = { ...lastOutput };
    else if (lastOutput.status === "idle") previousCommittedOutput = null;
    isSolving = true;
    capturePending = true;
    activeSolveKey = snapState.key || "";
    activeSolveIsAuto = isAuto;
    lastAutoSolveAt = Date.now();
    lastOutput = { status: "loading", statusText: triggerLabel ? `${triggerLabel} · 识题中…` : "识题中…" };

    if (isPageUIMode()) syncVisibility();
    else if (cropOverlayEl) destroyPageUI();
    presentOutput();

    const fail = text => {
      isSolving = false;
      capturePending = false;
      activeSolveKey = "";
      activeSolveIsAuto = false;
      lastOutput = { status: "error", statusText: text };
      presentOutput();
    };

    afterNextPaint(() => {
      if (mySeq !== solveSeq) return;
      if (isAuto && !cfgAutoRecognize) {
        cancelActiveAutoSolve();
        return;
      }
      if (!isExtensionContextAlive()) {
        handleInvalidatedContext();
        fail("扩展已更新，请刷新网页后重试。");
        return;
      }
      try {
        currentPort = chrome.runtime.connect({ name: "EXAM_SOLVE_STREAM" });
      } catch (err) {
        if (isContextInvalidError(err)) handleInvalidatedContext();
        fail("无法连接扩展后台，请重新加载网页。");
        return;
      }
      let accumulated = "";

      currentPort.onDisconnect.addListener(() => {
        try { void chrome.runtime?.lastError; } catch (_) {}
        if (mySeq === solveSeq) {
          currentPort = null;
          if (isSolving) {
            if (isAuto) {
              if (!cfgAutoRecognize) {
                cancelActiveAutoSolve();
              } else {
                void safeStorageGet(["autoRecognizeEnabled"]).then((data) => {
                  if (mySeq !== solveSeq || !isSolving) return;
                  if (data.autoRecognizeEnabled !== true) {
                    cfgAutoRecognize = false;
                    cancelActiveAutoSolve();
                  } else {
                    fail("识题连接中断，请重试。");
                  }
                });
              }
            } else {
              fail("识题连接中断，请重试。");
            }
          }
        }
      });

      currentPort.onMessage.addListener((msg) => {
        if (mySeq !== solveSeq) return;
        if (msg.type === "CANCELLED") {
          cancelActiveAutoSolve();
          return;
        }
        if (isAuto && !cfgAutoRecognize) {
          cancelActiveAutoSolve();
          return;
        }
        if (msg.type === "CAPTURED") {
          capturePending = false;
          if (isPageUIMode()) presentOutput();
        } else if (msg.type === "STATUS") {
          lastOutput = { status: "loading", statusText: msg.text };
          presentOutput();
        } else if (msg.type === "CLEAR") {
          accumulated = "";
          lastOutput = { status: "loading", statusText: "识题中…" };
        } else if (msg.type === "CHUNK") {
          accumulated += msg.text;
          lastOutput.rawText = accumulated;
          if (isPageUIMode()) presentOutput();
        } else if (msg.type === "DONE") {
          isSolving = false;
          capturePending = false;
          activeSolveKey = "";
          activeSolveIsAuto = false;
          const rawText = msg.summary?.raw || accumulated;
          const summary = msg.summary;
          const complete = rawText && !rawText.includes("滚屏");
          if (!manualCropInfo) lastSolvedKey = complete ? snapState.key : "";
          const badgeExtra = msg.badgeExtra || (msg.usedBackup ? "备线" : "");
          if (!manualCropInfo && cfgUseCache && cacheKey && complete && activeCacheGeneration === cacheGeneration) {
            sessionAnswerCache.set(cacheKey, { rawText, summary, badgeExtra });
            if (sessionAnswerCache.size > 120) {
              const firstKey = sessionAnswerCache.keys().next().value;
              sessionAnswerCache.delete(firstKey);
            }
          }
          lastOutput = { status: "done", rawText, summary, badgeExtra };
          if (hasQuestionChanged(snapState, extractQuestionState())) lastOutput.stale = true;
          previousCommittedOutput = { ...lastOutput };
          if (!questionObserver && cfgDetectSwitch) startQuestionObserver();
          presentOutput(true);
          closeSolvePort();
        } else if (msg.type === "MISS") {
          isSolving = false;
          capturePending = false;
          activeSolveKey = "";
          activeSolveIsAuto = false;
          lastOutput = {
            status: "done",
            rawText: msg.summary?.raw || "",
            summary: msg.summary,
            badgeExtra: msg.badgeExtra || "未命中"
          };
          previousCommittedOutput = { ...lastOutput };
          presentOutput(true);
          closeSolvePort();
        } else if (msg.type === "ERROR") {
          fail(msg.error);
          closeSolvePort();
        }
      });

      currentPort.postMessage({
        action: "START_SOLVE",
        cropInfo: finalCrop,
        cropSource,
        detectedMulti: !!snapState.isMultiVisible,
        displayMode: activeMode,
        solveMode: cfgSolveMode,
        forceModelOverride,
        extractedQuestions,
        isAuto,
        preferBackup,
        triggerLabel
      });
    }, manualCropInfo ? 90 : (isPageUIMode() ? 65 : 20));
  }

  function setupCropEvents() {
    let drawing = false, startX = 0, startY = 0, activePointerId = null;

    const finishSelection = (endX, endY, cancelled) => {
      if (!isSelecting) return;
      drawing = false;
      isSelecting = false;

      if (activePointerId !== null) {
        try { cropOverlayEl.releasePointerCapture(activePointerId); } catch (_) {}
        activePointerId = null;
      }

      if (cropBoxEl) cropBoxEl.style.display = "none";
      if (cropOverlayEl) cropOverlayEl.style.display = "none";
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("keydown", onEsc, true);

      if (cancelled) {
        if (!isPageUIMode()) destroyPageUI();
        else presentOutput();
        return;
      }

      const vw = Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);
      const vh = Math.min(window.innerHeight, document.documentElement.clientHeight || window.innerHeight);
      const x1 = Math.max(0, Math.min(vw, startX));
      const y1 = Math.max(0, Math.min(vh, startY));
      const x2 = Math.max(0, Math.min(vw, endX));
      const y2 = Math.max(0, Math.min(vh, endY));

      const rect = {
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
        viewportWidth: vw,
        viewportHeight: vh
      };

      if (rect.width >= 16 && rect.height >= 16) {
        triggerSolve(rect, { forceFresh: true, triggerLabel: "框选" });
      } else {
        if (!isPageUIMode()) destroyPageUI();
        else presentOutput();
      }
    };

    const onEsc = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        finishSelection(0, 0, true);
      }
    };
    const onPointerMove = (e) => {
      if (!drawing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const w = Math.abs(e.clientX - startX);
      const h = Math.abs(e.clientY - startY);
      cropBoxEl.style.left = `${x}px`;
      cropBoxEl.style.top = `${y}px`;
      cropBoxEl.style.width = `${w}px`;
      cropBoxEl.style.height = `${h}px`;
      cropSizeEl.textContent = `${Math.round(w)}×${Math.round(h)}`;
    };
    const onPointerUp = (e) => {
      if (!drawing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finishSelection(e.clientX, e.clientY, false);
    };
    const onPointerCancel = () => {
      if (drawing) finishSelection(0, 0, true);
    };

    cropOverlayEl.addEventListener("pointerdown", (e) => {
      if (!isSelecting || e.button !== 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      drawing = true;
      startX = e.clientX;
      startY = e.clientY;
      activePointerId = e.pointerId;
      try { cropOverlayEl.setPointerCapture(e.pointerId); } catch (_) {}
      cropBoxEl.style.left = `${startX}px`;
      cropBoxEl.style.top = `${startY}px`;
      cropBoxEl.style.width = "0px";
      cropBoxEl.style.height = "0px";
      cropBoxEl.style.display = "block";
      cropSizeEl.textContent = "0×0";
    });

    cropOverlayEl.addEventListener("contextmenu", (e) => {
      if (!isSelecting) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finishSelection(0, 0, true);
    });

    cancelCropSelection = () => finishSelection(0, 0, true);
    cropOverlayEl.__bindGlobal = () => {
      window.addEventListener("pointermove", onPointerMove, true);
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", onPointerCancel, true);
      window.addEventListener("keydown", onEsc, true);
    };
  }

  function startAreaSelection() {
    if (isSelecting || capturePending || !isActiveOnSite()) return;
    if (isPageUIMode()) initUI();
    else createCropUI();
    isSelecting = true;
    if (qaPanelEl) qaPanelEl.style.display = "none";
    if (directPanelEl) directPanelEl.style.display = "none";
    if (fabEl) fabEl.style.display = "none";
    cropBoxEl.style.display = "none";
    cropOverlayEl.style.display = "block";
    if (typeof cropOverlayEl.__bindGlobal === "function") cropOverlayEl.__bindGlobal();
  }

  function runShortcut(action, source) {
    if (source) {
      const previous = shortcutTriggers.get(action);
      const now = performance.now();
      if (previous && previous.source !== source && now - previous.at < 180) return;
      shortcutTriggers.set(action, { source, at: now });
    }
    if (source !== "pageShortcut" && source !== "doubleTap") cfgExamOnly = false;
    if (action === "BOSS_TOGGLE") {
      toggleBossClear();
    } else if (action === "TRIGGER_SOLVE") {
      if (source !== "pageShortcut" && source !== "doubleTap") isBossHidden = false;
      triggerSolve(null, { forceFresh: true });
    } else if (action === "START_CROP") {
      if (source === "pageShortcut") startAreaSelection();
      else setTimeout(startAreaSelection, 90);
    } else if (action === "SWITCH_MODE") {
      if (isPageUIMode()) {
        if (source !== "pageShortcut") isBossHidden = false;
        initUI();
        if (!isVisible) togglePanel(true);
      }
      switchDisplayMode(cfgDisplayMode === "qa" ? "answer_only" : "qa");
    } else if (action === "TOGGLE_AUTO_RECOGNIZE") {
      const nextState = !cfgAutoRecognize;
      if (!nextState) cancelActiveAutoSolve();
      void safeSendMessage({ action: "TOGGLE_AUTO_RECOGNIZE", source: source || "pageShortcut" }).then((res) => {
        if (!res?.ok) {
          cfgAutoRecognize = nextState;
          void safeStorageSet({ autoRecognizeEnabled: nextState });
        }
      });
      if (isPageUIMode() && isVisible && !isBossHidden) {
        showTransientHint(nextState ? "自动识别已开启" : "自动识别已关闭");
      }
    } else if (action === "TOGGLE_BADGE_CHANNEL") {
      void safeSendMessage({ action: "TOGGLE_BADGE_CHANNEL", source: source || "pageShortcut" }).then((res) => {
        if (res?.ok && isPageUIMode() && isVisible && !isBossHidden) {
          showTransientHint(res.enabled ? "通道 B 角标已开启" : "通道 B 角标已关闭");
        }
      });
    } else if (action === "TOGGLE_TOOLBAR_ICON") {
      void safeSendMessage({ action: "TOGGLE_TOOLBAR_ICON", source: source || "pageShortcut" }).then((res) => {
        if (res?.ok && isPageUIMode() && isVisible && !isBossHidden) {
          showTransientHint(res.hidden ? "工具栏图标已隐身" : "工具栏图标已恢复显示");
        }
      });
    }
  }

  const shortcutActions = Object.values(examShortcuts.actions);
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "PING_READY") {
      const st = extractQuestionState();
      sendResponse({ ok: true, isExamSite: IS_EXAM_SITE, detectedMulti: !!st.isMultiVisible, cacheSize: sessionAnswerCache.size });
    } else if (msg.action === "READ_BOOKMARK_ANSWER") {
      const active = isActiveOnSite();
      const visibleAnswer = active && !isBossHidden && !lastOutput.stale && lastOutput.status === "done";
      sendResponse({
        answer: visibleAnswer ? lastOutput.summary?.answer || lastOutput.rawText : "",
        bossHidden: isBossHidden,
        stale: lastOutput.stale === true,
        active
      });
    } else if (msg.action === "CLEAR_CACHE") {
      clearAnswerCache();
      sendResponse({ ok: true });
    } else if (msg.action === "FORCE_SOLVE_MODEL") {
      cfgExamOnly = false;
      isBossHidden = false;
      triggerSolve(null, { forceFresh: true, forceModelOverride: true, triggerLabel: "大模型补答" });
      sendResponse({ ok: true });
    } else if (msg.action === "TOGGLE_PANEL") {
      cfgExamOnly = false;
      isBossHidden = false;
      if (isPageUIMode()) {
        initUI();
        togglePanel();
      }
      sendResponse({ ok: true });
    } else if (shortcutActions.some(action => action.message === msg.action)) {
      if (msg.source === "chromeShortcut") doubleTap.reset();
      runShortcut(msg.action, msg.source);
      sendResponse({ ok: true });
    }
  });

  function allowPageShortcut(e) {
    return isActiveOnSite() && !isSelecting && !examShortcuts.isComposing(e) && !isEditableTarget(e);
  }

  function handleGlobalKeydown(e) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return;
    }
    if (isSelecting || examShortcuts.isComposing(e)) {
      doubleTap.reset();
      return;
    }
    const globalPages = [
      ["auto", "TOGGLE_AUTO_RECOGNIZE"],
      ["badge", "TOGGLE_BADGE_CHANNEL"],
      ["icon", "TOGGLE_TOOLBAR_ICON"]
    ];
    for (const [pageKey, msgAction] of globalPages) {
      const sc = cfgShortcuts[pageKey] || DEFAULT_SHORTCUTS[pageKey];
      if (sc && examShortcuts.match(e, sc)) {
        const hasModOrFn = e.altKey || e.ctrlKey || e.metaKey || /^F([1-9]|1[0-2])$/.test(e.code || "");
        if (hasModOrFn || !isEditableTarget(e)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          doubleTap.reset();
          if (!e.repeat) runShortcut(msgAction, "pageShortcut");
          return;
        }
      }
    }
    if (!allowPageShortcut(e)) {
      doubleTap.reset();
      return;
    }
    if (cfgDoubleOption) doubleTap.keydown(e);
    const action = shortcutActions.find(
      ({ page }) => page !== "auto" && page !== "badge" && page !== "icon" && examShortcuts.match(e, cfgShortcuts[page])
    );
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) runShortcut(action.message, "pageShortcut");
  }

  function handleGlobalKeyup(e) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return;
    }
    if (cfgDoubleOption && allowPageShortcut(e)) doubleTap.keyup(e);
    else doubleTap.reset();
  }

  const ANSWER_SHEET_NUM_RE = /^(\d{1,3})(?:当前|已答|未答|标记)?$/;

  function isElementDisabled(el) {
    const control = el.closest?.('button, [role="button"]') || el;
    return (
      control.disabled === true ||
      control.getAttribute?.("disabled") !== null ||
      control.getAttribute?.("aria-disabled") === "true" ||
      control.classList?.contains("ant-btn-disabled") === true
    );
  }

  // P0: 答题卡邻域防误触校验 + 多平台切题按钮（兼容 Ant Design 按钮内 <span> 与带「当前」角标的数字格）
  function isGenuineAnswerSheetCell(el) {
    let container = el.parentElement;
    for (let up = 0; up < 2 && container && container !== document.body; up++) {
      const children = container.children;
      if (children && children.length >= 3) {
        let numCellCount = 0;
        for (let i = 0; i < Math.min(children.length, 60); i++) {
          const ch = children[i];
          const t = (ch.innerText || ch.textContent || "").replace(/\s+/g, "").trim();
          if (ANSWER_SHEET_NUM_RE.test(t)) {
            const r = ch.getBoundingClientRect();
            if (r.width >= 16 && r.width <= 96 && r.height >= 16 && r.height <= 64) {
              numCellCount++;
              if (numCellCount >= 3) return true;
            }
          }
        }
      }
      container = container.parentElement;
    }
    return false;
  }

  function detectExamNavClick(target) {
    if (!target || target.nodeType !== 1) return null;
    if (hostEl && (target === hostEl || hostEl.contains(target))) return null;

    let el = target;
    for (let depth = 0; depth < 6 && el && el !== document.body && el !== document.documentElement; depth++) {
      const rawText = (el.innerText || el.textContent || "").replace(/\s+/g, "").trim();
      const pureText = rawText.replace(/[<>〈〉《》←→↑↓‹›«»·•\-()（）]/g, "");

      if (/^(上一题|下一题|上题|下题|下一组|换一批)$/.test(pureText)) {
        if (isElementDisabled(el)) return null;
        return { kind: "nav_btn", dir: pureText.includes("上") ? "prev" : "next", label: pureText };
      }

      if (/^(开始答题|开始测试|开始考试|进入考试|继续答题|测试一下)$/.test(pureText)) {
        if (isElementDisabled(el)) return null;
        return { kind: "start_btn", dir: "start", label: "识题" };
      }

      const numMatch = rawText.match(ANSWER_SHEET_NUM_RE);
      if (numMatch) {
        const num = parseInt(numMatch[1], 10);
        const tag = el.tagName;
        if (num >= 1 && num <= 300 && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
          const rect = el.getBoundingClientRect();
          if (rect.width >= 16 && rect.width <= 96 && rect.height >= 16 && rect.height <= 64) {
            if (isGenuineAnswerSheetCell(el)) {
              return { kind: "card_num", dir: "jump", num, label: `第${num}题` };
            }
          }
        }
      }
      el = el.parentElement;
    }
    return null;
  }

  function handleExamNavClick(e) {
    if (!isExtensionContextAlive()) {
      handleInvalidatedContext();
      return;
    }
    if (!cfgAutoRecognize || !cfgClickAutoSolve || !isActiveOnSite() || isSelecting || isExamFinishedState()) return;
    if (e.button !== 0) return;

    const nav = detectExamNavClick(e.target);
    if (!nav) return;

    const beforeState = extractQuestionState();
    if (nav.kind === "nav_btn" && beforeState.index !== null && beforeState.total !== null) {
      if (nav.dir === "prev" && beforeState.index <= 1) return;
      if (nav.dir === "next" && beforeState.index >= beforeState.total) return;
    }

    if (clickSolveTimer) {
      clearTimeout(clickSolveTimer);
      clickSolveTimer = null;
    }

    if (isPageUIMode() && isVisible && !isBossHidden) {
      renderStatus(`${nav.label} · 切题中...`, false);
    }

    const startTime = Date.now();
    const maxWaitMs = nav.kind === "start_btn" ? 1100 : 650;

    const pollUntilReady = () => {
      clickSolveTimer = null;
      if (!cfgAutoRecognize || !cfgClickAutoSolve || !isActiveOnSite() || isSelecting || document.hidden || isExamFinishedState()) return;

      const afterState = extractQuestionState();
      const changed = hasQuestionChanged(beforeState, afterState);
      const elapsed = Date.now() - startTime;

      if (changed) {
        clickSolveTimer = setTimeout(() => {
          clickSolveTimer = null;
          if (!cfgAutoRecognize || !cfgClickAutoSolve) return;
          const label = afterState.isMultiVisible
            ? `多题(${afterState.multiNums.join(",")})`
            : (afterState.index !== null ? `第${afterState.index}题` : nav.label);
          triggerSolve(null, { isAuto: true, triggerLabel: label });
        }, 120);
        return;
      }

      if (elapsed < maxWaitMs) {
        clickSolveTimer = setTimeout(pollUntilReady, 100);
        return;
      }

      const finalLabel = afterState.isMultiVisible
        ? `多题(${afterState.multiNums.join(",")})`
        : (afterState.index !== null ? `第${afterState.index}题` : nav.label);
      triggerSolve(null, { isAuto: true, triggerLabel: finalLabel });
    };

    clickSolveTimer = setTimeout(pollUntilReady, nav.kind === "start_btn" ? 450 : 140);
  }

  window.addEventListener("click", handleExamNavClick, { capture: true, passive: true });
  window.addEventListener("keydown", handleGlobalKeydown, true);
  window.addEventListener("blur", doubleTap.reset);
  window.addEventListener("compositionstart", doubleTap.reset, true);
  window.addEventListener("keyup", handleGlobalKeyup, true);
  window.addEventListener("pagehide", handlePageHide);

  const contentSettings = [
      "apiConfig",
      "outputChannel",
      "resultOutput",
      "displayMode",
      "solveMode",
      "questionLayout",
      "stealthTheme",
      "stealthOpacity",
      "hoverReveal",
      "autoHideSec",
      "doubleOption",
      "showFab",
      "keepAlive",
      "smartCrop",
      "useCache",
      "syllabusMode",
      "customPrompt",
      "questionBankRevision",
      "examOnly",
      "autoRecognizeEnabled",
      "clickAutoSolve",
      "detectSwitch",
      "autoSolveOnSwitch",
      "multiScrollAutoSolve",
      "shortcuts",
      "uiPositionsV90"
  ];
  void safeStorageGet(contentSettings).then((data) => {
      if (!isExtensionContextAlive()) return;
      outputSettings = { outputChannel: data.outputChannel, resultOutput: data.resultOutput };
      cfgOutput = readResultOutput(outputSettings);
      applyModelSettings(data.apiConfig);
      cfgDisplayMode = data.displayMode === "qa" ? "qa" : "answer_only";
      cfgSolveMode = ["bank_only", "hybrid", "model_only"].includes(data.solveMode) ? data.solveMode : "hybrid";
      cfgQuestionLayout = ["auto", "single", "multi"].includes(data.questionLayout) ? data.questionLayout : "auto";
      cfgTheme = ["auto", "light", "footer"].includes(data.stealthTheme) ? data.stealthTheme : "auto";
      cfgOpacity = typeof data.stealthOpacity === "number" ? data.stealthOpacity : 72;
      cfgHoverReveal = data.hoverReveal === true;
      cfgAutoHideSec = Number(data.autoHideSec) || 0;
      cfgDoubleOption = data.doubleOption !== false;
      cfgShowFab = data.showFab !== false;
      cfgKeepAlive = data.keepAlive !== false;
      cfgSmartCrop = data.smartCrop !== false;
      cfgUseCache = data.useCache !== false;
      cfgExamOnly = data.examOnly === true;
      cfgAutoRecognize = data.autoRecognizeEnabled === true;
      cfgClickAutoSolve = data.clickAutoSolve !== false;
      cfgDetectSwitch = data.detectSwitch !== false;
      cfgAutoSolve = data.autoSolveOnSwitch === true;
      cfgMultiScrollAutoSolve = data.multiScrollAutoSolve === true;
      scrollPositionsByTarget = new WeakMap();
      scrollPositionsByTarget.set(window, window.scrollY);
      activeScrollTarget = null;
      if (cfgMultiScrollAutoSolve) lastMultiBatch = extractQuestionState().multiNums;
      if (data.shortcuts && typeof data.shortcuts === "object") {
        cfgShortcuts = { ...DEFAULT_SHORTCUTS, ...data.shortcuts };
      }
      if (data.uiPositionsV90 && typeof data.uiPositionsV90 === "object") {
        savedPositions = data.uiPositionsV90;
      }

      if (isActiveOnSite()) {
        presentOutput();
        startKeepAliveLoops();
        startQuestionObserver();
      }
    });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !contentSettings.some(key => key in changes)) return;
    const previousKey = activeChannelsKey();
    const wasPageMode = isPageUIMode();
    if (changes.outputChannel) outputSettings.outputChannel = changes.outputChannel.newValue;
    if (changes.resultOutput) outputSettings.resultOutput = changes.resultOutput.newValue;
    cfgOutput = readResultOutput(outputSettings);
    const changedChannel = activeChannelsKey() !== previousKey;
    if (wasPageMode && !isPageUIMode()) {
      // 关闭页内浮窗通道时结束进行中的框选，及时移除浮窗节点与事件监听。
      if (isSelecting) cancelCropSelection?.();
      destroyPageUI();
      if (autoHideTimer) clearTimeout(autoHideTimer);
    }
    if (changes.apiConfig) {
      applyModelSettings(changes.apiConfig.newValue);
    }
    if (changes.apiConfig || changes.syllabusMode || changes.customPrompt || changes.questionBankRevision || changes.solveMode) clearAnswerCache();
    if (changes.solveMode) {
      cfgSolveMode = ["bank_only", "hybrid", "model_only"].includes(changes.solveMode.newValue)
        ? changes.solveMode.newValue
        : "hybrid";
    }
    if (changes.questionLayout) {
      cfgQuestionLayout = ["auto", "single", "multi"].includes(changes.questionLayout.newValue)
        ? changes.questionLayout.newValue
        : "auto";
    }
    if (changes.showFab) cfgShowFab = changes.showFab.newValue !== false;
    if (changes.keepAlive) cfgKeepAlive = changes.keepAlive.newValue !== false;
    if (changes.smartCrop) cfgSmartCrop = changes.smartCrop.newValue !== false;
    if (changes.useCache) cfgUseCache = changes.useCache.newValue !== false;
    if (changes.examOnly) cfgExamOnly = changes.examOnly.newValue === true;
    if (changes.autoRecognizeEnabled) {
      const nextAuto = changes.autoRecognizeEnabled.newValue === true;
      const turnedOff = cfgAutoRecognize && !nextAuto;
      const turnedOn = !cfgAutoRecognize && nextAuto;
      cfgAutoRecognize = nextAuto;
      if (turnedOff) cancelActiveAutoSolve();
      if (turnedOn && cfgMultiScrollAutoSolve) {
        scrollPositionsByTarget = new WeakMap();
        scrollPositionsByTarget.set(window, window.scrollY);
        activeScrollTarget = null;
        lastMultiBatch = extractQuestionState().multiNums;
      }
    }
    if (changes.clickAutoSolve) cfgClickAutoSolve = changes.clickAutoSolve.newValue !== false;
    if (changes.detectSwitch) cfgDetectSwitch = changes.detectSwitch.newValue !== false;
    if (changes.autoSolveOnSwitch) cfgAutoSolve = changes.autoSolveOnSwitch.newValue === true;
    if (changes.multiScrollAutoSolve) {
      cfgMultiScrollAutoSolve = changes.multiScrollAutoSolve.newValue === true;
      scrollPositionsByTarget = new WeakMap();
      scrollPositionsByTarget.set(window, window.scrollY);
      activeScrollTarget = null;
      lastMultiBatch = cfgMultiScrollAutoSolve ? extractQuestionState().multiNums : [];
    }
    if (changes.stealthTheme) cfgTheme = ["auto", "light", "footer"].includes(changes.stealthTheme.newValue) ? changes.stealthTheme.newValue : "auto";
    if (changes.stealthOpacity) cfgOpacity = Number(changes.stealthOpacity.newValue) || 72;
    if (changes.hoverReveal) cfgHoverReveal = changes.hoverReveal.newValue === true;
    if (changes.autoHideSec) cfgAutoHideSec = Number(changes.autoHideSec.newValue) || 0;
    if (changes.doubleOption) cfgDoubleOption = changes.doubleOption.newValue !== false;
    if (changes.shortcuts) cfgShortcuts = { ...DEFAULT_SHORTCUTS, ...(changes.shortcuts.newValue || {}) };
    if (changes.uiPositionsV90) {
      savedPositions = changes.uiPositionsV90.newValue || {};
      applySavedPositions();
    }
    if (changes.displayMode) {
      cfgDisplayMode = changes.displayMode.newValue === "qa" ? "qa" : "answer_only";
      lastSolvedKey = "";
      if (isPageUIMode() && isVisible && qaPanelEl && directPanelEl) {
        qaPanelEl.style.display = cfgDisplayMode === "qa" ? "flex" : "none";
        directPanelEl.style.display = cfgDisplayMode === "answer_only" ? "flex" : "none";
        applySavedPositions();
        renderPageOutput();
      }
    }

    if (isActiveOnSite()) {
      if (isPageUIMode()) {
        initUI();
        applyStealthAppearance();
        updateShortcutHints();
        updateAutoToggleButtons();
        updateTierButtons();
        syncVisibility();
      } else {
        if (!isSelecting) destroyPageUI();
      }
      if (changedChannel || changes.examOnly) presentOutput();
      if (changes.keepAlive || changes.examOnly) startKeepAliveLoops();
      if (changes.autoRecognizeEnabled || changes.detectSwitch || changes.examOnly || changes.clickAutoSolve || changes.autoSolveOnSwitch) startQuestionObserver();
    } else {
      stopKeepAliveLoops();
      stopQuestionObserver();
      syncVisibility();
      if (changedChannel || changes.examOnly) presentOutput();
    }
  });

  // === M11 Phase 1A：MV3 轻量活跃页唤醒（零新增权限，节流 >= 30s） ===
  let lastBridgeWakeAt = 0;
  function pingDesktopBridgeWake(force = false) {
    if (window.top !== window) return;
    if (document.visibilityState === "hidden") return;
    const now = Date.now();
    if (!force && now - lastBridgeWakeAt < 30000) return;
    lastBridgeWakeAt = now;
    try {
      chrome.runtime.sendMessage({ action: "BRIDGE_WAKE_PING" }, () => {
        void chrome.runtime.lastError;
      });
    } catch (_) {}
  }

  // 普通网页首次加载稍作延迟后轻量唤醒休眠的 Service Worker 重建 SSE
  if (window.top === window) {
    setTimeout(() => pingDesktopBridgeWake(true), 1200);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        pingDesktopBridgeWake(false);
      }
    });
  }
})();
