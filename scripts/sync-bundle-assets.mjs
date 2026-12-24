#!/usr/bin/env node
// 将浏览器扩展产物与最新 Android APK 同步至桌面端 Tauri resources 目录
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const extSrcDir = path.join(repoRoot, "apps", "extension");
const androidWebSrcDir = path.join(repoRoot, "apps", "android", "web");
const releasesDir = path.join(repoRoot, "releases");
const resourcesDir = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources");
const extDstDir = path.join(resourcesDir, "chrome-extension");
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

fs.rmSync(extDstDir, { recursive: true, force: true });
const extStats = copyDirStats(extSrcDir, extDstDir);
console.log(
  `[sync:assets] 已同步浏览器扩展: ${extStats.files} 个文件 (${formatSize(extStats.bytes)}) -> ${path.relative(repoRoot, extDstDir)}`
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
if (fs.existsSync(releasesDir)) {
  const apks = fs
    .readdirSync(releasesDir)
    .filter((name) => name.toLowerCase().endsWith(".apk"))
    .map((name) => {
      const fullPath = path.join(releasesDir, name);
      return { name, fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs, size: fs.statSync(fullPath).size };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  if (apks.length > 0) {
    const latest = apks[0];
    fs.rmSync(androidDstDir, { recursive: true, force: true });
    fs.mkdirSync(androidDstDir, { recursive: true });
    const dstApk = path.join(androidDstDir, "lucid-receiver.apk");
    fs.copyFileSync(latest.fullPath, dstApk);
    console.log(
      `[sync:assets] 已同步 Android APK: ${latest.name} (${formatSize(latest.size)}) -> ${path.relative(repoRoot, dstApk)}`
    );
    apkCopied = true;
  }
}

if (!apkCopied) {
  console.warn("[sync:assets] releases/ 下未找到 .apk 文件，已跳过 APK 同步。");
}
