// 知微 · Lucid Desktop 共享核心：本地题库规范化、严格匹配、OCR 轻度容错与同屏多题合并引擎
// 移植并演进自 chrome-extension/question-bank-matcher.js

export const LETTERS = ["A", "B", "C", "D", "E", "F"] as const;
export const CORE_LETTERS = ["A", "B", "C", "D"] as const;
export type QuestionType = "单选题" | "多选题" | "判断题";
const VALID_TYPES = new Set<string>(["单选题", "多选题", "判断题"]);

const TRUE_VERDICT_RE = /^(?:正确|对|是的?|真|符合|成立|可以|正确选项|√|✓|✔|true|t|yes|y|right)$/i;
const FALSE_VERDICT_RE = /^(?:错误|错|不对|不正确|否|假|不符合|不成立|不可以|×|✕|✖|✗|false|f|no|n|wrong)$/i;
const NEGATION_RE = /(?:不正确|不属于|不符合|不成立|不可以|不能|不是|没有|除外|错误|错误的是|无关|禁止|严禁|不|非|无|未|否|错)/g;
const NUMBER_RE = /\d+(?:\.\d+)?/g;

export interface BankQuestion {
  id?: number | string;
  number?: string;
  type: string;
  prompt: string;
  options: string[];
  answer: string;
  judgeValue?: "true" | "false" | null;
  explanation?: string;
  category?: string;
}

export interface QuestionBankInput {
  id: string;
  name: string;
  enabled?: boolean;
  priority?: number;
  questions: BankQuestion[];
}

export interface PageOption {
  letter?: string;
  text: string;
}

export interface PageQuestion {
  pageNumber?: number | null;
  type?: string;
  stem: string;
  options: PageOption[];
  complete?: boolean;
}

export interface NormalizedOption {
  letter: string;
  raw: string;
  norm: string;
  core: string;
}

export interface IndexedBankEntry {
  bankId: string;
  bankName: string;
  priority: number;
  question: BankQuestion;
  type: QuestionType;
  stemNorm: string;
  stemCore: string;
  nonEmptyOptions: NormalizedOption[];
  judgeVerdict: "true" | "false" | null;
}

export interface QuestionBankIndex {
  items: IndexedBankEntry[];
  byStem: Map<string, IndexedBankEntry[]>;
  byCore: Map<string, IndexedBankEntry[]>;
  total: number;
}

export interface MappedOptionDetail {
  pageLetter: string;
  bankLetter: string;
  text: string;
}

export interface MappedAnswer {
  canonicalKey: string;
  letters: string;
  answerDisplay: string;
  multiToken: string;
  singleAnswerOnly: string;
  qaAnswer: string;
  reordered: boolean;
  mappedOptions?: MappedOptionDetail[];
  fuzzyScore?: number;
}

export interface MatchResult {
  status: "hit" | "miss" | "uncertain" | "conflict";
  reason?: string;
  pageNumber?: number | null;
  type?: QuestionType;
  bankName?: string;
  bankNames?: string[];
  bankQuestion?: BankQuestion;
  mapped?: MappedAnswer;
  pageQuestion?: PageQuestion;
  candidates?: Array<{ bankName: string; answer: string }>;
}

export interface MatchOptions {
  /** 是否开启面向屏幕 OCR 的轻度字符容错（严格保护数字与否定词） */
  ocrTolerance?: boolean;
  /** 多题库答案冲突时是否按题库优先级裁决（默认 false：安全回退模型） */
  resolveConflictByPriority?: boolean;
}

export interface PageMatchItem {
  idx: number;
  pageNumber: number;
  pageQuestion: PageQuestion;
  match: MatchResult;
}

export interface PageMatchReport {
  results: PageMatchItem[];
  hits: PageMatchItem[];
  misses: PageMatchItem[];
  conflicts: PageMatchItem[];
  total: number;
  allHit: boolean;
  anyHit: boolean;
}

