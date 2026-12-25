import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

test("pack-extension 产出完整 POSIX 子目录 ZIP 与可验签 CRX3 (.crx) 包", async () => {
  const { listZipEntries, verifyCrx3Buffer } = await import("../../../scripts/crx3.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucid-crx3-test-"));
  const outZip = path.join(tmpDir, "lucid-test.zip");
  const outCrx = path.join(tmpDir, "lucid-test.crx");

  try {
    const res = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/pack-extension.mjs"),
        "--output",
        outZip,
        "--crx-output",
        outCrx
      ],
      { cwd: repoRoot, encoding: "utf8" }
    );
    assert.equal(res.status, 0, `pack-extension 失败: ${res.stderr || res.stdout}`);
    assert.ok(fs.existsSync(outZip), "应生成 ZIP 文件");
    assert.ok(fs.existsSync(outCrx), "应生成 CRX3 文件");

    const crxBuf = fs.readFileSync(outCrx);
    const verified = verifyCrx3Buffer(crxBuf);
    assert.equal(verified.ok, true);
    assert.equal(verified.version, 3);
    assert.ok(verified.zipBytes > 10_000, "内嵌 ZIP 字节数应合理");

    // 篡改载荷任一字节必须触发签名校验失败
    const tampered = Buffer.from(crxBuf);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => verifyCrx3Buffer(tampered), /签名验证失败/);

    // 全平台纯 JS 校验 ZIP 保留 POSIX 子目录、无反斜杠且无垃圾文件
    const entries = listZipEntries(fs.readFileSync(outZip));
    assert.ok(entries.includes("manifest.json"));
    assert.ok(entries.includes("icons/icon16.png"));
    assert.ok(entries.includes("icons/icon128.png"));
    assert.ok(entries.includes("question-bank/index.html"));
    assert.ok(entries.includes("question-bank/vendor/read-excel-file.js"));
    assert.ok(!entries.some((e) => e.includes("\\")), "ZIP 条目严禁包含 Windows 反斜杠");
    assert.ok(!entries.some((e) => e.includes(".DS_Store") || e.includes(".lucid-pair.json")));

    // 若宿主机含系统 unzip，再做真实解压缩 CRC 完整性校验
    if (process.platform !== "win32") {
      const testRes = spawnSync("unzip", ["-tq", outZip], { encoding: "utf8" });
      assert.equal(testRes.status, 0, `unzip -tq 校验失败: ${testRes.stderr}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
