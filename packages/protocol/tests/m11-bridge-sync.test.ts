import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  BRIDGE_EXTENSION_ORIGIN_HEADER,
  BRIDGE_TOKEN_HEADER,
  type BridgeConnectionState,
  type BridgeSolveModeRequest
} from "../src/index.ts";

test("M11 协议常量与新增类型字段完整导出", () => {
  assert.equal(BRIDGE_TOKEN_HEADER, "X-Lucid-Bridge-Token");
  assert.equal(BRIDGE_EXTENSION_ORIGIN_HEADER, "X-Lucid-Extension-Origin");
  const states: BridgeConnectionState[] = [
    "online",
    "standby",
    "revoked",
    "unpaired",
    "port_conflict"
  ];
  assert.equal(states.length, 5);
  const req: BridgeSolveModeRequest = { solveMode: "bank_only" };
  assert.equal(req.solveMode, "bank_only");
});

test("desktop-bridge.js 重连时不在 pullConfig 前覆写 configVersion，正确对齐 solveMode 并补拉历史（BUG-021）", async () => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const bridgeJsPath = path.join(repoRoot, "apps/extension/desktop-bridge.js");
  const source = fs.readFileSync(bridgeJsPath, "utf8");

  const localStore: Record<string, unknown> = {
    solveMode: "hybrid",
    solveHistory: [
      { id: "old-1", timestamp: 1700000000000, answer: "A" }
    ],
    desktopBridgeState: {
      status: "disconnected",
      bridgeToken: "lucid_bt_test_token",
      syncMode: "desktop_proxy",
      solveMode: "hybrid",
      solveModeUpdatedAt: 1000,
      configVersion: 14,
      banksVersion: 2,
      lastBankSyncAt: 1700000000000
    }
  };
  const sessionStore: Record<string, unknown> = {};
  const requestedUrls: string[] = [];

  const mockFetch = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    requestedUrls.push(String(url));
    if (String(url).endsWith("/bridge/health")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            appVersion: "3.2.0",
            configVersion: 15,
            banksVersion: 2,
            supportedModes: ["desktop_proxy", "full_offline"],
            paired: true
          })
      };
    }
    if (String(url).endsWith("/bridge/config")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            configVersion: 15,
            banksVersion: 2,
            syncMode: "desktop_proxy",
            solveMode: "bank_only",
            solveModeUpdatedAt: 2000,
            primary: { model: "deepseek-vl" },
            backupEnabled: false,
            syllabusMode: "frontend",
            autoRecognizeEnabled: false,
            enabledBankCount: 1,
            totalEnabledQuestions: 10,
            updatedAt: 2000
          })
      };
    }
    if (String(url).includes("/bridge/history")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            total: 2,
            items: [
              {
                id: "desk-new-2",
                createdAt: 1700000005000,
                triggerSource: "crop",
                resultSource: "bank",
                status: "done",
                qtype: "单选题",
                questionText: "休眠期间新增题目",
                answer: "C",
                reason: "命中题库",
                displayModel: "本地题库",
                usedBackup: false,
                totalDurationMs: 35
              }
            ]
          })
      };
    }
    if (String(url).endsWith("/bridge/solve-mode")) {
      const parsed = JSON.parse(String(init?.body || "{}"));
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            solveMode: parsed.solveMode,
            configVersion: 16
          })
      };
    }
    // /bridge/events 模拟不可读体避免挂起测试事件循环
    return { ok: false, status: 503, body: null, text: async () => "" };
  };

  const sandbox: Record<string, unknown> = {
    console,
    URL,
    AbortController,
    TextDecoder,
    crypto: globalThis.crypto,
    setTimeout: () => 0,
    clearTimeout: () => {},
    navigator: { userAgent: "Chrome/135.0" },
    fetch: mockFetch,
    chrome: {
      runtime: {
        id: "m11testextensionid",
        getURL: (p: string) => `chrome-extension://m11testextensionid/${p}`
      },
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            if (typeof keys === "string") return { [keys]: localStore[keys] };
            const out: Record<string, unknown> = {};
            for (const k of keys) out[k] = localStore[k];
            return out;
          },
          set: async (patch: Record<string, unknown>) => {
            Object.assign(localStore, patch);
          }
        },
        session: {
          get: async (key: string) => ({ [key]: sessionStore[key] }),
          set: async (patch: Record<string, unknown>) => {
            Object.assign(sessionStore, patch);
          }
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const bridge = sandbox.lucidDesktopBridge as {
    probeAndConnect: (opts?: { silent?: boolean }) => Promise<{ ok: boolean; state: { solveMode: string; configVersion: number } }>;
    pushSolveModeToDesktop: (mode: string) => Promise<{ ok: boolean; solveMode: string; configVersion: number }>;
  };

  const res = await bridge.probeAndConnect({ silent: true });
  // 等待异步 syncHistory 微任务完成
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(res.ok, true);
  assert.equal(localStore.solveMode, "bank_only", "重连后必须自动对齐桌面最新的 bank_only 模式");
  assert.equal(res.state.configVersion, 15);
  assert.ok(
    requestedUrls.some((u) => u.includes("/bridge/history")),
    "重连成功后必须自动补拉休眠期间错过的历史记录"
  );
  const hist = localStore.solveHistory as Array<{ id: string }>;
  assert.ok(hist.some((x) => x.id === "desk-new-2"), "补拉的新记录应合并进本地历史");

  // 测试扩展切模式回推桌面端
  const pushRes = await bridge.pushSolveModeToDesktop("model_only");
  assert.equal(pushRes.ok, true);
  assert.equal(pushRes.solveMode, "model_only");
  assert.equal(pushRes.configVersion, 16);
});

