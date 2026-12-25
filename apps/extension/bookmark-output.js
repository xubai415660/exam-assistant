const answerBookmarkKey = "answerBookmark";
const bookmarkStandbyTitleKey = "bookmarkStandbyTitle";
const DEFAULT_BOOKMARK_TITLE = "学习笔记";
const DEFAULT_BOOKMARK_URL = "about:blank";
const BOOKMARK_ANSWER_SEPARATOR = "";
const BOOKMARKS_BAR_TITLE_RE = /^(bookmarks bar|bookmarks toolbar|favorites bar|书签栏|书签工具栏|收藏夹栏|書籤列|書籤工具列|我的最愛列)$/i;
let bookmarkQueue = Promise.resolve();
const pendingSelfTitleUpdates = new Map();

function queueBookmarkUpdate(update) {
  const operation = bookmarkQueue.then(update);
  bookmarkQueue = operation.catch(() => {});
  return operation;
}

async function updateBookmarkTitleInternal(id, title) {
  const list = pendingSelfTitleUpdates.get(id) || [];
  const entry = { title, timer: null };
  entry.timer = setTimeout(() => {
    const q = pendingSelfTitleUpdates.get(id);
    if (!q) return;
    const idx = q.indexOf(entry);
    if (idx >= 0) q.splice(idx, 1);
    if (!q.length) pendingSelfTitleUpdates.delete(id);
  }, 5000);
  list.push(entry);
  pendingSelfTitleUpdates.set(id, list);
  try {
    return await chrome.bookmarks.update(id, { title });
  } catch (err) {
    consumeSelfTitleUpdate(id, title);
    throw err;
  }
}

function consumeSelfTitleUpdate(id, title) {
  const list = pendingSelfTitleUpdates.get(id);
  if (!list) return false;
  const idx = list.findIndex(item => item.title === title);
  if (idx < 0) return false;
  const [entry] = list.splice(idx, 1);
  if (entry?.timer) clearTimeout(entry.timer);
  if (!list.length) pendingSelfTitleUpdates.delete(id);
  return true;
}

function normalizeBaseTitle(title, fallback = DEFAULT_BOOKMARK_TITLE) {
  const clean = typeof title === "string" ? title.trim().replace(/\s+/g, " ") : "";
  if (!clean) return fallback;
  const chars = Array.from(clean);
  return chars.length > 40 ? chars.slice(0, 40).join("") : clean;
}

function normalizeAnswerSuffix(rawAnswer) {
  const clean = typeof rawAnswer === "string" ? rawAnswer.trim().replace(/\s+/g, " ") : "";
  if (!clean) return "";
  // 去掉多题答案中题号与答案之间的冒号（如 "1:A 2:EF" -> "1A 2EF"），保留原名称符号及多题间空格。
  const formatted = clean.replace(/(^|\s)(\d{1,3})\s*[:：]\s*(?=[A-Fa-f正确错误对错滚屏])/g, "$1$2");
  const chars = Array.from(formatted);
  return chars.length > 48 ? `${chars.slice(0, 47).join("")}…` : formatted;
}

function formatBookmarkAnswerTitle(baseTitle, rawAnswer) {
  const base = normalizeBaseTitle(baseTitle, "");
  const answer = normalizeAnswerSuffix(rawAnswer);
  if (!answer) return base || DEFAULT_BOOKMARK_TITLE;
  if (!base) return answer;
  return `${base}${BOOKMARK_ANSWER_SEPARATOR}${answer}`;
}

function isManagedBookmark(node) {
  return Boolean(node?.url && node.url === DEFAULT_BOOKMARK_URL);
}

