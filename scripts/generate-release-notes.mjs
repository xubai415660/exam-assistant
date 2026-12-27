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
    : "> **发布说明**：本版本已优先发布 **macOS Apple Silicon (`arm64`) 桌面端、浏览器扩展 CRX3 + ZIP 与稳定版 Android APK**（全量自动化门禁与 Clippy 零警告通过）；**macOS Intel、Windows x64 与 Android 预览 APK** 将由云端 GitHub Actions 自动构建并补齐至本 Release 页面。";

const notes = `# 知微 · Lucid ${tag}

${badgeNote}

## 核心更新（${tag}）

- **修复 Chrome MV3 扩展连接桌面端 403 与配对失败（\`BUG-015\`）**：在严守 \`127.0.0.1:18766\` 四重防跨站安全防线（新增 \`Sec-Fetch-Site\` 与非扩展 \`Referer\` 拦截）的前提下，兼容 Chrome MV3 携带 \`host_permissions\` 时 \`GET\` 省略 \`Origin\` 的场景，引入 \`X-Lucid-Extension-Origin\` 扩展标识并透传真实错误原因。
- **插件五态在线感知、双向模式真同步与重连补历史（\`BUG-019\` / \`BUG-021\`）**：告别 Chrome MV3 休眠被误报为「未连接/离线」，桌面端清晰区分「实时在线 / 休眠待机 / 已吊销 / 未配对 / 端口冲突」并独立拆分插件与手机状态点；两端切换识题模式均递增 \`configVersion\` 并新增 \`POST /bridge/solve-mode\`（严格枚举校验）实现毫秒级双向对齐，重连静默补齐休眠期间错过的历史记录，活跃页 25s–30s 节流自动唤醒 Service Worker。
- **桌面三模式统一与自动监测防误触/语义去重（\`BUG-016\` / \`BUG-018\` / \`BUG-022\` / \`BUG-023\`）**：顶栏、工作台、浮窗与扩展统一共用 \`仅题库（0 Token） / 混合·题库优先 / 纯大模型\` 三模式（含未命中诊断与单次改用模型补答、在途任务快照保护）；自动监测新增统一全局物理像素坐标的自窗遮挡守卫（兼容跨屏混合 DPI）、OCR 非考题低信息量门禁与 20 槽 LRU 题干语义去重（绑定 \`banks_version\` 改题即失效）；全链路隔离「无题目可答 / 滚屏重识 / 异常」类结果，绝不覆写有效浮窗答案或污染扩展工具栏标题。
- **阅读锁定防跳动、浮窗直控自动开关与窄屏防裁切（\`BUG-017\` / \`BUG-020\`）**：浮窗、工作台与历史页翻看旧题时自动锁定当前位置并浮现 \`+N 条新结果 · 查看最新\`（防 200 条越界、防收藏/删除误触）；浮窗顶栏升级为可直控自动监测开关（未划区直拉框选、关闭仅中止自动任务不误杀手动框选、冷启动安全复位）并支持紧凑/展开双态；「多端协同」适配 \`< 1160px\` 单列堆叠彻底消除右卡裁切。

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
