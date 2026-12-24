import readWorkbook from "./vendor/read-excel-file.js";

const LETTERS = ["A", "B", "C", "D"];
const HEADERS = ["序号", "题型", "题目", ...LETTERS.map(letter => `选项${letter}`), "答案"];
const TYPES = ["单选题", "多选题", "判断题"];
const TRUE_VERDICT_RE = /^(?:正确|对|是的?|真|符合|成立|可以|正确选项|√|✓|✔|true|t|yes|y|right)$/i;
const FALSE_VERDICT_RE = /^(?:错误|错|不对|不正确|否|假|不符合|不成立|不可以|×|✕|✖|✗|false|f|no|n|wrong)$/i;

function normalizeQuestionType(raw) {
  const clean = normalized(raw).replace(/\s+/g, "");
  if (/^(?:单项选择题|单选题|单选)$/.test(clean)) return "单选题";
  if (/^(?:多项选择题|多选题|多选)$/.test(clean)) return "多选题";
  if (/^(?:判断题|是非题|判断)$/.test(clean)) return "判断题";
  return clean;
}

function parseJudgeVerdict(raw) {
  const clean = normalized(raw)
    .replace(/^[A-Da-d]\s*(?:[.、．:：)）]\s*|\s+(?=\S))/, "")
    .replace(/[.,;:?!。，；：？！()（）\[\]【】\s]+/g, "")
    .trim();
  if (!clean) return null;
  if (FALSE_VERDICT_RE.test(clean)) return "false";
  if (TRUE_VERDICT_RE.test(clean)) return "true";
  return null;
}
function text(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = String(value.getUTCFullYear()).padStart(4, "0");
    const month = String(value.getUTCMonth() + 1).padStart(2, "0");
    const day = String(value.getUTCDate()).padStart(2, "0");
    const hours = value.getUTCHours();
    const minutes = value.getUTCMinutes();
    const seconds = value.getUTCSeconds();
    if (!hours && !minutes && !seconds) return `${year}-${month}-${day}`;
    return `${year}-${month}-${day} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return String(value ?? "").replace(/\r\n?/g, "\n");
}
const normalized = value => text(value).normalize("NFKC").trim();
const headerKey = value => normalized(value).replace(/\s+/g, "").toUpperCase();
const isBlankRow = row => row.every(value => !text(value).trim());

async function prepareImport(file) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error("请选择 .xlsx 格式的 Excel 文件。");
  let sheets;
  try {
    // 以原始数字字符串读取，保留精度和代码片段的空格。
    sheets = await readWorkbook(file, { trim: false, parseNumber: value => value });
  } catch {
    throw new Error("无法读取工作簿。请确认文件能在 Excel 中打开，并另存为未加密的 .xlsx 文件后重试。");
  }

  const questions = [];
  const issues = [];
  const counts = Object.fromEntries(TYPES.map(type => [type, 0]));
  let invalidRows = 0;
  let invalidSheets = 0;
  let nonEmptySheets = 0;

  for (const { sheet, data } of sheets) {
    if (!Array.isArray(data)) continue;
    const firstDataRow = data.findIndex(row => !isBlankRow(row));
    if (firstDataRow < 0) continue;
    nonEmptySheets++;
    const report = (row, field, message) => issues.push({ sheet, row, field, message });
    // 表头前允许有标题、说明或空行。优先选取命中字段最多的一行，避免把说明行或正文中的单个词当成表头。
    const headerCandidates = data.map((row, index) => {
      const headers = row.map(headerKey);
      return { index, headers, matched: HEADERS.filter(field => headers.includes(field)).length };
    });
    const bestHeader = headerCandidates.reduce((best, candidate) => {
      if (candidate.matched <= best.matched) return best;
      if (best.matched === 0 && candidate.matched < 2) return best;
      return candidate;
    }, headerCandidates[firstDataRow]);
    const headerIndex = bestHeader.index;
    const headers = bestHeader.headers;
    const columns = new Map();
    for (const field of HEADERS) {
      const index = headers.indexOf(field);
      if (index === -1) report(headerIndex + 1, field, "缺少此列");
      else if (headers.lastIndexOf(field) !== index) report(headerIndex + 1, field, "列名重复");
      else columns.set(field, index);
    }
    if (columns.size !== HEADERS.length) {
      invalidSheets++;
      continue;
    }

    for (let index = headerIndex + 1; index < data.length; index++) {
      const row = data[index];
      if (isBlankRow(row)) continue;
      const value = field => text(row[columns.get(field)]);
      const issue = (field, message) => report(index + 1, field, message);
      const previousIssueCount = issues.length;
      const number = value("序号").trim();
      const type = normalizeQuestionType(value("题型"));
      const prompt = value("题目");
      const options = LETTERS.map(letter => value(`选项${letter}`));
      const rawAnswer = normalized(value("答案"));
      const compactAnswer = rawAnswer.replace(/\s+/g, "").toUpperCase();
      let storedAnswer = "";
      let judgeValue;

      if (!number) issue("序号", "不能为空");
      if (!TYPES.includes(type)) issue("题型", "应为单选题、多选题或判断题");
      if (!prompt.trim()) issue("题目", "不能为空");

      if (type === "判断题") {
        const hasAnyOption = options.some(opt => opt.trim());
        if (!hasAnyOption) {
          // 兼容无选项判断题（选项 A-D 全空，答案为「正确/错误」「对/错」等语义值）
          if (!rawAnswer) {
            issue("答案", "不能为空");
          } else {
            const verdict = parseJudgeVerdict(rawAnswer);
            if (verdict) {
              judgeValue = verdict;
              storedAnswer = verdict === "true" ? "正确" : "错误";
            } else if (/^[A-D]+$/i.test(compactAnswer)) {
              issue("答案", "选项为空时，判断题答案请填写「正确」或「错误」");
            } else {
              issue("答案", "判断题答案应填写「正确」或「错误」");
            }
          }
        } else {
          // 选项非空时，要求选项 A 和 B 均填写，支持答案填 A/B 或「正确/错误」
          for (let i = 0; i < 2; i++) {
            if (!options[i].trim()) issue(`选项${LETTERS[i]}`, "不能为空");
          }
          if (!rawAnswer) {
            issue("答案", "不能为空");
          } else if (/^[AB]$/.test(compactAnswer)) {
            const idx = LETTERS.indexOf(compactAnswer);
            if (!options[idx].trim()) {
              issue("答案", `指向空白的选项${compactAnswer}`);
            } else {
              storedAnswer = compactAnswer;
              const derived = parseJudgeVerdict(options[idx]);
              if (derived) judgeValue = derived;
            }
          } else {
            const verdict = parseJudgeVerdict(rawAnswer);
            if (verdict) {
              judgeValue = verdict;
              storedAnswer = verdict === "true" ? "正确" : "错误";
            } else {
              issue("答案", "判断题应填写 A/B 或「正确」/「错误」");
            }
          }
        }
      } else {
        if (!compactAnswer) {
          issue("答案", "不能为空");
        } else if (!/^[A-D]+$/.test(compactAnswer) || new Set(compactAnswer).size !== compactAnswer.length) {
          issue("答案", "请填写不重复的选项字母（A–D）");
        } else {
          if (type === "单选题" && compactAnswer.length !== 1) issue("答案", "单选题应填写一个字母");
          if (type === "多选题" && compactAnswer.length < 2) issue("答案", "多选题至少填写两个字母");
          for (const letter of compactAnswer) {
            if (!options[LETTERS.indexOf(letter)].trim()) issue("答案", `指向空白的选项${letter}`);
          }
          storedAnswer = [...compactAnswer].sort().join("");
        }
        for (let i = 0; i < LETTERS.length; i++) {
          if (!options[i].trim()) issue(`选项${LETTERS[i]}`, "不能为空");
        }
      }

      if (issues.length !== previousIssueCount) {
        invalidRows++;
        continue;
      }
      const record = { number, type, prompt, options, answer: storedAnswer };
      if (judgeValue) record.judgeValue = judgeValue;
      questions.push(record);
      counts[type]++;
    }
  }

  if (!nonEmptySheets) throw new Error("工作簿没有数据，请检查表头和题目。");
  const name = file.name.replace(/\.xlsx$/i, "").trim() || "未命名题库";
  // 用有效题目生成指纹，改文件名、工作表名或列顺序后仍可发现重复导入。
  const bytes = new TextEncoder().encode(JSON.stringify(questions));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { bank: { id, name, counts, questions }, issues, invalidRows, invalidSheets };
}

self.onmessage = async ({ data: file }) => {
  try {
    self.postMessage({ preview: await prepareImport(file) });
  } catch (error) {
    self.postMessage({ error: error?.message || "Excel 读取失败，请重试。" });
  }
};
