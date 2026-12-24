import { addBank, deleteBank, readBanks } from "./storage.js";

const byId = id => document.getElementById(id);
const fileInput = byId("import-file");
const deleteBankButton = byId("delete-bank");
const pushBankButton = byId("push-bank-desktop");
const syncDesktopButton = byId("sync-desktop-banks");
const themeToggleButton = byId("theme-toggle");
const bankSidebarList = byId("bank-sidebar-list");
const bankTotalPill = byId("bank-total-pill");
const previewPanel = byId("import-preview");
const confirmButton = byId("confirm-import");
const cancelButton = byId("cancel-import");
const keyword = byId("keyword");
const typeFilter = byId("type-filter");
const bankFilter = byId("bank-filter");
const previousPage = byId("previous-page");
const nextPage = byId("next-page");
const pageSize = 50;
let page = 0;
let banks = [];
let pendingImport = null;
let reader = null;
let importToken = 0;
let bankLoadPromise;
let uiThemeMode = "system";

const THEME_LABELS = { system: "主题：自动", light: "主题：浅色", dark: "主题：深色" };
const THEME_ORDER = ["system", "light", "dark"];

function applyThemeMode(mode) {
  uiThemeMode = THEME_ORDER.includes(mode) ? mode : "system";
  const resolved = uiThemeMode === "system"
    ? (window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark")
    : uiThemeMode;
  document.documentElement.dataset.theme = resolved;
  if (themeToggleButton) themeToggleButton.textContent = THEME_LABELS[uiThemeMode];
}

async function loadThemeMode() {
  try {
    const res = await chrome?.storage?.local?.get("uiThemeMode");
    applyThemeMode(res?.uiThemeMode || "system");
  } catch (_) {
    applyThemeMode("system");
  }
}

window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", () => {
  if (uiThemeMode === "system") applyThemeMode("system");
});

themeToggleButton?.addEventListener("click", async () => {
  const next = THEME_ORDER[(THEME_ORDER.indexOf(uiThemeMode) + 1) % THEME_ORDER.length];
  applyThemeMode(next);
  try {
    await chrome?.storage?.local?.set({ uiThemeMode: next });
  } catch (_) {}
});

async function notifyQuestionBankChanged() {
  try {
    if (chrome?.storage?.local?.set) {
      await chrome.storage.local.set({ questionBankRevision: Date.now() });
    }
    if (chrome?.runtime?.sendMessage) {
      void chrome.runtime.sendMessage({ action: "QUESTION_BANK_UPDATED" }).catch(() => {});
    }
  } catch (_) {}
}

function setStatus(message, tone = "info") {
  const status = byId("import-status");
  status.textContent = message;
  status.dataset.tone = tone;
  status.hidden = !message;
}

function clearImport() {
  reader?.terminate();
  reader = null;
  pendingImport = null;
  previewPanel.hidden = true;
}

function showPreview({ bank, issues, invalidRows, invalidSheets }) {
  const duplicate = banks.some(saved => saved.id === bank.id);
  const total = bank.questions.length;
  const counts = Object.entries(bank.counts).map(([type, count]) => `${type} ${count} 道`).join(" · ");
  const problemParts = [];
  if (invalidRows) problemParts.push(`${invalidRows} 行未通过校验`);
  if (invalidSheets) problemParts.push(`${invalidSheets} 张工作表的表头有误`);
  const validation = problemParts.length
    ? `有 ${problemParts.join("，")}。`
    : total ? "校验通过。" : "未找到题目行。";
  byId("preview-name").textContent = bank.name;
  byId("preview-summary").textContent = `有效题目 ${total} 道（${counts}）。${validation}`;
  const errors = byId("preview-errors");
  errors.hidden = !issues.length;
  errors.open = true;
  byId("issue-list").replaceChildren(...issues.map(({ sheet, row, field, message }) => {
    const item = document.createElement("li");
    item.textContent = `工作表「${sheet}」第 ${row} 行 · ${field}：${message}`;
    return item;
  }));
  previewPanel.hidden = false;
  pendingImport = total && !duplicate ? { bank, invalidRows, invalidSheets } : null;
  confirmButton.hidden = !pendingImport;
  confirmButton.textContent = issues.length ? "仅导入有效题目" : "确认导入";
  if (duplicate) setStatus("这份题库已导入，此前保存的题目已保留。", "error");
  else if (!total) setStatus(issues.length ? "没有可导入的题目，请检查校验详情。" : "没有可导入的题目，请确认工作表中包含题目行。", "error");
  else setStatus("读取完成，请核对预览后确认。");
}

fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  fileInput.value = "";
  if (!file) return;
  const token = ++importToken;
  clearImport();
  setStatus(`正在读取「${file.name}」…`);
  await bankLoadPromise;
  if (token !== importToken) return;
  try {
    const worker = new Worker(new URL("./import-worker.js", import.meta.url), { type: "module" });
    reader = worker;
    worker.onmessage = ({ data }) => {
      if (reader !== worker) return;
      clearImport();
      if (data?.error || !data?.preview) setStatus(data?.error || "Excel 读取失败，请重试。", "error");
      else showPreview(data.preview);
    };
    worker.onerror = event => {
      if (reader !== worker) return;
      event.preventDefault();
      clearImport();
      setStatus("Excel 读取失败，请重新选择文件。", "error");
    };
    worker.postMessage(file);
  } catch {
    clearImport();
    setStatus("无法启动 Excel 解析，请重新加载扩展后重试。", "error");
  }
});

cancelButton.addEventListener("click", () => {
  importToken++;
  clearImport();
  setStatus("已取消导入。");
  fileInput.focus();
});

confirmButton.addEventListener("click", async () => {
  if (!pendingImport || confirmButton.disabled) return;
  const { bank: pendingBank, invalidRows, invalidSheets } = pendingImport;
  const bank = { ...pendingBank, source: "local", importedAt: Date.now() };
  fileInput.disabled = cancelButton.disabled = confirmButton.disabled = true;
  setStatus("正在保存题库…");
  try {
    await addBank(bank);
    await notifyQuestionBankChanged();
    clearImport();
    const skipped = [];
    if (invalidRows) skipped.push(`${invalidRows} 行异常`);
    if (invalidSheets) skipped.push(`${invalidSheets} 张异常工作表`);
    const suffix = skipped.length ? `（已跳过 ${skipped.join("、")}）` : "";
    setStatus(`已导入「${bank.name}」，共 ${bank.questions.length} 道题${suffix}，匹配索引与识题缓存已刷新。`, "success");
    await loadBanks(bank.id);
  } catch (error) {
    if (error?.name === "ConstraintError") {
      clearImport();
      setStatus("这份题库已导入，此前保存的题目已保留。", "error");
      await loadBanks(bank.id);
    } else {
      setStatus("题库保存失败，请检查本地存储空间后重试。", "error");
    }
  } finally {
    fileInput.disabled = cancelButton.disabled = confirmButton.disabled = false;
    if (previewPanel.hidden) fileInput.focus();
  }
});

function renderSidebar() {
  if (!bankSidebarList) return;
  const selectedId = bankFilter.value;
  const totalQ = banks.reduce((sum, b) => sum + (b.questions?.length || 0), 0);
  if (bankTotalPill) bankTotalPill.textContent = `${banks.length} 库 · ${totalQ.toLocaleString("zh-CN")} 题`;

  const frag = document.createDocumentFragment();

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = `bank-item${selectedId === "" ? " active" : ""}`;
  allBtn.innerHTML = `<div class="bank-item-top"><span class="bank-item-name">全部题库</span></div><div class="bank-item-meta"><span>桌面同步 + 本地导入</span><span>${totalQ.toLocaleString("zh-CN")} 题</span></div>`;
  allBtn.addEventListener("click", () => {
    bankFilter.value = "";
    page = 0;
    renderSidebar();
    renderQuestions();
  });
  frag.appendChild(allBtn);

  for (const bank of banks) {
    const isDesktop = bank.source === "desktop";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `bank-item${selectedId === bank.id ? " active" : ""}`;

    const top = document.createElement("div");
    top.className = "bank-item-top";
    const nameEl = document.createElement("span");
    nameEl.className = "bank-item-name";
    nameEl.textContent = bank.name;
    const badge = document.createElement("span");
    badge.className = `src-badge ${isDesktop ? "desktop" : "local"}`;
    badge.textContent = isDesktop ? "桌面同步" : "本地导入";
    top.append(nameEl, badge);

    const meta = document.createElement("div");
    meta.className = "bank-item-meta";
    const cnt = document.createElement("span");
    cnt.textContent = `${(bank.questions?.length || 0).toLocaleString("zh-CN")} 题`;
    const typeSum = document.createElement("span");
    const c = bank.counts || {};
    typeSum.textContent = `单${c.单选题 || 0} 多${c.多选题 || 0} 判${c.判断题 || 0}`;
    meta.append(cnt, typeSum);

    btn.append(top, meta);
    btn.addEventListener("click", () => {
      bankFilter.value = bank.id;
      page = 0;
      renderSidebar();
      renderQuestions();
    });
    frag.appendChild(btn);
  }

  bankSidebarList.replaceChildren(frag);
}

