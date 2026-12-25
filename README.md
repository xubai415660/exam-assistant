<div align="center">

<img src="assets/brand/logo-master-1024.png" alt="知微 · Lucid 品牌图标" width="88" height="88" />

<h1>知微 · Lucid</h1>

<p>
  <strong>隐私优先的跨平台智能识题、本地题库与模型 Token 观测工作台</strong><br />
  桌面端单一中枢 · 浏览器插件三模式协同 · 手机零终端扫码直连
</p>

<p>
  <img src="https://img.shields.io/badge/Platform-macOS%20%C2%B7%20Windows-0ea5e9?style=flat-square" alt="支持平台 macOS 与 Windows" />
  <img src="https://img.shields.io/badge/Clients-Desktop%20%C2%B7%20Extension%20%C2%B7%20Android-5b7cfa?style=flat-square" alt="多端形态 桌面端、扩展与安卓" />
  <img src="https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-f97316?style=flat-square" alt="技术底座 Tauri v2 + Rust" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-10b981?style=flat-square" alt="Apache-2.0 开源协议" /></a>
</p>

<p>
  <strong><a href="#下载与兼容性">立即获取</a></strong>
  &nbsp;·&nbsp;
  <strong><a href="#快速开始">3 分钟快速开始</a></strong>
  &nbsp;|&nbsp;
  <a href="#界面预览">界面预览</a>
  &nbsp;·&nbsp;
  <a href="#核心亮点">核心亮点</a>
  &nbsp;·&nbsp;
  <a href="#本地开发与文档">本地开发与文档</a>
</p>

<br />

<a href="assets/screenshots/hero-workspace.png">
  <img src="assets/screenshots/hero-workspace.png" alt="知微 · Lucid 深色识题工作台与独立防录屏浮窗（Stealth HUD）" width="100%" />
</a>

<sub>桌面端暗夜工作台与独立防录屏浮窗：本地题库 0 Token 命中、选项换序自动修正与实时考点解析</sub>

</div>

---

## 核心亮点

- **题库优先，0 Token 秒出且绝不乱序** — 先查本地启用题库，严格核对数字与否定词；遇到 `A–F` 选项打乱自动 1:1 映射并展示原题库对照，仅题库模式未命中时给出清晰诊断与一键模型补答。
- **真·防录屏非激活浮窗** — 原生接入 macOS / Windows 屏幕共享排除能力；点击复制、展开解析或翻看历史不抢占当前窗口焦点，支持 `0ms` 一键老板键全局隐身。
- **透明掌控每一分模型账单** — 自动归一化不同厂商的缓存读/写口径，以 4 联 KPI、每日堆叠柱状图、紫晶活动热力图与双币种账单呈现每一次调用的真实耗时与花费。
- **一处配置，三端零终端联动** — 在桌面端配好一次模型、密钥与题库，即可一键同步至浏览器插件；内置手机接收服务后台静默运行，免终端黑框扫码直连安卓与小米手环。

| 功能模块 | 能做什么 | 适用端 |
| :--- | :--- | :--- |
| **智能识题与防录屏** | 跨屏框选、固定监控区、自动监测与防录屏浮窗；插件支持 `仅题库 / 混合 / 纯大模型` 三策略与未命中清晰提示。 | 桌面端 · 扩展 |
| **本地题库与刷题** | 支持 `.xlsx / .csv / .json` 与 QuizLens 导入、多库启停、刷题/核对模式及 `A–F` 选项换序核对。 | 桌面端 · 扩展 |
| **识题记录与复盘** | 全量本地留存原图、OCR 与答案解析，支持中文全文检索、收藏/错题本、换模型重识及 MD / JSON / CSV 导出。 | 桌面端 · 扩展 |
| **模型与主备容灾** | 内置百炼、DeepSeek、智谱、OpenAI、Gemini、Anthropic 与中转预设；支持识图测速与超时/限流无感切备线。 | 桌面端 · 扩展 |
| **Token 与成本观测** | 追踪缓存命中率、首字耗时、生成速率与双币种参考成本，提供 30 天热力图与补录单价历史回算。 | 桌面端 |
| **多端零终端协同** | 本机安全桥接一键安装并同步扩展；内置免终端手机接收服务，支持虚拟网卡过滤、公网穿透与小米推送。 | 全三端 |

