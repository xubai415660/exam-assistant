#!/usr/bin/env node
// 将 apps/extension/ 打包为 .zip 与标准 CRX3 (.crx) 双格式发布包（全平台纯 Node.js POSIX `/` 路径，零外部命令依赖）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCrx3Buffer, createPosixZipBuffer, listZipEntries, verifyCrx3Buffer } from "./crx3.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const extDir = path.join(repoRoot, "apps", "extension");
const manifestPath = path.join(extDir, "manifest.json");
const releasesDir = path.join(repoRoot, "releases");
const args = process.argv.slice(2);
const isDryRun = args.includes("--dry-run");
const skipCrx = args.includes("--no-crx");
const outIdx = args.indexOf("--output");
const customOutArg = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : "";
const crxIdx = args.indexOf("--crx-output");
const customCrxArg = crxIdx >= 0 && args[crxIdx + 1] ? args[crxIdx + 1] : "";

// 打包前强校验扩展必需子目录文件，杜绝缺图标或残包
const REQUIRED_EXT_FILES = [
  "manifest.json",
  "background.js",
  "desktop-bridge.js",
  "icons/icon16.png",
  "icons/icon128.png",
  "question-bank/index.html",
  "question-bank/vendor/read-excel-file.js"
];

for (const rel of REQUIRED_EXT_FILES) {
  const full = path.join(extDir, rel);
  if (!fs.existsSync(full)) {
    console.error(`[pack:extension] 缺少必需扩展文件: ${path.relative(repoRoot, full)}`);
    process.exit(1);
  }
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const version = String(manifest.version || "0.0.0").trim();
const outZip = customOutArg
  ? path.resolve(repoRoot, customOutArg)
  : path.join(releasesDir, `chrome-extension-v${version}.zip`);
const outCrx = customCrxArg
  ? path.resolve(repoRoot, customCrxArg)
  : outZip.replace(/\.zip$/i, ".crx");

if (isDryRun) {
  const crxDesc = skipCrx ? "（已跳过 .crx）" : ` + ${path.relative(repoRoot, outCrx)}`;
  console.log(
    `[pack:extension] dry-run 校验通过: ${path.relative(repoRoot, extDir)} -> ${path.relative(repoRoot, outZip)}${crxDesc} (v${version})`
  );
  process.exit(0);
}

fs.mkdirSync(path.dirname(outZip), { recursive: true });
fs.rmSync(outZip, { force: true });

const zipBuffer = createPosixZipBuffer(extDir);
const entries = listZipEntries(zipBuffer);
for (const rel of REQUIRED_EXT_FILES) {
  if (!entries.includes(rel)) {
    console.error(`[pack:extension] 生成的 ZIP 缺少必需条目: ${rel}`);
    process.exit(1);
  }
}
if (entries.some((e) => e.includes("\\") || /(\.DS_Store|__MACOSX|^\._|\.lucid-pair\.json$)/.test(e))) {
  console.error("[pack:extension] 生成的 ZIP 包含反斜杠路径或非法垃圾文件");
  process.exit(1);
}
fs.writeFileSync(outZip, zipBuffer);
const zipKb = (zipBuffer.length / 1024).toFixed(1);
console.log(`[pack:extension] 已生成 ZIP 发布包: ${path.relative(repoRoot, outZip)} (${zipKb} KB, ${entries.length} 个条目)`);

if (!skipCrx) {
  fs.mkdirSync(path.dirname(outCrx), { recursive: true });
  fs.rmSync(outCrx, { force: true });
  const keyPath = process.env.LUCID_CRX_KEY_PATH || "";
  const { crxBuffer, extensionId } = buildCrx3Buffer(zipBuffer, { keyPath });
  verifyCrx3Buffer(crxBuffer);
  fs.writeFileSync(outCrx, crxBuffer);
  const crxKb = (crxBuffer.length / 1024).toFixed(1);
  console.log(
    `[pack:extension] 已生成 CRX3 发布包: ${path.relative(repoRoot, outCrx)} (${crxKb} KB, id=${extensionId})`
  );
}