function questionCard(item, index) {
  const { question, bankSource } = item;
  const details = document.createElement("details");
  details.className = "question";
  const heading = document.createElement("summary");
  const meta = document.createElement("span");
  meta.className = "question-meta";
  meta.textContent = `${question.number || index + 1} · ${question.type}`;
  if (bankSource) {
    const b = document.createElement("span");
    b.className = `src-badge ${bankSource === "desktop" ? "desktop" : "local"}`;
    b.textContent = bankSource === "desktop" ? "桌面" : "本地";
    meta.appendChild(b);
  }
  const title = document.createElement("span");
  title.className = "question-title";
  title.textContent = question.prompt;
  heading.append(meta, title);

  const body = document.createElement("div");
  body.className = "question-body";
  const options = document.createElement("ol");
  options.className = "options";
  (question.options || []).forEach((option, position) => {
    if (!String(option || "").trim()) return;
    const li = document.createElement("li");
    li.value = position + 1;
    li.textContent = option;
    options.append(li);
  });

  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.className = "btn-secondary";
  const answer = document.createElement("p");
  answer.id = `answer-${index}`;
  answer.className = "answer";
  const exp = document.createElement("div");
  exp.className = "explanation";
  exp.hidden = true;

  reveal.setAttribute("aria-controls", answer.id);
  function setAnswerVisible(visible) {
    answer.hidden = !visible;
    answer.textContent = visible ? `正确答案：${question.answer}` : "";
    const expText = String(question.explanation || "").trim();
    exp.hidden = !visible || !expText;
    if (visible && expText) exp.textContent = `考点解析：${expText}`;
    reveal.textContent = visible ? "隐藏答案" : "查看答案";
    reveal.setAttribute("aria-expanded", String(visible));
  }
  setAnswerVisible(false);
  reveal.addEventListener("click", () => setAnswerVisible(answer.hidden));
  details.addEventListener("toggle", () => {
    if (!details.open) setAnswerVisible(false);
  });
  if (options.childElementCount > 0) body.append(options);
  body.append(reveal, answer, exp);
  details.append(heading, body);
  return details;
}

function syncActionButtons() {
  const selectedId = bankFilter.value;
  const current = selectedId ? banks.find(bank => bank.id === selectedId) : null;
  if (deleteBankButton) {
    deleteBankButton.hidden = !current;
    deleteBankButton.textContent = current?.source === "desktop" ? "移除本地同步副本" : "删除所选题库";
  }
  if (pushBankButton) {
    pushBankButton.hidden = !current || current.source === "desktop";
  }
}

function renderQuestions() {
  const search = keyword.value.trim().toLowerCase();
  const type = typeFilter.value;
  const selected = bankFilter.value;
  const matches = banks
    .filter(bank => !selected || bank.id === selected)
    .flatMap(bank => (bank.questions || []).map(question => ({ question, bankSource: bank.source || "local" })))
    .filter(({ question }) => {
      if (type && question.type !== type) return false;
      if (!search) return true;
      return (
        String(question.prompt || "").toLowerCase().includes(search) ||
        String(question.explanation || "").toLowerCase().includes(search) ||
        (question.options || []).some(opt => String(opt || "").toLowerCase().includes(search))
      );
    });

  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  page = Math.max(0, Math.min(page, pages - 1));
  const start = page * pageSize;
  byId("question-list").replaceChildren(...matches.slice(start, start + pageSize).map(questionCard));
  byId("result-count").textContent = `共 ${matches.length.toLocaleString("zh-CN")} 道题`;
  const empty = byId("empty-state");
  empty.hidden = matches.length > 0;
  empty.textContent = banks.length
    ? "没有匹配的题目，请调整关键词或筛选条件。"
    : "题库为空。可点击右上角「同步桌面题库」一键拉取，或导入本地 Excel。";
  byId("pagination").hidden = pages <= 1;
  byId("page-number").textContent = `${page + 1} / ${pages}`;
  previousPage.disabled = page === 0;
  nextPage.disabled = page >= pages - 1;
  syncActionButtons();
}

