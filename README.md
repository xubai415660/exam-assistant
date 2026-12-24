<p align="center">
  <img src="assets/brand/logo-master-1024.png" alt="知微 · Lucid Logo" width="88" height="88" />
</p>

# 知微 · Lucid

**知微 · Lucid** 是跨平台（macOS 12+ / Windows 10 2004+ / 11）智能识题、本地题库与模型 Token 观测工作台，采用「**桌面端中枢 + 浏览器插件 + 安卓 APK 零终端协同**」架构。

- 桌面端（Tauri v2 + React 19 + Rust）作为**本地唯一配置中枢（Local Hub / Single Source of Truth）**，统一托管题库、模型密钥（系统钥匙串）、防录屏浮窗与用量统计面板。
- 浏览器扩展（Chrome / Edge / Brave 等）与安卓 APK（`v2.5+`）与桌面端无缝打通，目标实现插件一键安装与模型自动同步、安卓端免开终端直接扫码配对。

---

## 仓库结构（Monorepo）

```text
exam-assistant/
├── apps/
│   ├── desktop/                       # 桌面中枢客户端（Tauri v2 + React 19 + Rust）
│   ├── extension/                     # 浏览器扩展（Chrome / Edge，原 chrome-extension/）
│   └── android/                       # Android 移动端预留目录（现阶段复用发布包 APK）
├── packages/
│   ├── shared-core/                   # 跨端共享算法 + Golden Tests（@lucid/shared-core）
│   └── protocol/                      # 三端协议单一事实源：18765 / 18766（@lucid/protocol）
├── assets/
│   └── brand/                         # 统一品牌 Logo 母版与多端图标资产（桌面 / Android / 单色标）
├── scripts/
│   ├── sync-bundle-assets.mjs         # 将 apps/extension/ 与最新 APK 同步进 desktop resources/
│   └── pack-extension.mjs             # 打包扩展 ZIP 至 releases/
├── fixtures/
│   └── question-banks/                # 开发与测试用示例 .xlsx 题库
├── releases/
│   ├── chrome-extension-v2.5.zip      # 浏览器扩展 2.5 发布包
│   └── exam-assistant-v2.5-android-debug.apk  # Android 接收端 2.5 APK
├── legacy/
│   └── anti-record-receiver/          # 【只读归档】旧版 Python/Swift 终端接收脚本
├── prompt/
│   ├── 01-PRD-需求文档.md              # 产品需求与验收口径（v1.1）
│   ├── 02-Design-设计文档.md           # 交互、视觉与 Design Token（v1.1）
│   └── 03-Tech-开发文档.md             # 技术架构、Schema、IPC 与里程碑（v1.1）
├── AGENTS.md                          # 协作规则、分支策略与安全红线
├── package.json
├── pnpm-workspace.yaml
└── LICENSE
```

---

## 设计文档与协作规范

- 产品需求文档（PRD）：[prompt/01-PRD-需求文档.md](prompt/01-PRD-需求文档.md)
- 交互与视觉设计文档：[prompt/02-Design-设计文档.md](prompt/02-Design-设计文档.md)
- 技术架构与开发文档：[prompt/03-Tech-开发文档.md](prompt/03-Tech-开发文档.md)
- 仓库与 AI Agent 协作规范：[AGENTS.md](AGENTS.md)

**分支策略**：
- **`dev` 为默认日常开发分支**，开始新任务前请确认当前位于 `dev` 分支（`git checkout dev`）。
- **`main` 仅用于稳定里程碑合入与发版归档**，禁止直接在 `main` 提交日常改动。
- 禁止将 `node_modules/`、`target/`、`apps/desktop/src-tauri/resources/`、`.venv/`、`.build/`、`__pycache__/`、`.env*`、`*.db` 或任何明文 API Key / Token / `AppSecret` 提交入库。

---

## 快速开始与常用命令

**环境要求**：Node.js 20+、`pnpm`、Rust / Cargo（Tauri v2 构建依赖）；macOS 12+ 或 Windows 10 2004+ / 11。

```bash
# 安装工作区依赖
pnpm install
```

