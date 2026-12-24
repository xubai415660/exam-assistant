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
│   ├── sync-bundle-assets.mjs         # 将 apps/extension/、android/web 与 APK 同步进 desktop resources/
│   ├── pack-extension.mjs             # 打包扩展 ZIP 至 releases/
│   └── repack-android-apk.mjs         # 重打包签名新版 Android APK
├── releases/
│   ├── chrome-extension-v2.5.zip      # 浏览器扩展 2.5 发布包
│   └── exam-assistant-v2.5-android-debug.apk  # Android 接收端 2.5 APK
├── prompt/
│   ├── 00-文档索引与AI阅读导航.md      # 文档总目录与按任务 AI 阅读路由
│   ├── 01-PRD-需求文档.md              # 产品需求与验收口径（v1.1）
│   ├── 02-Design-设计文档.md           # 交互、视觉与 Design Token（v1.1）
│   ├── 03-Tech-开发文档.md             # 技术架构、Schema、IPC 与里程碑（v1.1）
│   ├── 04-功能台账与迭代变更记录.md     # 全量功能状态台账与版本 Changelog
│   ├── 05-验收测试清单与缺陷追踪.md     # 活跃缺陷根因与发版前验收门禁
│   ├── 06-产品决策记录-ADR.md          # 重大产品与架构决策记录
│   └── 07-需求评审与发版SOP.md         # 需求接入、AI 协作与发版流程
├── AGENTS.md                          # 协作规则、分支策略与安全红线
├── package.json
├── pnpm-workspace.yaml
└── LICENSE
```

---

## 设计文档与协作规范

- AI 阅读总导航：[prompt/00-文档索引与AI阅读导航.md](prompt/00-文档索引与AI阅读导航.md)
- 产品需求文档（PRD）：[prompt/01-PRD-需求文档.md](prompt/01-PRD-需求文档.md)
- 交互与视觉设计文档：[prompt/02-Design-设计文档.md](prompt/02-Design-设计文档.md)
- 技术架构与开发文档：[prompt/03-Tech-开发文档.md](prompt/03-Tech-开发文档.md)
- 功能台账与迭代变更记录：[prompt/04-功能台账与迭代变更记录.md](prompt/04-功能台账与迭代变更记录.md)
- 验收测试清单与缺陷追踪：[prompt/05-验收测试清单与缺陷追踪.md](prompt/05-验收测试清单与缺陷追踪.md)
- 产品与架构决策记录（ADR）：[prompt/06-产品决策记录-ADR.md](prompt/06-产品决策记录-ADR.md)
- 需求评审与发版 SOP：[prompt/07-需求评审与发版SOP.md](prompt/07-需求评审与发版SOP.md)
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

## 开发里程碑（M1–M8）

> 状态严格区分「源码已实现 / 实际已验收 / 安装包已发布」；桌面端二进制安装包尚未对外发布，当前通过源码构建运行，Windows 专属原生 API 尚待 Windows 真机验收。

| 里程碑 | 目标内容 | 当前状态 |
| :--- | :--- | :---: |
| **M1** | 桌面骨架、Liquid Glass × Codex 双主题、SQLite + FTS5、钥匙串与防录屏浮窗底座 | 源码已实现（待 Win 实机） |
| **M2** | 题库中心（多格式导入/启停/检索/刷题模式）与 TS/Rust 双端 Golden Tests 匹配内核 | 源码已实现（单测全绿） |
| **M3** | 模型与路由中心、多供应商管理、主备流式容灾与 Token / TTFT / 成本遥测采集 | 源码已实现（单测全绿） |
| **M4** | 跨屏框选、监控区、系统原生 OCR 三级识题流水线、防录屏 HUD 闭环与记录复盘 | 源码已实现（单测全绿） |
| **M5** | CC Switch × 热力图双视角 Token 用量统计面板与高性能虚拟日志表 | 源码已实现（单测全绿） |
| **M6** | 多端零终端协同（`18766` 插件一键安装/同步 + 内置 `18765` 免终端安卓扫码直连与移动端改版） | 源码已实现（APK 待重签） |
| **M7** | 自动监测、模拟考场演练沙盒、备份迁移与双端打包配置 | 源码已实现（待双端实机） |
| **M8** | 浏览器插件三模式识题（`仅题库`/`混合`/`纯大模型`）、选项换序根因修复、全量一键同步与 Liquid Glass 界面重塑 | 源码已实现（单测全绿） |

---

## 浏览器扩展（`apps/extension/`）使用说明

### 安装浏览器扩展（Chrome / Microsoft Edge / Brave / Opera / Vivaldi）

1. 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）并开启开发者模式，选择「加载已解压的扩展程序」，指向仓库里的 [`apps/extension/`](apps/extension/)。在另一台电脑上可先把 [chrome-extension-v2.5.zip](releases/chrome-extension-v2.5.zip) 解压，再选择包含 `manifest.json` 的目录。
2. 更新前可在旧版导出配置，再到新版导入。若此前从旧目录 `chrome-extension/` 加载过，请在扩展管理页重新加载指向 `apps/extension/`（如需无损保留原 IndexedDB 题库，请先导出备份）。
3. **与桌面端全量一键同步（推荐）**：启动知微桌面端后，扩展弹窗顶部自动连接 `127.0.0.1:18766`，点击「**↻ 全量同步**」即可一次性同步桌面端主/备模型、思考档位、画质、考纲、API Key（默认 `desktop_proxy` 零明文 Key 外泄；经桌面端二次确认开启 `full_offline` 后可下发完整离线 Key）、内置 `18765` 手机/APK 接收服务地址、已启用题库与最近答案解析历史；也可在折叠分组「模型、API Key 与桌面同步详情」手工配置独立离线模型。
4. **三段式识题策略（弹窗首屏直达）**：支持一键切换 **`仅题库`**（零模型消耗，未命中显示诊断原因并提供「改用大模型解答此题」一键兜底按钮）、**`混合·题库优先`**（默认，题库 0 Token 秒出并修正选项换序，未命中自动无缝回退大模型并标注未命中原因）、**`纯大模型`**（跳过题库直连视觉模型）。

### 题库导入与复习

1. 点击扩展弹窗的「题库」，进入 Apple Liquid Glass 双栏题库中心：支持「**↻ 同步桌面题库**」一键拉取桌面端已启用题库（标记「桌面同步」徽章）与「导入 Excel」本地导入（标记「本地导入」徽章，并可按需「↑ 推回桌面题库」）。
2. 第一条非空行应包含「序号、题型、题目、选项A、选项B、选项C、选项D、答案」（可选扩展至 `选项F`）。列顺序、工作表名和文件名可以调整。题型填写「单选题」「多选题」或「判断题」。判断题既支持选项 A/B 填「对/错」且答案填 `A`/`B`，也支持选项 A–D 全部留空且答案直接填「正确/错误」。答案填写选项字母如 `A`、`ABC`、`ABCEF` 或判断题「正确/错误」。
3. 核对预览中的题库名称、题型数量和校验详情后点击「确认导入」。若有异常，可根据工作表、行号和字段修正原文件，或选择「仅导入有效题目」。重复导入相同内容会保留原题库；选中指定题库后可通过「删除所选题库」清理。导入或删除会自动刷新匹配索引并清空各标签页旧识题缓存。
4. 识题时优先按页面语义选项容器提取真实 `A–F` 字母与正文并透传至匹配引擎：严格核对题型、题干与选项内容（支持安全轻度容错且 100% 保护数字与否定词），发生选项换序时自动重映射字母并在答案卡展示「页面字母 + 选项文本（原题库字母）」核对条，判断题按页面实际选项映射而不默认 `A=正确`；同屏多题支持逐题匹配并按题号合并（部分命中时仅未命中题回退模型，命中题强制采用题库答案）。
5. 题库存储在当前浏览器 IndexedDB 中，重启或离线后仍可毫秒级检索。升级时保留同一扩展安装目录并点击「重新加载」，以继续访问原题库。

### 结果显示通道与快捷键

- 扩展弹窗顶部常驻「**自动识别**」总开关（默认关闭）。关闭后切换页面、标签页或刷新都不会触发自动识别，并立即中止在途自动任务；手动识题仍可正常使用。
- 打开「插件内显示结果」后支持多选显示通道（如同时开启通道 C 页内浮窗与通道 D 书签栏）：通道 B 使用图标角标，通道 C 使用页内浮窗，通道 D 使用浏览器书签栏 / Edge 收藏夹栏。共享整个屏幕时，这些内容都可能入镜。
- 通道 D 会将答案直接追加在自定义名称后面（单题如 `Web课程A`，多题如 `Web课程1A 2C`）；切题、按老板键或关闭通道 D 时自动恢复原名。启用浏览器书签同步时，书签名称也可能同步至其他设备。
- Windows 默认 `Alt+Shift+1/2/3/4`，macOS 默认 `Option+Shift+1/2/3/4`，依次触发识题、框选、清屏/恢复、切换显示模式；页内默认 `Option+5`（Windows `Alt+5`）切换「自动识别」，`Option+6`（`Alt+6`）开关通道 B 角标，`Option+7`（`Alt+7`）切换工具栏图标透明隐身/显示。全部键位均可自定义。
- 同屏多题按题号汇总。「识题历史」保留最近 200 条结果，支持一键清空及导出 Markdown 或 JSON。

---

## 安卓 APK 接收端与小米手环推送

> 桌面端已原生内置免终端 `18765` HTTP/SSE 接收服务、高清矢量二维码与 Rust MiPush 模块，**无需 Python 或命令行终端**，100% 兼容既有 [exam-assistant-v2.5-android-debug.apk](releases/exam-assistant-v2.5-android-debug.apk)（旧版终端脚本已从工作区移除，历史存档保留在 Git 提交记录中）。

### 手机免终端扫码配对

1. 启动桌面端「知微 · Lucid」，打开侧栏「**多端协同**」（或点击顶栏状态胶囊 / 系统托盘菜单「显示安卓配对二维码」）。
2. 在 Android 安装 [2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)（或在同局域网直接扫描桌面端切换出的「扫码下载 APK」二维码安装）。
3. 从 App「设置 → 连接电脑」扫描桌面端二维码即可直连；也可直接在手机浏览器打开配对链接使用内置的 [`apps/android/web/`](apps/android/web/) 自适应网页端。
4. 如需跨网络访问，在桌面端「多端协同 → 高级生态配置」一键开启公网穿透（静默托管 `cloudflared`，无需手动开终端）；配对链接含访问口令，支持随时在桌面端一键重置口令踢出旧设备。

### 安卓原生通知

在 APK 中「连接电脑」后打开「安卓原生通知」并授予通知权限。App 通过前台服务后台接收结果并在通知栏保留停止入口。锁屏正文显示受手机系统设置控制；Android 15 及以上对 `dataSync` 前台服务有后台时长限制，被系统停止后回 App 重新开启即可。

### 小米 14 系统通知与手环 9 Pro（MiPush）

1. 在[小米推送运营平台](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1542)创建 Android 应用 `com.examassistant.receiver` 并按需配置通知类别（`Channel ID`）与模板（`Template ID`，模板正文使用变量 `result`）。详见[小米消息限制](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1656)与[模板接入说明](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2314)。
2. 在小米 14 安装 [2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)，进入「设置」→「安卓后台与系统通知」→「小米系统通知」，填写 AppID、AppKey，点击「注册通知」并授权通知后点击「复制 RegID」。
3. 在桌面端「多端协同 → 高级生态配置 → 小米系统通知（MiPush）」表单中填入 `AppSecret`（加密存入系统钥匙串，不落明文文件）与 `RegID`（按需填 `Channel ID` / `Template ID`）并保存。
4. 在手机系统设置允许「考题实时接收」发通知和锁屏通知；在「小米运动健康」→「设备」→「小米手环 9 Pro」→「消息通知」授权读取通知并勾选「考题实时接收」。
5. 在桌面端或扩展点击「测试推送」，手机系统通知与手环应显示 `C · 测试编号`（系统通知正文最多 64 字符）。

---

## 许可证

本项目基于 [Apache-2.0](LICENSE) 许可协议开源。
