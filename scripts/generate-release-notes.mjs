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

- **Midnight Craft 暗夜优先界面重塑与全站引导升级**：全新低眩光暗夜默认主题（完整保留深色 / 浅色 / 跟随系统三态切换）、侧栏一体化极简壳层与 48px 语境顶栏、工作台居中就绪引导 Hero + 2×2 启动卡、结构化失败诊断修复卡与快捷键速查弹窗；底层系统探针迁至「系统设置 → 高级诊断」，全站 7 页与防录屏浮窗视觉与按钮对比度全面拉齐。
- **全仓安全与数据防泄漏加固**：\`.lucidbackup\` 导出启用 SQLite 安全擦除（\`PRAGMA secure_delete = ON\` + \`VACUUM\`）杜绝空闲页口令残留，恢复流程加入跨平台 Zip Slip 与单文件体积上限防护，API 请求失败日志入库前自动脱敏。
- **稳定性、流式与并发竞态清零**：修复 SSE 多字节 UTF-8 中文跨分片损坏、自动监测与老板键竞争重弹浮窗、\`18765\` 接收服务换端口重启竞态、React 严格模式监听重复注册及列表筛选异步覆盖问题。
- **浏览器扩展 \`v${ver}\` 六选项与仅题库闭环**：全链路补齐 \`A–F\` 六选项解析与换序核对、修复 \`仅题库\` 单题未命中页内浮窗诊断与角标状态展示、修复弹窗手风琴裁切，并支持 \`127.0.0.1:18766\` 一键全量同步。
- **中文开源主页与真实脱敏截图升级**：新增 5 张覆盖桌面端、题库中心、Token 热力图、浏览器扩展与移动端的真实脱敏高清截图，并重写根目录 \`README.md\`。

## 平台安装说明

| 平台 / 端 | 推荐下载文件 | 安装与注意事项 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon M1–M4)** | \`Lucid-${ver}-macos-arm64.dmg\` | 拖入「应用程序」；因暂未做 Apple 公证，首次拦截时在「隐私与安全性」点「仍要打开」或执行 \`xattr -cr "/Applications/知微 · Lucid.app"\` |
| **macOS (Intel)** | ${macX64AssetCell} | 同上，适用于 Intel 芯片 Mac（macOS 12+） |
| **Windows 10 (2004+) / 11 (x64)** | ${winAssetCell} | ${winNoteCell} |
| **Chrome / Edge / Brave 扩展** | \`Lucid-${ver}-chrome-extension.zip\` | 解压后在 \`chrome://extensions\` 开启开发者模式加载，或在桌面端「多端协同」一键拉起安装 |
| **Android 手机接收端** | ${androidAssetCell} | ${androidNoteCell} |

## 附件清单与 SHA256 校验

| 文件名 | 大小 | SHA256 |
| :--- | :---: | :--- |
${rows.join("\n")}
`;

fs.writeFileSync(outputPath, notes, "utf8");
console.log(`[release-notes] 已生成 ${path.relative(process.cwd(), outputPath)} (${rows.length} 项产物记录)`);
