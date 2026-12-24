import { addBank, deleteBank, readBanks } from "./storage.js";

const byId = id => document.getElementById(id);
const fileInput = byId("import-file");
const deleteBankButton = byId("delete-bank");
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
  // 初次打开页面时先完成本地题库读取，避免在读取完成前导入同一题库而绕过去重。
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
  const bank = { ...pendingBank, importedAt: Date.now() };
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

function questionCard(question, index) {
  const details = document.createElement("details");
  details.className = "question";
  const heading = document.createElement("summary");
  const meta = document.createElement("span");
  meta.className = "question-meta";
  meta.textContent = `${question.number} · ${question.type}`;
  const title = document.createElement("span");
  title.className = "question-title";
  title.textContent = question.prompt;
  heading.append(meta, title);

  const body = document.createElement("div");
  body.className = "question-body";
  const options = document.createElement("ol");
  options.className = "options";
  question.options.forEach((option, position) => {
    if (!option.trim()) return;
    const item = document.createElement("li");
    item.value = position + 1;
    item.textContent = option;
    options.append(item);
  });

  const reveal = document.createElement("button");
  reveal.type = "button";
  const answer = document.createElement("p");
  answer.id = `answer-${index}`;
  answer.className = "answer";
  reveal.setAttribute("aria-controls", answer.id);
  function setAnswerVisible(visible) {
    answer.hidden = !visible;
    answer.textContent = visible ? `正确答案 ${question.answer}` : "";
    reveal.textContent = visible ? "隐藏答案" : "查看答案";
    reveal.setAttribute("aria-expanded", String(visible));
  }
  setAnswerVisible(false);
  reveal.addEventListener("click", () => setAnswerVisible(answer.hidden));
  details.addEventListener("toggle", () => {
    if (!details.open) setAnswerVisible(false);
  });
  if (options.childElementCount > 0) body.append(options);
  body.append(reveal, answer);
  details.append(heading, body);
  return details;
}

function syncDeleteButton() {
  if (!deleteBankButton) return;
  const selectedId = bankFilter.value;
  const current = selectedId ? banks.find(bank => bank.id === selectedId) : null;
  deleteBankButton.hidden = !current;
}

function renderQuestions() {
  const search = keyword.value.trim().toLowerCase();
  const type = typeFilter.value;
  const selected = bankFilter.value;
  const matches = banks.filter(bank => !selected || bank.id === selected)
    .flatMap(bank => bank.questions)
    .filter(question => (!type || question.type === type) && question.prompt.toLowerCase().includes(search));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  page = Math.max(0, Math.min(page, pages - 1));
  const start = page * pageSize;
  byId("question-list").replaceChildren(...matches.slice(start, start + pageSize).map(questionCard));
  byId("result-count").textContent = `共 ${matches.length} 道题`;
  const empty = byId("empty-state");
  empty.hidden = matches.length > 0;
  empty.textContent = banks.length ? "没有匹配的题目。" : "题库为空。请先导入 Excel。";
  byId("pagination").hidden = pages <= 1;
  byId("page-number").textContent = `${page + 1} / ${pages}`;
  previousPage.disabled = page === 0;
  nextPage.disabled = page >= pages - 1;
  syncDeleteButton();
}

async function loadBanks(selected = "") {
  try {
    banks = (await readBanks()).sort((first, second) => second.importedAt - first.importedAt);
    bankFilter.replaceChildren(new Option("全部题库", ""), ...banks.map(bank => new Option(bank.name, bank.id)));
    if (banks.some(bank => bank.id === selected)) {
      bankFilter.value = selected;
      keyword.value = "";
      typeFilter.value = "";
    }
    page = 0;
    renderQuestions();
  } catch {
    byId("result-count").textContent = "无法读取本地题库，请重新打开题库页面。";
  }
}

document.querySelector(".filters").addEventListener("submit", event => event.preventDefault());
for (const control of [keyword, typeFilter, bankFilter]) {
  control.addEventListener(control === keyword ? "input" : "change", () => {
    page = 0;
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
if (deleteBankButton) {
  deleteBankButton.addEventListener("click", async () => {
    const selectedId = bankFilter.value;
    const target = banks.find(bank => bank.id === selectedId);
    if (!target) return;
    if (!window.confirm(`确定删除题库「${target.name}」（共 ${target.questions.length} 道题）吗？删除后将刷新匹配索引。`)) return;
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
}

bankLoadPromise = loadBanks();
