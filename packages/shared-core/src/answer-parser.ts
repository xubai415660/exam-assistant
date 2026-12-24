// 知微 · Lucid Desktop 共享核心：考纲提示词构造与模型答案结构化解析
// 移植自 chrome-extension/background.js

import type { AnswerSummary } from "./matcher.ts";

export const FRONTEND_CALIBRATION = `【前端考纲范围】
HTML5语义化与script加载(defer/async/module)、CSS盒模型/定位/BFC/Flex/Grid/层叠上下文、JS核心(数据类型/作用域/变量提升与TDZ/闭包/原型链/this/深浅拷贝)、ES6+与异步(Promise/事件循环)、DOM事件流与委托、浏览器渲染与网络(DNS/TCP/UDP/CORS)、HTTP状态码/强协商缓存/鉴权、Vue2&Vue3(Proxy/Composition API/slot插槽/生命周期/Vue Router/Diff)、React Hooks(useState/useEffect/useRef)、工程化(Webpack Loader&Plugin/Vite/TS/性能优化)、前端安全(XSS/CSRF/CSP)与跨端技术。

【高频易错判分口径】
1. 严格区分标准版本：“ES6新增”仅指ES2015（Symbol、Set、Map等），不包含ES2020的BigInt。
2. 变量提升口径：let 和 const 存在变量提升，但不会被初始化为 undefined（存在暂时性死区 TDZ）。
3. 精准核对缩写与默认值：flex: 1 等价于 1 1 0% 而非仅 flex-grow: 1；addEventListener 第三个参数默认 false（冒泡阶段）；z-index 对定位元素及 flex/grid 子项生效；align-items 控制交叉轴对齐。
4. 多选题必须逐项校验所有选项，确保不漏选、不错选。
5. 判断题通常 A=对、B=错，请同时给出选项字母与对错结论。`;

export const GENERAL_CALIBRATION = `【通用全科作答准则】
1. 仔细识别题型（单选题、多选题、判断题、填空题、简答题）。
2. 多选题逐项验证每个选项的正误，宁准勿漏。
3. 判断题通常 A=对、B=错，请同时写明选项字母与“对/错”。
4. 遇到计算、逻辑或代码推演题，先严谨核对每一步再给最终结论。`;

export const TRUNCATION_GUARD = `【完整性校验（防瞎猜）】
如果截图中某道题的选项明显被屏幕上下边缘截断不全（例如只能看到A、B看不到完整C、D），不要强行瞎猜该题：单题时直接回复「滚屏重识」；多题同屏时仅对完整可见的题作答，被截断的那道题标注「滚屏」。`;

export function normalizeNumberedAnswers(summary: AnswerSummary): AnswerSummary {
  const matches = summary.answer.matchAll(
    /(?:^|[\s,，;；、])(\d{1,3})\s*[:：.、．]\s*([A-F]{1,8}(?:[ \t]*(?:正确|错误|[对错]))?|(?:正确|错误|[对错])|滚屏(?:重识)?)(?:\s*[（(][^）)\r\n]{1,8}[）)])?(?=$|[\s,，;；。、])/gi
  );
  const answers = new Map<number, string>();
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

export function parseAnswerSummary(rawText: string): AnswerSummary {
  const clean = (rawText || "").replace(/\r\n/g, "\n").trim();
  const out: AnswerSummary = { answer: "", qtype: "", reason: "", question: "", raw: clean };
  if (!clean) return out;

  const tagRegex = /【(答案|题型|解析|题目)】\s*/g;
  const matches: Array<{ tag: string; index: number; end: number }> = [];
  let m: RegExpExecArray | null;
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

  const nonEmptyLines = clean
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const numbered = normalizeNumberedAnswers({ ...out, answer: clean });
  if (numbered.qtype) return numbered;

  const firstLine = nonEmptyLines[0] || "";
  const dm = firstLine.match(/^((?:[A-Fa-f]{1,4}(?:\s*(?:正确|错误|[对错]))?)|(?:正确|错误|[对错]))\s*[（(]([^）)]+)[）)]/);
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

export function isParamRejectError(status: number, text: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /(reasoning_effort|reasoning|enable_thinking|thinking|temperature|max_tokens|vl_high_resolution_images|stream_options|include_usage|unsupported parameter|unknown parameter|invalid.*effort)/i.test(
    text || ""
  );
}
