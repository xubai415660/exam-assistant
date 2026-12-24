<div align="center">

<img src="assets/brand/logo-master-1024.png" alt="知微 · Lucid 品牌图标" width="92" height="92" />

<h1>知微 · Lucid</h1>

<p>
  <strong>跨平台智能识题、本地题库与模型 Token 观测工作台</strong><br />
  桌面端唯一配置中枢 · 浏览器扩展三模式协同 · Android 零终端扫码直连
</p>

<p>
  <a href="https://github.com/xubai415660/exam-assistant/releases/tag/v3.0.3"><img src="https://img.shields.io/badge/Release-v3.0.3%20Latest-10b981?style=flat-square" alt="Release v3.0.3 Latest" /></a>
  <img src="https://img.shields.io/badge/Desktop-3.0.3%20(Tauri%20v2)-0ea5e9?style=flat-square" alt="桌面端 3.0.3 Tauri v2" />
  <img src="https://img.shields.io/badge/Extension-3.0.3%20(MV3)-5b7cfa?style=flat-square" alt="浏览器扩展 3.0.3 MV3" />
  <img src="https://img.shields.io/badge/Android%20APK-v2.5%20%2B%203.0.3%20Preview-34d399?style=flat-square" alt="Android APK v2.5 与 3.0.3 预览" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-64748b?style=flat-square" alt="Apache-2.0 许可证" /></a>
</p>

<p>
  <strong><a href="#下载与兼容性">获取应用</a></strong>
  &nbsp;·&nbsp;
  <strong><a href="#快速开始">快速开始</a></strong>
  &nbsp;|&nbsp;
  <a href="#界面展示">界面展示</a>
  &nbsp;·&nbsp;
  <a href="#核心功能">核心功能</a>
  &nbsp;·&nbsp;
  <a href="#本地开发与文档">本地开发与文档</a>
</p>

</div>

---

## 界面展示

知微 · Lucid 采用统一的 **Apple Liquid Glass × Codex** 深浅双主题视觉体系（壳层与浮窗使用轻透液态玻璃，题干、答案与统计数据区保持高对比实底与等宽数字 `tabular-nums`）。核心工作流由以下界面组成：

| 核心界面 | 用户可在此完成什么 |
| :--- | :--- |
| **识题工作台 & 防录屏浮窗（HUD）** | 通过跨屏框选、固定监控区或 `800ms` 自动监测触发识题；在独立非激活防录屏浮窗上零失焦查看纯答案或解析、调节透明度与字号、一键复制及 `0ms` 老板键隐身。 |
| **题库中心** | 导入 `.xlsx` / `.csv` / `.json` / QuizLens 题库并逐行校验，独立管理多题库启停与优先级，切换「刷题模式 / 核对模式」离线检索与单题编辑。 |
| **Token 与成本观测面板** | 查看多周期 KPI、缓存命中构成条、每日趋势柱状图、Token 活动热力图及虚拟滚动请求日志，并支持补录模型单价后回算历史成本。 |
| **浏览器扩展 & 移动接收端** | 扩展弹窗首屏一键切换 `仅题库` / `混合·题库优先` / `纯大模型` 并点击「全量同步」拉齐桌面配置、题库与解析；Android APK 与桌面内置 Mobile Web 扫码即连实时收题。 |

> 真实脱敏界面截图待双端实机验收完成后补充入库；为避免误导与死链，当前省略静态截图占位位。

---

## 核心功能