> **三端分工与本地隐私边界**：桌面端作为唯一配置中枢（提供深浅双主题，默认低眩光暗夜模式），题库、识题记录、原图缓存与用量账本均保存在本地 SQLite，API Key 与推送密钥仅存入系统钥匙串（扩展默认安全代理模式零明文密钥落浏览器，仅在二次确认切至离线模式后才下发）；导出 `.lucidbackup` 本地备份默认安全擦除口令与密钥（零明文残留）。除主动触发你自行配置的模型接口、公网穿透或小米推送外，**零遥测上传**。

---

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <a href="assets/screenshots/question-banks.png">
        <img src="assets/screenshots/question-banks.png" alt="知微 · Lucid 题库中心（浅色高对比主题）" width="100%" />
      </a>
      <br />
      <strong>题库中心（浅色主题）</strong><br />
      <sub>多题库独立启停、题型统计、中文全文检索与刷题 / 核对模式切换</sub>
    </td>
    <td width="50%" align="center">
      <a href="assets/screenshots/usage-analytics.png">
        <img src="assets/screenshots/usage-analytics.png" alt="知微 · Lucid Token 与成本观测面板（深色紫晶热力图）" width="100%" />
      </a>
      <br />
      <strong>Token 与成本观测面板</strong><br />
      <sub>4 联 KPI、缓存构成条、趋势柱状图、紫晶活动热力图与双币种账单</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="assets/screenshots/extension-popup.png">
        <img src="assets/screenshots/extension-popup.png" alt="知微 · Lucid 浏览器扩展深浅双主题弹窗" width="100%" />
      </a>
      <br />
      <strong>浏览器扩展（深浅双主题）</strong><br />
      <sub>首屏三模式切换、一键全量同步、选项换序核对条与未命中一键补答</sub>
    </td>
    <td width="50%" align="center">
      <a href="assets/screenshots/mobile-receiver.png">
        <img src="assets/screenshots/mobile-receiver.png" alt="知微 · Lucid 移动端实时接收界面（深浅双主题）" width="100%" />
      </a>
      <br />
      <strong>移动端实时接收（深浅双主题）</strong><br />
      <sub>局域网免终端扫码直连，大字答案、考点解析与历史翻看一屏掌握</sub>
    </td>
  </tr>
</table>

---

## 下载与兼容性

> 以下严格区分 **安装包已发布**、**源码已实现** 与 **实机已验收** 状态；产物校验码见 [SHA256SUMS.txt](releases/SHA256SUMS.txt)。

