# AGENTS.md — 知微 · Lucid 多端 Monorepo 协作与开发规范

> 本文件面向所有在此仓库协作的开发者与 AI Coding Agent。开始任何分析或修改前，请先遵循以下约定。

---

## 1. 项目定位与文档基线

**知微 · Lucid** 是跨平台（macOS 12+ / Windows 10 2004+ / 11）智能识题、本地题库与模型 Token 观测工作台，采用「**桌面端中枢 + 浏览器插件 + 安卓 APK 零终端协同**」架构。

**唯一需求、设计与治理基准（完整导航见 [prompt/00-文档索引与AI阅读导航.md](prompt/00-文档索引与AI阅读导航.md)）：**
- AI 快速阅读导航：[prompt/00-文档索引与AI阅读导航.md](prompt/00-文档索引与AI阅读导航.md)（新会话首选入口，按任务路由查阅）
- 产品需求与验收口径（v1.1）：[prompt/01-PRD-需求文档.md](prompt/01-PRD-需求文档.md)
- 交互、视觉与设计 Token（v1.1）：[prompt/02-Design-设计文档.md](prompt/02-Design-设计文档.md)
- 技术架构、Schema、IPC 与里程碑（v1.1）：[prompt/03-Tech-开发文档.md](prompt/03-Tech-开发文档.md)
- 功能台账与迭代变更记录：[prompt/04-功能台账与迭代变更记录.md](prompt/04-功能台账与迭代变更记录.md)
- 验收测试清单与缺陷追踪：[prompt/05-验收测试清单与缺陷追踪.md](prompt/05-验收测试清单与缺陷追踪.md)
- 产品与架构决策记录（ADR）：[prompt/06-产品决策记录-ADR.md](prompt/06-产品决策记录-ADR.md)
- 需求评审、AI 协作与发版 SOP：[prompt/07-需求评审与发版SOP.md](prompt/07-需求评审与发版SOP.md)

**协作原则（文档同步强制红线）：**
- 动手改代码前先通过本地 `prompt/00`（仅本地维护，受 `.gitignore` 忽略、严禁提交至 GitHub）定位对应文档章节与现有源码，不臆造接口或业务逻辑。
- **每次修改代码、修复缺陷或新增功能后，必须同步核查并维护 `README.md`（随代码提交）与本地对应 `prompt/` 文档（作为任务完成 DoD 必选项，未同步文档不得视为交付完成）**，并在最终回复中显式记录本次文档维护操作，确保持续可管理、可追溯与跨会话零失忆：
  - **根目录 `README.md`（每次必检）**：按 `prompt/07-需求评审与发版SOP.md` 第 4 节规范同步更新功能状态、版本、下载/上手路径、命令或截图（严格区分「源码已实现 / 实际已验收 / 安装包已发布」）；若纯内部重构不影响对外说明，须在回复中注明「已核查 `README.md` 无需修改」。
  - **新增 / 迭代功能**：更新 `prompt/04-功能台账与迭代变更记录.md`（登记或更新 `F-xx` 状态与源码入口 + 追加 Changelog 并记录已维护文档）；若涉及需求口径、界面交互或架构/Schema/IPC 变更，同步更新 `01-PRD` / `02-Design` / `03-Tech` 与 `packages/protocol/`。
  - **修复缺陷**：更新 `prompt/05-验收测试清单与缺陷追踪.md`（记录根因与复验结果并更新 `BUG-xxx` 状态）及 `04` Changelog。
  - **重大技术或产品取舍**：更新 `prompt/06-产品决策记录-ADR.md`。
  - **改动目录结构、脚本命令、环境变量或使用方式**：同步更新 `README.md` 与本文件 `AGENTS.md`。

---

## 2. Git 分支与提交流程（默认 `dev` 分支）