| 功能 | 能做什么 | 适用端 |
| :--- | :--- | :--- |
| **智能识题与防录屏** | 桌面端支持跨屏框选、固定监控区、自动监测（`64-bit dHash` 防抖）与系统原生 OCR 三级流水线，配套 macOS / Windows 防录屏非激活浮窗与老板键；扩展支持 `仅题库` / `混合·题库优先` / `纯大模型` 三策略、语义选项容器提取（`A–F`）、选项换序透明核对条与 B/C/D 多通道展示。 | 桌面端 · 浏览器扩展 |
| **本地题库与刷题** | 支持 `.xlsx` / `.csv` / `.json` 与 QuizLens `qbank.db` 导入、模板导出、多库独立启停与优先级、刷题/核对模式及全文检索；TS / Rust / 扩展三端共用一致的严格匹配与安全容错内核（数字与否定词 100% 一致，选择题 1:1 换序重映射，判断题绝不默认 `A=正确`，冲突默认回退模型）。 | 桌面端 · 浏览器扩展 |
| **识题记录与复盘** | SQLite 无上限持久化识题记录（`FTS5` 中文子串检索），支持原图与 OCR 详情回看、错题/收藏/掌握度/笔记批注、换模型重识、一键收录至本地题库及 Markdown / JSON / CSV 导出。 | 桌面端 · 浏览器扩展（双向同步最近记录） |
| **模型与路由容灾** | 内置 DeepSeek、阿里云百炼、智谱、OpenAI、Gemini、Anthropic 与自定义中转预设，兼容 OpenAI 协议与 Anthropic 原生流式协议；支持 `/models` 拉取、固定 `OK` 图识图测速、主备超时或 429/5xx 无感容灾及扩展参数自动降级重试。 | 桌面端（中枢）· 浏览器扩展（同步/离线） |
| **Token 与成本观测** | 自动归一化不同厂商的缓存读/写 Token 口径，记录 `TTFT`、思考耗时、生成速度与双币种成本快照（无单价置空，无 `usage` 标 `~` 估算），提供热力图、集中度洞察与历史成本异步回算。 | 桌面端 |
| **多端零终端协同** | 桌面端内置 `127.0.0.1:18766` 四重防跨站安全桥接，支持一键安装插件及全量同步配置、题库、解析与手机服务状态；内置 `0.0.0.0:18765` 免终端安卓接收服务，支持虚拟网卡过滤、重启免重扫持久化口令、无黑框 `cloudflared` 公网穿透与小米手环 MiPush。 | 桌面端 · 浏览器扩展 · Android / Mobile Web |

### 三端职责分工

- **桌面端（Local Hub / 单一配置事实源）**：统一托管本地 SQLite 题库与记录、系统钥匙串密钥、主备流式容灾、Token 账本、防录屏浮窗，以及进程内原生运行的 `18766` 扩展桥接与 `18765` 手机接收服务。
- **浏览器扩展（Chromium MV3）**：负责考场网页内语义级 DOM 提取、浏览器独有输出通道（角标 B / 页内液态玻璃浮窗 C / 书签栏 D）与快捷键；可一键全量同步桌面端，亦支持离线查库或显式授权后独立运行。
- **Android APK & Mobile Web**：作为独立副屏通过局域网或公网隧道实时接收答案、题型与考点解析，并按需接入安卓前台通知与小米推送（MiPush）手环提醒。

### 本地数据与远程模型调用边界

- **严格保留在本地的数据**：题库内容、识题记录、原图缓存（默认 30 天自动清理，可设为不保留或永久）与 Token 日志均存储于本机 SQLite（`lucid.db`）；供应商 API Key（`provider:<id>`）与 MiPush `AppSecret`（`mipush:app_secret`）仅写入操作系统钥匙串，严禁写入数据库、日志或默认 `.lucidbackup` 备份包。扩展在默认 `desktop_proxy` 模式下**零明文 API Key 落入浏览器**，仅在用户于桌面端二次确认切至 `full_offline` 后才下发离线兼容密钥。除用户配置的接口外**零遥测上传**。
- **会产生外部网络请求的操作**：仅在触发视觉大模型识题、`/models` 拉取或识图测速时，直接请求用户自行配置的模型 API 端点；仅在用户显式开启公网穿透或配置 MiPush 时，才连接 Cloudflare Quick Tunnel 或小米推送服务器。

---

## 下载与兼容性