async function loadBanks(selected = "") {
  try {
    banks = (await readBanks()).sort((first, second) => {
      const srcDiff = (second.source === "desktop" ? 1 : 0) - (first.source === "desktop" ? 1 : 0);
      if (srcDiff !== 0) return srcDiff;
      return (second.importedAt || 0) - (first.importedAt || 0);
    });
    bankFilter.replaceChildren(
      new Option("全部题库", ""),
      ...banks.map(bank => new Option(`${bank.source === "desktop" ? "[桌面] " : "[本地] "}${bank.name}`, bank.id))
    );
    if (selected && banks.some(bank => bank.id === selected)) {
      bankFilter.value = selected;
      keyword.value = "";
      typeFilter.value = "";
    }
    page = 0;
    renderSidebar();
    renderQuestions();
  } catch {
    byId("result-count").textContent = "无法读取本地题库，请重新打开题库页面。";
  }
}

syncDesktopButton?.addEventListener("click", async () => {
  if (syncDesktopButton.disabled) return;
  syncDesktopButton.disabled = true;
  syncDesktopButton.textContent = "同步中…";
  setStatus("正在从知微桌面端拉取最新已启用题库…");
  try {
    const res = await chrome.runtime.sendMessage({ action: "DESKTOP_BRIDGE_SYNC_BANKS", force: true });
    if (res?.ok) {
      await loadBanks(bankFilter.value);
      setStatus(`已同步桌面端 ${res.bankCount || 0} 个题库（共 ${(res.questionCount || 0).toLocaleString("zh-CN")} 题），离线可秒查。`, "success");
    } else {
      setStatus(res?.error || "未能同步桌面题库，请确认知微桌面端已运行并完成配对。", "error");
    }
  } catch (err) {
    setStatus(`同步失败：${err?.message || String(err)}`, "error");
  } finally {
    syncDesktopButton.disabled = false;
    syncDesktopButton.textContent = "↻ 同步桌面题库";
  }
});

pushBankButton?.addEventListener("click", async () => {
  const selectedId = bankFilter.value;
  const target = banks.find(bank => bank.id === selectedId);
  if (!target || pushBankButton.disabled) return;
  pushBankButton.disabled = true;
  pushBankButton.textContent = "推送中…";
  try {
    const res = await chrome.runtime.sendMessage({ action: "DESKTOP_BRIDGE_PUSH_BANK", bank: target });
    if (res?.ok) {
      setStatus(
        res.inserted
          ? `已将本地题库「${target.name}」推送入桌面端 SQLite（${res.totalCount} 题）。`
          : `桌面端已存在相同指纹题库「${res.name}」，无需重复导入。`,
        "success"
      );
    } else {
      setStatus(res?.error || "推送到桌面端失败，请确认桌面端已连接。", "error");
    }
  } catch (err) {
    setStatus(`推送失败：${err?.message || String(err)}`, "error");
  } finally {
    pushBankButton.disabled = false;
    pushBankButton.textContent = "↑ 推回桌面题库";
  }
});

document.querySelector(".filters").addEventListener("submit", event => event.preventDefault());
for (const control of [keyword, typeFilter, bankFilter]) {
  control.addEventListener(control === keyword ? "input" : "change", () => {
    page = 0;
    if (control === bankFilter) renderSidebar();
    renderQuestions();
  });
}

function turnPage(delta) {
  page += delta;
  renderQuestions();
  const reviewTitle = byId("review-title");
  if (reviewTitle.getBoundingClientRect().top < 0) reviewTitle.scrollIntoView({ block: "start" });
}
previousPage.addEventListener("click", () => turnPage(-1));
nextPage.addEventListener("click", () => turnPage(1));

deleteBankButton?.addEventListener("click", async () => {
  const selectedId = bankFilter.value;
  const target = banks.find(bank => bank.id === selectedId);
  if (!target) return;
  const tip = target.source === "desktop"
    ? `确定移除桌面同步题库「${target.name}」的浏览器本地副本吗？（不影响桌面端原库，下次同步会再次拉取）`
    : `确定删除题库「${target.name}」（共 ${target.questions.length} 道题）吗？删除后将刷新匹配索引。`;
  if (!window.confirm(tip)) return;
  deleteBankButton.disabled = true;
  try {
    await deleteBank(target.id);
    await notifyQuestionBankChanged();
    setStatus(`已删除题库「${target.name}」，匹配索引与识题缓存已刷新。`, "success");
    await loadBanks("");
  } catch {
    setStatus("删除题库失败，请重试。", "error");
  } finally {
    deleteBankButton.disabled = false;
  }
});

chrome?.storage?.onChanged?.addListener?.((changes, area) => {
  if (area !== "local") return;
  if (changes.questionBankRevision) void loadBanks(bankFilter.value);
  if (changes.uiThemeMode) applyThemeMode(changes.uiThemeMode.newValue || "system");
});

void loadThemeMode();
bankLoadPromise = loadBanks();