- **`dev` 是本仓库的默认日常开发分支。** 每次开始新任务前先检查 `git branch --show-current`，若当前在 `main`，先切回 `dev`（`git checkout dev`）再开发。
- **`main` 仅用于稳定里程碑发版与归档**，禁止直接在 `main` 提交日常改动；合入 `main` 前须在 `dev` 完成全量构建与测试验证。
- 较大特性或高风险重构可从 `dev` 切出 `feat/<topic>` / `fix/<topic>`，完成后合回 `dev`。
- **禁止**在未获明确授权时执行 `git push --force`、历史改写或删除分支/标签。
- **提交规范（Conventional Commits + 简体中文摘要）**：
  - `feat:` 新功能（如 `feat: 完成 M3 模型中心与主备流式容灾`）
  - `fix:` 缺陷修复
  - `docs:` 文档与规范更新
  - `chore:` 构建脚本、依赖、工程配置调整
  - `refactor:` 无行为变更的重构
  - `test:` 测试补充与修复
- **严禁提交入库的内容**（须始终被 `.gitignore` 覆盖）：
  - `node_modules/`、`dist/`、`apps/desktop/dist/`、`apps/desktop/src-tauri/target/`、`apps/desktop/src-tauri/resources/`
  - `.build/`、`.venv/`、`__pycache__/`、`*.pyc`
  - `.env` / `.env.*`、`*.db` / `*.sqlite*`、`*.log`、`*.lucidbackup`、`.DS_Store`
  - `prompt/`（内部需求、设计、技术、台账、验收与发版 SOP 文档，仅保留在本地工作区参考维护，严禁提交或推送至 GitHub）
  - 本地打包归口至 `releases/` 的桌面安装包（`*.dmg`/`*.exe`/`*.msi`）、预览版 APK（`Lucid-*.apk`）、`*.idsig` 及临时扩展包（`Lucid-*.zip` / `chrome-extension-v*.zip`），仅作为本地成品存放与上传 GitHub Releases 附件使用，不提交进 Git 历史
  - 任何明文 API Key、Token、`AppSecret`、密码或私钥

---

## 3. Monorepo 目录边界与禁止事项

```text
exam-assistant/
├── apps/
│   ├── desktop/                       # 桌面中枢客户端（Tauri v2 + React 19 + Rust）
│   ├── extension/                     # Chrome / Edge 扩展（增量接入 desktop-bridge.js）
│   └── android/                       # Android 前端单一源（web/）与基座 APK（base/）
├── assets/brand/                      # 统一品牌 Logo 母版与多端应用图标资产
├── packages/
│   ├── shared-core/                   # 跨端核心算法 + Golden Tests（@lucid/shared-core）
│   └── protocol/                      # 三端协议单一事实源（@lucid/protocol）
├── scripts/                           # 资源同步、扩展打包与 APK 重打包脚本
├── releases/                          # 最新版发布产物归口目录与 SHA256SUMS.txt（旧版与大体积成品不留存/不入库）
└── prompt/                            # 00–07 内部文档（仅本地留存，.gitignore 忽略，禁止提交入库）
```

**四条硬边界：**
1. 旧版终端脚本（原 `anti-record-receiver/`）已由桌面端 Rust 引擎完全替代并从工作区移除（仅存于 Git 历史供追溯），**禁止**重新引入 Python 终端脚本或外部黑框依赖。
2. `apps/desktop/src-tauri/resources/` 为构建同步目录，**禁止**手工修改或提交入库；统一通过 `pnpm sync:assets` 生成。
3. 品牌素材统一归口 `assets/brand/`，示例或测试 `.xlsx` 题库禁止污染仓库根目录（且严禁提交未脱敏内部题库）。
4. **本地打包产物统一归口 `releases/` 且打包后立即清理构建垃圾**：以后每次本地打包完成（桌面端 `.dmg`/`.exe`/`.msi`、浏览器扩展 `.zip`、Android `.apk` 等最终成品），**一律统一输出或复制到 `/Users/xubai/Desktop/exam-assistant/releases/`**；成品就位并校验后，**必须立即清理全部中间构建与打包资源**（`apps/desktop/src-tauri/target/`、`apps/desktop/src-tauri/resources/`、`apps/desktop/dist/`、临时挂载点、打包暂存目录及 `.DS_Store`），且上述大体积本地成品受 `.gitignore` 保护不提交进 Git 历史。

