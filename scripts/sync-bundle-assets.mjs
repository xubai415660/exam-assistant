#!/usr/bin/env node
// 将浏览器扩展产物（含 .zip/.crx 预打包包）与最新 Android APK 同步至桌面端 Tauri resources 目录
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listZipEntries } from "./crx3.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const extSrcDir = path.join(repoRoot, "apps", "extension");
const androidWebSrcDir = path.join(repoRoot, "apps", "android", "web");
const releasesDir = path.join(repoRoot, "releases");
const resourcesDir = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources");
const extZipDstPath = path.join(resourcesDir, "chrome-extension.zip");
const extLegacyDir = path.join(resourcesDir, "chrome-extension");
const extPkgDstDir = path.join(resourcesDir, "extension-packages");
const androidDstDir = path.join(resourcesDir, "android");
const androidWebDstDir = path.join(resourcesDir, "android-web");

const IGNORED_NAMES = new Set([".DS_Store", "Thumbs.db"]);

function shouldCopy(filePath) {
  const base = path.basename(filePath);
  if (IGNORED_NAMES.has(base) || base.startsWith("._")) return false;
  return true;
}

function copyDirStats(src, dst) {
  let files = 0;
  let bytes = 0;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    if (!shouldCopy(srcPath)) continue;
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      const sub = copyDirStats(srcPath, dstPath);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      files += 1;
      bytes += fs.statSync(dstPath).size;
    }
  }
  return { files, bytes };
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

if (!fs.existsSync(extSrcDir)) {
  console.error(`[sync:assets] 未找到浏览器扩展源码目录: ${extSrcDir}`);
  process.exit(1);
}

// 清理历史松散扩展目录，改为单一 chrome-extension.zip 彻底杜绝 Tauri v2 子目录扁平化（BUG-012）
fs.rmSync(extLegacyDir, { recursive: true, force: true });
fs.mkdirSync(resourcesDir, { recursive: true });
fs.rmSync(extZipDstPath, { force: true });

// 同步预打包的单一 chrome-extension.zip 与 .crx/.zip 导出包
fs.rmSync(extPkgDstDir, { recursive: true, force: true });
fs.mkdirSync(extPkgDstDir, { recursive: true });
const packRes = spawnSync(
  process.execPath,
  [
    path.join(repoRoot, "scripts", "pack-extension.mjs"),
    "--output",
    extZipDstPath,
    "--crx-output",
    path.join(extPkgDstDir, "lucid-extension.crx")
  ],
  { cwd: repoRoot, stdio: "inherit" }
);
if (packRes.status !== 0 || !fs.existsSync(extZipDstPath)) {
  console.error("[sync:assets] 生成单一内置扩展包 chrome-extension.zip / lucid-extension.crx 失败");
  process.exit(packRes.status ?? 1);
}

// 全平台立即校验 chrome-extension.zip 内部嵌套目录树完整性（macOS / Windows / Linux 统一生效）
const zipEntries = listZipEntries(fs.readFileSync(extZipDstPath));
const requiredZipEntries = [
  "manifest.json",
  "icons/icon16.png",
  "question-bank/index.html",
  "question-bank/vendor/read-excel-file.js"
];
for (const rel of requiredZipEntries) {
  if (!zipEntries.includes(rel)) {
    console.error(`[sync:assets] chrome-extension.zip 缺少必需嵌套条目: ${rel}`);
    process.exit(1);
  }
}
if (zipEntries.some((e) => e.includes("\\") || /(\.DS_Store|__MACOSX|\.lucid-pair\.json$)/.test(e))) {
  console.error("[sync:assets] chrome-extension.zip 包含反斜杠路径或非法垃圾文件");
  process.exit(1);
}
fs.copyFileSync(extZipDstPath, path.join(extPkgDstDir, "lucid-extension.zip"));
console.log(
  `[sync:assets] 已生成并校验单一扩展包: ${path.relative(repoRoot, extZipDstPath)} (${formatSize(fs.statSync(extZipDstPath).size)}, ${zipEntries.length} 个 POSIX 条目)`
);

if (fs.existsSync(androidWebSrcDir)) {
  fs.rmSync(androidWebDstDir, { recursive: true, force: true });
  const webStats = copyDirStats(androidWebSrcDir, androidWebDstDir);
  console.log(
    `[sync:assets] 已同步移动端 Web 单一源: ${webStats.files} 个文件 (${formatSize(webStats.bytes)}) -> ${path.relative(repoRoot, androidWebDstDir)}`
  );
} else {
  console.warn("[sync:assets] 未找到 apps/android/web 目录，已跳过移动端 Web 同步。");
}

let apkCopied = false;
const baseApkPath = path.join(repoRoot, "apps", "android", "base", "exam-assistant-v2.5-android-debug.apk");
const candidateApks = [];
if (fs.existsSync(releasesDir)) {
  for (const name of fs.readdirSync(releasesDir)) {
    if (!name.toLowerCase().endsWith(".apk")) continue;
    const fullPath = path.join(releasesDir, name);
    candidateApks.push({ name, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs, size: fs.statSync(fullPath).size });
  }
}
candidateApks.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
if (candidateApks.length === 0 && fs.existsSync(baseApkPath)) {
  candidateApks.push({
    name: path.basename(baseApkPath),
    fullPath: baseApkPath,
    mtimeMs: fs.statSync(baseApkPath).mtimeMs,
    size: fs.statSync(baseApkPath).size
  });
}

if (candidateApks.length > 0) {
  const latest = candidateApks[0];
  fs.rmSync(androidDstDir, { recursive: true, force: true });
  fs.mkdirSync(androidDstDir, { recursive: true });
  const dstApk = path.join(androidDstDir, "lucid-receiver.apk");
  fs.copyFileSync(latest.fullPath, dstApk);
  console.log(
    `[sync:assets] 已同步 Android APK: ${latest.name} (${formatSize(latest.size)}) -> ${path.relative(repoRoot, dstApk)}`
  );
  apkCopied = true;
}

if (!apkCopied) {
  console.warn("[sync:assets] 未在 releases/ 或 apps/android/base/ 找到 .apk 文件，已跳过 APK 同步。");
}
