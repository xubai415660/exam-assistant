# 07 · 需求评审、AI 协作与发版 SOP

> **用途**：为项目经理、产品经理及 AI Coding Agent 提供标准化的日常研发与发版作业流程，确保每一次迭代「需求清晰、交接顺滑、变更可追溯、发版可回滚」。

---

## 1. 新需求 / 新功能接入 SOP（6 步闭环）

1. **立项对齐（文档先行）**：
   - 先核查 [06-产品决策记录-ADR.md](./06-产品决策记录-ADR.md)，确认新需求不与既有安全/架构红线冲突；
   - 将产品口径补入 `01-PRD`，涉及界面补入 `02-Design`，涉及 Schema/IPC/`18765`/`18766` 补入 `03-Tech` 与 `packages/protocol/`。
2. **台账登记**：
   - 在 [04-功能台账与迭代变更记录.md](./04-功能台账与迭代变更记录.md) 分配新的功能编号（`F-xx`），标明优先级（P0/P1/P2）、归属里程碑与状态 `待开发`；若是缺陷修复，先在 [05-验收测试清单与缺陷追踪.md](./05-验收测试清单与缺陷追踪.md) 登记 `BUG-xxx` 与源码根因。
3. **分支检查**：
   - 执行 `git branch --show-current` 确认位于 `dev`（大型特性可切 `feat/<topic>`）；严禁在 `main` 直接修改。
4. **分步开发与根因修复**：
   - 先读受影响模块的现有源码，按「协议/数据层 → 后端核心 → 前端/扩展界面 → 自动化测试」顺序推进，只做任务范围内改动。
5. **全量本地验收**：
   - 按 `AGENTS.md` 第 6 节跑通匹配范围的全部校验命令，跨端改动必须跑全量 `pnpm test:all`、`pnpm check:desktop`、`pnpm sync:assets`、`cargo test`。
6. **台账与文档闭环（交付硬门禁）**：
   - 未同步文档不得视为任务完成；按 [00-文档索引与AI阅读导航.md](./00-文档索引与AI阅读导航.md) 第 4 节对照表，必更 `04-功能台账`（状态 + 源码入口 + Changelog），涉及 Bug 闭环必更 `05-缺陷追踪`，涉及需求/UI/接口/命令变化须同步更新 `01`/`02`/`03`/`README.md`/`AGENTS.md`，并与代码在同一次 `dev` 提交中落地。

---

## 2. AI 多会话协作与上下文卫生规范

为了防止长会话上下文膨胀（> 70% 或 > 15 轮）导致降智、记错目录路径或误覆盖并发改动，遵循以下 4 条铁律：

1. **一里程碑 / 一专题一新会话**：每完成一个独立阶段（如 M6-A、M6-B、M8 插件升级、终审 Review）并在 `dev` 提交收口后，开启全新会话承接下一阶段。
2. **避免双会话同时写同一源码目录**：若存在并行会话，明确切分目录边界（例如仅更新 `prompt/` 文档时不执行 `git commit`，避免与并行代码会话抢占暂存区）。
3. **新会话标准启动口令（推荐模板）**：
   ```markdown
   请先阅读 `AGENTS.md` 和 `prompt/00-文档索引与AI阅读导航.md`，确认位于 `dev` 分支。
   本次任务范围：<对应 F-xx / BUG-xxx / 里程碑名称>，请按 `00` 中的阅读路由只读取相关文档章节，先核对现状源码并给出分步计划，再实施并跑通全部验证命令。
   ```
4. **会话收尾交付检查**：每次结束前必须核对三件事——① 已按 `00` 第 4 节同步维护 `README.md` 与对应 `prompt/` 文档，并在最终回复与 `04` Changelog 中显式记录文档更新操作；② `git status` 干净无临时垃圾文件；③ 回复中明确区分「已实跑通过项」与「当前平台未实测项（如 macOS 下未实测 Windows Win32 API）」。

---

## 3. 里程碑发版与 `dev` 合入 `main` SOP

> **硬性前提**：仅在用户明确指令合入发版时执行，AI 不得擅自合并或推送至 `main`。

### 步骤 1：自动化门禁全绿
```bash
pnpm test:all && \
pnpm sync:assets && \
node scripts/pack-extension.mjs --dry-run && \
pnpm check:desktop && \
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml && \
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets
```

