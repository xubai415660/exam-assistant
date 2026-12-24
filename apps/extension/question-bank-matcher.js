// 本地题库规范化、严格核对、选项换序映射、判断题页面选项映射与同屏多题合并引擎（无外部依赖）
globalThis.examQuestionBankMatcher = (() => {
  const LETTERS = ["A", "B", "C", "D"];
  const VALID_TYPES = new Set(["单选题", "多选题", "判断题"]);

  const TRUE_VERDICT_RE = /^(?:正确|对|是的?|真|符合|成立|可以|正确选项|√|✓|✔|true|t|yes|y|right)$/i;
  const FALSE_VERDICT_RE = /^(?:错误|错|不对|不正确|否|假|不符合|不成立|不可以|×|✕|✖|✗|false|f|no|n|wrong)$/i;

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
    return String(text || "")
      .normalize("NFKC")
      .trim()
      .replace(/^[A-Za-z]\s*(?:[.、．:：)）]\s*|\s+(?=\S))/, "")
      .trim();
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
      .replace(/^[A-Da-d]\s*(?:[.、．:：)）]\s*|\s+(?=\S))/, "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[.,;:?!。，；：？！()（）\[\]【】\s]+/g, "")
      .trim();
    if (!clean) return null;
    if (FALSE_VERDICT_RE.test(clean)) return "false";
    if (TRUE_VERDICT_RE.test(clean)) return "true";
    return null;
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
      if (!bank || !Array.isArray(bank.questions)) continue;
      const bankName = String(bank.name || "本地题库");
      const bankId = String(bank.id || bankName);
      for (const q of bank.questions) {
        const type = normalizeQuestionType(q?.type);
        if (!type) continue;
        const stemNorm = normalizeMatchText(q?.prompt, { isStem: true });
        if (!stemNorm) continue;
        const stemCore = buildCoreKey(stemNorm);
        const rawOptions = Array.isArray(q.options) ? q.options : [];
        const nonEmptyOptions = [];
        for (let i = 0; i < rawOptions.length; i++) {
          const text = String(rawOptions[i] ?? "").trim();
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

  function mapChoiceAnswerToPage(entry, pageOptions) {
    if (!Array.isArray(pageOptions) || pageOptions.length < 2) return null;
    if (entry.nonEmptyOptions.length !== pageOptions.length) return null;

    const normalizedPageOpts = [];
    const usedLetters = new Set();
    for (const opt of pageOptions) {
      const letter = String(opt?.letter || "").normalize("NFKC").trim().toUpperCase();
      const raw = String(opt?.text || "").trim();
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
      if (!bOpt.core) return null;
      const coreHits = normalizedPageOpts.filter(p => !matchedPageLetters.has(p.letter) && p.core === bOpt.core);
      if (coreHits.length !== 1) return null;
      bankToPage.set(bOpt.letter, coreHits[0]);
      matchedPageLetters.add(coreHits[0].letter);
    }

    if (bankToPage.size !== entry.nonEmptyOptions.length) return null;

    const answerLetters = String(entry.question.answer || "")
      .normalize("NFKC")
      .trim()
      .toUpperCase()
      .replace(/[^A-D]/g, "");
    if (!answerLetters) return null;

    const mappedLetters = [];
    for (const ch of answerLetters) {
      const mapped = bankToPage.get(ch);
      if (!mapped) return null;
      if (!mappedLetters.includes(mapped.letter)) mappedLetters.push(mapped.letter);
    }
    mappedLetters.sort();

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
      reordered: lettersStr !== [...new Set(answerLetters)].sort().join("")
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

    if (chosen.letter) {
      return {
        canonicalKey: `判断题:${chosen.letter}:${entry.judgeVerdict}`,
        letters: chosen.letter,
        answerDisplay: `${chosen.letter} ${displayWord}`,
        multiToken: `${chosen.letter}${shortTf}`,
        singleAnswerOnly: `${chosen.letter} ${displayWord}（判断）`,
        qaAnswer: `${chosen.letter}（${displayWord}）`,
        reordered: false
      };
    }

    return {
      canonicalKey: `判断题::${entry.judgeVerdict}`,
      letters: "",
      answerDisplay: displayWord,
      multiToken: displayWord,
      singleAnswerOnly: `${displayWord}（判断）`,
      qaAnswer: displayWord,
      reordered: false
    };
  }

  function matchSingleQuestion(index, pageQuestion) {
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
    const coreCandidates = stemCore ? (index.byCore.get(stemCore) || []) : [];
    const seen = new Set();
    const stemCandidates = [];
    for (const c of [...exactCandidates, ...coreCandidates]) {
      if (seen.has(c)) continue;
      seen.add(c);
      if (pageType && c.type !== pageType) continue;
      stemCandidates.push(c);
    }

    if (!stemCandidates.length) {
      return { status: "miss", reason: "stem_not_found" };
    }

    const validHits = [];
    for (const entry of stemCandidates) {
      const mapped = entry.type === "判断题"
        ? mapJudgeAnswerToPage(entry, pageQuestion.options)
        : mapChoiceAnswerToPage(entry, pageQuestion.options);
      if (mapped) {
        validHits.push({ entry, mapped });
      }
    }

    if (!validHits.length) {
      return { status: "uncertain", reason: "options_mismatch" };
    }

    const distinctAnswers = new Set(validHits.map(item => item.mapped.canonicalKey));
    if (distinctAnswers.size > 1) {
      return {
        status: "conflict",
        reason: "bank_answer_conflict",
        candidates: validHits.map(item => ({
          bankName: item.entry.bankName,
          answer: item.mapped.qaAnswer
        }))
      };
    }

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

  function matchPageQuestions(index, pageQuestions) {
    const list = Array.isArray(pageQuestions) ? pageQuestions : [];
    const results = list.map((pq, idx) => ({
      idx,
      pageNumber: Number.isInteger(pq?.pageNumber) ? pq.pageNumber : (idx + 1),
      pageQuestion: pq,
      match: matchSingleQuestion(index, pq)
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
    const reason = `命中本地题库「${bankLabel}」标准答案${reorderNote || judgeNote}。`;
    const questionText = formatQuestionBlockForQa(hitResult.pageQuestion, m.bankQuestion);

    if (mode === "answer_only") {
      return {
        answer: m.mapped.answerDisplay,
        qtype: m.type.replace("题", ""),
        reason,
        question: questionText,
        raw: m.mapped.singleAnswerOnly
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
      raw
    };
  }

  function buildMultiBankSummary(matchReport, mode) {
    const sortedHits = [...matchReport.hits].sort((a, b) => a.pageNumber - b.pageNumber);
    const answerLine = sortedHits.map(item => `${item.pageNumber}:${item.match.mapped.multiToken}`).join("  ");
    const qtype = `同屏多题(${sortedHits.length}道)`;
    const reasonLines = sortedHits.map(item => {
      const m = item.match;
      const note = m.mapped.reordered ? "，选项换序已重映射" : (m.type === "判断题" ? "，按页面选项映射" : "");
      return `${item.pageNumber}: 命中本地题库「${m.bankName}」(${m.type}${note})`;
    });
    const questionLines = sortedHits.map(item => {
      const stem = (item.pageQuestion?.stem || item.match.bankQuestion?.prompt || "").replace(/\s+/g, " ").trim();
      return `${item.pageNumber}. ${stem.slice(0, 80)}`;
    });

    if (mode === "answer_only") {
      return {
        answer: answerLine,
        qtype,
        reason: reasonLines.join("\n"),
        question: questionLines.join("\n"),
        raw: answerLine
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
      raw
    };
  }

  function parseNumberedTokenMap(answerText) {
    const map = new Map();
    const s = String(answerText || "").trim();
    if (!s) return map;
    const re = /(?:^|[\s,，;；、])(\d{1,3})\s*[:：.、．]\s*([A-D]{1,8}(?:[ \t]*(?:正确|错误|[对错]))?|(?:正确|错误|[对错])|滚屏(?:重识)?)(?:\s*[（(][^）)\r\n]{1,8}[）)])?(?=$|[\s,，;；。、])/gi;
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

    if (mode === "answer_only") {
      return {
        answer: answerLine,
        qtype,
        reason: mergedReason,
        question: mergedQuestion,
        raw: answerLine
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
      raw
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
    resolveBankJudgeVerdict,
    buildQuestionBankIndex,
    mapChoiceAnswerToPage,
    mapJudgeAnswerToPage,
    matchSingleQuestion,
    matchPageQuestions,
    buildSingleBankSummary,
    buildMultiBankSummary,
    mergeMultiQuestionAnswers
  };
})();

if (typeof module !== "undefined" && module.exports) {
  module.exports = globalThis.examQuestionBankMatcher;
}