export interface AnswerSummary {
  answer: string;
  qtype: string;
  reason: string;
  question: string;
  raw: string;
}

export function normalizeQuestionType(raw: unknown): QuestionType | "" {
  const clean = String(raw || "").normalize("NFKC").replace(/\s+/g, "").trim();
  if (!clean) return "";
  if (/^(?:单项选择题|单选题|单选)$/.test(clean)) return "单选题";
  if (/^(?:多项选择题|多选题|多选)$/.test(clean)) return "多选题";
  if (/^(?:判断题|是非题|判断)$/.test(clean)) return "判断题";
  return VALID_TYPES.has(clean) ? (clean as QuestionType) : "";
}

export function stripLeadingQuestionMeta(text: unknown): string {
  let s = String(text || "").normalize("NFKC").trim();
  for (let round = 0; round < 5; round++) {
    const prev = s;
    s = s
      .replace(
        /^(?:[\[【(（]\s*)?(?:单项选择题|多项选择题|单选题|多选题|判断题|是非题|单选|多选|判断)(?:\s*[\]】)）]|\s*[:：、.．]|\s+)/,
        ""
      )
      .trim();
    if (!/^\d+\.\d+/.test(s)) {
      s = s
        .replace(
          /^(?:第\s*\d{1,3}\s*(?:\/\s*\d{1,3})?\s*题\s*[.、．:：)）\s]*|\d{1,3}\s*\/\s*\d{1,3}\s*(?:题)?\s*[.、．:：)）\s]*|\d{1,3}\s*[.、．:：)）]\s*)/,
          ""
        )
        .trim();
    }
    s = s.replace(/^[(\[【（]\s*\d+(?:\.\d+)?\s*分\s*[)\]】）]\s*/, "").trim();
    if (s === prev) break;
  }
  s = s.replace(/(?:\s*[(\[【（]\s*\d+(?:\.\d+)?\s*分\s*[)\]】）])+$/, "").trim();
  return s;
}