test("desktop-bridge.js wakePing 25s 节流防多标签风暴且 syncHistory 隔离无效记录", async () => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const bridgeJsPath = path.join(repoRoot, "apps/extension/desktop-bridge.js");
  const source = fs.readFileSync(bridgeJsPath, "utf8");

  const localStore: Record<string, unknown> = {
    solveMode: "hybrid",
    desktopBridgeState: {
      status: "disconnected",
      bridgeToken: "lucid_bt_test_token",
      syncMode: "desktop_proxy",
      solveMode: "hybrid",
      configVersion: 10,
      banksVersion: 1,
      lastBankSyncAt: 1700000000000
    }
  };
  const sessionStore: Record<string, unknown> = {
    latestSolveResult: {
      recordId: "valid-prev",
      answer: "B",
      source: "bank",
      timestamp: 1700000001000
    }
  };
  let healthCalls = 0;

  const mockFetch = async (url: string) => {
    if (String(url).endsWith("/bridge/health")) {
      healthCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ ok: true, appVersion: "3.2.0", configVersion: 10, banksVersion: 1, paired: true })
      };
    }
    if (String(url).endsWith("/bridge/config")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            configVersion: 10,
            banksVersion: 1,
            syncMode: "desktop_proxy",
            solveMode: "hybrid",
            updatedAt: 1000
          })
      };
    }
    if (String(url).includes("/bridge/history")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            total: 1,
            items: [
              {
                id: "desk-invalid-99",
                createdAt: 1700000099000,
                triggerSource: "auto_watch",
                resultSource: "invalid",
                status: "done",
                qtype: "非考题",
                answer: "无题目可答",
                reason: "画面未包含考题",
                displayModel: "qwen"
              }
            ]
          })
      };
    }
    return { ok: false, status: 503, body: null, text: async () => "" };
  };

  const sandbox: Record<string, unknown> = {
    console,
    URL,
    AbortController,
    TextDecoder,
    crypto: globalThis.crypto,
    setTimeout: () => 0,
    clearTimeout: () => {},
    navigator: { userAgent: "Chrome/135.0" },
    fetch: mockFetch,
    chrome: {
      runtime: {
        id: "m11waketestid",
        getURL: (p: string) => `chrome-extension://m11waketestid/${p}`
      },
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            if (typeof keys === "string") return { [keys]: localStore[keys] };
            const out: Record<string, unknown> = {};
            for (const k of keys) out[k] = localStore[k];
            return out;
          },
          set: async (patch: Record<string, unknown>) => {
            Object.assign(localStore, patch);
          }
        },
        session: {
          get: async (key: string) => ({ [key]: sessionStore[key] }),
          set: async (patch: Record<string, unknown>) => {
            Object.assign(sessionStore, patch);
          }
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);

  const bridge = sandbox.lucidDesktopBridge as {
    wakePing: () => Promise<{ ok: boolean; throttled?: boolean }>;
  };

  // 模拟多标签页同时切回触发 4 次并发 wakePing，必须被 25s 节流吸收为 1 次 /bridge/health 请求
  const [r1, r2, r3, r4] = await Promise.all([
    bridge.wakePing(),
    bridge.wakePing(),
    bridge.wakePing(),
    bridge.wakePing()
  ]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(r1.ok, true);
  assert.equal(healthCalls, 1, "多标签并发 wakePing 应被 25s 节流吸收为单次探测");
  assert.ok(r2.throttled && r3.throttled && r4.throttled);

  // syncHistory 拉到更新时间戳的 invalid 记录时，不得覆盖已有的有效 latestSolveResult
  const latest = sessionStore.latestSolveResult as { recordId: string; answer: string };
  assert.equal(latest.recordId, "valid-prev");
  assert.equal(latest.answer, "B");
});