| 用途 | 命令 |
| :--- | :--- |
| 启动桌面端开发模式 | `pnpm dev:desktop` |
| 桌面前端类型检查 + 构建 | `pnpm check:desktop` |
| 运行共享核心单测 | `pnpm test:core` |
| 运行三端协议包单测 | `pnpm test:protocol` |
| 运行全部 JS/TS 单测 | `pnpm test:all` |
| 同步扩展与 APK 至 Tauri resources | `pnpm sync:assets` |
| 校验浏览器扩展打包（dry-run） | `node scripts/pack-extension.mjs --dry-run` |
| 打包浏览器扩展 ZIP 至 `releases/` | `pnpm pack:extension` |
| 运行桌面 Rust 单元测试 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` |
| 打包桌面端（自动先同步资源） | `pnpm build:desktop` |

> `apps/desktop/src-tauri/resources/` 为构建同步目录，禁止手工修改或提交入库；统一通过 `pnpm sync:assets` 生成。

---

## 开发里程碑（M1–M7）

| 里程碑 | 目标内容 | 当前状态 |
| :--- | :--- | :---: |
| **M1** | 桌面骨架、Liquid Glass × Codex 双主题、SQLite + FTS5、钥匙串与防录屏浮窗底座 | 已完成 |
| **M2** | 题库中心（多格式导入/启停/检索/刷题模式）与 TS/Rust 双端 Golden Tests 匹配内核 | 已完成 |
| **M3** | 模型与路由中心、多供应商管理、主备流式容灾与 Token / TTFT / 成本遥测采集 | 待推进 |
| **M4** | 跨屏框选、监控区、系统原生 OCR 三级识题流水线、防录屏 HUD 闭环与记录复盘 | 待推进 |
| **M5** | CC Switch × 热力图双视角 Token 用量统计面板与高性能虚拟日志表 | 待推进 |
| **M6** | 多端零终端协同（`18766` 插件一键安装/同步 + 内置 `18765` 免终端安卓扫码直连） | 待推进 |
| **M7** | 自动监测、模拟考场演练沙盒、增强迁移与 macOS / Windows 双端打包签名 | 待推进 |

---

## 浏览器扩展（`apps/extension/`）使用说明

### 安装浏览器扩展（Chrome / Microsoft Edge / Brave / Opera / Vivaldi）

1. 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）并开启开发者模式，选择「加载已解压的扩展程序」，指向仓库里的 [`apps/extension/`](apps/extension/)。在另一台电脑上可先把 [chrome-extension-v2.5.zip](releases/chrome-extension-v2.5.zip) 解压，再选择包含 `manifest.json` 的目录。
2. 更新前可在旧版导出配置，再到新版导入。若此前从旧目录 `chrome-extension/` 加载过，请在扩展管理页重新加载指向 `apps/extension/`（如需无损保留原 IndexedDB 题库，请先导出备份）。
3. 在「模型与容灾」选择 DeepSeek、阿里云百炼、智谱或自定义兼容接口。填写 API Key 后用「测试主线」或「测试备用线路」验证识图。备用接口与主线不同源时单独填写 Key。

### 题库导入与复习

1. 点击扩展弹窗顶部的「题库」，在新标签页点击「导入 Excel」，选择电脑上的 `.xlsx` 文件（示例题库见 [`fixtures/question-banks/`](fixtures/question-banks/)）。
2. 第一条非空行应包含「序号、题型、题目、选项A、选项B、选项C、选项D、答案」。列顺序、工作表名和文件名可以调整。题型填写「单选题」「多选题」或「判断题」。判断题既支持选项 A/B 填「对/错」且答案填 `A`/`B`，也支持选项 A–D 全部留空且答案直接填「正确/错误」。答案填写选项字母如 `A`、`ABC`、`ABCD` 或判断题「正确/错误」。
3. 核对预览中的题库名称、题型数量和校验详情后点击「确认导入」。若有异常，可根据工作表、行号和字段修正原文件，或选择「仅导入有效题目」。重复导入相同内容会保留原题库；选中指定题库后可通过「删除所选题库」清理。导入或删除会自动刷新匹配索引并清空各标签页旧识题缓存。
4. 识题时默认优先检索本地题库：严格核对题型、题干与选项内容（保留否定词与数字），选项换序自动重映射字母，判断题按页面实际选项映射而不默认 `A=正确`；同屏多题支持逐题匹配并按题号合并（部分命中时仅未命中题回退模型，命中题强制采用题库答案）；未命中、不确定或多题库冲突时自动回退模型作答。
5. 题库存储在当前浏览器配置中，重启后仍可离线查看。升级时保留同一扩展安装目录并点击「重新加载」，以继续访问原题库。

### 结果显示通道与快捷键

- 扩展弹窗顶部常驻「**自动识别**」总开关（默认关闭）。关闭后切换页面、标签页或刷新都不会触发自动识别，并立即中止在途自动任务；手动识题仍可正常使用。
- 打开「插件内显示结果」后支持多选显示通道（如同时开启通道 C 页内浮窗与通道 D 书签栏）：通道 B 使用图标角标，通道 C 使用页内浮窗，通道 D 使用浏览器书签栏 / Edge 收藏夹栏。共享整个屏幕时，这些内容都可能入镜。
- 通道 D 会将答案直接追加在自定义名称后面（单题如 `Web课程A`，多题如 `Web课程1A 2C`）；切题、按老板键或关闭通道 D 时自动恢复原名。启用浏览器书签同步时，书签名称也可能同步至其他设备。
- Windows 默认 `Alt+Shift+1/2/3/4`，macOS 默认 `Option+Shift+1/2/3/4`，依次触发识题、框选、清屏/恢复、切换显示模式；页内默认 `Option+5`（Windows `Alt+5`）切换「自动识别」，`Option+6`（`Alt+6`）开关通道 B 角标，`Option+7`（`Alt+7`）切换工具栏图标透明隐身/显示。全部键位均可自定义。
- 同屏多题按题号汇总。「识题历史」保留最近 200 条结果，支持一键清空及导出 Markdown 或 JSON。

---

## 安卓 APK 接收端与小米手环推送

> 桌面端完成 **M6** 后将内置免终端 `18765` HTTP/SSE 服务（打开客户端即生成高清配对二维码，**100% 兼容既有 [exam-assistant-v2.5-android-debug.apk](releases/exam-assistant-v2.5-android-debug.apk)**）。在 M6 上线前的过渡期，仍可按以下步骤使用归档目录 [`legacy/anti-record-receiver/`](legacy/anti-record-receiver/) 中的旧版脚本。

### 手机配对与接收（旧版脚本过渡方式）

1. 在运行 Chrome 的电脑上准备 Python 3.9 或更新版本。Mac 双击 `legacy/anti-record-receiver/启动手机接收端.command`，Windows 双击 `legacy/anti-record-receiver/start-receiver-windows.cmd`。
2. 在 Android 安装 [2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)（与旧版使用同一调试签名证书，可直接覆盖安装并保留原配对与通知设置）。从 App 的「设置 → 连接电脑」扫码或粘贴终端中的配对 JSON。手机或电脑浏览器打开配对链接也可使用内置自适应 Web App。
3. 在 Chrome 扩展打开「手机 App 推送」，保留地址 `http://127.0.0.1:18765/answer`，点击「测试推送」查看结果。

