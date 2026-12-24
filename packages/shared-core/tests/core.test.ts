import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildQuestionBankIndex,
  chatUrl,
  computeRequestCost,
  computeTokensPerSec,
  matchPageQuestions,
  matchSingleQuestion,
  mergeMultiQuestionAnswers,
  normalizeUsage,
  parseAnswerSummary
} from "../src/index.ts";

const golden = JSON.parse(readFileSync(new URL("./golden-matcher.json", import.meta.url), "utf8"));

test("Golden Test: 本地题库匹配、换序重映射、冲突与 OCR 安全红线", () => {
  const index = buildQuestionBankIndex(golden.banks);
  assert.equal(index.total, 5, "停用题库不应计入索引");

  for (const tc of golden.cases) {
    const res = matchSingleQuestion(index, tc.pageQuestion, tc.options);
    assert.equal(res.status, tc.expectStatus, `用例失败: ${tc.name}`);
    if (tc.expectLetters) {
      assert.equal(res.mapped?.letters, tc.expectLetters, `字母映射失败: ${tc.name}`);
    }
    if (typeof tc.expectReordered === "boolean") {
      assert.equal(res.mapped?.reordered, tc.expectReordered, `换序标记失败: ${tc.name}`);
    }
  }
});

test("同屏多题部分命中合并：命中题强采题库，未命中题由模型补齐", () => {
  const index = buildQuestionBankIndex(golden.banks);
  const report = matchPageQuestions(index, [
    golden.cases[0].pageQuestion,
    {
      pageNumber: 2,
      type: "单选题",
      stem: "这是一道题库里完全没有的新题",
      options: [
        { letter: "A", text: "一" },
        { letter: "B", text: "二" },
        { letter: "C", text: "三" },
        { letter: "D", text: "四" }
      ]
    }
  ]);
  assert.equal(report.allHit, false);
  assert.equal(report.anyHit, true);

  const modelSummary = parseAnswerSummary("【答案】1:B  2:D\n【题型】同屏多题(2道)\n【解析】模型补齐");
  const merged = mergeMultiQuestionAnswers(report, modelSummary, "qa");
  assert.equal(merged.answer, "1:C  2:D", "第 1 题应强制采用本地题库换序后的 C，第 2 题采用模型 D");
});

test("多厂商端点规范化（OpenAI 兼容 + Anthropic）", () => {
  assert.equal(chatUrl("https://api.deepseek.com"), "https://api.deepseek.com/chat/completions");
  assert.equal(
    chatUrl("https://dashscope.aliyuncs.com/compatible-mode/v1"),
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
  );
  assert.equal(
    chatUrl("https://api.anthropic.com/v1", "anthropic"),
    "https://api.anthropic.com/v1/messages"
  );
});

test("Token 归一化、缓存命中率、双币种成本与生成速率口径", () => {
  // OpenAI 兼容口径：prompt_tokens=43866 已包含 cached_tokens=41100
  const oaiUsage = normalizeUsage(
    {
      prompt_tokens: 43866,
      completion_tokens: 172,
      prompt_tokens_details: { cached_tokens: 41100 }
    },
    "openai_compatible"
  );
  assert.equal(oaiUsage.uncachedInputTokens, 2766);
  assert.equal(oaiUsage.cacheReadTokens, 41100);
  assert.equal(oaiUsage.totalInputTokens, 43866);
  assert.equal(oaiUsage.totalTokens, 44038);
  assert.equal(oaiUsage.cacheHitRate, 93.7);

  // Anthropic 口径：input_tokens 不含 cache_read_input_tokens
  const claudeUsage = normalizeUsage(
    {
      input_tokens: 2000,
      cache_read_input_tokens: 8000,
      cache_creation_input_tokens: 1000,
      output_tokens: 500
    },
    "anthropic"
  );
  assert.equal(claudeUsage.uncachedInputTokens, 2000);
  assert.equal(claudeUsage.totalInputTokens, 11000);
  assert.equal(claudeUsage.totalTokens, 11500);

  const cost = computeRequestCost(
    oaiUsage,
    { currency: "USD", inputPricePerM: 2.5, outputPricePerM: 10.0, cacheReadPricePerM: 0.25 },
    7.2
  );
  assert.ok(cost.costUsd !== null && cost.costUsd > 0.018 && cost.costUsd < 0.02);
  assert.equal(computeTokensPerSec(160, 2000), 80);
  assert.equal(computeTokensPerSec(5, 100), null);
});