// 从当前节点标题与持久化绑定信息中无损还原用户的纯净自定义名称。
function resolveNodeBaseTitle(node, binding) {
  const rawTitle = typeof node?.title === "string" ? node.title : "";
  if (!binding || binding.id !== node?.id) {
    return normalizeBaseTitle(rawTitle, "");
  }
  const storedBase = normalizeBaseTitle(binding.baseTitle ?? binding.originalTitle, "");
  if (binding.displayedTitle !== undefined && rawTitle === binding.displayedTitle) {
    return storedBase || normalizeBaseTitle(rawTitle, "");
  }
  if (binding.lastAnswer) {
    const legacyDash = Boolean(binding.displayedTitle && binding.displayedTitle.endsWith(`-${binding.lastAnswer}`));
    const candidates = legacyDash
      ? [`-${binding.lastAnswer}`, `${BOOKMARK_ANSWER_SEPARATOR}${binding.lastAnswer}`]
      : [`${BOOKMARK_ANSWER_SEPARATOR}${binding.lastAnswer}`];
    for (const suffix of candidates) {
      if (suffix && rawTitle.endsWith(suffix) && rawTitle.length > suffix.length) {
        return normalizeBaseTitle(rawTitle.slice(0, -suffix.length), storedBase);
      }
    }
  }
  return normalizeBaseTitle(rawTitle, storedBase);
}

async function findBookmarksBarFolder() {
  if (!chrome.bookmarks) return null;
  const [root] = await chrome.bookmarks.getTree();
  const children = root?.children || [];
  return children.find(folder => folder.folderType === "bookmarks-bar")
    || children.find(folder => !folder.url && folder.id === "1")
    || children.find(folder => !folder.url && folder.id === "toolbar_____")
    || children.find(folder => !folder.url && BOOKMARKS_BAR_TITLE_RE.test((folder.title || "").trim()))
    || children.find(folder => !folder.url)
    || null;
}

