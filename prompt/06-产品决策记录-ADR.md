# 06 · 产品与架构决策记录（ADR）

> **用途**：固化本项目已经反复论证并拍板的重大产品与技术决策，防止新会话中的 AI 或协作者在不知情的情况下推翻既有方案、走回头路或破坏跨端契约。
>
> **规则**：任何实现若需推翻以下 `已采纳` 决策，必须先向项目负责人说明理由并获明确批准，再将原 ADR 标为 `已替代` 并新增新编号。

---

## 决策总览

| 编号 | 决策主题 | 状态 | 核心结论 |
| :--- | :--- | :---: | :--- |
| **ADR-001** | 跨平台桌面技术栈选型 | 已采纳 | 采用 **Tauri v2（Rust Core）+ React 19 + TS + SQLite**，否决 Electron/PySide6 |
| **ADR-002** | 多端 Monorepo 仓库分层 | 已采纳 | 统一采用 `apps/` + `assets/` + `packages/` + `scripts/` + `releases/` + `prompt/`；旧终端脚本收编后移除出工作区 |
| **ADR-003** | 插件桥接安全与双同步模式 | 已采纳 | `18766` 严守四重防跨站安全模型；默认 `desktop_proxy` 零密钥外泄，显式确认才允许 `full_offline` |
| **ADR-004** | 安卓端零终端内置与口令持久化 | 已采纳 | Rust 进程内原生运行 `18765`（严禁弹终端/调 Python），100% 兼容既有 v2.5 APK，持久化口令免重启重扫 |
| **ADR-005** | 题库严格匹配与三档识题模式 | 已采纳 | 严守“不瞎猜”红线（否定词与数字 100% 一致）；提供 `bank_only`/`hybrid`/`model_only` 与换序透明核对 |
| **ADR-006** | 安卓 APK 视觉升级采用前端单一源 | 已采纳 | 复用既有 Capacitor 壳层，将 `apps/android/web/` 抽为 APK 与 `18765` Web 端唯一 UI 源，保留既有全部 DOM 契约 |
| **ADR-007** | 三端统一视觉系统哲学 | 已采纳 | **Apple Liquid Glass × Codex**：玻璃仅用于壳层与浮层，数据内容区坚持高对比实底与 `tabular-nums` |
| **ADR-008** | Git 双分支协作流 | 已采纳 | `dev` 为默认日常开发分支，`main` 仅在里程碑验收全绿后合入发布，禁止擅自强推 |

---

## 关键决策明细

### ADR-001：选择 Tauri v2 + Rust Core 而非 Electron / PySide6
- **背景**：需要同时满足「macOS `NSPanel` / Windows `SetWindowDisplayAffinity` 原生防录屏非激活浮窗」「系统零体积原生 OCR」「≤ 30 MB 轻量安装包」「CC Switch 级高密度 Web 可视化」与「最大化复用既有 JS/TS 算法」。
- **决策**：采用 Tauri v2（Rust）+ React 19 + TypeScript + rusqlite（WAL/FTS5）。
- **否决方案与约束**：Electron 包体过大（110MB+）且非激活防录屏依赖易碎原生插件；PySide6 整包超 300MB 且无法复用既有 JS 生态。必须用 `#[cfg(target_os = ...)]` 严格隔离双端系统 API。

### ADR-002：标准多端 Monorepo 分层与旧终端脚本退场
- **背景**：项目同时包含桌面端、浏览器插件、安卓 APK 资产与旧版 Python/Swift 接收端，早期根目录平铺导致产物、源码与旧脚本混杂。
- **决策**：收敛为 `apps/{desktop,extension,android}` + `assets/brand/` + `packages/{shared-core,protocol}` + `scripts/` + `releases/` + `prompt/`；在桌面端原生完整替代 `18765`/`18766` 与防录屏窗后，彻底移除工作区 `legacy/anti-record-receiver/`（保留在 Git 历史中可随时追溯）。
- **约束**：严禁重新引入 Python 终端脚本或外部黑框依赖；`apps/desktop/src-tauri/resources/` 禁止手工编辑或入库，统一由 `pnpm sync:assets` 生成；协议结构统一归口 `packages/protocol/`。

