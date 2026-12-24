#!/usr/bin/env node
// 将 apps/extension/ 打包为 releases/chrome-extension-v<version>.zip
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const extDir = path.join(repoRoot, "apps", "extension");
const manifestPath = path.join(extDir, "manifest.json");
const releasesDir = path.join(repoRoot, "releases");
const args = process.argv.slice(2);
const isDryRun = args.includes("--dry-run");
const outIdx = args.indexOf("--output");
const customOutArg = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : "";

if (!fs.existsSync(manifestPath)) {
  console.error(`[pack:extension] 未找到 manifest.json: ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const version = String(manifest.version || "0.0.0").trim();
const outZip = customOutArg
  ? path.resolve(repoRoot, customOutArg)
  : path.join(releasesDir, `chrome-extension-v${version}.zip`);

if (isDryRun) {
  console.log(`[pack:extension] dry-run 校验通过: ${path.relative(repoRoot, extDir)} -> ${path.relative(repoRoot, outZip)} (v${version})`);
  process.exit(0);
}

fs.mkdirSync(path.dirname(outZip), { recursive: true });
fs.rmSync(outZip, { force: true });

if (process.platform === "win32") {
  const cmd = `Compress-Archive -Path '${extDir}\\*' -DestinationPath '${outZip}' -Force`;
  const res = spawnSync("powershell", ["-NoProfile", "-Command", cmd], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
} else {
  const res = spawnSync("zip", ["-r", "-q", outZip, ".", "-x", "*.DS_Store", "__MACOSX/*"], {
    cwd: extDir,
    stdio: "inherit"
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const sizeKb = (fs.statSync(outZip).size / 1024).toFixed(1);
console.log(`[pack:extension] 已生成发布包: ${path.relative(repoRoot, outZip)} (${sizeKb} KB)`);