| 平台 / 端 | 当前版本 | 系统 / 环境要求 | 获取方式 | 交付与验收状态 |
| :--- | :---: | :--- | :--- | :--- |
| **macOS 桌面端** | `3.1.1` | macOS 12+（需授予屏幕录制与辅助功能权限） | Apple Silicon：[Lucid-3.1.1-macos-arm64.dmg](https://github.com/xubai415660/exam-assistant/releases/download/v3.1.1/Lucid-3.1.1-macos-arm64.dmg)（[v3.1.1 Release](https://github.com/xubai415660/exam-assistant/releases/tag/v3.1.1)）<br />Intel：随云端构建自动补齐至同页（或源码 `pnpm dev:desktop`） | **`v3.1.1` 安装包已发布**（含 2 步插件「一拖即装」与扩展完整性根治，未公证首开需放行）；`.app` 内部目录树与全量门禁全绿 |
| **Windows 桌面端** | `3.1.1` | Windows 10 (2004+) / 11（需 WebView2） | [v3.1.1 Release](https://github.com/xubai415660/exam-assistant/releases/tag/v3.1.1) 随云端构建自动补齐 NSIS 安装包<br />或本机源码：`pnpm build:desktop` | **源码已实现**（核心跨端单测与 POSIX ZIP 校验全绿）；**Windows 原生离线 OCR 待补齐（当前截屏识题自动走视觉大模型）**，原生防录屏与安装包**待 Windows 真机实测** |
| **浏览器扩展** | `3.1.1` | Chrome / Edge / Brave / Opera / Vivaldi | CRX3 拖拽版：[Lucid-3.1.1-chrome-extension.crx](https://github.com/xubai415660/exam-assistant/releases/download/v3.1.1/Lucid-3.1.1-chrome-extension.crx)<br />ZIP 压缩包：[Lucid-3.1.1-chrome-extension.zip](https://github.com/xubai415660/exam-assistant/releases/download/v3.1.1/Lucid-3.1.1-chrome-extension.zip) 或加载 [`apps/extension/`](apps/extension/) | **`v3.1.1` 双格式已发布**（支持 `.crx` / `.zip` 导出、三模式、`A–F` 选项换序核对与一键全量同步，零多余权限）；CRX3 验签与单测全绿 |
| **Android / 网页端** | APK `v2.5`<br />Web `3.1.1` | Android 手机或任意手机浏览器 | 稳定 APK：[exam-assistant-v2.5-android-debug.apk](releases/exam-assistant-v2.5-android-debug.apk)<br />新版预览：随云端构建自动补齐至 [v3.1.1 Release](https://github.com/xubai415660/exam-assistant/releases/tag/v3.1.1)<br />网页端：手机浏览器直访桌面扫码地址 | **`v2.5` APK 稳定兼容桌面内置接收服务**；`3.1.1` 预览 APK 为新签名（安装前需先卸旧版）；手机浏览器免装即用最新界面 |

<sub>macOS 未公证放行命令：<code>xattr -cr "/Applications/知微 · Lucid.app"</code>；下载校验命令：<code>shasum -a 256 -c SHA256SUMS.txt</code>。</sub>

---

## 快速开始

无需提前准备 API Key 或外部题库，**3 步即可完成首次题库练习与零 Token 识题复盘**：

### 1. 启动桌面端

macOS 与 Windows 用户可直接下载上方 `v3.1.1` 安装包运行；如需源码调试，请运行以下命令启动（需 Node.js 20+、`pnpm` 与 Rust）：

```bash
git clone https://github.com/xubai415660/exam-assistant.git
cd exam-assistant
pnpm install
pnpm dev:desktop
```

### 2. 一键写入示例题库

启动后在引导向导、工作台启动卡或「**题库中心**」空态点击 **「写入 4 题示例库」**，系统会自动写入并启用配套演练题库；你也可以随时点击 **「导入题库」** 加载自己的 `.xlsx` / `.csv` / `.json` 文件或导出标准模板。

### 3. 完成首次刷题或零 Token 识题复盘

- **离线题库刷题**：进入「**题库中心**」，切换右上角 **「刷题模式 / 核对模式」**，即可隐藏或展开答案解析并实时全文检索。
- **零 Token 识题体验**：在工作台点击 **「打开模拟考场演练窗」**，按 `⌥⇧2`（Windows 为 `Alt+Shift+2`）框选题目；macOS 尚未授权录屏前也可直接点击 **「免权限演练」**。
- **成功时你会看到**：防录屏浮窗弹出 **`本地题库 · 0 Token`** 命中答案（模拟考场失焦计数保持 `0`），同时「**识题记录**」新增一条支持检索、收藏、标错与导出复盘的完整记录。

<details>
<summary><strong>按需启用：加载浏览器插件并一键全量同步（Chrome / Edge / Brave）</strong></summary>

1. 保持桌面端运行，在侧栏「**多端协同**」点击 **「一键安装插件」**（打开弹层即自动校验并释放到可见目录 `文稿 / Lucid-Extension`）：① 点 **「一键打开 Chrome 扩展页」** 并拨开右上角「开发者模式」；② 按住弹层中的 **「知微插件」卡片直接拖进浏览器扩展页松手**即可 0.5 秒完成安装并自动握手同步（也可在折叠兜底区选中文件夹、导出 `.crx`/`.zip` 或点 Chrome「加载未打包的扩展程序」/ Edge「加载解压缩的扩展」手动导入，源码开发可直接加载 [`apps/extension/`](apps/extension/)）。
2. 点击工具栏「知微 · Lucid」图标，顶部绿点亮起 **「已连桌面」** 后点击 **「↻ 全量同步」**，即可一键拉齐主备模型、题库、手机推送状态与最近解析。
3. 首屏可按场景切换 **`仅题库`**、**`混合·题库优先`** 或 **`纯大模型`**；如需关闭桌面端独立运行，请在桌面端「多端协同」二次确认切换至离线模式。

</details>

<details>
<summary><strong>按需启用：零终端扫码连接 Android 手机与小米手环</strong></summary>

1. 桌面端已内置手机接收服务并默认静默启动，**无需安装 Python 或打开终端窗口**。
2. 点击桌面顶栏环境胶囊、侧栏「**多端协同**」或系统托盘菜单亮出本地二维码。
3. 使用 Android App 进入「设置 → 连接电脑」扫码即连（重启桌面端自动重连免重扫；点击「重置口令」可立即踢出旧设备）；未安装 App 时用手机浏览器直接扫码即可进入网页接收端。
4. 如需小米手环震动推送，在「多端协同 → 高级生态配置」填入小米推送密钥与设备 RegID，保存后点击「发送测试推送」核验。

</details>

---

## 本地开发与文档

### 环境要求

- **Node.js 20+** 与 **pnpm**
- **Rust / Cargo** 及平台对应的 Tauri v2 依赖（macOS Xcode Command Line Tools；Windows MSVC Build Tools + WebView2）
- 仅重打包签名 Android APK 时，需额外安装 Android SDK Build Tools（`zipalign` / `apksigner`）

### 常用命令

| 用途 | 命令 |
| :--- | :--- |
| 安装全部依赖 | `pnpm install` |
| 启动桌面端开发模式 | `pnpm dev:desktop` |
| 桌面前端类型检查与构建 | `pnpm check:desktop` |
| 运行共享核心与协议单测 | `pnpm test:all` |
| 同步扩展与移动资源至桌面端 | `pnpm sync:assets` |
| 校验浏览器扩展打包参数 | `node scripts/pack-extension.mjs --dry-run` |
| 打包浏览器扩展 ZIP | `pnpm pack:extension` |
| 运行桌面端 Rust 单元测试 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` |
| 运行桌面端 Rust 静态检查 | `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` |
| 构建当前平台桌面安装包 | `pnpm build:desktop` |

### 目录结构

```text
exam-assistant/
├── apps/
│   ├── desktop/        # 桌面中枢客户端（Tauri v2 + React 19 + Rust）
│   ├── extension/      # Chromium 浏览器扩展（MV3，含独立题库页）
│   └── android/        # 移动端界面单一源（web/）与原生工程预留位
├── packages/
│   ├── shared-core/    # 跨端题库匹配、解析、定价与共享测试套件
│   └── protocol/       # 三端协同通信协议单一事实源
├── assets/             # 品牌图标母版（brand/）与脱敏界面截图（screenshots/）
├── scripts/            # 资源同步、扩展打包、APK 重打包与发版说明脚本
├── releases/           # 稳定基线 APK、SHA256SUMS.txt 与本地打包成品归口目录（大体积安装包不入库）
└── prompt/             # 00–07 需求、设计、技术、台账、验收、ADR 与发版 SOP
```

### 项目文档导航

详细产品规格、交互设计、数据库与协议架构、里程碑进度及发版验收清单统一维护于 `prompt/` 目录：

- **协作与导航入口**：[prompt/00-文档索引与AI阅读导航.md](prompt/00-文档索引与AI阅读导航.md) · [AGENTS.md](AGENTS.md)
- **需求、设计与技术**：[01-PRD 需求文档](prompt/01-PRD-需求文档.md) · [02-Design 设计文档](prompt/02-Design-设计文档.md) · [03-Tech 开发文档](prompt/03-Tech-开发文档.md)
- **台账、验收与治理**：[04-功能台账与迭代变更记录](prompt/04-功能台账与迭代变更记录.md) · [05-验收测试清单与缺陷追踪](prompt/05-验收测试清单与缺陷追踪.md) · [06-产品决策记录 ADR](prompt/06-产品决策记录-ADR.md) · [07-需求评审与发版 SOP](prompt/07-需求评审与发版SOP.md)

---

## 问题反馈与许可证

- **问题反馈与建议**：欢迎在 [GitHub Issues](https://github.com/xubai415660/exam-assistant/issues) 提交复现步骤、运行系统或改进建议。
- **开源协议**：本项目基于 [Apache-2.0](LICENSE) 许可协议开源。