---

## 4. 三端协同协议与安全红线

1. **协议单一事实源**：所有 `18765` 与 `18766` 字段、枚举、Header 名与二维码编解码函数一律以 `packages/protocol/` 为准，Rust 与扩展端必须保持 100% 对齐，避免各端各自硬编码导致漂移。
2. **安卓 APK / Mobile Web 接收服务（`0.0.0.0:18765`）**：
   - 必须 **100% 兼容既有 `apps/android/base/exam-assistant-v2.5-android-debug.apk`**（`/api/state`、`/latest`、`/api/meta`、`/api/stream` SSE、`/api/history/clear`、`GET /download/android.apk`）。
   - 配对二维码严格保持：`{target}/?token={token}#pair={base64url_nopad(json({lanUrl,publicUrl,token}))}`（`target` 优先 `publicUrl`，否则 `lanUrl`）。
   - 网卡探测必须过滤回环、链路本地、`198.18.0.0/15`、Clash/TUN、Docker、VMware、Hyper-V、WSL 等虚拟/代理网卡。
   - 公网隧道 `cloudflared` 等子进程在开关关闭与桌面端退出时必须严格 `kill` 并等待回收，杜绝孤儿进程。
3. **浏览器插件桥接与同步（`127.0.0.1:18766`）**：
   - **四重防跨站安全模型**：仅监听 `127.0.0.1`（严禁 `0.0.0.0`）+ `Host` 白名单且拒绝 `X-Forwarded-*` / `CF-Connecting-IP` 等代理头 + `Origin` 匹配 `^(chrome|edge|moz)-extension://[a-z0-9-]+$` + 一次性 `pairNonce` 换取 `X-Lucid-Bridge-Token`。
   - **默认 `desktop_proxy` 模式**：API Key 绝不离开系统钥匙串，严禁下发至浏览器。仅用户显式授权 `full_offline` 并二次确认后，才允许下发完整兼容配置。
   - `paired_clients` 表仅存令牌 SHA-256 哈希，不存明文令牌；重置口令/吊销授权须立即切断对应 SSE 连接。
   - `apps/extension/` 增量接入 `desktop-bridge.js` 时优先做到 **零新增 `manifest.json` 权限**，并保留 `18766` 旧版 `/answer`、`/status`、`/clear-history`、`/window`、`/health` 兼容层。
4. **密钥与隐私红线**：
   - 供应商 API Key（Account: `provider:<id>`）与小米推送 `AppSecret`（Account: `mipush:app_secret`）只能存入系统钥匙串（`keyring`），严禁明文写入 SQLite、日志或默认导出 JSON。
   - 除用户配置的模型 API 端点外**零遥测上传**。
5. **防录屏浮窗（Stealth HUD）红线**：
   - 浮窗只做只读交互（点击、滚动、拖拽），**严禁放置 `<input>` / `<textarea>`**。
   - macOS 保持 `NSPanel(.nonactivatingPanel)` + `sharingType = .none`；Windows 保持 `WS_EX_NOACTIVATE` + `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`（低版本降级为 `WDA_MONITOR` 并显式告警）。
   - 老板键隐藏必须 `0ms` 瞬时切换，零残影。
6. **题库匹配与 Token 计量红线**：
   - 题库匹配严守“不瞎猜”原则：否定词与数字必须完全一致，选择题 1:1 选项换序映射，判断题绝不默认 `A=正确`，冲突默认回退模型；改动匹配算法须同时跑通 TS 与 Rust 双端 Golden Tests。
   - Token 计量必须先归一化不同厂商对 `prompt_tokens` 是否含缓存读取的口径差异；服务端未返回 `usage` 时须标记 `usage_source = 'estimated'`，无单价时 `cost_usd` / `cost_cny` 置 `NULL`。