### 步骤 2：核对清单与版本号同步
- 逐项勾选 [05-验收测试清单与缺陷追踪.md](./05-验收测试清单与缺陷追踪.md) 第 3 节，确认无未关闭的 **P0 / P1** 缺陷；
- 核对同步版本：`package.json`、`apps/desktop/package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`apps/extension/manifest.json`；
- 确认 `04-功能台账` Changelog 已写入本版本摘要，且 `git status` 无 `.venv/`、`.DS_Store`、`resources/`、`*.db` 等污染文件。

### 步骤 3：打包、合入与自动发布 GitHub Releases
1. 将验收通过的 `dev` 推送至 `origin/dev`，通过 `--no-ff` 合并入 `main` 并打附注标签（如 `git tag -a v3.0.2 -m "知微 · Lucid v3.0.2"`）推送至远端；
2. 推送 `v*` 标签后将自动触发 [`.github/workflows/release.yml`](../.github/workflows/release.yml)（亦支持在 GitHub Actions 网页手动 `workflow_dispatch`）：并发完成 **macOS Apple Silicon (`arm64`) / macOS Intel (`x64`) / Windows `x64` (NSIS) / 浏览器扩展 ZIP / Android 预览与稳定 APK / `SHA256SUMS.txt`** 的全平台编译、校验与 GitHub Releases 自动发布；
3. 核验 GitHub Actions 全部 Job 变绿及 Releases 页面附件可下载后，同步更新根目录 `README.md` 与 `04`/`05` 台账，并确认本地已切回 `dev` 分支开启下一轮迭代；
4. **本地打包归口与构建清理**：凡在本机执行打包（DMG / EXE / ZIP / APK），成品统一放入仓库根目录 `releases/`（大体积安装包受 `.gitignore` 忽略不入 Git 历史），成品就位校验后须立即清理 `apps/desktop/src-tauri/target/`、`apps/desktop/src-tauri/resources/`、`apps/desktop/dist/`、临时暂存目录及 `.DS_Store`。

---

## 4. `README.md`（GitHub 中文主页）维护与写作规范

> **定位**：根目录 `README.md` 是「知微 · Lucid」对外展示的中文 GitHub 项目主页，目标是让读者打开仓库即可快速看懂产品用途、确认自己平台的获取方式，并走通第一次题库练习或识题复盘。
>
> **维护红线**：**每次代码修改、功能新增或发版状态变更，都必须同步检查并更新 `README.md`**，在回复与 `04` Changelog 中显式记录本次维护操作。

### 4.1 写作/更新前必做事实核对
1. **三态严格区分**：明确区分 **「源码已实现」**、**「实际已验收（标注 macOS / Windows 实机范围）」** 与 **「安装包已发布（仓库 `releases/` 或 GitHub Releases 真实附件）」**，严禁将开发态写成已发布或将未实测写成已验收。
2. **多端版本分别核对**（以源码配置为准，不凭记忆推测）：
   - Monorepo 根版本：`package.json`（当前基线 `3.1.1`）
   - 桌面端版本：`apps/desktop/package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/Cargo.toml`（当前基线 `3.1.1`）
   - 浏览器扩展版本：`apps/extension/manifest.json` 及 GitHub Releases `Lucid-*-chrome-extension.{zip,crx}`（当前基线 `3.1.1`）
   - 安卓端版本：`releases/exam-assistant-*-android-*.apk`（当前基线 `v2.5` 稳定签名 + `3.1.1` 液态玻璃预览 APK）与 `apps/android/web/` 移动界面交付状态
3. **跨端协同与隐私边界交叉核验**：核清桌面端内置 `18765` 接收服务、扩展 `18766` 桥接与同步范围、旧版 APK 可用边界与新版移动 Web 的关系；写明哪些数据仅存本地（SQLite、系统钥匙串、本地题库），哪些操作会请求用户自行配置的远程模型 API。

### 4.2 标准 6 段式结构与版式基线（GitHub 兼容 Markdown）
1. **首屏品牌区**：复用 `assets/brand/` 现有品牌 Logo，居中展示项目名、一句话定位与少量有据可查的简洁徽章；主入口突出「**获取应用**」与「**快速开始**」，次级提供「界面展示」「核心功能」「本地开发」锚点导航。
2. **界面展示**：优先选一张清晰、已脱敏的真实主界面截图（可点击原图 + 准确 `alt` 文本）；有可用素材时补充题库中心、Token 用量面板、浏览器扩展或 Android 接收端截图并各配一句“能完成什么”的场景说明。**暂无真实脱敏截图时省略对应图片位，严禁放占位死链，并在交付说明中列出待补素材清单。**
3. **核心功能**：用「`功能｜能做什么｜适用端`」表格说明智能识题、本地题库、记录复盘、模型与路由、Token 与成本观测、多端协同；附一小段讲清桌面端、浏览器扩展、Android 接收端各自职责，以及本地数据与远程模型调用关系。
4. **下载与兼容性**：按 `macOS`、`Windows`、`浏览器扩展`、`Android` 列出经核实的安装渠道、版本、系统要求或获取方式；仓库内 ZIP/APK 用相对链接，已发布附件链到实际页面，桌面端未发二进制包时给出源码启动入口；紧邻下载项标注旧 APK 可用范围与新版移动界面交付状态。
5. **快速开始**：给出一条当前真实可走通的极简主路径（「获取可用端 → 导入题库/模板 → 完成首次练习或识题复盘」），明确告知成功时可见的结果；扩展加载与 Android 配对列为按需步骤；依据桌面内置接收服务实际状态决定是否保留旧版 `legacy/` 脚本兼容说明。
6. **本地开发与文档**：精炼保留经核对的环境要求、启动/检查/测试/打包命令与关键目录说明；集中放置 `prompt/00`–`07` 文档入口（详细里程碑、架构、验收与发版 SOP 外链对应文档，避免在 README 中堆砌过时进度）；末尾提供真实存在的问题反馈入口与 `LICENSE`。

### 4.3 更新后必跑校验与交付汇报
- 保留并妥善整合工作区已有编辑，不覆盖无关改动；
- 校验全部首屏锚点（`#...`）、图片路径、相对路径、下载链接与 CLI 命令均真实可用；
- 运行 `git diff --check` 确认无空白错误或冲突标记；
- 在交付汇报中简明列出：**改了什么、核实了哪些下载与上手路径、以及仍待补充的截图素材、平台验收或尚未入库的文档链接**。