如需跨网络配对，可在电脑安装 `cloudflared` 并加入 `PATH`，接收端启动后会打印公网配对地址（Quick Tunnel 域名重启后会变化，届时需重新扫码）。设置 `RECEIVER_NO_TUNNEL=1` 仅用局域网；若网络限制 UDP 7844，可设置 `RECEIVER_TUNNEL_PROTOCOL=http2` 改用 TCP 7844。配对链接含访问口令，请仅发给需要访问的设备。

本仓库当前仅提供 Android APK 成品（[`apps/android/`](apps/android/) 为源码预留位）。重新构建 Android、iOS 或 PWA 需要另外取得完整手机端源码。

### 旧版 Mac 原生防录屏窗（macOS，桌面端就绪前备用）

1. **自动拉起**：双击运行一次 `legacy/anti-record-receiver/安装Mac原生窗自动拉起.command`（将运行时安装至 `~/Library/Application Support/ExamAssistantMacWindow/` 并写入 Chromium Native Messaging 配置），在扩展管理页重新加载后即可由扩展自动启停。
2. **手动启动**：也可直接双击 `legacy/anti-record-receiver/启动Mac原生窗.command`。
3. 仅监听本机回环 `http://127.0.0.1:18766`（`/answer`、`/status`、`/window`、`/quit`、`/health`），校验 Host 与扩展 Origin，采用 `NSPanel` 非激活置顶与 `NSWindow.sharingType = .none` 防录屏保护。

### 安卓原生通知

在 APK 中「连接电脑」后打开「安卓原生通知」并授予通知权限。App 通过前台服务后台接收结果并在通知栏保留停止入口。锁屏正文显示受手机系统设置控制；Android 15 及以上对 `dataSync` 前台服务有后台时长限制，被系统停止后回 App 重新开启即可。

### 小米 14 系统通知与手环 9 Pro（MiPush）

1. 在[小米推送运营平台](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1542)创建 Android 应用 `com.examassistant.receiver` 并按需配置通知类别（`MIPUSH_CHANNEL_ID`）与模板（`MIPUSH_TEMPLATE_ID`，模板正文使用变量 `result`）。详见[小米消息限制](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1656)与[模板接入说明](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2314)。
2. 在小米 14 安装 [2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)，进入「设置」→「安卓后台与系统通知」→「小米系统通知」，填写 AppID、AppKey，点击「注册通知」并授权通知后点击「复制 RegID」。
3. 在运行旧版电脑接收端的当前终端会话设置环境变量（严禁将 `AppSecret` 写入仓库、APK 或聊天）：

   ```zsh
   # macOS zsh
   read -rs 'MIPUSH_APP_SECRET?AppSecret: '; echo
   read -rs 'MIPUSH_REG_ID?RegID: '; echo
   export MIPUSH_APP_SECRET MIPUSH_REG_ID
   bash legacy/anti-record-receiver/启动手机接收端.command
   ```

   ```powershell
   # Windows PowerShell
   $env:MIPUSH_APP_SECRET = (Get-Credential -UserName 'MiPush' -Message '输入 AppSecret').GetNetworkCredential().Password
   $env:MIPUSH_REG_ID = Read-Host '输入 RegID'
   .\legacy\anti-record-receiver\start-receiver-windows.cmd
   ```

4. 在手机系统设置允许「考题实时接收」发通知和锁屏通知；在「小米运动健康」→「设备」→「小米手环 9 Pro」→「消息通知」授权读取通知并勾选「考题实时接收」。
5. 在扩展点击「测试推送」，手机系统通知与手环应显示 `C · 测试编号`（系统通知正文最多 64 字符）；终端出现 `result=accepted` 表示小米平台已受理。

> 桌面端 **M6** 完成后，MiPush 的 `AppSecret` 将改为在桌面界面填写并加密存入系统钥匙串，无需再在终端手动导出环境变量。

---

## 许可证

本项目基于 [Apache-2.0](LICENSE) 许可协议开源。
