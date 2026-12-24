// 本地题库规范化、严格核对、安全轻度容错、选项换序映射、判断题页面选项映射与同屏多题合并引擎（无外部依赖）
// 算法与 packages/shared-core/src/matcher.ts 及 apps/desktop/src-tauri/src/matcher/mod.rs 100% 对齐
globalThis.examQuestionBankMatcher = (() => {
  const LETTERS = ["A", "B", "C", "D", "E", "F"];
  const VALID_TYPES = new Set(["单选题", "多选题", "判断题"]);

  const TRUE_VERDICT_RE = /^(?:正确|对|是的?|真|符合|成立|可以|正确选项|√|✓|✔|true|t|yes|y|right)$/i;
  const FALSE_VERDICT_RE = /^(?:错误|错|不对|不正确|否|假|不符合|不成立|不可以|×|✕|✖|✗|false|f|no|n|wrong)$/i;
  const NEGATION_RE = /(?:不正确|不属于|不符合|不成立|不可以|不能|不是|没有|除外|错误|错误的是|无关|禁止|严禁|不|非|无|未|否|错)/g;
  const NUMBER_RE = /\d+(?:\.\d+)?/g;

  function normalizeQuestionType(raw) {
    const clean = String(raw || "").normalize("NFKC").replace(/\s+/g, "").trim();
    if (!clean) return "";
    if (/^(?:单项选择题|单选题|单选)$/.test(clean)) return "单选题";
    if (/^(?:多项选择题|多选题|多选)$/.test(clean)) return "多选题";
    if (/^(?:判断题|是非题|判断)$/.test(clean)) return "判断题";
    return VALID_TYPES.has(clean) ? clean : "";
  }

  function stripLeadingQuestionMeta(text) {
    let s = String(text || "").normalize("NFKC").trim();
    for (let round = 0; round < 5; round++) {
      const prev = s;
      // 去掉句首题型标记（如 "单选题"、"[多选题]"、"（判断题）"）
      s = s.replace(
        /^(?:[\[【(（]\s*)?(?:单项选择题|多项选择题|单选题|多选题|判断题|是非题|单选|多选|判断)(?:\s*[\]】)）]|\s*[:：、.．]|\s+)/,
        ""
      ).trim();
      // 去掉句首题号（如 "1. "、"12、"、"第 1 / 50 题"、"18/40、"），绝不误删 "32 位"、"2027 年" 或小数
      if (!/^\d+\.\d+/.test(s)) {
        s = s.replace(
          /^(?:第\s*\d{1,3}\s*(?:\/\s*\d{1,3})?\s*题\s*[.、．:：)）\s]*|\d{1,3}\s*\/\s*\d{1,3}\s*(?:题)?\s*[.、．:：)）\s]*|\d{1,3}\s*[.、．:：)）]\s*)/,
          ""
        ).trim();
      }
      // 去掉句首分值（如 "(2分)"、"（2.5分）"）
      s = s.replace(/^[(\[【（]\s*\d+(?:\.\d+)?\s*分\s*[)\]】）]\s*/, "").trim();
      if (s === prev) break;
    }
    // 去掉句尾分值
    s = s.replace(/(?:\s*[(\[【（]\s*\d+(?:\.\d+)?\s*分\s*[)\]】）])+$/, "").trim();
    return s;
  }

  function stripLeadingOptionLabel(text) {
    const s = String(text || "").normalize("NFKC").trim();
    if (!s) return "";
    // 剥离带标点分隔符的前导字母（如 "A. xxx" / "B、xxx" / "C) xxx" / "a. xxx"），不误伤代码如 "a.b"
    const punctStripped = s
      .replace(/^[A-F]\s*[.、．:：)）]\s*(?=\S)/, "")
      .replace(/^[a-f]\s*(?:[、．:：)）]\s*|\.\s+)(?=\S)/, "");
    if (punctStripped !== s) return punctStripped.trim();
    // 剥离大写字母 + 空格 + 中文/数字/符号（保护英文冠词 "A variable" 不被误删）
    return s.replace(/^[A-F]\s+(?=[\u4e00-\u9fff0-9(（\[【+×√✓])/, "").trim();
  }

  // 严格保留数字、否定词与代码符号，仅统一全半角、空白、占位括号与句末标点。
  function normalizeMatchText(raw, { isStem = false } = {}) {
    let s = String(raw ?? "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/\r\n?/g, "\n")
      .normalize("NFKC")
      .trim();
    if (!s) return "";
    if (isStem) s = stripLeadingQuestionMeta(s);

    // 统一中英文引号与句号，保留内部路径/代码符号（../、..\、*、<html> 等）
    s = s
      .replace(/[“”「」『』]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/。/g, ".")
      .replace(/(\(\s*\)|_{2,})/g, "()");

    if (isStem) {
      // 去掉题干末尾的空括号与句末标点（保留题干中间的填空位 () 与全部实词/否定词/数字）
      let prev;
      do {
        prev = s;
        s = s.replace(/(?:\s*\(\)\s*|[.,;:?!、。，；：？！]+)$/, "").trim();
      } while (s !== prev);
    } else {
      // 选项仅去掉末尾分号/句号/逗号等终止标点，不改动中间符号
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

  // 仅剥离装饰性中文/英文标点，严格保留全部数字、字母、汉字、否定词及路径/运算符。
  function buildCoreKey(normalizedText) {
    if (!normalizedText) return "";
    return normalizedText
      .replace(/[，,、;；:：?？!！"'`《》【】\[\]()（）·•—–]/g, "")
      .replace(/(?<![./\\a-z0-9])\.(?![./\\a-z0-9])/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function parseJudgeVerdict(raw) {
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

  function extractTokens(text, regex) {
    return [...String(text || "").matchAll(regex)].map((m) => m[0]);
  }

  function sameSequence(a, b) {
    return a.length === b.length && a.every((item, idx) => item === b[idx]);
  }

  // 归一化编辑距离相似度（0..1），与 Rust / shared-core 完全一致
  function textSimilarity(a, b) {
    if (a === b) return 1;
    const alen = a.length;
    const blen = b.length;
    if (!alen || !blen) return 0;
    const maxLen = Math.max(alen, blen);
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
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return 1 - prev[blen] / maxLen;
  }

  // 安全容错红线：数字序列与否定词序列必须 100% 完全一致，绝不瞎猜
  function preservesNumbersAndNegations(a, b) {
    if (!sameSequence(extractTokens(a, NUMBER_RE), extractTokens(b, NUMBER_RE))) return false;
    return sameSequence(extractTokens(a, NEGATION_RE), extractTokens(b, NEGATION_RE));
  }

  function resolveBankJudgeVerdict(question) {
    if (!question || question.type !== "判断题") return null;
    if (question.judgeValue === "true" || question.judgeValue === "false") {
      return question.judgeValue;
    }
    const direct = parseJudgeVerdict(question.answer);
    if (direct) return direct;
    const ansLetter = String(question.answer || "").normalize("NFKC").trim().toUpperCase();
    const idx = LETTERS.indexOf(ansLetter);
    if (idx >= 0 && Array.isArray(question.options)) {
      const optText = question.options[idx];
      if (typeof optText === "string" && optText.trim()) {
        return parseJudgeVerdict(optText);
      }
    }
    return null;
  }

  function buildQuestionBankIndex(banks) {
    const byStem = new Map();
    const byCore = new Map();
    const items = [];
    const list = Array.isArray(banks) ? banks : [];

    for (const bank of list) {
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
        const nonEmptyOptions = [];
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
        const entry = {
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

        if (!byStem.has(stemNorm)) byStem.set(stemNorm, []);
        byStem.get(stemNorm).push(entry);
        if (stemCore) {
          if (!byCore.has(stemCore)) byCore.set(stemCore, []);
          byCore.get(stemCore).push(entry);
        }
      }
    }

    return { items, byStem, byCore, total: items.length };
  }

  function mapChoiceAnswerToPage(entry, pageOptions, ocrTolerance = true) {
    if (!Array.isArray(pageOptions) || pageOptions.length < 2) return null;
    if (entry.nonEmptyOptions.length !== pageOptions.length) return null;

    const normalizedPageOpts = [];
    const usedLetters = new Set();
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

    // 校验题库选项自身无重复规范文本，避免换序映射产生歧义
    const bankNormSet = new Set(entry.nonEmptyOptions.map(o => o.norm));
    const pageNormSet = new Set(normalizedPageOpts.map(o => o.norm));
    if (bankNormSet.size !== entry.nonEmptyOptions.length || pageNormSet.size !== normalizedPageOpts.length) {
      return null;
    }

    const bankToPage = new Map();
    const matchedPageLetters = new Set();
    let minOptionSim = 1;

    // 第一轮：按规范文本精确 1 对 1 匹配
    for (const bOpt of entry.nonEmptyOptions) {
      const exact = normalizedPageOpts.filter(p => !matchedPageLetters.has(p.letter) && p.norm === bOpt.norm);
      if (exact.length === 1) {
        bankToPage.set(bOpt.letter, exact[0]);
        matchedPageLetters.add(exact[0].letter);
      }
    }

    // 第二轮：仅对剩余选项按剔除装饰标点后的 core 精确 1 对 1 匹配（要求唯一不歧义）
    for (const bOpt of entry.nonEmptyOptions) {
      if (bankToPage.has(bOpt.letter)) continue;
      if (!bOpt.core) continue;
      const coreHits = normalizedPageOpts.filter(p => !matchedPageLetters.has(p.letter) && p.core === bOpt.core);
      if (coreHits.length === 1) {
        bankToPage.set(bOpt.letter, coreHits[0]);
        matchedPageLetters.add(coreHits[0].letter);
      }
    }

    // 第三轮（安全轻度容错）：选项相似度 >= 0.90 且数字/否定词 100% 一致的唯一最优配对
    if (ocrTolerance && bankToPage.size < entry.nonEmptyOptions.length) {
      for (const bOpt of entry.nonEmptyOptions) {
        if (bankToPage.has(bOpt.letter)) continue;
        const candidates = normalizedPageOpts
          .filter(p => !matchedPageLetters.has(p.letter) && preservesNumbersAndNegations(bOpt.norm, p.norm))
          .map(p => ({ opt: p, sim: textSimilarity(bOpt.core || bOpt.norm, p.core || p.norm) }))
          .filter(item => item.sim >= 0.9)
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

    const mappedLetters = [];
    const mappedOptions = [];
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

  function mapJudgeAnswerToPage(entry, pageOptions) {
    if (!entry.judgeVerdict) return null;
    if (!Array.isArray(pageOptions) || pageOptions.length !== 2) return null;

    const classified = pageOptions.map(opt => {
      const letter = String(opt?.letter || "").normalize("NFKC").trim().toUpperCase();
      const raw = String(opt?.text || "").trim();
      const verdict = parseJudgeVerdict(raw);
      return {
        letter: /^[A-Z]$/.test(letter) ? letter : "",
        raw,
        verdict
      };
    });

    const trueOpts = classified.filter(item => item.verdict === "true");
    const falseOpts = classified.filter(item => item.verdict === "false");
    // 严格要求页面同时明确呈现 1 个真选项和 1 个假选项，绝不默认 A=正确。
    if (trueOpts.length !== 1 || falseOpts.length !== 1) return null;

    const chosen = entry.judgeVerdict === "true" ? trueOpts[0] : falseOpts[0];
    const cleanWord = stripLeadingOptionLabel(chosen.raw).replace(/[.,;:?!。，；：？！\s]+$/g, "").trim();
    const displayWord = /^(?:正确|错误|对|错)$/.test(cleanWord)
      ? cleanWord
      : (entry.judgeVerdict === "true" ? "正确" : "错误");
    const shortTf = entry.judgeVerdict === "true" ? "对" : "错";
    const judgeMappedOptions = [{
      pageLetter: chosen.letter,
      bankLetter: entry.judgeVerdict === "true" ? "正确" : "错误",
      text: displayWord
    }];

    if (chosen.letter) {
      return {
        canonicalKey: `判断题:${chosen.letter}:${entry.judgeVerdict}`,
        letters: chosen.letter,
        answerDisplay: `${chosen.letter} ${displayWord}`,
        multiToken: `${chosen.letter}${shortTf}`,
        singleAnswerOnly: `${chosen.letter} ${displayWord}（判断）`,
        qaAnswer: `${chosen.letter}（${displayWord}）`,
        reordered: false,
        mappedOptions: judgeMappedOptions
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
      mappedOptions: judgeMappedOptions
    };
  }

  function matchSingleQuestion(index, pageQuestion, options = {}) {
    const ocrTolerance = options?.ocrTolerance !== false;
    const resolveConflictByPriority = options?.resolveConflictByPriority === true;

    if (!index || !index.total || !pageQuestion) {
      return { status: "miss", reason: "empty_index" };
    }
    if (pageQuestion.complete === false) {
      return {
        status: "uncertain",
        reason: "incomplete_question",
        optionCount: Array.isArray(pageQuestion.options) ? pageQuestion.options.length : 0
      };
    }

    const pageType = normalizeQuestionType(pageQuestion.type);
    const stemNorm = normalizeMatchText(pageQuestion.stem, { isStem: true });
    if (!stemNorm) return { status: "uncertain", reason: "empty_stem" };
    const stemCore = buildCoreKey(stemNorm);

    const exactCandidates = index.byStem.get(stemNorm) || [];
    const coreCandidates = stemCore ? (index.byCore.get(stemCore) || []) : [];
    const seen = new Set();
    const stemCandidates = [];
    for (const c of [...exactCandidates, ...coreCandidates]) {
      if (seen.has(c)) continue;
      seen.add(c);
      if (pageType && c.type !== pageType) continue;
      stemCandidates.push({ entry: c, stemSim: 1 });
    }

    // 安全轻度容错回退：仅当精确键未命中、题干长度 >= 12 且数字/否定词 100% 一致时启用（相似度 >= 0.92）
    if (!stemCandidates.length && ocrTolerance && stemCore.length >= 12) {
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

    const validHits = [];
    for (const { entry, stemSim } of stemCandidates) {
      const mapped = entry.type === "判断题"
        ? mapJudgeAnswerToPage(entry, pageQuestion.options)
        : mapChoiceAnswerToPage(entry, pageQuestion.options, ocrTolerance);
      if (mapped) {
        const score = Math.min(stemSim, mapped.fuzzyScore ?? 1);
        validHits.push({
          entry,
          mapped: score < 1 ? { ...mapped, fuzzyScore: Number(score.toFixed(3)) } : mapped,
          score
        });
      }
    }

    if (!validHits.length) {
      const expectedCount = stemCandidates[0]?.entry?.nonEmptyOptions?.length || 0;
      const gotCount = Array.isArray(pageQuestion.options) ? pageQuestion.options.length : 0;
      return {
        status: "uncertain",
        reason: "options_mismatch",
        expectedOptionCount: expectedCount,
        actualOptionCount: gotCount
      };
    }

    const distinctAnswers = new Set(validHits.map(item => item.mapped.canonicalKey));
    if (distinctAnswers.size > 1) {
      if (resolveConflictByPriority) {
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
        candidates: validHits.map(item => ({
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
      bankNames: [...new Set(validHits.map(item => item.entry.bankName))],
      bankQuestion: winner.entry.question,
      mapped: winner.mapped,
      pageQuestion
    };
  }

  function matchPageQuestions(index, pageQuestions, options = {}) {
    const list = Array.isArray(pageQuestions) ? pageQuestions : [];
    const results = list.map((pq, idx) => ({
      idx,
      pageNumber: Number.isInteger(pq?.pageNumber) ? pq.pageNumber : (idx + 1),
      pageQuestion: pq,
      match: matchSingleQuestion(index, pq, options)
    }));
    const hits = results.filter(r => r.match.status === "hit");
    const misses = results.filter(r => r.match.status !== "hit");
    const conflicts = results.filter(r => r.match.status === "conflict");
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

  function describeMissReason(reason, matchObj = null) {
    const code = String(reason || "stem_not_found");
    if (code === "empty_index") {
      return { code, label: "题库为空", detail: "本地与同步题库为空，请先导入或从桌面同步题库" };
    }
    if (code === "stem_not_found") {
      return { code, label: "题库未收录", detail: "本地与桌面同步题库均未收录此题" };
    }
    if (code === "options_mismatch") {
      const exp = matchObj?.expectedOptionCount;
      const got = matchObj?.actualOptionCount;
      const countHint = exp && got && exp !== got
        ? `页面仅提取到 ${got}/${exp} 个选项`
        : "题干已找到，但页面选项与题库选项文本不一致";
      return { code, label: "选项不匹配", detail: countHint };
    }
    if (code === "incomplete_question") {
      const cnt = matchObj?.optionCount;
      return {
        code,
        label: "题目不完整",
        detail: cnt ? `页面仅提取到 ${cnt} 个选项（可能被滚动截断或选项残缺）` : "页面题干或选项被截断不完整"
      };
    }
    if (code === "bank_answer_conflict") {
      const cands = Array.isArray(matchObj?.candidates)
        ? matchObj.candidates.map(c => `${c.bankName}(${c.answer})`).join(" vs ")
        : "";
      return {
        code,
        label: "多题库冲突",
        detail: cands ? `多题库答案冲突：${cands}` : "多个题库对本题给出了不同答案"
      };
    }
    if (code === "empty_stem") {
      return { code, label: "未提取到题干", detail: "页面未提取到可读题干（可能为纯图题或画布渲染）" };
    }
    return { code, label: "题库未命中", detail: "未能从本地题库中精确命中" };
  }

  function formatMappedOptionsLine(mappedOptions, reordered) {
    if (!Array.isArray(mappedOptions) || !mappedOptions.length) return "";
    const parts = mappedOptions.map(item => {
      const snippet = String(item.text || "").replace(/\s+/g, " ").trim().slice(0, 26);
      const origNote = item.bankLetter && item.bankLetter !== item.pageLetter
        ? `（原题库 ${item.bankLetter}）`
        : "";
      return `选 ${item.pageLetter}「${snippet}」${origNote}`;
    });
    return reordered
      ? `⇄ 已重映射：${parts.join("；")}`
      : `核对：${parts.join("；")}`;
  }

  function formatQuestionBlockForQa(pageQuestion, fallbackQuestion) {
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

  function buildSingleBankSummary(hitResult, mode) {
    const m = hitResult.match;
    const bankLabel = m.bankNames.slice(0, 2).join(" / ");
    const reorderNote = m.mapped.reordered ? "（已按当前页面选项顺序重映射字母）" : "";
    const judgeNote = m.type === "判断题" ? "（已按页面实际判断选项映射）" : "";
    const fuzzyNote = m.mapped.fuzzyScore ? `（安全容错 ${Math.round(m.mapped.fuzzyScore * 100)}%）` : "";
    const explanation = String(m.bankQuestion?.explanation || "").trim();
    const headReason = `命中本地题库「${bankLabel}」标准答案${reorderNote || judgeNote}${fuzzyNote}。`;
    const reason = explanation ? `${headReason}\n${explanation}` : headReason;
    const questionText = formatQuestionBlockForQa(hitResult.pageQuestion, m.bankQuestion);
    const mappedOptions = Array.isArray(m.mapped.mappedOptions) ? m.mapped.mappedOptions : [];
    const reordered = Boolean(m.mapped.reordered);

    if (mode === "answer_only") {
      return {
        answer: m.mapped.answerDisplay,
        qtype: m.type.replace("题", ""),
        reason,
        question: questionText,
        raw: m.mapped.singleAnswerOnly,
        source: "bank",
        bankName: bankLabel,
        reordered,
        mappedOptions
      };
    }

    const raw = [
      `【答案】${m.mapped.qaAnswer}`,
      `【题型】${m.type}`,
      `【解析】${reason}`,
      `【题目】${questionText}`
    ].join("\n");
    return {
      answer: m.mapped.qaAnswer,
      qtype: m.type,
      reason,
      question: questionText,
      raw,
      source: "bank",
      bankName: bankLabel,
      reordered,
      mappedOptions
    };
  }

  function buildMultiBankSummary(matchReport, mode) {
    const sortedHits = [...matchReport.hits].sort((a, b) => a.pageNumber - b.pageNumber);
    const answerLine = sortedHits.map(item => `${item.pageNumber}:${item.match.mapped.multiToken}`).join("  ");
    const qtype = `同屏多题(${sortedHits.length}道)`;
    const reasonLines = sortedHits.map(item => {
      const m = item.match;
      const note = m.mapped.reordered ? "，选项换序已重映射" : (m.type === "判断题" ? "，按页面选项映射" : "");
      const exp = String(m.bankQuestion?.explanation || "").trim();
      return `${item.pageNumber}: 命中本地题库「${m.bankName}」(${m.type}${note})${exp ? ` · ${exp}` : ""}`;
    });
    const questionLines = sortedHits.map(item => {
      const stem = (item.pageQuestion?.stem || item.match.bankQuestion?.prompt || "").replace(/\s+/g, " ").trim();
      return `${item.pageNumber}. ${stem.slice(0, 80)}`;
    });
    const reordered = sortedHits.some(item => item.match.mapped.reordered);
    const mappedOptions = sortedHits.flatMap(item =>
      (item.match.mapped.mappedOptions || []).map(mo => ({
        ...mo,
        pageLetter: `${item.pageNumber}:${mo.pageLetter}`
      }))
    );

    if (mode === "answer_only") {
      return {
        answer: answerLine,
        qtype,
        reason: reasonLines.join("\n"),
        question: questionLines.join("\n"),
        raw: answerLine,
        source: "bank",
        reordered,
        mappedOptions
      };
    }

    const raw = [
      `【答案】${answerLine}`,
      `【题型】${qtype}`,
      `【解析】${reasonLines.join("\n")}`,
      `【题目】${questionLines.join("\n")}`
    ].join("\n");
    return {
      answer: answerLine,
      qtype,
      reason: reasonLines.join("\n"),
      question: questionLines.join("\n"),
      raw,
      source: "bank",
      reordered,
      mappedOptions
    };
  }

  function parseNumberedTokenMap(answerText) {
    const map = new Map();
    const s = String(answerText || "").trim();
    if (!s) return map;
    const re = /(?:^|[\s,，;；、])(\d{1,3})\s*[:：.、．]\s*([A-F]{1,8}(?:[ \t]*(?:正确|错误|[对错]))?|(?:正确|错误|[对错])|滚屏(?:重识)?)(?:\s*[（(][^）)\r\n]{1,8}[）)])?(?=$|[\s,，;；。、])/gi;
    for (const [, numStr, token] of s.matchAll(re)) {
      const num = Number(numStr);
      if (Number.isInteger(num) && num >= 1) {
        map.set(num, token.replace(/\s+/g, "").toUpperCase());
      }
    }
    return map;
  }

  function mergeMultiQuestionAnswers(matchReport, modelSummary, mode) {
    const modelTokens = parseNumberedTokenMap(modelSummary?.answer || modelSummary?.raw || "");
    const merged = new Map(modelTokens);
    const bankNums = new Set();
    for (const item of matchReport.hits) {
      merged.set(item.pageNumber, item.match.mapped.multiToken);
      bankNums.add(item.pageNumber);
    }
    const ordered = [...merged.entries()].sort(([a], [b]) => a - b);
    if (!ordered.length) return modelSummary;

    const modelRawAnswer = String(modelSummary?.answer || "").trim();
    const unnumberedFallback = modelTokens.size === 0 && modelRawAnswer && !/^等待/.test(modelRawAnswer)
      ? modelRawAnswer
      : "";
    const answerBase = ordered.map(([num, token]) => `${num}:${token}`).join("  ");
    const answerLine = unnumberedFallback ? `${answerBase}  （其余：${unnumberedFallback}）` : answerBase;
    const qtype = `同屏多题(${ordered.length}道)`;
    const bankHitByNum = new Map(matchReport.hits.map(item => [item.pageNumber, item]));

    const bankReasonLines = ordered
      .filter(([num]) => bankNums.has(num))
      .map(([num]) => {
        const item = bankHitByNum.get(num);
        const m = item.match;
        const note = m.mapped.reordered ? "，选项换序已重映射" : (m.type === "判断题" ? "，按页面选项映射" : "");
        return `${num}: 命中本地题库「${m.bankName}」(${m.mapped.multiToken}${note})`;
      });
    const modelReason = String(modelSummary?.reason || "").trim();
    const mergedReason = [
      ...bankReasonLines,
      modelReason ? `其余题由模型补齐：\n${modelReason}` : ""
    ].filter(Boolean).join("\n");
    const mergedQuestion = String(modelSummary?.question || "").trim();
    const reordered = matchReport.hits.some(item => item.match.mapped.reordered);
    const mappedOptions = matchReport.hits.flatMap(item =>
      (item.match.mapped.mappedOptions || []).map(mo => ({
        ...mo,
        pageLetter: `${item.pageNumber}:${mo.pageLetter}`
      }))
    );

    if (mode === "answer_only") {
      return {
        answer: answerLine,
        qtype,
        reason: mergedReason,
        question: mergedQuestion,
        raw: answerLine,
        source: "hybrid",
        reordered,
        mappedOptions
      };
    }

    const raw = [
      `【答案】${answerLine}`,
      `【题型】${qtype}`,
      mergedReason ? `【解析】${mergedReason}` : "",
      mergedQuestion ? `【题目】${mergedQuestion}` : ""
    ].filter(Boolean).join("\n");
    return {
      answer: answerLine,
      qtype,
      reason: mergedReason,
      question: mergedQuestion,
      raw,
      source: "hybrid",
      reordered,
      mappedOptions
    };
  }

  return {
    LETTERS,
    normalizeQuestionType,
    stripLeadingQuestionMeta,
    stripLeadingOptionLabel,
    normalizeMatchText,
    buildCoreKey,
    parseJudgeVerdict,
    textSimilarity,
    preservesNumbersAndNegations,
    resolveBankJudgeVerdict,
    buildQuestionBankIndex,
    mapChoiceAnswerToPage,
    mapJudgeAnswerToPage,
    matchSingleQuestion,
    matchPageQuestions,
    describeMissReason,
    formatMappedOptionsLine,
    buildSingleBankSummary,
    buildMultiBankSummary,
    mergeMultiQuestionAnswers
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.examQuestionBankMatcher;
}