### ADR-003：`18766` 插件桥接默认 `desktop_proxy` 零密钥外泄
- **背景**：插件需要复用桌面端配置好的多模态模型、题库与手机推送，但浏览器扩展本地存储存在被跨站/导出误泄密钥的风险，且插件直调模型无法统一进入桌面 Token 成本面板。
- **决策**：`18766` 仅绑定 `127.0.0.1`，执行「Host 白名单 + 拒代理头 + 扩展 Origin 白名单 + `X-Lucid-Bridge-Token`（数据库仅存 SHA-256 哈希）」四重校验；默认 `desktop_proxy` 模式密钥绝不离开系统钥匙串，仅用户二次确认切 `full_offline` 才允许下发兼容配置以支持桌面离线独立运行。

### ADR-004：`18765` 彻底内置于客户端（零终端、零 Python、持久化口令）
- **背景**：旧版每次连接安卓端都需双击脚本启动黑色终端窗口并依赖本机 Python 环境，误关窗口即断连且每次重启都需重扫二维码。
- **决策**：由桌面端 Rust（`axum` + `tokio`）进程内原生托管 `18765`，默认随客户端后台自启、最小化至托盘不断连；持久化配对口令实现重启免重扫（提供一键重置口令立即踢出旧设备）；公网 `cloudflared` 在 Windows 必须带 `CREATE_NO_WINDOW` 防闪黑框；协议 100% 兼容既有 `exam-assistant-v2.5-android-debug.apk`。
- **绝对禁止**：严禁通过拉起终端窗口或调用 `legacy/` Python 脚本“伪内置”。

### ADR-005：题库严守“不瞎猜”红线与三档识题模式
- **背景**：仅靠隐式回退模型会让用户在“已录题库但未命中”时误以为题库失效；而选项数组丢字母按索引重编会导致网格/换序题答案错位。
- **决策**：
  1. 显式提供 `bank_only`（纯题库零消耗 + 原因诊断与一键补答）、`hybrid`（题库优先→未命中回退模型，默认）、`model_only`（直连模型）三模式；
  2. 全链路必须透传结构化 `{ letter, text }[]`（支持 `A–F`），严禁按下标硬猜字母；
  3. 容错匹配必须同时满足题干相似度 ≥ 0.92、选项相似度 ≥ 0.90 且全部数字与否定词 100% 一致，冲突一律回退模型；换序命中必须附选项文本核对条。

### ADR-006：Android APK 采用 Capacitor `apps/android/web/` 单一前端源
- **背景**：拆包核实 `exam-assistant-v2.5-android-debug.apk` 为 Capacitor 混合应用，全部 UI 位于明文 `assets/public/`，且桌面 `18765` 同步提供 Mobile Web。
- **决策**：将前端页面统一托管于 `apps/android/web/` 供双端复用；样式重塑必须 100% 保留 `02-Design` 第 6.4 节列出的既有 DOM ID 与 `data-*` 属性，确保原生扫码、震动、常亮、前台通知与 MiPush 零回归。

### ADR-007：Apple Liquid Glass × Codex 双主题克制美学
- **背景**：满屏重度毛玻璃会严重降低题干、选项与高频 Token 数据的阅读对比度。
- **决策**：液态玻璃仅用于侧栏、顶/底栏、浮窗与弹出浮层；主画布、题卡、表格与表单保持高对比实底（WCAG AA ≥ 4.5:1），全部数值强制 `tabular-nums`，并尊重系统 `prefers-reduced-transparency` 优雅降级。

### ADR-008：Git 默认 `dev` 开发分支、`main` 里程碑合入
- **背景**：多会话高频迭代阶段若直推 `main`，易引入未验完的半成品或污染发布基线。
- **决策**：日常一切开发、修复与文档更新均在 `dev`（或 `feat/*`/`fix/*` → `dev`）进行；`main` 仅在通过 `05-验收测试清单` 门禁并获用户确认后合并发版。