function findNodeInSubtree(root, targetId, parentPath = [], depth = 0) {
  if (!root || !targetId) return null;
  for (const child of root.children || []) {
    const isFolder = !child.url;
    if (child.id === targetId) {
      return { node: child, depth, path: parentPath, isFolder };
    }
    if (isFolder && Array.isArray(child.children)) {
      const found = findNodeInSubtree(child, targetId, [...parentPath, child.title || "未命名文件夹"], depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function readBookmarkNode(id) {
  if (!id || !chrome.bookmarks) return null;
  try {
    const [node] = await chrome.bookmarks.get(id);
    return node && !node.unmodifiable ? node : null;
  } catch (_) {
    return null;
  }
}

function matchesBindingNode(found, binding) {
  if (!found?.node || found.node.unmodifiable || !binding) return false;
  const isFolder = !found.node.url;
  if (Boolean(binding.isFolder) !== isFolder) return false;
  if (!isFolder && binding.url && found.node.url !== binding.url) return false;
  return true;
}

async function restoreBookmarkTitle(binding, node) {
  if (!binding) return;
  const baseTitle = normalizeBaseTitle(binding.baseTitle ?? binding.originalTitle, DEFAULT_BOOKMARK_TITLE);
  const { displayedTitle, lastAnswer, ...rest } = binding;
  const restored = { ...rest, baseTitle, originalTitle: baseTitle };
  if (displayedTitle === undefined && lastAnswer === undefined && binding.baseTitle === baseTitle) return;
  await chrome.storage.local.set({ [answerBookmarkKey]: restored });
  if (node && !node.unmodifiable && displayedTitle !== undefined && node.title === displayedTitle && node.title !== baseTitle) {
    await updateBookmarkTitleInternal(node.id, baseTitle).catch(() => {});
  }
}

async function ensureDefaultBookmarkUnlocked(customTitle) {
  if (!chrome.bookmarks) throw new Error("当前浏览器未授予书签权限，请重新加载扩展。");
  const bar = await findBookmarksBarFolder();
  if (!bar) throw new Error("未找到浏览器书签栏 / 收藏夹栏。");

  const stored = await chrome.storage.local.get([answerBookmarkKey, bookmarkStandbyTitleKey]);
  const desiredTitle = customTitle !== undefined
    ? normalizeBaseTitle(customTitle, DEFAULT_BOOKMARK_TITLE)
    : normalizeBaseTitle(stored[bookmarkStandbyTitleKey], DEFAULT_BOOKMARK_TITLE);
  if (customTitle !== undefined) {
    await chrome.storage.local.set({ [bookmarkStandbyTitleKey]: desiredTitle });
  }

  const existing = stored[answerBookmarkKey];
  if (existing) {
    const found = findNodeInSubtree(bar, existing.id);
    if (matchesBindingNode(found, existing)) {
      const baseTitle = resolveNodeBaseTitle(found.node, existing) || desiredTitle;
      const normalized = {
        ...existing,
        isFolder: found.isFolder,
        parentId: found.node.parentId,
        baseTitle,
        originalTitle: baseTitle
      };
      if (existing.baseTitle !== baseTitle || existing.parentId !== found.node.parentId) {
        await chrome.storage.local.set({ [answerBookmarkKey]: normalized });
      }
      return { binding: normalized, node: found.node, created: false };
    }
    const orphanNode = await readBookmarkNode(existing.id);
    if (orphanNode) await restoreBookmarkTitle(existing, orphanNode);
  }

  // 复用书签栏根级已有的托管默认书签，避免反复开关产生重复项。
  const reusable = (bar.children || []).find(
    node => isManagedBookmark(node) && !node.unmodifiable
  );
  if (reusable) {
    const binding = {
      id: reusable.id,
      url: reusable.url,
      isFolder: false,
      parentId: bar.id,
      baseTitle: desiredTitle,
      originalTitle: desiredTitle,
      managed: true
    };
    await chrome.storage.local.set({ [answerBookmarkKey]: binding, [bookmarkStandbyTitleKey]: desiredTitle });
    if (reusable.title !== desiredTitle) {
      await updateBookmarkTitleInternal(reusable.id, desiredTitle);
    }
    return { binding, node: { ...reusable, title: desiredTitle }, created: false };
  }

  if (bar.unmodifiable) throw new Error("浏览器书签栏受策略保护，无法创建默认书签。");
  const created = await chrome.bookmarks.create({
    parentId: bar.id,
    title: desiredTitle,
    url: DEFAULT_BOOKMARK_URL
  });
  const binding = {
    id: created.id,
    url: created.url,
    isFolder: false,
    parentId: bar.id,
    baseTitle: desiredTitle,
    originalTitle: desiredTitle,
    managed: true
  };
  await chrome.storage.local.set({ [answerBookmarkKey]: binding, [bookmarkStandbyTitleKey]: desiredTitle });
  return { binding, node: created, created: true };
}

async function getBookmarksBarTreeUnlocked() {
  if (!chrome.bookmarks) throw new Error("当前浏览器未授予书签权限，请重新加载扩展。");
  const bar = await findBookmarksBarFolder();
  if (!bar) throw new Error("未找到浏览器书签栏 / 收藏夹栏。");
  const stored = await chrome.storage.local.get([answerBookmarkKey, bookmarkStandbyTitleKey]);
  const binding = stored[answerBookmarkKey] || null;
  const standbyTitle = normalizeBaseTitle(stored[bookmarkStandbyTitleKey], DEFAULT_BOOKMARK_TITLE);

  const folders = [];
  const items = [];
  const walk = (nodes, depth, pathParts) => {
    for (const node of nodes || []) {
      const isFolder = !node.url;
      const isBound = Boolean(
        binding &&
        binding.id === node.id &&
        Boolean(binding.isFolder) === isFolder &&
        (isFolder || !binding.url || binding.url === node.url)
      );
      const pureTitle = isBound
        ? (resolveNodeBaseTitle(node, binding) || (isFolder ? "未命名文件夹" : "未命名书签"))
        : (node.title || (isFolder ? "未命名文件夹" : "未命名书签"));
      const entry = {
        id: node.id,
        parentId: node.parentId,
        title: pureTitle,
        rawTitle: node.title || "",
        url: node.url || "",
        isFolder,
        depth,
        path: pathParts.join(" / "),
        unmodifiable: Boolean(node.unmodifiable),
        managed: isManagedBookmark(node),
        isBound,
        childCount: isFolder ? (node.children?.length || 0) : 0
      };
      items.push(entry);
      if (isFolder) {
        folders.push(entry);
        if (Array.isArray(node.children)) {
          walk(node.children, depth + 1, [...pathParts, entry.title]);
        }
      }
    }
  };
  walk(bar.children || [], 0, []);
  const boundItem = items.find(item => item.isBound) || null;
  return {
    barId: bar.id,
    barTitle: bar.title || "书签栏",
    barUnmodifiable: Boolean(bar.unmodifiable),
    separator: BOOKMARK_ANSWER_SEPARATOR,
    standbyTitle,
    binding: boundItem ? {
      id: boundItem.id,
      baseTitle: boundItem.title,
      isFolder: boundItem.isFolder,
      managed: boundItem.managed,
      path: boundItem.path,
      lastAnswer: binding?.lastAnswer || "",
      displayedTitle: binding?.displayedTitle || ""
    } : null,
    folders,
    items
  };
}

async function getBookmarksBarTree() {
  return queueBookmarkUpdate(() => getBookmarksBarTreeUnlocked());
}

async function createBookmarkFolder(parentId, title) {
  return queueBookmarkUpdate(async () => {
    if (!chrome.bookmarks) throw new Error("当前浏览器未授予书签权限，请重新加载扩展。");
    const cleanTitle = normalizeBaseTitle(title, "");
    if (!cleanTitle) throw new Error("请输入文件夹名称。");
    const bar = await findBookmarksBarFolder();
    if (!bar) throw new Error("未找到浏览器书签栏 / 收藏夹栏。");

    let targetParentId = bar.id;
    if (parentId && parentId !== bar.id) {
      const foundParent = findNodeInSubtree(bar, parentId);
      if (!foundParent || !foundParent.isFolder) throw new Error("目标父文件夹不存在。");
      if (foundParent.node.unmodifiable) throw new Error("目标文件夹受策略保护，无法添加子文件夹。");
      targetParentId = foundParent.node.id;
    } else if (bar.unmodifiable) {
      throw new Error("书签栏受策略保护，无法创建文件夹。");
    }

    const created = await chrome.bookmarks.create({ parentId: targetParentId, title: cleanTitle });
    return { id: created.id, parentId: created.parentId, title: created.title };
  });
}

async function renameBookmarkNodeUnlocked(id, newTitle) {
  if (!chrome.bookmarks) throw new Error("当前浏览器未授予书签权限，请重新加载扩展。");
  const cleanTitle = normalizeBaseTitle(newTitle, "");
  if (!cleanTitle) throw new Error("名称不能为空。");
  const bar = await findBookmarksBarFolder();
  if (!bar) throw new Error("未找到浏览器书签栏 / 收藏夹栏。");

  const found = findNodeInSubtree(bar, id);
  if (!found) throw new Error("未在书签栏中找到该书签或文件夹。");
  if (found.node.unmodifiable) throw new Error("该项受浏览器策略保护，无法重命名。");

  const stored = await chrome.storage.local.get(answerBookmarkKey);
  const binding = stored[answerBookmarkKey];
  const isBound = matchesBindingNode(found, binding);

  if (!isBound) {
    await updateBookmarkTitleInternal(id, cleanTitle);
    return { id, title: cleanTitle, displayedTitle: cleanTitle, isFolder: found.isFolder, isBound: false };
  }

  const showingAnswer = binding.displayedTitle !== undefined
    && found.node.title === binding.displayedTitle
    && Boolean(binding.lastAnswer);
  const nextTitle = showingAnswer
    ? formatBookmarkAnswerTitle(cleanTitle, binding.lastAnswer)
    : cleanTitle;
  const { displayedTitle: _d, lastAnswer: _a, ...rest } = binding;
  const updatedBinding = showingAnswer
    ? { ...rest, baseTitle: cleanTitle, originalTitle: cleanTitle, displayedTitle: nextTitle, lastAnswer: binding.lastAnswer }
    : { ...rest, baseTitle: cleanTitle, originalTitle: cleanTitle };
  const patch = {
    [answerBookmarkKey]: updatedBinding,
    ...(binding.managed ? { [bookmarkStandbyTitleKey]: cleanTitle } : {})
  };
  await chrome.storage.local.set(patch);
  try {
    if (found.node.title !== nextTitle) {
      await updateBookmarkTitleInternal(id, nextTitle);
    }
  } catch (err) {
    await chrome.storage.local.set({ [answerBookmarkKey]: binding });
    throw err;
  }
  return { id, title: cleanTitle, displayedTitle: nextTitle, isFolder: found.isFolder, isBound: true };
}

async function renameBookmarkNode(id, newTitle) {
  return queueBookmarkUpdate(() => renameBookmarkNodeUnlocked(id, newTitle));
}

async function ensureDefaultAnswerBookmark(customTitle) {
  return queueBookmarkUpdate(async () => {
    const ensured = await ensureDefaultBookmarkUnlocked(customTitle);
    await syncAnswerBookmarkUnlocked();
    return { id: ensured.binding.id, title: ensured.binding.baseTitle, created: ensured.created };
  });
}

async function updateBookmarkStandbyTitle(newTitle) {
  return queueBookmarkUpdate(async () => {
    const title = normalizeBaseTitle(newTitle, DEFAULT_BOOKMARK_TITLE);
    const bar = await findBookmarksBarFolder();
    const { [answerBookmarkKey]: existing } = await chrome.storage.local.get(answerBookmarkKey);
    const found = existing && bar ? findNodeInSubtree(bar, existing.id) : null;
    if (!matchesBindingNode(found, existing)) {
      await chrome.storage.local.set({ [bookmarkStandbyTitleKey]: title });
      await ensureDefaultBookmarkUnlocked(title);
      await syncAnswerBookmarkUnlocked();
      return { title };
    }
    await renameBookmarkNodeUnlocked(existing.id, title);
    await syncAnswerBookmarkUnlocked();
    return { title };
  });
}

async function removeManagedBookmark() {
  return queueBookmarkUpdate(async () => {
    const { [answerBookmarkKey]: existing } = await chrome.storage.local.get(answerBookmarkKey);
    if (existing?.managed && chrome.bookmarks) {
      await chrome.bookmarks.remove(existing.id).catch(() => {});
    } else if (existing) {
      await restoreBookmarkTitle(existing, await readBookmarkNode(existing.id));
    }
    await chrome.storage.local.remove(answerBookmarkKey);
  });
}

async function bindAnswerBookmark(id) {
  return queueBookmarkUpdate(async () => {
    if (!chrome.bookmarks) throw new Error("当前浏览器未授予书签权限，请重新加载扩展。");
    const bar = await findBookmarksBarFolder();
    if (!bar) throw new Error("未找到浏览器书签栏 / 收藏夹栏。");
    const { [answerBookmarkKey]: previous } = await chrome.storage.local.get(answerBookmarkKey);

    if (!id) {
      if (previous) await restoreBookmarkTitle(previous, await readBookmarkNode(previous.id));
      await chrome.storage.local.remove(answerBookmarkKey);
      return;
    }

    const found = findNodeInSubtree(bar, id);
    if (!found) throw new Error("请选择书签栏中的书签或文件夹。");
    if (found.node.unmodifiable) throw new Error("该项受浏览器策略保护，无法作为答案展示位。");

    if (matchesBindingNode(found, previous) && previous.id === id) {
      await syncAnswerBookmarkUnlocked();
      return;
    }
    if (previous) await restoreBookmarkTitle(previous, await readBookmarkNode(previous.id));

    const managed = isManagedBookmark(found.node);
    const baseTitle = normalizeBaseTitle(found.node.title, DEFAULT_BOOKMARK_TITLE);
    await chrome.storage.local.set({
      [answerBookmarkKey]: {
        id: found.node.id,
        url: found.node.url || "",
        isFolder: found.isFolder,
        parentId: found.node.parentId,
        baseTitle,
        originalTitle: baseTitle,
        managed
      },
      ...(managed ? { [bookmarkStandbyTitleKey]: baseTitle } : {})
    });
    await syncAnswerBookmarkUnlocked();
  });
}

function getTabSafe(tabId) {
  if (!Number.isInteger(tabId)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(tab || null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

function sendTabMessageSafe(tabId, message) {
  if (!Number.isInteger(tabId)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (res) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(res ?? null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

async function resolveTargetTab(preferredTabId) {
  if (Number.isInteger(preferredTabId)) {
    const preferred = await getTabSafe(preferredTabId);
    if (preferred?.active) return preferred;
  }
  const [focused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: "normal" }).catch(() => []);
  if (focused?.id) return focused;
  const [anyActive] = await chrome.tabs.query({ active: true, windowType: "normal" }).catch(() => []);
  return anyActive || null;
}

async function syncAnswerBookmarkUnlocked(tabLoadingId, preferredTabId, directAnswer) {
  if (!chrome.bookmarks) return;
  const stored = await chrome.storage.local.get([...outputKeys, answerBookmarkKey, bookmarkStandbyTitleKey]);
  const output = readResultOutput(stored);
  const enabled = examOutputSettings.hasChannel(output, "bookmark");
  const bar = await findBookmarksBarFolder();
  let binding = stored[answerBookmarkKey];
  let found = binding && bar ? findNodeInSubtree(bar, binding.id) : null;
  let node = matchesBindingNode(found, binding) ? found.node : null;

  if (!enabled) {
    if (binding) await restoreBookmarkTitle(binding, node || await readBookmarkNode(binding.id));
    return;
  }

  if (!binding || !node) {
    const ensured = await ensureDefaultBookmarkUnlocked();
    binding = ensured.binding;
    node = ensured.node;
  }

  const tab = await resolveTargetTab(preferredTabId);
  let result = null;
  if (tab?.id && tab.id !== tabLoadingId) {
    result = await sendTabMessageSafe(tab.id, { action: "READ_BOOKMARK_ANSWER" });
  }
  const suppressed = result?.bossHidden === true || result?.active === false || result?.stale === true;
  const canUseDirect = typeof directAnswer === "string"
    && (!Number.isInteger(preferredTabId) || tab?.id === preferredTabId);
  const rawAnswer = suppressed
    ? ""
    : (typeof result?.answer === "string" && result.answer.trim()
      ? result.answer
      : (canUseDirect ? directAnswer : ""));
  const answerSuffix = normalizeAnswerSuffix(rawAnswer);
  if (!answerSuffix) {
    await restoreBookmarkTitle(binding, node);
    return;
  }

  const baseTitle = resolveNodeBaseTitle(node, binding) || normalizeBaseTitle(stored[bookmarkStandbyTitleKey], DEFAULT_BOOKMARK_TITLE);
  const fullTitle = formatBookmarkAnswerTitle(baseTitle, answerSuffix);
  const nextBinding = {
    ...binding,
    isFolder: !node.url,
    parentId: node.parentId,
    baseTitle,
    originalTitle: baseTitle,
    displayedTitle: fullTitle,
    lastAnswer: answerSuffix
  };
  await chrome.storage.local.set({ [answerBookmarkKey]: nextBinding });
  if (fullTitle !== node.title) {
    try {
      await updateBookmarkTitleInternal(node.id, fullTitle);
    } catch (_) {
      await chrome.storage.local.set({ [answerBookmarkKey]: binding });
    }
  }
}

function refreshAnswerBookmark(tabLoadingId, preferredTabId, directAnswer) {
  void queueBookmarkUpdate(() => syncAnswerBookmarkUnlocked(tabLoadingId, preferredTabId, directAnswer)).catch(() => {});
}

chrome.tabs.onActivated.addListener(({ tabId }) => refreshAnswerBookmark(undefined, tabId));
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (tab.active && change.status === "loading") refreshAnswerBookmark(id);
});
chrome.windows.onFocusChanged.addListener(windowId => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) refreshAnswerBookmark();
});
chrome.runtime.onStartup.addListener(() => refreshAnswerBookmark());
chrome.runtime.onInstalled.addListener(() => refreshAnswerBookmark());

if (chrome.bookmarks?.onChanged) {
  chrome.bookmarks.onChanged.addListener((changedId, changeInfo) => {
    if (typeof changeInfo?.title !== "string") return;
    if (consumeSelfTitleUpdate(changedId, changeInfo.title)) return;
    void queueBookmarkUpdate(async () => {
      const { [answerBookmarkKey]: binding } = await chrome.storage.local.get(answerBookmarkKey);
      if (!binding || binding.id !== changedId) return;
      const currentBase = binding.baseTitle ?? binding.originalTitle ?? "";
      if (binding.displayedTitle !== undefined && changeInfo.title === binding.displayedTitle) return;
      if (binding.displayedTitle === undefined && changeInfo.title === currentBase) return;

      // 用户在浏览器书签管理器中手动重命名时，同步保留最新自定义名称。
      const legacyDash = Boolean(binding.lastAnswer && binding.displayedTitle && binding.displayedTitle.endsWith(`-${binding.lastAnswer}`));
      const suffix = binding.lastAnswer ? `${legacyDash ? "-" : BOOKMARK_ANSWER_SEPARATOR}${binding.lastAnswer}` : "";
      const hasSuffix = Boolean(suffix && changeInfo.title.endsWith(suffix) && changeInfo.title.length > suffix.length);
      const nextBase = hasSuffix
        ? normalizeBaseTitle(changeInfo.title.slice(0, -suffix.length), currentBase)
        : normalizeBaseTitle(changeInfo.title, currentBase);
      const { displayedTitle: _d, lastAnswer: _a, ...rest } = binding;
      const updated = hasSuffix
        ? { ...rest, baseTitle: nextBase, originalTitle: nextBase, displayedTitle: changeInfo.title, lastAnswer: binding.lastAnswer }
        : { ...rest, baseTitle: nextBase, originalTitle: nextBase };
      await chrome.storage.local.set({
        [answerBookmarkKey]: updated,
        ...(binding.managed ? { [bookmarkStandbyTitleKey]: nextBase } : {})
      });
    }).catch(() => {});
  });
}

if (chrome.bookmarks?.onMoved) {
  chrome.bookmarks.onMoved.addListener(() => {
    void queueBookmarkUpdate(async () => {
      const { [answerBookmarkKey]: binding } = await chrome.storage.local.get(answerBookmarkKey);
      if (!binding) return;
      const bar = await findBookmarksBarFolder();
      const found = bar ? findNodeInSubtree(bar, binding.id) : null;
      if (matchesBindingNode(found, binding)) {
        if (found.node.parentId !== binding.parentId) {
          await chrome.storage.local.set({ [answerBookmarkKey]: { ...binding, parentId: found.node.parentId } });
        }
      } else {
        await restoreBookmarkTitle(binding, await readBookmarkNode(binding.id));
        await chrome.storage.local.remove(answerBookmarkKey);
      }
    }).catch(() => {});
  });
}

if (chrome.bookmarks?.onRemoved) {
  chrome.bookmarks.onRemoved.addListener(removedId => {
    void queueBookmarkUpdate(async () => {
      const { [answerBookmarkKey]: existing } = await chrome.storage.local.get(answerBookmarkKey);
      if (!existing) return;
      if (existing.id === removedId || !(await readBookmarkNode(existing.id))) {
        await chrome.storage.local.remove(answerBookmarkKey);
      }
    }).catch(() => {});
  });
}

chrome.permissions.onAdded.addListener(({ permissions }) => {
  if (permissions?.includes("bookmarks")) refreshAnswerBookmark();
});
