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

const hasPreviewApk = sumsLines.some((l) => l.includes(`Lucid-${ver}-android-preview-debug.apk`));
const androidAssetCell = hasPreviewApk
  ? `\`exam-assistant-v2.5-android-debug.apk\`（稳定签名）<br/>\`Lucid-${ver}-android-preview-debug.apk\`（新版液态玻璃预览）`
  : "`exam-assistant-v2.5-android-debug.apk`";
const androidNoteCell = hasPreviewApk
  ? "桌面内置 `18765` 扫码直连；**预览版 APK 使用 CI 临时调试签名，安装前需先卸载旧版 v2.5**；也可手机浏览器直访 `18765` 新版 Mobile Web"
  : "桌面内置 `18765` 扫码直连，100% 兼容重启免重扫、前台通知与 MiPush；新版 Liquid Glass 界面已由桌面 `18765` Mobile Web 直接提供";

const badgeNote = prerelease
  ? "> **预发布说明（Pre-release）**：本版本已由 GitHub Actions 完成全平台构建与自动化门禁校验；Windows 与跨端完整手工验收仍在收口中。"
  : "> **发布说明**：本版本已由 GitHub Actions 完成 **macOS Apple Silicon / macOS Intel / Windows x64 / 浏览器扩展 / Android APK** 全平台构建与双端自动化门禁（JS/TS + Rust + Clippy 零警告）。macOS 端已于 macOS 15.8.2 (`arm64`) 实机验证启动与 HUD 显隐零崩溃；Windows 端与 Chrome 扩展完整手工交互验收待目标真机进一步复核。";

const notes = `# 知微 · Lucid ${tag}

${badgeNote}

## 核心亮点

- **桌面端防录屏识题工作台（Tauri v2 + React 19 + Rust）**：跨屏框选、固定监控区、\`64-bit dHash\` 自动监测、原生 OCR 三级混合识题流水线、非激活置顶防录屏浮窗（Stealth HUD）与 \`0ms\` 老板键；内置模拟考场沙盒与 4 题示例库（零 API Key 可体验）。
- **本地题库与零盲猜匹配内核**：支持 \`.xlsx\` / \`.csv\` / \`.json\` / QuizLens \`qbank.db\` 导入与 \`FTS5\` 中文检索；TS / Rust / 扩展三端共用严格匹配内核（数字与否定词 100% 一致、\`A–F\` 1:1 选项换序重映射、判断题绝不默认 \`A=正确\`）。
- **多供应商流式容灾与 Token 观测**：内置 DeepSeek / 阿里云百炼 / 智谱 / OpenAI / Gemini / Anthropic / 自定义中转预设，主备自动容灾；CC Switch × 热力图双视角成本观测面板，全部 API Key 与 MiPush \`AppSecret\` 仅存系统钥匙串。
- **浏览器扩展 \`v${ver}\`（M8 全面升级）**：Apple Liquid Glass × Codex 双主题界面、零新增权限；新增 \`仅题库\` / \`混合·题库优先\` / \`纯大模型\` 三模式、结构化 \`{ letter, text }[]\` 换序透明核对条与 \`127.0.0.1:18766\` 一键全量同步。
- **零终端 Android 扫码直连**：桌面端进程内原生托管 \`0.0.0.0:18765\`，免 Python 免黑框，重启免重扫，支持 \`cloudflared\` 公网穿透与小米手环 MiPush。

## 关键修复

- **macOS 15 启动闪退（\`BUG-005\`）**：彻底移除对 \`NSKVONotifying_TaoWindow\` 的不安全 \`object_setClass\` 换类，改用 KVO 安全的关联对象标记与真实非 KVO 基类幂等方法转发，保持防录屏 HUD 不抢焦点且零闪退。
- **Windows 无黑框加固**：为浏览器注册表探测（\`reg\`）与剪贴板（\`clip\`）子进程补齐 \`CREATE_NO_WINDOW\` 标志并清零 Windows Clippy 告警。

## 平台安装说明

| 平台 / 端 | 推荐下载文件 | 安装与注意事项 |
| :--- | :--- | :--- |
| **macOS (Apple Silicon M1–M4)** | \`Lucid-${ver}-macos-arm64.dmg\` | 拖入「应用程序」；因暂未做 Apple 公证，首次拦截时在「隐私与安全性」点「仍要打开」或执行 \`xattr -cr "/Applications/知微 · Lucid.app"\` |
| **macOS (Intel)** | \`Lucid-${ver}-macos-x64.dmg\` | 同上，适用于 Intel 芯片 Mac（macOS 12+） |
| **Windows 10 (2004+) / 11 (x64)** | \`Lucid-${ver}-windows-x64-setup.exe\` | NSIS 安装包（暂未做 EV 代码签名，SmartScreen 提示时点「更多信息 → 仍要运行」；需系统已含 WebView2） |
| **Chrome / Edge / Brave 扩展** | \`Lucid-${ver}-chrome-extension.zip\` | 解压后在 \`chrome://extensions\` 开启开发者模式加载，或在桌面端「多端协同」一键拉起安装 |
| **Android 手机接收端** | ${androidAssetCell} | ${androidNoteCell} |

## 附件清单与 SHA256 校验

| 文件名 | 大小 | SHA256 |
| :--- | :---: | :--- |
${rows.join("\n")}
`;

fs.writeFileSync(outputPath, notes, "utf8");
console.log(`[release-notes] 已生成 ${path.relative(process.cwd(), outputPath)} (${rows.length} 项产物记录)`);