> **交付状态说明**：以下严格区分「**源码已实现**」「**真机已验收**」与「**安装包已发布**」。当前已在 GitHub Releases 正式上线 **[`v3.0.3`（Latest）](https://github.com/xubai415660/exam-assistant/releases/tag/v3.0.3)**（含 macOS Apple Silicon 安装包、浏览器扩展 `v3.0.3` ZIP、新版液态玻璃 Android 预览 APK、稳定兼容 `v2.5` Android APK 与 [`SHA256SUMS.txt`](https://github.com/xubai415660/exam-assistant/releases/download/v3.0.3/SHA256SUMS.txt)）；Windows 与 macOS Intel 预编译安装包将在后续版本补充。

| 平台 / 端 | 当前版本 | 系统 / 环境要求 | 获取方式与发布产物 | 当前状态与兼容说明 |
| :--- | :---: | :--- | :--- | :--- |
| **macOS 桌面端** | `3.0.3` | macOS 12+（Apple Silicon `arm64`；需按提示授予屏幕录制与辅助功能权限） | **[`Lucid-3.0.3-macos-arm64.dmg`](https://github.com/xubai415660/exam-assistant/releases/download/v3.0.3/Lucid-3.0.3-macos-arm64.dmg)**（36.92 MiB · [Release `v3.0.3`](https://github.com/xubai415660/exam-assistant/releases/tag/v3.0.3)）；Intel Mac 请源码运行 `pnpm build:desktop` | **安装包已发布（Latest）· 已修复 macOS 15 闪退并实机验证启动与 HUD 显隐零崩溃**；暂未经过 Apple Developer 公证，首次拦截请在「隐私与安全性」放行或执行 `xattr -cr "/Applications/知微 · Lucid.app"` |
| **Windows 桌面端** | `3.0.3` | Windows 10 (2004+) / 11（低版本防录屏自动降级 `WDA_MONITOR` 并告警；需 WebView2） | 暂未附预编译 `.exe` / `.msi` 安装包；请在 Windows 环境源码运行 `pnpm dev:desktop` 或 `pnpm build:desktop`（仓库已内置 `.github/workflows/release.yml` 供后续自动构建） | **源码已实现（CI Windows 编译与 35 项单测已验证）**；Windows 专属原生能力与 NSIS 安装包**尚未在 Windows 真机实测** |
| **浏览器扩展** | `3.0.3` (MV3) | Chrome / Microsoft Edge / Brave / Opera / Vivaldi | **[`Lucid-3.0.3-chrome-extension.zip`](https://github.com/xubai415660/exam-assistant/releases/download/v3.0.3/Lucid-3.0.3-chrome-extension.zip)**（201.5 KB · [Release `v3.0.3`](https://github.com/xubai415660/exam-assistant/releases/tag/v3.0.3)），或直接加载 [`apps/extension/`](apps/extension/)；历史回退包：[chrome-extension-v2.5.zip](releases/chrome-extension-v2.5.zip) | **已打包发布（含完整 M8 能力：三模式、换序核对、全量一键同步、Liquid Glass 改版，零新增权限）**；自动化单测全绿，待 Chrome / Edge 实机复验 |
| **Android 接收端** | APK `v2.5` + `3.0.3` 预览 · Web `3.0.3` | Android 手机（支持局域网扫码或公网穿透）；MiPush 适配小米手机与手环 | 稳定签名：**[`exam-assistant-v2.5-android-debug.apk`](https://github.com/xubai415660/exam-assistant/releases/download/v3.0.3/exam-assistant-v2.5-android-debug.apk)**（36.49 MiB · 仓库备份 [本地链接](releases/exam-assistant-v2.5-android-debug.apk)）<br/>新版液态玻璃预览：**[`Lucid-3.0.3-android-preview-debug.apk`](https://github.com/xubai415660/exam-assistant/releases/download/v3.0.3/Lucid-3.0.3-android-preview-debug.apk)**（36.91 MiB） | **`v2.5` APK 稳定签名且 100% 兼容桌面 `18765` 扫码直连、重启免重扫、前台通知与 MiPush**；**`3.0.3` 预览 APK 已由云端 Build Tools 重打包内置新版 Liquid Glass 界面（调试新签名，首次安装前须先卸载旧版 v2.5）**；也可手机浏览器直访桌面 `18765` Mobile Web |

> 产物完整性校验：下载所需文件与 [`SHA256SUMS.txt`](releases/SHA256SUMS.txt) 至同一目录后，执行 `shasum -a 256 -c SHA256SUMS.txt`（macOS / Linux）或 `certutil -hashfile <文件> SHA256`（Windows）核对。

---

## 快速开始

无需预先准备 API Key 或外部题库，按以下 3 步即可完成首次题库练习与零 Token 识题复盘。

### 第 1 步：获取并启动桌面端

- **macOS Apple Silicon（推荐，开箱即用）**：从 [GitHub Releases `v3.0.3`](https://github.com/xubai415660/exam-assistant/releases/tag/v3.0.3) 下载 `Lucid-3.0.3-macos-arm64.dmg`，将「知微 · Lucid.app」拖入「应用程序」后启动（如遇未公证拦截，终端执行 `xattr -cr "/Applications/知微 · Lucid.app"` 后重开）。
- **Windows / macOS Intel / 源码运行**：确认本机已安装 Node.js 20+、`pnpm` 与 Rust / Cargo（Tauri v2 构建依赖）：

```bash
git clone https://github.com/xubai415660/exam-assistant.git
cd exam-assistant
pnpm install
pnpm dev:desktop
```

### 第 2 步：一键写入示例题库

桌面端启动后，在首次引导第 2 步（或侧栏「**设置与生态**」）点击 **「写入 4 题示例库」**，系统将自动导入内置的「模拟考场演练示例题库」。
你也可以直接进入侧栏「**题库中心**」，点击 **「导入题库 (.xlsx / .csv / .json)」** 导入自有题库或导出标准 Excel 模板。

### 第 3 步：完成首次刷题或识题复盘

- **离线题库练习**：打开侧栏「**题库中心**」，在右侧工具栏切换 **「刷题模式 / 核对模式」**，即可隐藏或展开答案与解析并按关键词实时检索。
- **零 Token 识题与复盘**：在首次引导第 3 步（或「设置与生态」）点击 **「一键打开模拟考场演练窗 ↗」**，按 `⌥⇧2`（Windows 为 `Alt+Shift+2`）框选题目；macOS 尚未授予屏幕录制权限前，也可直接点击工作台右上角 **「演示题图演练」**。
- **预期可见结果**：防录屏浮窗将立即弹出 **`0 Token · 本地题库`** 命中结果（模拟考场窗口的失焦计数保持 `0`），同时「**识题记录**」新增一条可全文检索、收藏、标记错题并导出 Markdown / JSON / CSV 的复盘记录。

### 按需启用：浏览器扩展与 Android 手机协同

<details>
<summary><strong>1. 加载浏览器扩展并一键全量同步（Chrome / Edge / Brave）</strong></summary>

1. 保持桌面端运行，在侧栏「**多端协同**」点击 **「一键安装插件 ↗」**；或手动解压 [`Lucid-3.0.3-chrome-extension.zip`](https://github.com/xubai415660/exam-assistant/releases/download/v3.0.3/Lucid-3.0.3-chrome-extension.zip) 后打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」点击「加载已解压的扩展程序」选择解压目录（源码开发者可直接选择 [`apps/extension/`](apps/extension/)）。
2. 点击工具栏「知微 · Lucid」图标，顶栏显示绿点「已连桌面」后点击 **「↻ 全量同步」**，即可一键对齐桌面端主/备模型、题库、手机接收地址与最近答案解析。
3. 在弹窗首屏按场景切换 **`仅题库`**（零模型消耗 + 未命中诊断与一键补答）、**`混合·题库优先`**（默认）或 **`纯大模型`**；若需无桌面独立离线使用，请在桌面端「多端协同」二次确认切换至 `full_offline` 模式。

</details>

<details>
<summary><strong>2. 零终端扫码连接 Android APK / 手机浏览器与小米手环</strong></summary>

1. 桌面端已进程内原生运行 `18765` 接收服务并默认后台自启，**无需安装 Python 或打开终端黑框**（旧版 `legacy/` 终端脚本已从工作区移除，无需再运行）。
2. 点击桌面端顶栏连接微胶囊、侧栏「**多端协同**」或系统托盘菜单，亮出本地生成的配对二维码。
3. 在 Android 安装 [exam-assistant-v2.5-android-debug.apk](releases/exam-assistant-v2.5-android-debug.apk) 后进入「设置 → 连接电脑」扫码即连（重启桌面端自动重连免重扫；点击「重置口令」立即踢出旧设备）；未装 APK 时也可用手机浏览器直接打开配对链接访问新版 `apps/android/web/` 移动 Web。
4. 如需小米手环通知，在桌面端「多端协同 → 高级生态配置 → 小米系统通知（MiPush）」填入 `AppSecret`（存系统钥匙串）与手机端复制的 `RegID`，保存后点击「发送测试推送」验证。

</details>

---

## 本地开发与文档

### 环境要求

- **Node.js 20+** 与 **pnpm**
- **Rust / Cargo**（含 `clippy`）及平台对应的 Tauri v2 系统依赖（macOS Xcode Command Line Tools；Windows MSVC Build Tools + WebView2）
- 仅在需要重打包签名新版 Android APK 时，另需本机安装 Android SDK Build Tools（`zipalign` / `apksigner`）

### 常用开发、校验与打包命令

| 用途 | 命令 |
| :--- | :--- |
| 安装 Monorepo 全部依赖 | `pnpm install` |
| 启动桌面端开发模式 | `pnpm dev:desktop` |
| 桌面前端类型检查 + 构建 | `pnpm check:desktop` |
| 运行共享核心与协议全部 JS/TS 单测 | `pnpm test:all` |
| 同步扩展、移动 Web 与 APK 至 Tauri `resources/` | `pnpm sync:assets` |
| 校验浏览器扩展打包参数（dry-run） | `node scripts/pack-extension.mjs --dry-run` |
| 打包最新浏览器扩展 ZIP 至 `releases/` | `pnpm pack:extension` |
| 运行桌面端 Rust 全部单元测试 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` |
| 运行 Rust 静态检查（零警告门禁） | `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` |
| 打包桌面端安装包（自动先同步资源） | `pnpm build:desktop` |

> `apps/desktop/src-tauri/resources/` 为构建同步产物目录，禁止手工修改或提交入库，统一由 `pnpm sync:assets` 生成。日常开发默认位于 `dev` 分支，`main` 仅用于验收合入发版。

### 关键目录结构

```text
exam-assistant/
├── apps/
│   ├── desktop/        # 桌面中枢客户端（Tauri v2 + React 19 + Rust）
│   ├── extension/      # Chrome / Edge 浏览器扩展（MV3，含独立题库页）
│   └── android/        # 移动端 UI 单一源（web/）与原生工程预留位
├── packages/
│   ├── shared-core/    # 跨端题库匹配、解析、定价与 Golden Tests
│   └── protocol/       # 18765 / 18766 三端通信协议单一事实源
├── assets/brand/       # 品牌 Logo 母版与多端图标资产
├── scripts/            # 资源同步、扩展打包与 Android APK 重打包脚本
├── releases/           # 扩展发布包（v3.0.1 / 历史备份）、Android v2.5 APK 与 SHA256SUMS.txt
└── prompt/             # 00–07 需求、设计、技术、台账、验收、ADR 与 SOP 文档
```

### 项目文档导航（00–07）

详细里程碑进度、数据库与 IPC 架构、已知缺陷、发版前实机验收门禁及协作 SOP 均归口维护于 `prompt/` 目录：

- **AI 与协作者总入口**：[prompt/00-文档索引与AI阅读导航.md](prompt/00-文档索引与AI阅读导航.md) · [AGENTS.md](AGENTS.md)
- **需求、设计与架构基线**：[01-PRD 需求文档](prompt/01-PRD-需求文档.md) · [02-Design 设计文档](prompt/02-Design-设计文档.md) · [03-Tech 开发文档](prompt/03-Tech-开发文档.md)
- **进度台账、验收与治理**：[04-功能台账与迭代变更记录](prompt/04-功能台账与迭代变更记录.md) · [05-验收测试清单与缺陷追踪](prompt/05-验收测试清单与缺陷追踪.md) · [06-产品决策记录 ADR](prompt/06-产品决策记录-ADR.md) · [07-需求评审与发版 SOP](prompt/07-需求评审与发版SOP.md)

---

## 问题反馈与许可证

- **问题反馈与建议**：请在 [GitHub Issues](https://github.com/xubai415660/exam-assistant/issues) 提交缺陷复现步骤、运行平台（macOS / Windows / 浏览器版本）或功能建议。
- **开源协议**：本项目基于 [Apache-2.0](LICENSE) 许可协议开源。
