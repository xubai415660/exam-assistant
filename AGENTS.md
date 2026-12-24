# AGENTS.md — 知微 · Lucid 多端 Monorepo 协作与开发规范

> 本文件面向所有在此仓库协作的开发者与 AI Coding Agent。开始任何分析或修改前，请先遵循以下约定。

---

## 1. 项目定位与文档基线

**知微 · Lucid** 是跨平台（macOS 12+ / Windows 10 2004+ / 11）智能识题、本地题库与模型 Token 观测工作台，采用「**桌面端中枢 + 浏览器插件 + 安卓 APK 零终端协同**」架构。

**唯一需求、设计与架构基准（v1.1）：**
- 产品需求与验收口径：[prompt/01-PRD-需求文档.md](prompt/01-PRD-需求文档.md)
- 交互、视觉与设计 Token：[prompt/02-Design-设计文档.md](prompt/02-Design-设计文档.md)
- 技术架构、Schema、IPC 与里程碑（M1–M7）：[prompt/03-Tech-开发文档.md](prompt/03-Tech-开发文档.md)

**协作原则：**
- 动手改代码前先核对对应 `prompt/` 文档章节与现有源码，不臆造接口或业务逻辑。
- 若实现需要调整跨端协议、SQLite Schema 或关键交互，须同步更新 `prompt/` 与 `packages/protocol/`。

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
  - `legacy/anti-record-receiver/.build/`、`.venv/`、`__pycache__/`、`*.pyc`
  - `.env` / `.env.*`、`*.db` / `*.sqlite*`、`*.log`、`*.lucidbackup`、`.DS_Store`
  - 任何明文 API Key、Token、`AppSecret`、密码或私钥

---

## 3. Monorepo 目录边界与禁止事项

```text
exam-assistant/
├── apps/
│   ├── desktop/                       # 桌面中枢客户端（Tauri v2 + React 19 + Rust）
│   ├── extension/                     # Chrome / Edge 扩展（增量新增 desktop-bridge.js）
│   └── android/                       # Android 预留目录（现阶段复用 releases/ v2.5 APK）
├── packages/
│   ├── shared-core/                   # 跨端核心算法 + Golden Tests（@lucid/shared-core）
│   └── protocol/                      # 三端协议单一事实源（@lucid/protocol）
├── scripts/                           # 资源同步与插件打包脚本
├── fixtures/question-banks/           # 开发与测试用示例 .xlsx 题库
├── releases/                          # 对外发布包（APK / 插件 ZIP / 桌面安装包）
├── legacy/anti-record-receiver/       # 【只读归档】旧版 Python/Swift 终端接收脚本
└── prompt/                            # PRD / Design / Tech 三份 v1.1 文档
```

**三条硬边界：**
1. `legacy/anti-record-receiver/` 为历史只读参考目录，**禁止**在其中新增功能（新能力一律在 `apps/desktop/src-tauri/` 原生实现）。
2. `apps/desktop/src-tauri/resources/` 为构建同步目录，**禁止**手工修改或提交入库；统一通过 `pnpm sync:assets` 生成。
3. 示例与测试 `.xlsx` 题库统一放置于 `fixtures/question-banks/`，避免污染仓库根目录。

---

## 4. 三端协同协议与安全红线

1. **协议单一事实源**：所有 `18765` 与 `18766` 字段、枚举、Header 名与二维码编解码函数一律以 `packages/protocol/` 为准，Rust 与扩展端必须保持 100% 对齐，避免各端各自硬编码导致漂移。
2. **安卓 APK / Mobile Web 接收服务（`0.0.0.0:18765`）**：
   - 必须 **100% 兼容既有 `releases/exam-assistant-v2.5-android-debug.apk`**（`/api/state`、`/latest`、`/api/meta`、`/api/stream` SSE、`/api/history/clear`、`GET /download/android.apk`）。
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
- **保护本地工作状态**：发现端口占用（`18765`/`18766`）、缺少系统权限（屏幕录制/辅助功能）或默认浏览器为 Safari/Firefox 时，一律走显式检测与友好降级提示，严禁静默吞错或绕过系统权限检查。
- **扩展路径提醒**：若涉及调整 `apps/extension/` 目录位置，须提醒用户在 `chrome://extensions` 中同步重新加载路径。
- **简洁汇报**：最终回复优先给出结论，列出实际改动文件、验证命令与结果，以及仍需用户决定的事项。