---

## 5. 代码、UI 与跨平台规范

- **命名与注释**：代码标识符（变量、函数、类型、文件、模块）统一使用英文；代码注释、文档、提交说明与用户界面文案统一使用简体中文。
- **视觉系统**：严格遵循 **Apple Liquid Glass × Codex** 双主题体系，复用 `apps/desktop/src/styles/tokens.css`，支持跟随系统 / 浅色 / 深色与降低透明度降级；壳层/浮层用玻璃，内容区保持高对比；所有数字指标强制 `font-variant-numeric: tabular-nums`。
- **双端兼容**：平台原生能力使用 `#[cfg(target_os = "macos")]` / `#[cfg(target_os = "windows")]` 显式隔离；不要在公共路径中引入仅 macOS 或仅 Windows 可用的假设。
- **数据库与异步**：SQLite 保持 `WAL` 模式 + 外键约束；大文件解析、导入、日志聚合与网络请求不得阻塞 UI 主线程。

---

## 6. 标准开发与验证命令

| 用途 | 命令 |
| :--- | :--- |
| 运行共享核心单测 | `pnpm test:core` |
| 运行协议包单测 | `pnpm test:protocol` |
| 运行全部 JS/TS 单测 | `pnpm test:all` |
| 桌面前端类型检查 + 构建 | `pnpm check:desktop` |
| 同步扩展与 APK 至 Tauri resources | `pnpm sync:assets` |
| 校验扩展打包（dry-run） | `node scripts/pack-extension.mjs --dry-run` |
| 运行桌面 Rust 单元测试 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` |
| 启动桌面端开发模式 | `pnpm dev:desktop` |
| 打包桌面端（含同步资源） | `pnpm build:desktop` |

> **验证原则**：只有实际运行并观察到退出码为 `0` 的命令，才可声称“已通过 / 已修复”；涉及改动范围外或当前系统无法运行的平台测试（如 macOS 上无法实测 Windows 专属 API），须在汇报中明确标注未验证项与影响。

---

## 7. AI Agent 协作注意事项

- **先读后改、最小变更**：只改任务必需文件，避免顺手重构、无关格式化或依赖升级；保留他人已有改动。
- **代码与文档同批闭环（硬门禁）**：每次改完代码或新增功能，交付前必须自检并同步维护 `README.md`（按 `prompt/07` 第 4 节）及 `prompt/` 对应文档（至少更新 `04-功能台账` 或 `05-缺陷追踪`，涉及需求/设计/接口/命令变更须同步改 `01`/`02`/`03`），且在最终回复与 `04` Changelog 中显式记录本轮文档修改操作（若确属纯内部重构无需改 `README.md` 或 `prompt/`，须明确说明原因）。
- **保护本地工作状态**：发现端口占用（`18765`/`18766`）、缺少系统权限（屏幕录制/辅助功能）或默认浏览器为 Safari/Firefox 时，一律走显式检测与友好降级提示，严禁静默吞错或绕过系统权限检查。
- **扩展路径提醒**：若涉及调整 `apps/extension/` 目录位置，须提醒用户在 `chrome://extensions` 中同步重新加载路径。
- **本地打包归口与自动清理（硬规范）**：凡执行本地打包（DMG / EXE / ZIP / APK），最终成品一律统一放入 `releases/` 目录（`/Users/xubai/Desktop/exam-assistant/releases/`），完成后必须立即清理 `apps/desktop/src-tauri/target/`、`apps/desktop/src-tauri/resources/`、`apps/desktop/dist/`、临时打包暂存目录及 `.DS_Store`，只保留干净成品与受跟踪文件。
- **简洁汇报**：最终回复优先给出结论，列出实际改动文件（含同步维护的文档）、验证命令与结果，以及仍需用户决定的事项。
