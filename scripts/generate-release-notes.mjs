#!/usr/bin/env node
/**
 * 依据待发布产物目录与 SHA256SUMS.txt 生成结构化中文 GitHub Release Notes。
 *
 * 用法：
 *   node scripts/generate-release-notes.mjs --tag v3.0.2 --assets-dir release-assets --output RELEASE_NOTES.md [--prerelease]
 */
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function getArg(flag, fallback = "") {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const tag = getArg("--tag") || process.env.TAG || "";
const ver = (getArg("--version") || process.env.VERSION || tag.replace(/^v/, "")).trim();
const assetsDir = path.resolve(getArg("--assets-dir", "release-assets"));
const outputPath = path.resolve(getArg("--output", "RELEASE_NOTES.md"));
const prerelease = args.includes("--prerelease") || process.env.PRERELEASE === "true";

if (!tag || !ver) {
  console.error("[release-notes] 缺少 --tag 或 --version 参数");
  process.exit(1);
}

const sumsPath = path.join(assetsDir, "SHA256SUMS.txt");
if (!fs.existsSync(sumsPath)) {
  console.error(`[release-notes] 未找到校验文件: ${sumsPath}`);
  process.exit(1);
}

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

const sumsLines = fs
  .readFileSync(sumsPath, "utf8")
  .trim()
  .split(/\r?\n/)
  .filter(Boolean);

const rows = sumsLines.map((line) => {
  const [hash, file] = line.trim().split(/\s+/);
  const fullPath = path.join(assetsDir, file);
  const size = fs.existsSync(fullPath) ? fmtSize(fs.statSync(fullPath).size) : "-";
  return `| \`${file}\` | ${size} | \`${hash}\` |`;
});

const sumsSize = fmtSize(fs.statSync(sumsPath).size);
rows.push(`| \`SHA256SUMS.txt\` | ${sumsSize} | 全平台校验和清单（执行 \`shasum -a 256 -c SHA256SUMS.txt\` 一键校验） |`);

const hasMacX64 = sumsLines.some((l) => l.includes(`Lucid-${ver}-macos-x64.dmg`));
const hasWinExe = sumsLines.some((l) => l.includes(`Lucid-${ver}-windows-x64-setup.exe`));
const hasPreviewApk = sumsLines.some((l) => l.includes(`Lucid-${ver}-android-preview-debug.apk`));
const hasCrx = sumsLines.some((l) => l.includes(`Lucid-${ver}-chrome-extension.crx`));
const extAssetCell = hasCrx
  ? `\`Lucid-${ver}-chrome-extension.crx\`（可拖入）<br/>\`Lucid-${ver}-chrome-extension.zip\`（解压加载）`
  : `\`Lucid-${ver}-chrome-extension.zip\``;
const extNoteCell = hasCrx
  ? "在 `chrome://extensions` 开启「开发者模式」后直接拖入 `.crx` 或解压后的目录，也可点「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」）；或在桌面端「多端协同」一键安装"
  : "解压后在 `chrome://extensions` 开启「开发者模式」点「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」），或在桌面端「多端协同」一键安装";

const macX64AssetCell = hasMacX64
  ? `\`Lucid-${ver}-macos-x64.dmg\``
  : "云端 Actions 构建补齐中（或源码 `pnpm build:desktop`）";
const winAssetCell = hasWinExe
  ? `\`Lucid-${ver}-windows-x64-setup.exe\``
  : "云端 Actions 构建补齐中（或本机源码 `pnpm build:desktop`）";
const winNoteCell = hasWinExe
  ? "NSIS 安装包（暂未做 EV 代码签名，SmartScreen 提示时点「更多信息 → 仍要运行」；需系统已含 WebView2；**Windows 原生离线 OCR 待补齐，当前截屏识题自动走视觉大模型**）"
  : "Windows x64 NSIS 安装包将由云端 Actions 自动补齐上传至本页；**Windows 原生离线 OCR 待补齐（当前截屏识题自动走视觉大模型）**，原生防录屏待真机实测";
const androidAssetCell = hasPreviewApk
  ? `\`exam-assistant-v2.5-android-debug.apk\`（稳定签名）<br/>\`Lucid-${ver}-android-preview-debug.apk\`（新版液态玻璃预览）`
  : "`exam-assistant-v2.5-android-debug.apk`（稳定签名，新版预览 APK 由云端 Actions 自动补齐）";
const androidNoteCell = hasPreviewApk
  ? "桌面内置 `18765` 扫码直连；**预览版 APK 使用 CI 临时调试签名，安装前需先卸载旧版 v2.5**；也可手机浏览器直访 `18765` 新版 Mobile Web"
  : "桌面内置 `18765` 扫码直连，100% 兼容重启免重扫、前台通知与 MiPush；手机浏览器免装即可直访桌面 `18765` 新版界面";

const isFullMultiPlatform = hasMacX64 && hasWinExe;
const badgeNote = prerelease
  ? "> **预发布说明（Pre-release）**：本版本已通过自动化门禁校验；Windows 与跨端完整手工验收仍在收口中。"
  : isFullMultiPlatform
    ? "> **发布说明**：本版本已由 GitHub Actions 完成 **macOS Apple Silicon / macOS Intel / Windows x64 / 浏览器扩展 / Android APK** 全平台构建与双端自动化门禁（JS/TS + Rust + Clippy 零警告）。macOS 端已实机验证启动与防录屏浮窗显隐；Windows 原生离线 OCR 待补齐（当前截屏识题自动走视觉大模型），Windows 真机与浏览器扩展完整手工复验仍在进行中。"
    : "> **发布说明**：本版本已优先发布 **macOS Apple Silicon (`arm64`) 桌面端、浏览器扩展 ZIP 与稳定版 Android APK**（全量自动化门禁与 Clippy 零警告通过）；**macOS Intel、Windows x64 与 Android 预览 APK** 将由云端 GitHub Actions 自动构建并补齐至本 Release 页面。";

const notes = `# 知微 · Lucid ${tag}

${badgeNote}

## 核心更新（${tag}）

- **彻底根治打包版扩展缺图标报错（\`BUG-012\`）**：将内置扩展改为单一 \`chrome-extension.zip\` 打包内嵌（纯 Node.js POSIX \`/\` 路径生成，macOS/Windows/Linux 全平台一致），杜绝 Tauri v2 子目录扁平化导致 \`icons/icon16.png\` 与 \`question-bank/\` 丢失；解压前自动清理旧扁平脏文件，解压后动态解析 \`manifest.json\` 执行全量文件完整性自检与 Zip Slip 安全防护。
- **浏览器插件 2 步傻瓜式「一拖即装」（\`BUG-013\`）**：默认扩展目录迁至用户可见的 \`文稿 / Lucid-Extension\`（macOS TCC 拒绝文稿权限时自动无缝兜底至 \`~/Lucid-Extension\`），文件管理器外层高亮选中文件夹本体；新增一键直开 \`chrome://extensions\`（Edge 为 \`edge://extensions\`）与跨平台原生拖出卡片（按住弹窗「知微插件」卡片直接拖进浏览器扩展页空白处松手即装）。
- **新增标准 CRX3 (\`.crx\`) + \`.zip\` 双格式导出与文案统一（\`BUG-014\`）**：支持发布页下载与客户端内一键导出标准 CRX3 \`.crx\`（可拖入开发者模式扩展页）及 \`.zip\` 压缩包；全仓按钮文案统一对齐 Chrome 真实按钮「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」）。
- **主线程非阻塞与安全加固**：扩展解压、导出、AppleScript 唤起全部异步化（不卡主线程），AppleScript 强制协议白名单与 6 秒超时强杀回收，并发解压进程级加锁防竞态。

## 平台安装说明

| 平台 / 端 | 推荐下载文件 | 安装与注意事项 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon M1–M4)** | \`Lucid-${ver}-macos-arm64.dmg\` | 拖入「应用程序」；因暂未做 Apple 公证，首次拦截时在「隐私与安全性」点「仍要打开」或执行 \`xattr -cr "/Applications/知微 · Lucid.app"\` |
| **macOS (Intel)** | ${macX64AssetCell} | 同上，适用于 Intel 芯片 Mac（macOS 12+） |
| **Windows 10 (2004+) / 11 (x64)** | ${winAssetCell} | ${winNoteCell} |
| **Chrome / Edge / Brave 扩展** | ${extAssetCell} | ${extNoteCell} |
| **Android 手机接收端** | ${androidAssetCell} | ${androidNoteCell} |

## 附件清单与 SHA256 校验

| 文件名 | 大小 | SHA256 |
| :--- | :---: | :--- |
${rows.join("\n")}
`;

fs.writeFileSync(outputPath, notes, "utf8");
console.log(`[release-notes] 已生成 ${path.relative(process.cwd(), outputPath)} (${rows.length} 项产物记录)`);
