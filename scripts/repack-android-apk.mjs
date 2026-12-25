#!/usr/bin/env node
/**
 * 将 apps/android/web/ 单一前端源重新打入现有 Capacitor Android APK 的 assets/public/
 * 并使用 zipalign + apksigner 签名输出新版本 APK（保留原 v2.5 备份包）。
 *
 * 用法：
 *   node scripts/repack-android-apk.mjs [--check-only] [--output releases/lucid-android-v2.6.apk]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const baseApkPath = fs.existsSync(
  path.join(repoRoot, "apps", "android", "base", "exam-assistant-v2.5-android-debug.apk")
)
  ? path.join(repoRoot, "apps", "android", "base", "exam-assistant-v2.5-android-debug.apk")
  : path.join(repoRoot, "releases", "exam-assistant-v2.5-android-debug.apk");
const webSrcDir = path.join(repoRoot, "apps", "android", "web");
const args = process.argv.slice(2);
const checkOnly = args.includes("--check-only");
const outIdx = args.indexOf("--output");
const outputApkPath =
  outIdx >= 0 && args[outIdx + 1]
    ? path.resolve(repoRoot, args[outIdx + 1])
    : path.join(repoRoot, "releases", "lucid-android-v2.6-debug.apk");

function findInPath(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(probe, [cmd], { encoding: "utf8" });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/)[0];
  }
  return "";
}

function findAndroidBuildTool(name) {
  const direct = findInPath(name);
  if (direct) return direct;

  const sdkCandidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(os.homedir(), "Library", "Android", "sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk")
  ].filter(Boolean);

  for (const sdk of sdkCandidates) {
    const btDir = path.join(sdk, "build-tools");
    if (!fs.existsSync(btDir)) continue;
    const versions = fs.readdirSync(btDir).sort().reverse();
    for (const ver of versions) {
      const bin = path.join(btDir, ver, process.platform === "win32" ? `${name}.exe` : name);
      if (fs.existsSync(bin)) return bin;
    }
  }
  return "";
}

const tools = {
  zip: findInPath("zip"),
  unzip: findInPath("unzip"),
  zipalign: findAndroidBuildTool("zipalign"),
  apksigner: findAndroidBuildTool("apksigner"),
  keytool: findInPath("keytool"),
  apktool: findInPath("apktool")
};

console.log("[repack-apk] 本机打包工具探测结果：");
for (const [k, v] of Object.entries(tools)) {
  console.log(`  - ${k.padEnd(10)}: ${v || "MISSING"}`);
}

if (!fs.existsSync(baseApkPath)) {
  console.error(`[repack-apk] 缺少原始基准包：${baseApkPath}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(webSrcDir, "index.html"))) {
  console.error(`[repack-apk] 缺少移动端单一源：${webSrcDir}`);
  process.exit(1);
}

const missingRequired = ["zip", "unzip", "zipalign", "apksigner", "keytool"].filter((k) => !tools[k]);
if (missingRequired.length > 0) {
  console.warn(`\n[repack-apk] 缺少 Android 重打包必需工具：${missingRequired.join(", ")}`);
  console.warn("请按当前平台安装 Android Build Tools 后重跑本脚本：");
  console.warn("  - macOS : brew install --cask android-commandlinetools && sdkmanager \"build-tools;35.0.0\"");
  console.warn("  - Windows: winget install Google.AndroidStudio (或安装 Android SDK Build-Tools 并加入 PATH)");
  console.warn("说明：桌面端 18765 内置 Mobile Web 已直接挂载 apps/android/web/ 生效，且现有 v2.5 APK 保持 100% 兼容。");
  process.exit(checkOnly ? 0 : 2);
}

if (checkOnly) {
  console.log("[repack-apk] 工具链完备，可执行重打包。");
  process.exit(0);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lucid-apk-repack-"));
try {
  const workApk = path.join(tmpDir, "unsigned.apk");
  const alignedApk = path.join(tmpDir, "aligned.apk");
  const stagingRoot = path.join(tmpDir, "overlay");
  const publicDst = path.join(stagingRoot, "assets", "public");

  fs.copyFileSync(baseApkPath, workApk);
  fs.mkdirSync(publicDst, { recursive: true });
  for (const entry of fs.readdirSync(webSrcDir, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith(".")) {
      fs.copyFileSync(path.join(webSrcDir, entry.name), path.join(publicDst, entry.name));
    }
  }

  // 清除旧签名文件
  spawnSync(tools.zip, ["-d", workApk, "META-INF/*.SF", "META-INF/*.RSA", "META-INF/*.DSA", "META-INF/MANIFEST.MF"], {
    stdio: "inherit"
  });

  // 覆盖 assets/public/*
  const zipRes = spawnSync(tools.zip, ["-r", "-u", workApk, "assets/public"], {
    cwd: stagingRoot,
    stdio: "inherit"
  });
  if (zipRes.status !== 0) {
    throw new Error("向 APK 写入 assets/public 失败");
  }

  // zipalign 4 字节对齐
  const alignRes = spawnSync(tools.zipalign, ["-f", "-p", "4", workApk, alignedApk], {
    stdio: "inherit"
  });
  if (alignRes.status !== 0) {
    throw new Error("zipalign 对齐失败");
  }

  // 使用本地开发调试 keystore 签名（如不存在自动生成）
  const keystorePath = path.join(os.homedir(), ".android", "lucid-debug.keystore");
  fs.mkdirSync(path.dirname(keystorePath), { recursive: true });
  if (!fs.existsSync(keystorePath)) {
    const kt = spawnSync(
      tools.keytool,
      [
        "-genkey",
        "-v",
        "-keystore",
        keystorePath,
        "-storepass",
        "android",
        "-alias",
        "luciddebug",
        "-keypass",
        "android",
        "-keyalg",
        "RSA",
        "-keysize",
        "2048",
        "-validity",
        "10000",
        "-dname",
        "CN=Lucid Debug,O=Lucid,C=CN"
      ],
      { stdio: "inherit" }
    );
    if (kt.status !== 0) throw new Error("生成本地调试 keystore 失败");
  }

  const signRes = spawnSync(
    tools.apksigner,
    [
      "sign",
      "--ks",
      keystorePath,
      "--ks-pass",
      "pass:android",
      "--key-pass",
      "pass:android",
      "--out",
      outputApkPath,
      alignedApk
    ],
    { stdio: "inherit" }
  );
  if (signRes.status !== 0) throw new Error("apksigner 签名失败");

  console.log(`\n[repack-apk] 成功生成新版 APK：${path.relative(repoRoot, outputApkPath)}`);
  console.log(`[repack-apk] 保留了原始基座包：${path.relative(repoRoot, baseApkPath)}`);
  console.log("[repack-apk] 注意：由于使用了新签名证书，首次安装新版 APK 前须先在手机卸载旧版 v2.5。");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