export function stripLeadingOptionLabel(text: unknown): string {
  const s = String(text || "").normalize("NFKC").trim();
  if (!s) return "";
  // 带标点分隔符的前导字母（如 "A. xxx" / "B、xxx" / "C) xxx" / "a. xxx"），不误伤小写代码属性如 "a.b"
  const punctStripped = s
    .replace(/^[A-F]\s*[.、．:：)）]\s*(?=\S)/, "")
    .replace(/^[a-f]\s*(?:[、．:：)）]\s*|\.\s+)(?=\S)/, "");
  if (punctStripped !== s) return punctStripped.trim();
  // 大写字母 + 空格 + 中文/数字/符号（避免误删英文选项中的冠词 "A variable"）
  return s.replace(/^[A-F]\s+(?=[\u4e00-\u9fff0-9(（\[【+×√✓])/, "").trim();
}

export function normalizeMatchText(raw: unknown, { isStem = false } = {}): string {
  let s = String(raw ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\r\n?/g, "\n")
    .normalize("NFKC")
    .trim();
  if (!s) return "";
  if (isStem) s = stripLeadingQuestionMeta(s);

  s = s
    .replace(/[“”「」『』]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/。/g, ".")
    .replace(/(\(\s*\)|_{2,})/g, "()");

  if (isStem) {
    let prev: string;
    do {
      prev = s;
      s = s.replace(/(?:\s*\(\)\s*|[.,;:?!、。，；：？！]+)$/, "").trim();
    } while (s !== prev);
  } else {
    s = s.replace(/[.,;:?!。，；：？！]+$/, "").trim();
  }

  s = s
    .replace(/\s+/g, " ")
    .replace(/([\u4e00-\u9fff])\s+/g, "$1")
    .replace(/\s+([\u4e00-\u9fff])/g, "$1")
    .toLowerCase()
    .trim();
  return s;
}

export function buildCoreKey(normalizedText: string): string {
  if (!normalizedText) return "";
  return normalizedText
    .replace(/[，,、;；:：?？!！"'`《》【】\[\]()（）·•—–]/g, "")
    .replace(/(?<![./\\a-z0-9])\.(?![./\\a-z0-9])/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseJudgeVerdict(raw: unknown): "true" | "false" | null {
  const clean = String(raw || "")
    .normalize("NFKC")
    .trim()
    .replace(/^[A-Fa-f]\s*(?:[.、．:：)）]\s*|\s+(?=\S))/, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[.,;:?!。，；：？！()（）\[\]【】\s]+/g, "")
    .trim();
  if (!clean) return null;
  if (FALSE_VERDICT_RE.test(clean)) return "false";
  if (TRUE_VERDICT_RE.test(clean)) return "true";
  return null;
}

function extractTokens(text: string, regex: RegExp): string[] {
  return [...text.matchAll(regex)].map((m) => m[0]);
}

function sameSequence(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

/** 归一化编辑距离相似度（范围 0..1） */
export function textSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const alen = a.length;
  const blen = b.length;
  if (!alen || !blen) return 0;
  const maxLen = Math.max(alen, blen);
  // 长度差异过大提前剪枝
  if (Math.abs(alen - blen) / maxLen > 0.2) return 0;

  let prev = new Uint16Array(blen + 1);
  let curr = new Uint16Array(blen + 1);
  for (let j = 0; j <= blen; j++) prev[j] = j;
  for (let i = 1; i <= alen; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= blen; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return 1 - prev[blen] / maxLen;
}

/** 校验 OCR 轻度容错前提：数字序列与否定词序列必须完全一致 */
export function preservesNumbersAndNegations(a: string, b: string): boolean {
  const numsA = extractTokens(a, NUMBER_RE);
  const numsB = extractTokens(b, NUMBER_RE);
  if (!sameSequence(numsA, numsB)) return false;
  const negA = extractTokens(a, NEGATION_RE);
  const negB = extractTokens(b, NEGATION_RE);
  return sameSequence(negA, negB);
}

export function resolveBankJudgeVerdict(question: BankQuestion): "true" | "false" | null {
  if (!question || question.type !== "判断题") return null;
  if (question.judgeValue === "true" || question.judgeValue === "false") {
    return question.judgeValue;
  }
  const direct = parseJudgeVerdict(question.answer);
  if (direct) return direct;
  const ansLetter = String(question.answer || "").normalize("NFKC").trim().toUpperCase();
  const idx = LETTERS.indexOf(ansLetter as (typeof LETTERS)[number]);
  if (idx >= 0 && Array.isArray(question.options)) {
    const optText = question.options[idx];
    if (typeof optText === "string" && optText.trim()) {
      return parseJudgeVerdict(optText);
    }
  }
  return null;
}

export function buildQuestionBankIndex(banks: QuestionBankInput[]): QuestionBankIndex {
  const byStem = new Map<string, IndexedBankEntry[]>();
  const byCore = new Map<string, IndexedBankEntry[]>();
  const items: IndexedBankEntry[] = [];

  for (const bank of Array.isArray(banks) ? banks : []) {
    if (!bank || bank.enabled === false || !Array.isArray(bank.questions)) continue;
    const bankName = String(bank.name || "本地题库");
    const bankId = String(bank.id || bankName);
    const priority = typeof bank.priority === "number" ? bank.priority : 100;

    for (const q of bank.questions) {
      const type = normalizeQuestionType(q?.type);
      if (!type) continue;
      const stemNorm = normalizeMatchText(q?.prompt, { isStem: true });
      if (!stemNorm) continue;
      const stemCore = buildCoreKey(stemNorm);
      const rawOptions = Array.isArray(q.options) ? q.options : [];
      const nonEmptyOptions: NormalizedOption[] = [];

      for (let i = 0; i < rawOptions.length; i++) {
        const cleaned = stripLeadingOptionLabel(rawOptions[i]);
        const text = cleaned || String(rawOptions[i] ?? "").trim();
        if (!text) continue;
        const norm = normalizeMatchText(text, { isStem: false });
        nonEmptyOptions.push({
          letter: LETTERS[i] || String.fromCharCode(65 + i),
          raw: text,
          norm,
          core: buildCoreKey(norm)
        });
      }

      const entry: IndexedBankEntry = {
        bankId,
        bankName,
        priority,
        question: q,
        type,
        stemNorm,
        stemCore,
        nonEmptyOptions,
        judgeVerdict: type === "判断题" ? resolveBankJudgeVerdict(q) : null
      };
      items.push(entry);

      const sList = byStem.get(stemNorm);
      if (sList) sList.push(entry);
      else byStem.set(stemNorm, [entry]);

      if (stemCore) {
        const cList = byCore.get(stemCore);
        if (cList) cList.push(entry);
        else byCore.set(stemCore, [entry]);
      }
    }
  }

  return { items, byStem, byCore, total: items.length };
}

function mapChoiceAnswerToPage(
  entry: IndexedBankEntry,
  pageOptions: PageOption[],
  ocrTolerance: boolean
): MappedAnswer | null {
  if (!Array.isArray(pageOptions) || pageOptions.length < 2) return null;
  if (entry.nonEmptyOptions.length !== pageOptions.length) return null;

  const normalizedPageOpts: NormalizedOption[] = [];
  const usedLetters = new Set<string>();
  for (const opt of pageOptions) {
    const letter = String(opt?.letter || "").normalize("NFKC").trim().toUpperCase();
    const cleaned = stripLeadingOptionLabel(opt?.text);
    const raw = cleaned || String(opt?.text || "").trim();
    if (!/^[A-Z]$/.test(letter) || usedLetters.has(letter) || !raw) return null;
    usedLetters.add(letter);
    const norm = normalizeMatchText(raw, { isStem: false });
    if (!norm) return null;
    normalizedPageOpts.push({ letter, raw, norm, core: buildCoreKey(norm) });
  }

  const bankNormSet = new Set(entry.nonEmptyOptions.map((o) => o.norm));
  const pageNormSet = new Set(normalizedPageOpts.map((o) => o.norm));
  if (bankNormSet.size !== entry.nonEmptyOptions.length || pageNormSet.size !== normalizedPageOpts.length) {
    return null;
  }

  const bankToPage = new Map<string, NormalizedOption>();
  const matchedPageLetters = new Set<string>();
  let minOptionSim = 1;

  // 第一轮：按规范文本精确 1 对 1 匹配
  for (const bOpt of entry.nonEmptyOptions) {
    const exact = normalizedPageOpts.filter((p) => !matchedPageLetters.has(p.letter) && p.norm === bOpt.norm);
    if (exact.length === 1) {
      bankToPage.set(bOpt.letter, exact[0]);
      matchedPageLetters.add(exact[0].letter);
    }
  }

  // 第二轮：按去装饰标点核心键唯一匹配
  for (const bOpt of entry.nonEmptyOptions) {
    if (bankToPage.has(bOpt.letter) || !bOpt.core) continue;
    const coreHits = normalizedPageOpts.filter((p) => !matchedPageLetters.has(p.letter) && p.core === bOpt.core);
    if (coreHits.length === 1) {
      bankToPage.set(bOpt.letter, coreHits[0]);
      matchedPageLetters.add(coreHits[0].letter);
    }
  }

  // 第三轮（仅 OCR 容错模式）：字符级相似度 >= 0.90 且严格保留数字/否定词的唯一最优配对
  if (ocrTolerance && bankToPage.size < entry.nonEmptyOptions.length) {
    for (const bOpt of entry.nonEmptyOptions) {
      if (bankToPage.has(bOpt.letter)) continue;
      const candidates = normalizedPageOpts
        .filter((p) => !matchedPageLetters.has(p.letter) && preservesNumbersAndNegations(bOpt.norm, p.norm))
        .map((p) => ({ opt: p, sim: textSimilarity(bOpt.core || bOpt.norm, p.core || p.norm) }))
        .filter((item) => item.sim >= 0.9)
        .sort((a, b) => b.sim - a.sim);
      if (candidates.length === 1 || (candidates.length > 1 && candidates[0].sim - candidates[1].sim >= 0.05)) {
        bankToPage.set(bOpt.letter, candidates[0].opt);
        matchedPageLetters.add(candidates[0].opt.letter);
        minOptionSim = Math.min(minOptionSim, candidates[0].sim);
      } else {
        return null;
      }
    }
  }

  if (bankToPage.size !== entry.nonEmptyOptions.length) return null;

  const answerLetters = String(entry.question.answer || "")
    .normalize("NFKC")
    .trim()
    .toUpperCase()
    .replace(/[^A-F]/g, "");
  if (!answerLetters) return null;

  const mappedLetters: string[] = [];
  const mappedOptions: MappedOptionDetail[] = [];
  for (const ch of answerLetters) {
    const mapped = bankToPage.get(ch);
    if (!mapped) return null;
    if (!mappedLetters.includes(mapped.letter)) {
      mappedLetters.push(mapped.letter);
      mappedOptions.push({
        pageLetter: mapped.letter,
        bankLetter: ch,
        text: mapped.raw
      });
    }
  }
  mappedLetters.sort();
  mappedOptions.sort((a, b) => a.pageLetter.localeCompare(b.pageLetter));

  if (entry.type === "单选题" && mappedLetters.length !== 1) return null;
  if (entry.type === "多选题" && (mappedLetters.length < 2 || mappedLetters.length !== new Set(answerLetters).size)) {
    return null;
  }

  const lettersStr = mappedLetters.join("");
  const shortType = entry.type === "单选题" ? "单选" : "多选";
  return {
    canonicalKey: `${entry.type}:${lettersStr}`,
    letters: lettersStr,
    answerDisplay: lettersStr,
    multiToken: lettersStr,
    singleAnswerOnly: `${lettersStr}（${shortType}）`,
    qaAnswer: lettersStr,
    reordered: lettersStr !== [...new Set(answerLetters)].sort().join(""),
    mappedOptions,
    fuzzyScore: minOptionSim < 1 ? Number(minOptionSim.toFixed(3)) : undefined
  };
}

function mapJudgeAnswerToPage(entry: IndexedBankEntry, pageOptions: PageOption[]): MappedAnswer | null {
  if (!entry.judgeVerdict) return null;
  if (!Array.isArray(pageOptions) || pageOptions.length !== 2) return null;

  const classified = pageOptions.map((opt) => {
    const letter = String(opt?.letter || "").normalize("NFKC").trim().toUpperCase();
    const raw = String(opt?.text || "").trim();
    const verdict = parseJudgeVerdict(raw);
    return {
      letter: /^[A-Z]$/.test(letter) ? letter : "",
      raw,
      verdict
    };
  });

  const trueOpts = classified.filter((item) => item.verdict === "true");
  const falseOpts = classified.filter((item) => item.verdict === "false");
  if (trueOpts.length !== 1 || falseOpts.length !== 1) return null;

  const chosen = entry.judgeVerdict === "true" ? trueOpts[0] : falseOpts[0];
  const cleanWord = stripLeadingOptionLabel(chosen.raw).replace(/[.,;:?!。，；：？！\s]+$/g, "").trim();
  const displayWord = /^(?:正确|错误|对|错)$/.test(cleanWord)
    ? cleanWord
    : entry.judgeVerdict === "true"
      ? "正确"
      : "错误";
  const shortTf = entry.judgeVerdict === "true" ? "对" : "错";

  if (chosen.letter) {
    return {
      canonicalKey: `判断题:${chosen.letter}:${entry.judgeVerdict}`,
      letters: chosen.letter,
      answerDisplay: `${chosen.letter} ${displayWord}`,
      multiToken: `${chosen.letter}${shortTf}`,
      singleAnswerOnly: `${chosen.letter} ${displayWord}（判断）`,
      qaAnswer: `${chosen.letter}（${displayWord}）`,
      reordered: false,
      mappedOptions: [
        {
          pageLetter: chosen.letter,
          bankLetter: "",
          text: cleanWord || displayWord
        }
      ]
    };
  }

  return {
    canonicalKey: `判断题::${entry.judgeVerdict}`,
    letters: "",
    answerDisplay: displayWord,
    multiToken: displayWord,
    singleAnswerOnly: `${displayWord}（判断）`,
    qaAnswer: displayWord,
    reordered: false,
    mappedOptions: [
      {
        pageLetter: "",
        bankLetter: "",
        text: displayWord
      }
    ]
  };
}

export function matchSingleQuestion(
  index: QuestionBankIndex,
  pageQuestion: PageQuestion,
  options: MatchOptions = {}
): MatchResult {
  if (!index || !index.total || !pageQuestion) {
    return { status: "miss", reason: "empty_index" };
  }
  if (pageQuestion.complete === false) {
    return { status: "uncertain", reason: "incomplete_question" };
  }

  const pageType = normalizeQuestionType(pageQuestion.type);
  const stemNorm = normalizeMatchText(pageQuestion.stem, { isStem: true });
  if (!stemNorm) return { status: "uncertain", reason: "empty_stem" };
  const stemCore = buildCoreKey(stemNorm);

  const exactCandidates = index.byStem.get(stemNorm) || [];
  const coreCandidates = stemCore ? index.byCore.get(stemCore) || [] : [];
  const seen = new Set<IndexedBankEntry>();
  const stemCandidates: Array<{ entry: IndexedBankEntry; stemSim: number }> = [];

  for (const c of [...exactCandidates, ...coreCandidates]) {
    if (seen.has(c)) continue;
    seen.add(c);
    if (pageType && c.type !== pageType) continue;
    stemCandidates.push({ entry: c, stemSim: 1 });
  }

  // OCR 轻度容错回退：仅当精确键未命中、题干长度 >= 12 且数字/否定词完全一致时启用
  if (!stemCandidates.length && options.ocrTolerance && stemCore.length >= 12) {
    for (const entry of index.items) {
      if (pageType && entry.type !== pageType) continue;
      if (!preservesNumbersAndNegations(stemNorm, entry.stemNorm)) continue;
      const sim = textSimilarity(stemCore, entry.stemCore);
      if (sim >= 0.92) {
        stemCandidates.push({ entry, stemSim: sim });
      }
    }
    stemCandidates.sort((a, b) => b.stemSim - a.stemSim);
  }

  if (!stemCandidates.length) {
    return { status: "miss", reason: "stem_not_found" };
  }

  const validHits: Array<{ entry: IndexedBankEntry; mapped: MappedAnswer; score: number }> = [];
  for (const { entry, stemSim } of stemCandidates) {
    const mapped =
      entry.type === "判断题"
        ? mapJudgeAnswerToPage(entry, pageQuestion.options)
        : mapChoiceAnswerToPage(entry, pageQuestion.options, Boolean(options.ocrTolerance));
    if (mapped) {
      const score = Math.min(stemSim, mapped.fuzzyScore ?? 1);
      validHits.push({ entry, mapped: score < 1 ? { ...mapped, fuzzyScore: Number(score.toFixed(3)) } : mapped, score });
    }
  }

  if (!validHits.length) {
    return { status: "uncertain", reason: "options_mismatch" };
  }

  const distinctAnswers = new Set(validHits.map((item) => item.mapped.canonicalKey));
  if (distinctAnswers.size > 1) {
    if (options.resolveConflictByPriority) {
      validHits.sort((a, b) => a.entry.priority - b.entry.priority || b.score - a.score);
      if (validHits.length >= 2 && validHits[0].entry.priority < validHits[1].entry.priority) {
        const winner = validHits[0];
        return {
          status: "hit",
          pageNumber: Number.isInteger(pageQuestion.pageNumber) ? pageQuestion.pageNumber : null,
          type: winner.entry.type,
          bankName: winner.entry.bankName,
          bankNames: [winner.entry.bankName],
          bankQuestion: winner.entry.question,
          mapped: winner.mapped,
          pageQuestion
        };
      }
    }
    return {
      status: "conflict",
      reason: "bank_answer_conflict",
      candidates: validHits.map((item) => ({
        bankName: item.entry.bankName,
        answer: item.mapped.qaAnswer
      }))
    };
  }

  validHits.sort((a, b) => b.score - a.score || a.entry.priority - b.entry.priority);
  const winner = validHits[0];
  return {
    status: "hit",
    pageNumber: Number.isInteger(pageQuestion.pageNumber) ? pageQuestion.pageNumber : null,
    type: winner.entry.type,
    bankName: winner.entry.bankName,
    bankNames: [...new Set(validHits.map((item) => item.entry.bankName))],
    bankQuestion: winner.entry.question,
    mapped: winner.mapped,
    pageQuestion
  };
}

export function matchPageQuestions(
  index: QuestionBankIndex,
  pageQuestions: PageQuestion[],
  options: MatchOptions = {}
): PageMatchReport {
  const list = Array.isArray(pageQuestions) ? pageQuestions : [];
  const results: PageMatchItem[] = list.map((pq, idx) => ({
    idx,
    pageNumber: Number.isInteger(pq?.pageNumber) ? (pq.pageNumber as number) : idx + 1,
    pageQuestion: pq,
    match: matchSingleQuestion(index, pq, options)
  }));
  const hits = results.filter((r) => r.match.status === "hit");
  const misses = results.filter((r) => r.match.status !== "hit");
  const conflicts = results.filter((r) => r.match.status === "conflict");
  return {
    results,
    hits,
    misses,
    conflicts,
    total: results.length,
    allHit: results.length > 0 && hits.length === results.length,
    anyHit: hits.length > 0
  };
}

function formatQuestionBlockForQa(pageQuestion: PageQuestion, fallbackQuestion?: BankQuestion): string {
  const stem = (pageQuestion?.stem || fallbackQuestion?.prompt || "").trim();
  const opts = Array.isArray(pageQuestion?.options) ? pageQuestion.options : [];
  const lines = [stem];
  for (const opt of opts) {
    const text = String(opt?.text || "").trim();
    if (!text) continue;
    lines.push(opt.letter ? `${opt.letter}. ${text}` : text);
  }
  return lines.filter(Boolean).join("\n");
}

export function buildSingleBankSummary(hitResult: PageMatchItem, mode: "answer_only" | "qa"): AnswerSummary {
  const m = hitResult.match;
  const mapped = m.mapped!;
  const bankLabel = (m.bankNames || [m.bankName || "本地题库"]).slice(0, 2).join(" / ");
  const reorderNote = mapped.reordered ? "（已按当前页面选项顺序重映射字母）" : "";
  const judgeNote = m.type === "判断题" ? "（已按页面实际判断选项映射）" : "";
  const fuzzyNote = mapped.fuzzyScore ? `（OCR 容错匹配 ${Math.round(mapped.fuzzyScore * 100)}%）` : "";
  const reason = `命中本地题库「${bankLabel}」标准答案${reorderNote || judgeNote}${fuzzyNote}。`;
  const questionText = formatQuestionBlockForQa(hitResult.pageQuestion, m.bankQuestion);

  if (mode === "answer_only") {
    return {
      answer: mapped.answerDisplay,
      qtype: (m.type || "").replace("题", ""),
      reason,
      question: questionText,
      raw: mapped.singleAnswerOnly
    };
  }

  const raw = [
    `【答案】${mapped.qaAnswer}`,
    `【题型】${m.type}`,
    `【解析】${reason}`,
    `【题目】${questionText}`
  ].join("\n");
  return { answer: mapped.qaAnswer, qtype: m.type || "", reason, question: questionText, raw };
}

export function parseNumberedTokenMap(answerText: string): Map<number, string> {
  const map = new Map<number, string>();
  const s = String(answerText || "").trim();
  if (!s) return map;
  const re =
    /(?:^|[\s,，;；、])(\d{1,3})\s*[:：.、．]\s*([A-F]{1,8}(?:[ \t]*(?:正确|错误|[对错]))?|(?:正确|错误|[对错])|滚屏(?:重识)?)(?:\s*[（(][^）)\r\n]{1,8}[）)])?(?=$|[\s,，;；。、])/gi;
  for (const [, numStr, token] of s.matchAll(re)) {
    const num = Number(numStr);
    if (Number.isInteger(num) && num >= 1) {
      map.set(num, token.replace(/\s+/g, "").toUpperCase());
    }
  }
  return map;
}

export function mergeMultiQuestionAnswers(
  matchReport: PageMatchReport,
  modelSummary: AnswerSummary,
  mode: "answer_only" | "qa"
): AnswerSummary {
  const modelTokens = parseNumberedTokenMap(modelSummary?.answer || modelSummary?.raw || "");
  const merged = new Map<number, string>(modelTokens);
  const bankNums = new Set<number>();
  for (const item of matchReport.hits) {
    if (item.match.mapped) {
      merged.set(item.pageNumber, item.match.mapped.multiToken);
      bankNums.add(item.pageNumber);
    }
  }
  const ordered = [...merged.entries()].sort(([a], [b]) => a - b);
  if (!ordered.length) return modelSummary;

  const modelRawAnswer = String(modelSummary?.answer || "").trim();
  const unnumberedFallback =
    modelTokens.size === 0 && modelRawAnswer && !/^等待/.test(modelRawAnswer) ? modelRawAnswer : "";
  const answerBase = ordered.map(([num, token]) => `${num}:${token}`).join("  ");
  const answerLine = unnumberedFallback ? `${answerBase}  （其余：${unnumberedFallback}）` : answerBase;
  const qtype = `同屏多题(${ordered.length}道)`;
  const bankHitByNum = new Map(matchReport.hits.map((item) => [item.pageNumber, item]));

  const bankReasonLines = ordered
    .filter(([num]) => bankNums.has(num))
    .map(([num]) => {
      const item = bankHitByNum.get(num)!;
      const m = item.match;
      const mapped = m.mapped!;
      const note = mapped.reordered ? "，选项换序已重映射" : m.type === "判断题" ? "，按页面选项映射" : "";
      return `${num}: 命中本地题库「${m.bankName}」(${mapped.multiToken}${note})`;
    });
  const modelReason = String(modelSummary?.reason || "").trim();
  const mergedReason = [...bankReasonLines, modelReason ? `其余题由模型补齐：\n${modelReason}` : ""]
    .filter(Boolean)
    .join("\n");
  const mergedQuestion = String(modelSummary?.question || "").trim();

  if (mode === "answer_only") {
    return { answer: answerLine, qtype, reason: mergedReason, question: mergedQuestion, raw: answerLine };
  }

  const raw = [
    `【答案】${answerLine}`,
    `【题型】${qtype}`,
    mergedReason ? `【解析】${mergedReason}` : "",
    mergedQuestion ? `【题目】${mergedQuestion}` : ""
  ]
    .filter(Boolean)
    .join("\n");
  return { answer: answerLine, qtype, reason: mergedReason, question: mergedQuestion, raw };
}
