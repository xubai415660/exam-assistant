# 知微 · Lucid Desktop 技术架构与开发文档（Tech Spec）

| 文档属性 | 内容 |
| :--- | :--- |
| **目标工程** | 基于 `/Users/xubai/Desktop/exam-assistant` 演进为标准多端 Monorepo（`apps/{desktop,extension,android}` + `packages/{shared-core,protocol}` + `scripts/` + `fixtures/` + `legacy/`） |
| **推荐技术栈** | **Tauri v2（Rust Core）+ React 19 + TypeScript + Vite + Tailwind CSS v4 + SQLite（rusqlite WAL/FTS5）** |
| **支持平台** | macOS 12+（arm64 / x64）& Windows 10 2004+ / Windows 11（x64 / arm64） |
| **文档版本** | v1.1（补充多端协同架构、插件一键安装与同步协议、免终端 18765 手机服务及标准 Monorepo 目录与迁移规范） |
| **关联文档** | [01-PRD-需求文档.md](./01-PRD-需求文档.md) · [02-Design-设计文档.md](./02-Design-设计文档.md) |

---

## 1. 跨平台技术栈选型与深度论证

### 1.1 候选方案横向对比

针对本项目「**双端原生防录屏非激活浮窗 + 极速截屏/本地 OCR + Apple Liquid Glass 精致 UI + CC Switch 级高密度统计面板 + 低内存长驻 + 最大化复用现有 JS/Swift 沉淀**」的复合诉求，对比三种主流方案：

| 评估维度 | **方案 A：Tauri v2 + React/TS（推荐）** | 方案 B：Electron + React/TS | 方案 C：PySide6 / Qt6（QuizLens 现状） |
| :--- | :--- | :--- | :--- |
| **macOS 非激活防录屏浮窗** | **极佳**：Rust 直接通过 `objc2` / `tauri-nspanel` 调用 `NSPanel(.nonactivatingPanel)` + `sharingType = .none` + `NSVisualEffectView`，1:1 复刻现有 `mac_receiver.swift` | 良好但有痛点：`setContentProtection(true)` 可防录屏，但真正不抢焦点且可点按钮的 `NSPanel` 需依赖 C++/ObjC++ Native Addon，升级 Electron ABI 易碎 | 良好，但 AppKit 精细毛玻璃与现代动效定制成本高 |
| **Windows 防录屏与毛玻璃** | **极佳**：Rust `windows` crate 直接调 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`、`WS_EX_NOACTIVATE`、`DwmSetWindowAttribute`（Mica/Acrylic） | 良好，但同样需 Native Addon 精细控制 `WM_MOUSEACTIVATE` 与 DWM 材质 | 需额外封装 `ctypes`/Win32，且高分屏 QSS 玻璃质感偏生硬 |
| **本地 OCR 体积与速度** | **极佳**：Rust 直接桥接系统零体积原生 OCR（macOS `Vision.framework` / Windows `WinRT OCR`），可选按需下载 `PP-OCRv6` ONNX（`ort` crate） | 需 Node-API / 子进程桥接原生 OCR 或打包重型二进制 | 需整包打入 Python + OpenCV + ONNX（实测 QuizLens 达 **301 MB**） |
| **安装包体积与常驻内存** | 基础包 **12–25 MB**；常规常驻内存 **50–100 MB**；冷启动 **< 1s** | 基础包 **110–160 MB**；多窗口常驻内存 **250–450 MB** | 基础包 **250–320 MB**；冷启动较慢 |
| **现有代码复用率** | **极高**：`question-bank-matcher.js`、`model-providers.js`、`import-worker.js`、`shortcuts.js` 可直接以 TS/JS 复用；`mac_receiver.swift` 窗口参数直接转译 Rust | **极高**：JS 模块直接复用，但 macOS 浮窗仍需原生扩展 | **极低**：需将近万行 JS 逻辑全部用 Python 重写 |
| **现代 UI 与图表表现** | **极佳**：React + Tailwind CSS v4 + ECharts + TanStack Virtual，精准落地 Liquid Glass × Codex 与复杂热力图/虚拟表 | **极佳**（同 Web 生态，且两端均 Chromium 渲染完全一致） | 中等（Qt Widgets/QML 开发高密度交互图表与表格效率远低于 Web） |

### 1.2 最终选型与风险缓解策略

**推荐采用方案 A：Tauri v2（Rust Core）+ React 19 + TypeScript + Tailwind CSS v4**。

同时提前针对 Tauri v2 的三个已知工程风险制定强制缓解方案：
1. **双端 WebView 渲染差异（macOS WKWebView vs Windows WebView2）**：
   - CSS 严格限制在标准现代特性（避免实验性 Safari-only 属性）；毛玻璃核心层由原生窗口材质承担，CSS `backdrop-filter` 仅做次级浮层增强，并内置 `prefers-reduced-transparency` 实体降级类名。
2. **macOS `NSPanel` 非激活窗与 WKWebView 鼠标交互坑点**：
   - 浮窗（HUD）严格设为只读交互面板（按钮、滚动解析、拖拽），**不放置 `<input>`/`<textarea>`**；使用 `tauri-nspanel` v2 并覆写 `acceptsFirstMouse` 保证首击即可触发复制/切模式而无需先激活窗口。
3. **Windows 精简版缺失中文 WinRT OCR 语言包**：
   - 体检时检测 `OcrEngine::IsLanguageSupported(zh-Hans-CN)`；若缺失，一方面引导用户一键下载 Tier 2 离线 `PP-OCRv6` ONNX 插件包，另一方面在未安装时自动无缝走 VLM 视觉模型，不阻断识题。

> **备选触发条件**：若未来开发团队完全不具备 Rust 排障意愿且可接受 150MB+ 包体，可切换至 Electron + React；本文档的共享核心逻辑（`packages/shared-core`）、SQLite Schema、Token 统计口径与前端组件设计 100% 保持架构无关、可平滑迁移。

---

## 2. 系统总体架构与模块职责

```mermaid
flowchart TB
    subgraph UI["前端多窗口视图层 (React 19 + TypeScript + Tailwind v4 + Zustand)"]
        W1["Main Workspace 主控台<br/>(工作台 / 记录 / 题库 / 模型 / 用量面板 / 设置)"]
        W2["Stealth HUD 防录屏浮窗<br/>(纯答案 / 含解析 / 历史翻页 / 复制)"]
        W3["Crop Overlay 跨屏框选层<br/>(选区 / 放大镜 / 锁定监控区)"]
        W4["Mock Exam 模拟考场演练窗"]
    end

    subgraph Shared["共享包层 (packages/)"]
        S1["shared-core/question-bank-matcher<br/>(精准/OCR容错匹配、换序映射、多题合并)"]
        S2["shared-core/model-providers<br/>(端点规范化、视觉/推理能力推断、参数映射)"]
        S3["shared-core/usage-metrics<br/>(Token归一化、成本/命中率/集中度聚合)"]
        S4["shared-core/bank-importer<br/>(XLSX/CSV/JSON 校验与 SHA-256 指纹)"]
        S5["protocol<br/>(18765/18766 跨端协议契约 & Schema)"]
    end

    subgraph Core["Rust 核心引擎层 (apps/desktop/src-tauri)"]
        IPC["Typed IPC Commands & Event Bus"]
        WinMgr["Stealth Window & Tray Manager<br/>(macOS NSPanel / Win32 Affinity / BossKey)"]
        Capture["Screen Capture & Watch Engine<br/>(xcap + DPI校正 + JPEG压缩 + dHash监测)"]
        OCR["Dual-Tier OCR Engine<br/>(Tier1: Vision/WinRT | Tier2: ONNX PP-OCRv6)"]
        LLM["LLM Stream Router & Telemetry<br/>(reqwest SSE + 主备容灾 + TTFT/Usage采集)"]
        DB["SQLite Repository (rusqlite WAL + FTS5)"]
        Vault["Secret Vault (Keychain / Credential Manager)"]
        Hub["Multi-Device Hub (Axum)<br/>(18766 插件桥接/安装引导 | 18765 安卓SSE/QR/MiPush)"]
    end

    subgraph External["外部协同终端"]
        Ext["Browser Extension<br/>(apps/extension · Chrome/Edge)"]
        Mobile["Android APK (v2.5+) & Mobile Web<br/>(apps/android · 扫码直连/MiPush)"]
    end

    UI <--> Shared
    UI <--> IPC
    IPC --> WinMgr & Capture & OCR & LLM & DB & Vault & Hub
    Capture --> OCR
    LLM --> DB
    LLM --> Vault
    Hub <-->|"127.0.0.1:18766<br/>SSE配置同步 / 代理识题"| Ext
    Hub <-->|"0.0.0.0:18765<br/>QR配对 / SSE / APK下载"| Mobile
```

### 2.1 前后端职责边界
- **Rust 后端负责一切系统能力、I/O 与数据权威状态**：截屏、OCR、网络流式请求（绕开 WebView CORS 限制且精准计时 TTFT/tok/s）、主备容灾、SQLite 读写、API Key 钥匙串存取、防录屏窗口与全局热键，以及**多端协同宿主能力**（`18765`/`18766` 双本地 Axum 服务托管、跨平台浏览器探测与拉起、内置插件资源解压、物理网卡过滤与 `cloudflared` 子进程守护）。
- **前端负责渲染、交互与纯计算预览**：玻璃主题渲染、图表可视化（ECharts 按需引入柱状图 + 自定义 Canvas/SVG 热力图/高峰轴）、虚拟表格（TanStack Table + TanStack Virtual）、Excel 导入预览与共享匹配算法单元测试。
- **题库匹配放置决策**：
  - 将 `question-bank-matcher.js` 的核心算法整理为 `packages/shared-core`（供前端题库校验、模拟测试与旧扩展共用），并在 Rust 端实现**语义 100% 对齐的轻量匹配器（`src-tauri/src/matcher/`）**，使「截屏 → OCR → 本地 SQLite 题库匹配 → 推送 HUD」整条热路径完全在 Rust 原生线程闭环完成（跳过大文本跨 IPC 往返，保证端到端 ≤ 350ms），并通过同一套 JSON Golden Test 用例在 CI 中双端校验结果 100% 一致！

---

## 3. 核心原生模块技术方案

### 3.1 双端非激活防录屏浮窗（Stealth HUD）

#### macOS 实现（1:1 承接 `anti-record-receiver/mac_receiver.swift`）
基于 `tauri-nspanel` + `objc2-app-kit` 对标签为 `"hud"` 的窗口执行原生配置：
- 窗口类转换：将 `NSWindow` 转为 `NSPanel` 子类（覆写 `canBecomeKey = false`、`canBecomeMain = false`）。
- 样式掩码：`NSWindowStyleMask::NonactivatingPanel | NSWindowStyleMask::Resizable | NSWindowStyleMask::Borderless`。
- 关键防录屏与空间属性：
  - `panel.setSharingType(NSWindowSharingNone)`（系统录屏、屏幕共享、腾讯会议/Zoom 共享桌面自动透明排除）。
  - `panel.setLevel(NSFloatingWindowLevel)`，不随切应用隐藏（`hidesOnDeactivate = false`）。
  - `panel.setCollectionBehavior(CanJoinAllSpaces | FullScreenAuxiliary | Stationary | IgnoresCycle)`。
  - 原生玻璃材质：向底层注入 `NSVisualEffectView`（material = `.hudWindow`，blendingMode = `.behindWindow`，state = `.active`），根据当前主题切换 `appearance = NSAppearanceNameVibrantDark / VibrantLight`。

#### Windows 实现（基于 `windows` crate）
对 `"hud"` 窗口句柄 `HWND` 执行原生 Win32 + DWM 配置：
- **系统防录屏**：调用 `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`（`0x00000011`）。若返回失败（常见于 Win10 < 2004），自动回退至 `WDA_MONITOR`（`0x00000001`）并将状态回传前端渲染为“兼容黑框模式”徽章。
- **非激活置顶**：
  - 扩展样式设置 `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`。
  - 子类化窗口消息处理 `WM_MOUSEACTIVATE` 返回 `MA_NOACTIVATE`（确保点击浮窗内按钮/滚动解析时不夺走考场或浏览器焦点）。
- **玻璃材质（Windows 11 / 10 分级）**：
  - 检测 Windows Build ≥ 22621（Win11 22H2+）：调用 `DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_TRANSIENTWINDOW)`（Acrylic）与 `DWMWA_USE_IMMERSIVE_DARK_MODE` 同步深浅色；
  - Win10 或开启降低透明度：关闭透明合成，使用高对比实底圆角窗口，保证清晰零卡顿。

### 3.2 跨屏截屏、DPI 校正与自动监测
- **截屏引擎**：Rust `xcap` crate（macOS 使用 ScreenCaptureKit / CoreGraphics，Windows 使用 DXGI Desktop Duplication / GDI 兜底）。
- **DPI 坐标系统一**：框选遮罩为每个显示器记录 `{ monitor_id, logical_rect, scale_factor, physical_rect }`；截屏前实时比对目标显示器当前缩放比与边界，避免 macOS Retina（2×）与 Windows 混合缩放（125%/150%）偏移。
- **图像预处理**：基于 `image` + `fast_image_resize` 执行等比缩放（框选 maxW `1360` / 全屏 maxW `1280` / 省流 `960` / 高清 `1920`），白底合成 RGBA 并编码 JPEG（quality `84/76/70/90`）；同步生成 `240px` 宽 WebP/JPEG 缩略图写入应用数据目录 `captures/YYYY-MM/`。
- **自动监测（Auto-Watch）**：独立 Tokio 定时任务每 `800ms` 仅抓取锁定监控区，降采样为 `9×8` 灰度图计算 `64-bit dHash`；当与上次已识题帧汉明距离 `>= 6` 且连续两次采样相互汉明距离 `<= 2`（画面停止滚动/切换动画结束）时触发识题，同时内置 `1.5s` 冷却防抖。

### 3.3 双分级本地 OCR 引擎与版面拆题
- **Tier 1：零体积系统原生 OCR（P0 默认启用）**
  - **macOS**：通过 `objc2-vision` 调用 `VNRecognizeTextRequest`（`recognitionLanguages = ["zh-Hans", "en-US"]`、`usesLanguageCorrection = true`、`recognitionLevel = .accurate`），利用 Apple Silicon Neural Engine 50–120ms 出结果，返回带归一化 BoundingBox 的文本行。
  - **Windows**：通过 `windows::Media::Ocr::OcrEngine` 调用系统 WinRT OCR，读取 `OcrLine` 与 `BoundingRect`。
- **Tier 2：可选高精度 ONNX OCR 插件（P1 按需下载）**
  - 当用户身处缺少中文 OCR 语言包的 Windows 精简系统或需识别低对比度/密集多题截图时，可在设置中一键下载 ~31 MB 的 `PP-OCRv6` 模型包（与 QuizLens 同规格：`PP-OCRv6_det_small.onnx`、`PP-OCRv6_rec_small.onnx`、`ch_ppocr_mobile_v2.0_cls_mobile.onnx`），由 Rust `ort` crate 推理执行。
- **OCR 文本版面结构化器**：
  - 将带坐标的 OCR 文本块按 Y 轴行距聚类、过滤页面边缘极小水印/倒计时与侧边答题卡数字矩阵、合并跨行题干与选项（识别 `A.`/`B.`/`C.`/`D.` 及多题题号 `1.`/`2.`），产出标准 `ExtractedQuestion[]` 喂给本地题库匹配引擎。

### 3.4 大模型流式路由、容灾与 Token 遥测采集器
- **统一协议适配层**（承接 `model-providers.js` 全部供应商差异）：
  - `openai_compatible`（DeepSeek / 阿里云百炼 / 智谱 / OpenAI / Gemini OpenAI 兼容 / 自定义中转）：自动规范化 `chatUrl` 与 `modelsUrls`，按厂商精确映射 `thinking`、`enable_thinking`、`reasoning_effort`、`vl_high_resolution_images`。
  - `anthropic`（原生 Messages API 兼容，支持 `cache_control` 与 `cache_read_input_tokens`/`cache_creation_input_tokens` 解析）。
  - 流式请求自动追加 `stream_options: { "include_usage": true }`；若触发 HTTP `400/422` 参数拒绝（沿用 `isParamRejectError` 并扩充匹配 `stream_options`），自动剥离扩展参数立即重试。
- **精准遥测采集**：
  - 使用单调时钟 `Instant::now()` 记录 `started_at`、`first_reasoning_at`、`first_content_at`、`finished_at`。
  - SSE 逐行消费 `data:` 帧，实时通过 Tauri Event `solve:stream` 推送正文增量至主窗与防录屏浮窗，同时捕获末尾帧的 `usage` 对象；若流结束后仍缺失 `usage`，按 PRD 5.1 估算算法填充并标记 `usage_source = 'estimated'`。
  - 每次 HTTP 尝试（含主线失败切备线、识图测速）都作为独立行写入 `api_request_logs` 并同步更新当日 `daily_usage_rollups`。

### 3.5 多端协同引擎：浏览器插件桥接、一键安装与免终端安卓接收服务

#### 3.5.1 一键安装插件：完整压缩包内嵌、非隐藏目录、原生拖出即装与扩展页直达（M10 根治升级）
1. **构建资源内嵌与防扁平化根治（修复 `BUG-012`）**：
   - **历史根因**：Tauri v2 `tauri.conf.json` 中 `bundle.resources` 使用 Map 通配符语法 `"resources/chrome-extension/**/*": "resources/chrome-extension/"` 时，会将所有嵌套子目录（`icons/*`、`question-bank/*`、`question-bank/vendor/*`）扁平化拍平到目标根目录，导致打包版扩展加载必报 `Could not load icon 'icons/icon16.png'`。
   - **根治方案**：
     - `scripts/sync-bundle-assets.mjs` 将 `apps/extension/` 打为保留完整相对目录结构的单一压缩包 `apps/desktop/src-tauri/resources/chrome-extension.zip`（同时保留开发态直读 `apps/extension/` 能力，并对 `android-web` 一并检查防扁平化）；
     - `tauri.conf.json` 的 `bundle.resources` 仅映射单文件或使用保留目录树的数组语法，彻底杜绝子目录拍平；
     - Rust 解压端（`bridge/browsers.rs`）优先使用 `zip` crate 解压 `chrome-extension.zip`（开发态回退递归目录复制），**解压前清理目标目录内的陈旧扁平垃圾文件**，解压后强制执行**清单完整性自检**（解析 `manifest.json` 校验 `icons/*`、`action.default_icon/*`、`background.service_worker`、`content_scripts[*].js` 与 `question-bank/index.html` 100% 存在），缺一即拦截并报错。
2. **用户可见非隐藏稳定目录（修复 `BUG-013`）**：
   - 放弃 macOS 默认隐藏的 `~/Library/Application Support/` 与 Windows 隐藏的 `%LOCALAPPDATA%`，改为用户打开文件框第一眼就能看到的非隐藏纯 ASCII 稳定目录：
     - macOS：`~/Documents/Lucid-Extension`
     - Windows：`%USERPROFILE%\Documents\Lucid-Extension`
   - 若旧版已解压在 `app_data_dir/chrome-extension`，升级时保留只读提示并清理旧扁平损坏目录；`reveal_directory` 强制使用 **`open -R <dir>`**（macOS）与 **`explorer /select,<dir>`**（Windows）直接高亮选中 `Lucid-Extension` 文件夹本体，严禁打开文件夹内部散文件。
3. **跨平台浏览器探测与扩展页直达**：
   - **macOS**：CoreServices `LSCopyDefaultHandlerForURLScheme("https")` 识别默认浏览器并扫描 `/Applications` 及 `~/Applications` 下 Chromium 浏览器（Chrome / Edge / Brave / Arc / Vivaldi）；唤起扩展管理页时，优先通过 AppleScript 向目标浏览器激活/新建 `chrome://extensions`（Edge 为 `edge://extensions`）标签页（解决 `open -a` 忽略内部协议问题），若用户未授自动化权限则平滑回退本地引导页 `http://127.0.0.1:18766/install-guide` 并自动复制扩展页地址。
   - **Windows**：读取注册表 `UserChoice\ProgId` 与 `App Paths` 定位可执行文件，通过 `Command::new(exe).arg(extensions_url)` 直接新开扩展管理标签页（失败时降级本地引导页）。
4. **三轨安装策略与合规边界**：
   - **轨道 A（商店正式轨）**：配置 `CHROME_WEBSTORE_URL` / `EDGE_ADDONS_URL` 时，直开商店页 1 键添加（无需开发者模式）。
   - **轨道 B（本地离线主推 · 原生文件拖出「一拖即装」）**：利用 Chrome / Edge 开启开发者模式后原生支持「拖拽文件夹到 `chrome://extensions` 空白处松手即装」机制，桌面端引入原生拖拽能力（如 `tauri-plugin-drag` 或 macOS `NSDraggingSession` / Windows `DoDragDrop`），允许用户直接从安装弹窗把 `Documents/Lucid-Extension` 文件夹卡片拖入浏览器空白处 0.5 秒完成安装，并自动读取 `.lucid-pair.json` 握手同步。
   - **轨道 C（非隐藏目录兜底）**：点击「定位文件夹」高亮 `Documents/Lucid-Extension` 拖拽，或通过「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」）在「文稿」中一步选中；同时支持客户端一键导出标准 CRX3 `.crx` 或 `.zip`。
   - **明确排除的不合规/不稳定方案**：① 严禁直接修改浏览器 `Preferences`/`Secure Preferences`（违反浏览器安全校验且触发损坏告警）；② 不以 `--load-extension` 作为主路径（Chrome 137+ 稳定版已逐步移除该开关且易受现有浏览器单实例吞参影响）。

#### 3.5.2 插件配置同步与安全桥接协议（`http://127.0.0.1:18766`）
- **四重防跨站安全模型**：
  1. 严格绑定本机回环地址 `127.0.0.1:18766`（严禁监听 `0.0.0.0`）；
  2. 校验 `Host` 仅限 `127.0.0.1:18766` / `localhost:18766`，拒绝携带 `X-Forwarded-*`、`CF-Connecting-IP`、`Via` 等任何代理头的请求；
  3. 校验 `Origin` 必须匹配 `^(chrome|edge|moz)-extension://[a-z0-9-]+$`（`/install-guide` 静态引导页除外，且引导页不返回任何敏感配置）；
  4. **令牌鉴权**：首次配对使用桌面端签发的短时效一次性 `pairNonce` 调用 `POST /bridge/pair` 换取持久化 `bridgeToken`（数据库 `paired_clients` 仅存 SHA-256 哈希），后续所有配置与代理识题请求必须携带 `X-Lucid-Bridge-Token`。

| 方法与路径 | 鉴权 | 用途与关键契约 |
| :--- | :--- | :--- |
| `GET /bridge/health` | 扩展 Origin | 返回 `{ ok, appVersion, configVersion, supportedModes: ["desktop_proxy", "full_offline"], paired }` |
| `POST /bridge/pair` | `pairNonce` | 校验 `{ pairNonce, extensionId, browserName }`，签发持久化 `bridgeToken` 并写入 `paired_clients` |
| `GET /bridge/config` | `X-Lucid-Bridge-Token` | 返回生效配置快照：`configVersion`、`syncMode`、`solveMode`（`bank_only`/`hybrid`/`model_only`）、`primary`、`backup`、`reasoningEffort`、`imageDetail`、`syllabusMode`、`customPrompt`、`autoRecognizeEnabled`、`enabledBankCount`、`totalEnabledQuestions`、`banksVersion` 以及 `receiver`（手机/APK 接收端地址、运行态、在线设备数与推送开关）；**默认 `desktop_proxy` 模式不返回任何 `apiKey`**，仅在用户显式授权 `full_offline` 模式时下发兼容扩展 `DEFAULT_CONFIG` 的完整密钥字段 |
| `GET /bridge/banks` | `X-Lucid-Bridge-Token` | **题库全量/增量同步**：支持 `?sinceVersion=<v>`，返回 `banksVersion` 与全部已启用题库的完整题目、选项、答案与考点解析（供插件写入 IndexedDB 实现离线/本地毫秒级匹配） |
| `POST /bridge/banks/push` | `X-Lucid-Bridge-Token` | （可选）将插件端本地导入的题库增量推送回桌面端 SQLite 并触发索引重建 |
| `GET /bridge/history` | `X-Lucid-Bridge-Token` | **答案与解析拉取**：返回桌面端最近 N 条识题记录（含题干、选项、最终答案、考点解析、命中来源、模型与耗时），供插件打开时双向对齐历史 |
| `GET /bridge/events` | `X-Lucid-Bridge-Token` | SSE 长连接；桌面端改模型/考纲/题库/启停/吊销/产出新识题结果时实时推送 `config_updated`、`status_updated`、`bank_updated`、`solve_synced`、`revoked` 事件 |
| `POST /bridge/solve` | `X-Lucid-Bridge-Token` | **`desktop_proxy` 代理识题**：支持透传结构化 `options: [{ letter, text }]`（保留真实 `A–F` 字母，严禁丢字母按索引重排）、同屏多题 `questions[]` 与 `solveMode`（`bank_only` / `hybrid` / `model_only`）→ 桌面端严格按模式走 SQLite 题库 + VLM 容灾 → 回传答案、解析、未命中原因与换序映射明细 `mappedOptions`，同时写入 `solve_records`（`trigger_source='bridge'`）与 `api_request_logs` 并广播 HUD 与手机端 |
| `POST /bridge/report` | `X-Lucid-Bridge-Token` | **`full_offline` / 本地题库结果回报**：插件自行作答（含本地题库命中或模型作答）后将完整题干、选项、答案、考点解析与可选 `usage` 上报桌面端，同步上屏 HUD、归档 `solve_records` 并推送安卓 APK |
| `GET /install-guide` | 本机回环 | 本地静态安装引导页（协议拦截时的图文降级页），不含任何密钥或配置 |
| `POST /answer` · `/status` · `/clear-history` · `/window` · `GET /health` | 扩展 Origin / 回环 | **向后兼容层**：100% 兼容既有 v2.5 插件直接推送答案至新版桌面防录屏浮窗 |

- **扩展端增量适配与匹配引擎修复（`apps/extension/`）**：
  - `desktop-bridge.js`（由 `background.js` `importScripts` 引入，**零新增 `manifest.json` 权限**）：除 `config` / SSE 外，补齐一键全量同步（`/bridge/config` + `/bridge/banks` 写入 IndexedDB + `/bridge/history` 拉齐解析 + 监听 `solve_synced` 实时回显桌面新结果），同步映射手机/APK 接收地址 `webhookUrl` 与开关。
  - **题库优先与选项换序乱序根因修复**：
    1. `content.js`：重构 DOM 选项提取逻辑，优先按语义选项容器（`label`、`[role="radio"]`、`[role="checkbox"]`、选项项节点）提取 `{ letter, text }`（扩展支持 `A–F`），解决双列/2×2 网格选项顺序错乱与截断误判；
    2. `question-bank-matcher.js`：构建索引时对题库选项执行 `stripLeadingOptionLabel` 统一去前导字母，支持 `A–F` 答案字母，补齐与 Rust `matcher/mod.rs` 对齐的**安全轻度容错匹配**（题干相似度 ≥ 0.92、选项相似度 ≥ 0.90 且数字/否定词 100% 一致），并返回结构化未命中原因 `missReason` 与换序核对明细 `mappedOptions`；
    3. `background.js` & `bridge/server.rs`：接入 `solveMode`（`bank_only` / `hybrid` / `model_only`）；代理请求 `/bridge/solve` 必须透传 `{ letter, text }[]` 与多题 `questions[]`，**彻底移除 `server.rs` 按数组下标硬猜 `A/B/C/D` 的逻辑**（仅向后兼容旧版纯字符串数组）；
  - `popup.html` / `popup.js` / `content.js`（通道 C）/ `question-bank/`：按 `02-Design` 第 7 节落地 **Apple Liquid Glass × Codex** 深浅双主题重塑，首屏提供模式三段开关、一键全量同步按钮、未命中诊断与换序选项文本核对条。

#### 3.5.3 内置免终端安卓 APK / Web 接收服务（`0.0.0.0:18765`，100% 兼容既有 v2.5 APK）
1. **进程内原生宿主与零黑框硬约束（Axum + Tokio）**：
   - `18765` 接收服务必须由 Tauri 桌面端进程内 Rust 原生运行，**严禁弹出终端窗口、严禁调用 Python 或 `legacy/anti-record-receiver/` 脚本**；
   - 默认配置 `receiver_auto_start = true`，在 Tauri `setup` 阶段自动后台拉起并在主窗隐藏至托盘时持续存活；
   - 路由全量对齐 `phone_receiver.py`：
     - 读取/鉴权接口（支持 `?token=<token>` 或 `X-Token`）：`GET /api/state`、`GET /latest`（支持 `receiverId`/`since`/`wait` 最长 15s 长轮询）、`GET /api/meta`、`GET /api/stream`（SSE 事件名严格为 `state`、`meta`、`update`、`heartbeat`）、`POST /api/history/clear`、`GET /` & `/index.html` & `/app.webmanifest`（静态挂载 `apps/android/web/` 内置自适应 Web App）；
     - 本机写入接口：`POST /answer`、`POST /status`、`POST /clear-history`（严格限制本机回环 + 扩展 Origin，公网隧道仅允许只读）；
     - 新增下载路由：`GET /download/android.apk?token=<token>`（提供随桌面端打包或 `releases/` 内的 APK 文件，供手机局域网扫码直接安装）。
2. **配对二维码严格兼容协议与口令持久化**：
   - **一次配对、重启免重扫**：首次启动生成高熵随机口令并持久化至 SQLite `app_settings`（键如 `receiver_token`），客户端重启后沿用同一口令使已配对手机自动重连；调用 `receiver_rotate_token` 时立即生成新口令、落库并主动切断所有旧 SSE 连接。
   - 沿用现有 v2.5 APK 解析格式：
     - `pair = {"lanUrl": lan_url, "publicUrl": public_url, "token": token}`
     - `fragment = base64url_nopad(utf8(json(pair)))`
     - `qr_content = "{target}/?token={token}#pair={fragment}"`（`target` 优先取 `publicUrl`，否则 `lanUrl`）
   - 前端使用轻量纯本地库（如 `qrcode` 生成 SVG）在多端协同页、顶栏快捷浮层与托盘亮码弹层直接渲染高清矢量二维码，零外网依赖。
3. **物理网卡过滤与候选列表**：
   - Rust 端完整移植 `usable_lan_ip`（过滤 loopback、link-local、`198.18.0.0/15`、Clash/TUN、Docker、VMware、Hyper-V、WSL 等虚拟/代理网卡），向前端返回默认推荐 IP 与全部候选物理 IPv4 列表，支持下拉手动切换并实时重绘二维码。
4. **Cloudflared Quick Tunnel 无黑框子进程托管**：
   - 仅当用户显式开启公网穿透时，使用 Tokio 异步子进程静默拉起 `cloudflared tunnel --url http://127.0.0.1:18765 --protocol <auto|http2|quic>`；**Windows 平台必须设置 `creation_flags(0x08000000)`（`CREATE_NO_WINDOW`）严防闪现/弹出黑框**，macOS 通过后台管道静默捕获 stderr；
   - 流式解析 stderr 捕获 `https://*.trycloudflare.com` 后更新 `public_url`，并通过 Tauri Event `receiver:pairing_updated` 实时推送前端刷新双链路二维码；
   - 监听开关关闭与桌面端退出钩子，严格 `kill` 并 `wait` 子进程，杜绝孤儿进程残留。
5. **MiPush 原生化与密钥安全**：
   - 移植 `mi_push.py` HTTP 推送逻辑至 Rust `reqwest`；`AppSecret` 存入系统钥匙串（Account：`mipush:app_secret`），`RegID` / `ChannelID` / `TemplateID` 存入 `app_settings`，保存即热生效，彻底消除终端环境变量。
6. **端口冲突与优雅降级**：
   - 绑定 `18765` / `18766` 遇到 `AddrInUse` 时返回结构化错误码与提示文案（常见于旧版 Python 终端接收端尚未退出），支持前端重新检测或修改监听端口。
7. **移动端 UI 单一源与 APK 样式重打包路径**：
   - 现有 `releases/exam-assistant-v2.5-android-debug.apk` 为 Capacitor 混合应用（原生插件：`@capacitor/barcode-scanner`、`haptics`、`network`、`keep-awake`），UI 位于 `assets/public/`；
   - 提取后的静态资源统一沉淀于 `apps/android/web/`，同时供给桌面端 `18765` 内置 Mobile Web 与 Android APK 共用；
   - **双轨构建**：① 若取得完整 Capacitor/Android 源码工程，置于 `apps/android/` 后沿用原调试签名证书执行 `capacitor sync android` + Gradle 构建（支持直接覆盖安装保留原配对与 MiPush 设置）；② 若仅基于现有 APK 成品改版样式，则替换 `assets/public/` 后经 `zipalign` + `apksigner` 重新签名输出新版本号 APK 至 `releases/`（保留原 `v2.5` 备份包，首次更换签名须提示用户卸载旧版后安装）。

---

## 4. 本地 SQLite 数据库 Schema 设计

数据库文件存放于系统应用数据目录（macOS：`~/Library/Application Support/com.lucid.desktop/lucid.db`；Windows：`%APPDATA%\com.lucid.desktop\lucid.db`）。
初始化强制执行：`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`

```sql
-- 1. 题库主表（支持多题库独立启停与优先级）
CREATE TABLE question_banks (
    id              TEXT PRIMARY KEY,              -- SHA-256 有效题目指纹（支持手动创建 UUID）
    name            TEXT NOT NULL,
    description     TEXT DEFAULT '',
    tags_json       TEXT DEFAULT '[]',
    source_file     TEXT DEFAULT '',
    enabled         INTEGER NOT NULL DEFAULT 1,    -- 1=参与识题匹配, 0=停用
    priority        INTEGER NOT NULL DEFAULT 100,  -- 数值越小优先级越高（冲突可选裁决）
    total_count     INTEGER NOT NULL DEFAULT 0,
    single_count    INTEGER NOT NULL DEFAULT 0,
    multi_count     INTEGER NOT NULL DEFAULT 0,
    judge_count     INTEGER NOT NULL DEFAULT 0,
    hit_count       INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL,              -- Unix ms
    updated_at      INTEGER NOT NULL
);

-- 2. 题库题目表
CREATE TABLE questions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_id         TEXT NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
    seq_no          TEXT DEFAULT '',               -- 原表序号
    qtype           TEXT NOT NULL,                 -- '单选题' | '多选题' | '判断题' | '填空题' | '简答题'
    category        TEXT DEFAULT '',               -- 章节/分类
    prompt          TEXT NOT NULL,                 -- 原始题干
    stem_norm       TEXT NOT NULL,                 -- 规范化题干（保留否定词/数字/代码）
    stem_core       TEXT NOT NULL,                 -- 去装饰标点核心键
    options_json    TEXT NOT NULL DEFAULT '[]',    -- ["选项A文本", "选项B文本", ...]
    answer          TEXT NOT NULL,                 -- 规范答案（如 'A' / 'ABC' / '正确'）
    judge_value     TEXT,                          -- 'true' | 'false' | NULL
    explanation     TEXT DEFAULT '',
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_questions_bank ON questions(bank_id);
CREATE INDEX idx_questions_stem_norm ON questions(stem_norm);
CREATE INDEX idx_questions_stem_core ON questions(stem_core);

CREATE VIRTUAL TABLE questions_fts USING fts5(
    prompt, options_json, explanation,
    content='questions', content_rowid='id', tokenize='trigram'
);
-- 说明：使用 SQLite 3.34+ 内置 trigram 分词器原生支持无空格中文子串全文检索（>=3字）；
-- 查询 1~2 字超短关键词（如"闭包"）时，Repository 层自动回退至带过滤条件的 LIKE 匹配，并配同步触发器维护 FTS 索引。

-- 3. 模型供应商表（API Key 严禁入库，仅存系统钥匙串引用）
CREATE TABLE providers (
    id                TEXT PRIMARY KEY,            -- UUID 或内置预设 ID（如 'deepseek', 'qwen'）
    name              TEXT NOT NULL,
    preset_type       TEXT NOT NULL DEFAULT 'compatible', -- deepseek/qwen/zhipu/openai/gemini/anthropic/relay/compatible
    protocol          TEXT NOT NULL DEFAULT 'openai_compatible', -- openai_compatible/anthropic/gemini
    endpoint          TEXT NOT NULL,
    keyring_ref       TEXT NOT NULL,               -- 系统钥匙串 key（如 'provider:deepseek'）
    icon_key          TEXT DEFAULT 'custom',
    extra_headers_json TEXT DEFAULT '{}',
    enabled           INTEGER NOT NULL DEFAULT 1,
    sort_order        INTEGER NOT NULL DEFAULT 100,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
);

-- 4. 模型与定价表
CREATE TABLE models (
    id                      TEXT PRIMARY KEY,      -- UUID
    provider_id             TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    model_id                TEXT NOT NULL,         -- 接口实际模型名（如 'qwen3-vl-plus'）
    display_name            TEXT NOT NULL,
    supports_vision         INTEGER,               -- 1=支持, 0=不支持, NULL=待验证
    supports_reasoning      INTEGER DEFAULT 0,
    context_window          INTEGER,
    price_currency          TEXT NOT NULL DEFAULT 'USD', -- 'USD' | 'CNY'
    input_price_per_m       REAL,                  -- 每百万新增输入单价
    output_price_per_m      REAL,                  -- 每百万输出单价
    cache_read_price_per_m  REAL,                  -- 每百万缓存读单价
    cache_write_price_per_m REAL,                  -- 每百万缓存写单价
    is_custom               INTEGER NOT NULL DEFAULT 0,
    enabled                 INTEGER NOT NULL DEFAULT 1,
    last_tested_at          INTEGER,
    last_test_latency_ms    INTEGER,
    UNIQUE(provider_id, model_id)
);
CREATE INDEX idx_models_provider ON models(provider_id);

-- 5. 识题记录表（无上限持久化）
CREATE TABLE solve_records (
    id                TEXT PRIMARY KEY,            -- UUID
    created_at        INTEGER NOT NULL,            -- Unix ms
    trigger_source    TEXT NOT NULL,               -- 'crop' | 'region' | 'fullscreen' | 'auto_watch' | 'clipboard' | 'retry' | 'bridge'
    layout            TEXT NOT NULL DEFAULT 'single', -- 'single' | 'multi'
    result_source     TEXT NOT NULL,               -- 'bank' | 'model' | 'hybrid' | 'error'
    status            TEXT NOT NULL,               -- 'done' | 'error' | 'cancelled'
    screenshot_path   TEXT,                        -- 相对路径 captures/2026-12/xxx.jpg
    thumb_path        TEXT,
    image_dhash       TEXT,
    ocr_text          TEXT DEFAULT '',
    qtype             TEXT DEFAULT '',
    question_text     TEXT DEFAULT '',             -- 识别出的题干与选项原文
    options_json      TEXT DEFAULT '[]',
    answer            TEXT DEFAULT '',
    reason            TEXT DEFAULT '',
    raw_output        TEXT DEFAULT '',
    bank_hits_json    TEXT DEFAULT '[]',           -- 命中的 [{bankId, bankName, questionId, reordered}]
    display_model     TEXT DEFAULT '',             -- '本地题库' / 'qwen3-vl-plus' / '题库+qwen3-vl-plus'
    used_backup       INTEGER NOT NULL DEFAULT 0,
    total_duration_ms INTEGER NOT NULL DEFAULT 0,
    is_favorite       INTEGER NOT NULL DEFAULT 0,
    is_wrong          INTEGER NOT NULL DEFAULT 0,
    mastery_status    TEXT NOT NULL DEFAULT 'unreviewed', -- 'unreviewed' | 'reviewing' | 'mastered'
    user_note         TEXT DEFAULT ''
);
CREATE INDEX idx_solve_created ON solve_records(created_at DESC);
CREATE INDEX idx_solve_filters ON solve_records(result_source, is_wrong, is_favorite, created_at DESC);

CREATE VIRTUAL TABLE solve_records_fts USING fts5(
    question_text, answer, reason, ocr_text, user_note,
    content='solve_records', content_rowid='rowid', tokenize='trigram'
);

-- 6. 模型 API 请求日志与 Token 遥测主表（驱动 CC Switch 风格面板）
CREATE TABLE api_request_logs (
    id                    TEXT PRIMARY KEY,        -- UUID
    solve_record_id       TEXT REFERENCES solve_records(id) ON DELETE SET NULL,
    created_at            INTEGER NOT NULL,        -- 请求发起 Unix ms
    local_date            TEXT NOT NULL,           -- 'YYYY-MM-DD' 本地自然日，便于按天聚合
    scenario              TEXT NOT NULL,           -- 'crop' | 'region' | 'auto_watch' | 'retry' | 'vision_test'
    provider_id           TEXT NOT NULL,
    provider_name         TEXT NOT NULL,           -- 冗余快照，防删除供应商后历史断链
    model_id              TEXT NOT NULL,
    reasoning_effort      TEXT DEFAULT '',
    image_detail          TEXT DEFAULT 'auto',
    is_backup             INTEGER NOT NULL DEFAULT 0,
    status_code           INTEGER,                 -- HTTP 状态码，超时/断网记 0
    status                TEXT NOT NULL,           -- 'ok' | 'http_error' | 'timeout' | 'aborted' | 'param_retry'
    uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens    INTEGER NOT NULL DEFAULT 0,
    output_tokens         INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens      INTEGER NOT NULL DEFAULT 0,
    total_tokens          INTEGER NOT NULL DEFAULT 0,
    usage_source          TEXT NOT NULL DEFAULT 'exact', -- 'exact' | 'estimated' | 'none'
    cost_usd              REAL,                    -- NULL 表示未定价
    cost_cny              REAL,
    fx_rate_usd_cny       REAL NOT NULL DEFAULT 7.20,
    ttft_ms               INTEGER,                 -- 首字延迟
    reasoning_ms          INTEGER,                 -- 思考阶段耗时
    total_ms              INTEGER NOT NULL DEFAULT 0,
    tokens_per_sec        REAL,                    -- 生成速度
    error_message         TEXT DEFAULT ''
);
CREATE INDEX idx_logs_created ON api_request_logs(created_at DESC);
CREATE INDEX idx_logs_date_provider_model ON api_request_logs(local_date, provider_id, model_id);
CREATE INDEX idx_logs_status ON api_request_logs(status_code, created_at DESC);
CREATE INDEX idx_logs_solve ON api_request_logs(solve_record_id);

-- 7. 按日预聚合汇总表（保证 10 万+ 日志下统计图表与热力图 < 30ms 渲染）
CREATE TABLE daily_usage_rollups (
    local_date            TEXT NOT NULL,           -- 'YYYY-MM-DD'
    provider_id           TEXT NOT NULL,
    model_id              TEXT NOT NULL,
    scenario              TEXT NOT NULL,
    request_count         INTEGER NOT NULL DEFAULT 0,
    success_count         INTEGER NOT NULL DEFAULT 0,
    uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens     INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens    INTEGER NOT NULL DEFAULT 0,
    output_tokens         INTEGER NOT NULL DEFAULT 0,
    total_tokens          INTEGER NOT NULL DEFAULT 0,
    cost_usd              REAL NOT NULL DEFAULT 0,
    cost_cny              REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (local_date, provider_id, model_id, scenario)
);

-- 8. 考纲与提示词模板表
CREATE TABLE prompt_templates (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    is_builtin  INTEGER NOT NULL DEFAULT 0,
    content     TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- 9. 应用键值配置表（脱敏配置）
CREATE TABLE app_settings (
    key         TEXT PRIMARY KEY,
    value_json  TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- 10. 多端协同已配对客户端表（令牌仅存 SHA-256 哈希，不存明文）
CREATE TABLE paired_clients (
    id                  TEXT PRIMARY KEY,          -- UUID
    client_type         TEXT NOT NULL,             -- 'extension' | 'android' | 'mobile_web'
    name                TEXT NOT NULL,             -- 如 'Chrome (默认)' / 'Xiaomi 14'
    client_identifier   TEXT DEFAULT '',           -- 扩展 ID 或设备标识
    token_hash          TEXT NOT NULL,             -- bridge_token / device_token 的 SHA-256 哈希
    sync_mode           TEXT DEFAULT 'desktop_proxy', -- 'desktop_proxy' | 'full_offline'
    last_config_version INTEGER NOT NULL DEFAULT 0,
    last_seen_at        INTEGER,
    created_at          INTEGER NOT NULL,
    revoked_at          INTEGER                    -- 非 NULL 表示已吊销
);
CREATE INDEX idx_paired_clients_type ON paired_clients(client_type, revoked_at);
```

### 4.1 密钥安全与备份策略
- **密钥存储**：Rust `keyring` crate 写入系统原生钥匙串（Service：`com.lucid.desktop`，供应商密钥 Account：`provider:<provider_id>`，小米推送密钥 Account：`mipush:app_secret`）；前端仅接收掩码态（如 `sk-••••a9f2`）与 `hasKey: boolean`，明文仅在用户点击「查看密钥」时按需单次读取。
- **配对令牌安全**：`paired_clients` 仅存令牌 SHA-256 哈希，永不落盘明文 `bridge_token`；点击「重置口令」或「吊销授权」立即写入 `revoked_at` 并切断 SSE 连接。
- **备份文件（`.lucidbackup`）**：通过 SQLite Online Backup API 导出一致性快照，打包脱敏 `lucid.db` + 可选 `captures/`；恢复时校验 schema version 后原子替换并重载内存索引。

---

## 5. IPC 契约清单（Tauri Commands & Events）

| 命名空间 | Command / Event | 用途与返回摘要 |
| :--- | :--- | :--- |
| **识题核心** | `solve_trigger(mode, region?, forceModel?)` | 触发框选/监控区/全屏/剪贴板识题，返回 `solveId` |
| | `solve_cancel(solveId?)` | 中止在途请求或关闭自动监测时清理全部自动任务 |
| | `solve_retry(recordId, modelOverride?, effortOverride?)` | 基于原图换模型或调思考档位重识 |
| | `watch_set_region(rect)` / `watch_set_enabled(bool)` | 保存固定监控区并开关 dHash 自动监测 |
| | Event `solve:status` / `solve:chunk` / `solve:done` / `solve:error` | 向主窗与防录屏浮窗同步流式状态、正文增量与终态摘要 |
| **题库管理** | `bank_list()` / `bank_toggle_enabled(id, bool)` / `bank_delete(id)` | 题库列表、独立启停与删除（自动重建 Rust 内存倒排索引） |
| | `bank_import_preview(filePath)` / `bank_import_commit(draftId)` | 异步解析 `.xlsx`/`.csv`/`.json` 或 QuizLens `qbank.db` 并入库 |
| | `bank_query_questions(filter)` / `bank_upsert_question(payload)` | 题库检索分页、单题编辑与从识题记录一键收录 |
| **模型路由** | `provider_list()` / `provider_upsert(payload, apiKey?)` / `provider_delete(id)` | 供应商 CRUD 与钥匙串密钥写入 |
| | `provider_fetch_models(providerId)` / `model_upsert(payload)` | 自动拉取 `/models`、视觉能力标注、维护模型单价 |
| | `route_get_active()` / `route_set_active(primary, backup)` / `route_test_vision(target)` | 切换主备模型并用固定 `OK` 图实测识图与延迟 |
| **Token 面板** | `usage_get_overview(query)` | 返回 KPI、缓存占比、按天柱状图、热力图、高峰占比与集中度洞察 |
| | `usage_get_breakdown(query, groupBy)` | 返回按供应商 / 按模型聚合排行（含均速、平均 TTFT、成功率、成本） |
| | `usage_list_logs(query, cursor, limit)` | 分页/游标拉取 `api_request_logs` 明细（支持状态码、模型、日期筛选） |
| | `usage_recalculate_cost(modelId?)` | 用户补录/修改单价后异步回算历史成本与日汇总表 |
| **识题历史** | `history_list(filter, page)` / `history_get_detail(id)` | FTS5 检索与详情（含关联 `api_request_logs`） |
| | `history_update_review(id, patch)` / `history_export(filter, format)` | 更新收藏/错题/掌握度/笔记；导出 MD/JSON/CSV |
| **窗口与体检** | `window_hud_toggle()` / `window_hud_set_protection(bool)` / `window_boss_toggle()` | 控制防录屏浮窗、系统级防录屏状态与一键老板键 |
| | `health_run_check()` / `permission_open_settings(kind)` | 并发执行 5 项考前体检与直达 macOS 录屏/辅助功能设置页 |
| **插件协同** | `extension_detect_browsers()` / `extension_install_launch(browserId?)` | 探测默认与已装 Chromium 浏览器；一键解压资源并唤起商店或扩展管理/引导页 |
| | `extension_get_status()` / `extension_sync_now()` / `extension_set_sync_mode(mode)` | 查询插件在线与同步版本、触发立即推送、切换 `desktop_proxy` / `full_offline` 模式 |
| | `extension_revoke_client(id)` | 吊销指定插件配对授权并推送 `revoked` 事件 |
| **手机接收** | `receiver_toggle(enabled)` / `receiver_get_pairing()` / `receiver_rotate_token()` | 启停内置 `18765` 接收服务、获取二维码载荷与双链路 URL、一键轮换口令踢出旧设备 |
| | `receiver_list_interfaces()` / `receiver_set_interface(ip)` | 返回过滤虚拟网卡后的物理 IPv4 列表并切换二维码局域网地址 |
| | `receiver_toggle_tunnel(enabled, protocol)` / `receiver_send_test()` | 托管 Cloudflared Quick Tunnel 启停与协议切换；向手机/手环发送测试推送 |
| | `receiver_save_mipush(payload, appSecret?)` | 保存 MiPush 参数（`AppSecret` 加密写入钥匙串 `mipush:app_secret`） |
| | Event `bridge:status_changed` / `bridge:handshake_done` | 实时同步插件在线态、安装握手完成与模型首同步结果 |
| | Event `receiver:pairing_updated` / `receiver:clients_changed` | 隧道 URL 变化、网卡切换或手机上下线时实时刷新界面二维码与设备数 |

---

## 6. 现有仓库代码复用与迁移清单

在不破坏用户现有 [apps/extension/](../apps/extension/)（原 `chrome-extension/`）并完整承接历史 `anti-record-receiver/`（已收编进桌面端并从工作区移除，存于 Git 历史）能力的前提下，精确界定每份现有源码的处置方式：

| 现有文件 | 行数 | 处置方式 | 具体落地方案 |
| :--- | :---: | :--- | :--- |
| `chrome-extension/question-bank-matcher.js` | 583 | **核心复用 + Rust 对齐** | 抽取至 `packages/shared-core/src/matcher.ts`；同步用 Rust 编写对等内核并通过同一套单元测试验证换序、判断题映射与多题合并 100% 一致 |
| `chrome-extension/model-providers.js` | 202 | **核心复用 + 扩展** | 迁入 `packages/shared-core/src/providers.ts` 并在 Rust `llm/providers.rs` 对齐其预设、URL 规范化、`visionCapability`、`reasoningFor` 与 `requestBody` |
| `chrome-extension/question-bank/import-worker.js` | 197 | **核心复用 + 扩展** | 复用表头探测、无选项判断题解析、校验报错与 SHA-256 指纹逻辑，扩展支持 `.csv`/`.json` 与可选「解析/分类」列 |
| `chrome-extension/background.js`（提示词、答案解析与容灾策略） | 2,113 | **逻辑抽取移植** | 移植 `FRONTEND_CALIBRATION`、`GENERAL_CALIBRATION`、`TRUNCATION_GUARD`、`buildSystemPrompt`、`parseAnswerSummary`、`normalizeNumberedAnswers`、`isParamRejectError` 与 `TEST_IMAGE_DATA_URL` 至 Rust 核心引擎；流式请求升级增加 `include_usage` 与遥测落库 |
| `chrome-extension/shortcuts.js` | 82 | **逻辑复用** | 复用平台键名映射、快捷键格式化与输入法 `isComposing` 过滤逻辑 |
| `anti-record-receiver/mac_receiver.swift` | 1,566 | **原生参数 1:1 迁移** | 复用 `StealthPanel` 窗口掩码、`sharingType = .none`、`collectionBehavior`、4 档透明度、3 档字号、防乱序 `requestId/startedAt` 状态机与本地 18766 桥接协议规范 |
| `anti-record-receiver/phone_receiver.py` & `mi_push.py` | 2,825 | **P0 原生收编（后归档 `legacy/`）** | 用 Rust `axum` + `reqwest` 原生重写 `18765` 端口 SSE/长轮询推送（**100% 协议兼容既有 v2.5 APK**）、物理网卡过滤、Cloudflared 隧道托管与 MiPush 客户端，直接嵌入桌面端免装 Python 免开终端 |
| `chrome-extension/content.js` & `bookmark-output.js` & `popup.*` | 6,441 | **保留通道 + 增量桥接（后迁入 `apps/extension/`）** | 完整保留浏览器 DOM 注入、通道 B 角标、通道 D 书签栏与页面鼠标保活；增量新增 `desktop-bridge.js` 与弹窗桌面连接徽章，实现模型/考纲自动同步、`desktop_proxy` 代理识题统一记账及一键引导安装 |

---

## 7. 目标仓库目录结构规划（标准多端 Monorepo 分层与平滑迁移指南）

采用**标准多端 Monorepo 分层架构**，将「多端应用（`apps/`）、共享内核与协议契约（`packages/`）、构建编排脚本（`scripts/`）、示例数据（`fixtures/`）、对外发布包（`releases/`）、历史遗留脚本（`legacy/`）」彻底解耦，作为后续研发基线：

```text
exam-assistant/
├── apps/
│   ├── desktop/                       # [中枢桌面端] 知微 · Lucid Desktop (Tauri v2)
│   │   ├── package.json
│   │   ├── vite.config.ts
│   │   ├── index.html                 # 主控台入口
│   │   ├── hud.html                   # 独立防录屏浮窗入口
│   │   ├── crop.html                  # 跨屏透明框选叠加层入口
│   │   ├── mock-exam.html             # 内置模拟考场演练沙盒
│   │   ├── src/
│   │   │   ├── styles/                # tokens.css (Liquid Glass × Codex 双主题)
│   │   │   ├── stores/                # Zustand 状态管理
│   │   │   ├── lib/                   # Typed Tauri IPC 封装
│   │   │   ├── components/            # 通用玻璃壳层组件、快捷键录制器、权限引导
│   │   │   └── features/
│   │   │       ├── workspace/         # 识题工作台
│   │   │       ├── history/           # 识题记录与错题复盘
│   │   │       ├── banks/             # 题库管理、多格式导入与刷题模式
│   │   │       ├── models/            # 供应商、模型池、主备容灾与单价表
│   │   │       ├── usage/             # CC Switch + 热力图双视角 Token 面板
│   │   │       ├── connect/           # [新增] 多端协同中心（插件一键安装同步 + 安卓扫码直连）
│   │   │       ├── settings/          # 浮窗、快捷键、考纲、迁移与备份
│   │   │       └── hud/               # 独立防录屏浮窗 UI
│   │   └── src-tauri/
│   │       ├── Cargo.toml
│   │       ├── tauri.conf.json
│   │       ├── resources/             # [新增] 内置打包的扩展产物与可选 Android APK（由 scripts 同步）
│   │       └── src/
│   │           ├── main.rs / lib.rs
│   │           ├── db/                # SQLite 迁移、Repository、FTS5、Rollup、paired_clients
│   │           ├── vault/             # Keyring 安全存储（供应商 Key + mipush:app_secret）
│   │           ├── window/            # macOS NSPanel / Windows Affinity / BossKey / Tray
│   │           ├── capture/           # xcap 截屏、DPI 校正、JPEG 压缩、dHash 监测
│   │           ├── ocr/               # Vision.framework / WinRT OCR / 可选 ONNX
│   │           ├── matcher/           # Rust 本地题库高速匹配与 OCR 容错引擎
│   │           ├── llm/               # 多厂商 SSE 流式客户端、容灾与 Usage 遥测
│   │           ├── bridge/            # [新增] 18766 插件双向桥接、配置同步、安装引导页与浏览器唤起
│   │           ├── receiver/          # 18765 免终端安卓接收服务、网卡过滤、Cloudflared 与 MiPush
│   │           └── commands/          # 全部 #[tauri::command] 导出
│   ├── extension/                     # [浏览器端] Chrome / Edge 扩展（原 chrome-extension/）
│   │   ├── manifest.json
│   │   ├── desktop-bridge.js          # [新增] 对接 18766 配置同步、SSE 与代理识题
│   │   ├── background.js / content.js / bookmark-output.js / popup.*
│   │   └── question-bank/
│   └── android/                       # [移动端] Android 工程预留位与统一前端资源
│       ├── web/                       # [规划] 提取自 v2.5 assets/public/，供 APK 与 18765 Mobile Web 共用
│       └── README.md                  # 当前复用 releases/exam-assistant-v2.5-android-debug.apk
├── packages/
│   ├── shared-core/                   # 跨端共享纯 TS 核心算法 + Golden Tests
│   │   ├── src/                       # matcher / providers / answer-parser / usage-metrics / pricing-presets
│   │   └── tests/                     # TS 与 Rust 双端共享 JSON 测试用例
│   └── protocol/                      # [新增] 三端共享协议契约（单一事实源）
│       ├── bridge-18766.schema.json   # 插件桥接、配对与配置同步载荷 Schema
│       ├── receiver-18765.schema.json # 安卓 APK / Web 配对二维码与 SSE 事件契约
│       └── src/index.ts               # TS 类型导出（供桌面前端、扩展与未来安卓端参考）
├── scripts/                           # [新增] 跨端自动化构建与编排脚本
│   ├── sync-bundle-assets.mjs         # 将 apps/extension/ 与 APK 同步进 desktop src-tauri/resources/
│   ├── pack-extension.mjs             # 打包浏览器扩展发布 ZIP 至 releases/
│   └── repack-android-apk.mjs         # [规划] 将 apps/android/web/ 重打包并签名生成新版 APK（可选）
├── releases/                          # 对外发布成品（APK / 扩展 ZIP / 桌面 DMG·NSIS）
├── prompt/                            # 00–07 产品 / UI 设计 / 技术 / 台账 / 验收 / ADR / SOP 文档
│   ├── 01-PRD-需求文档.md
│   ├── 02-Design-设计文档.md
│   └── 03-Tech-开发文档.md
├── package.json
├── pnpm-workspace.yaml
├── .gitignore
└── README.md
```

### 7.1 架构分层设计原则
1. **多端平权归位**：所有面向最终用户的运行端统一收敛于 `apps/`，告别根目录混放。
2. **协议单一事实源**：`18765` 与 `18766` 的消息结构、枚举、二维码编码规则沉淀在 `packages/protocol/`，避免桌面端、扩展与安卓端各写一套导致字段漂移。
3. **产物与源码分离**：`apps/desktop/src-tauri/resources/` 为构建同步目录（不手工改写），统一通过 `scripts/sync-bundle-assets.mjs` 从 `apps/extension/` 与 `releases/` 拉取；测试 `.xlsx` 归入 `fixtures/`。
4. **旧脚本彻底退场**：原终端 Python/Swift 接收脚本已被桌面端 Rust 引擎完全替代并从工作区移除（保留于 Git 历史可追溯），避免与主干混杂或被误用。
5. **平滑演进零破坏**：在确认所有并行开发任务空闲且初始化 Git 基线前，允许暂保当前 `desktop/`、`chrome-extension/` 根目录布局开发，收口阶段再统一迁移。

### 7.2 现状 → 标准 Monorepo 迁移记录（已完成目录归位与路径对照）

**精确路径映射表**：

| 现状路径 | 目标路径 | 备注 |
| :--- | :--- | :--- |
| `desktop/` | `apps/desktop/` | 同步更新 `.gitignore`、`pnpm-workspace.yaml` 与根 `package.json` 脚本 |
| `chrome-extension/` | `apps/extension/` | 迁完需在已安装 Chrome 的扩展页重新「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」）指向新路径 |
| `anti-record-receiver/` | *(已收编移除)* | 能力已全部由 `apps/desktop/src-tauri/` 原生替代，历史归档存于 Git 记录 |
| `研发类劳务人员入场安全考试题库 - 附答案.xlsx` | `fixtures/question-banks/` | 与源码根解耦 |
| *(新建)* | `apps/android/` · `packages/protocol/` · `scripts/` | 补齐预留位、跨端协议契约与资源同步脚本 |

**关键根配置联动更新**：
- `pnpm-workspace.yaml`：`packages: ["apps/desktop", "packages/*"]`（若后续为 `apps/extension` 引入构建工具链再加入 `"apps/extension"`）；
- `.gitignore`：`desktop/dist/` → `apps/desktop/dist/`、`desktop/src-tauri/target/` → `apps/desktop/src-tauri/target/`，并新增 `apps/desktop/src-tauri/resources/`（或按构建策略决定是否忽略）；
- 根 `package.json`：新增 `sync:assets`（调用 `scripts/sync-bundle-assets.mjs`）、`pack:extension` 脚本，`build:desktop` 串联 `pnpm sync:assets`。

**迁移前 3 步安全检查清单**：
1. **先建 Git 基线**：在根目录执行 `git init && git add . && git commit -m "chore: snapshot before monorepo migration"`，确保目录迁移 100% 可回滚；
2. **确认无并行写入**：暂停其他正在读写 `desktop/` 或运行 `tauri dev` / `cargo` 的会话，防止移动目录中断编译；
3. **重指本地已加载扩展**：迁移后打开 `chrome://extensions`（Edge 为 `edge://extensions`）重新指向 `apps/extension/`（注：如希望浏览器内原 IndexedDB 题库无缝保留，请先导出备份或暂留原加载方式过渡）。

---

## 8. 分阶段开发里程碑（Milestone）与验收标准

按「**先骨架与数据底座 → 再题库与模型核心 → 再跨平台截屏/防录屏识题闭环 → 再 CC Switch 级用量面板 → 再三端零终端协同（插件 & 安卓 APK）→ 最后演练沙盒、结构收口与双端发版**」分 7 个里程碑推进：

| 阶段 | 里程碑目标 | 核心交付模块 | 验收标准（Definition of Done） |
| :--- | :--- | :--- | :--- |
| **M1** | **桌面骨架、玻璃视觉与数据底座** | Tauri v2 多窗口脚手架、Liquid Glass × Codex 双主题 Design Tokens（跟随系统/浅/深）、SQLite 完整 Schema 与迁移、`keyring` 密钥库、系统托盘与全局热键骨架 | 1. macOS & Windows 均可构建启动，冷启动 < 1.5s；<br/>2. 切换系统深浅色时主窗与毛玻璃材质实时响应；<br/>3. 单元测试通过 SQLite 建表、FTS5 检索与钥匙串存取。 |
| **M2** | **题库中心与严格匹配内核** | `packages/shared-core` 迁移、Excel/CSV/JSON 导入校验向导、多题库独立启停与编辑、Rust 高速匹配引擎 + Golden Tests | 1. 兼容导入原扩展标准 `.xlsx`（含无选项判断题与错误行提示）；<br/>2. 停用某题库后匹配索引立即剔除；<br/>3. 换序重映射、判断题映射、多题合并、冲突回退全部通过 TS/Rust 双端 Golden Tests。 |
| **M3** | **模型中心、流式容灾与 Token 遥测采集** | 供应商/自定义模型 CRUD、`/models` 自动拉取与视觉标识、主备容灾与参数降级、SSE 流式调用 + `usage`/TTFT/tok/s 精准入库、考前一键体检 | 1. 自由添加自定义供应商并跑通固定 `OK` 识图测速；<br/>2. 模拟主线超时/429 自动无感切备线，且 `api_request_logs` 准确记下两条日志；<br/>3. 主流厂商流式调用正确拆分未缓存输入/缓存命中/输出与成本。 |
| **M4** | **桌面识题闭环、防录屏浮窗与记录中心** | 跨屏框选遮罩、固定监控区、macOS Vision / WinRT 原生 OCR、三级识题流水线、双端非激活防录屏 HUD、一键老板键、识题记录与复盘导出 | 1. macOS（QuickTime/OBS/会议共享）与 Windows（OBS/会议共享）实测防录屏浮窗不可见，点击浮窗内全部按钮不抢占前台窗口焦点；<br/>2. 题库命中端到端 ≤ 350ms 且消耗 0 Token；未命中自动转 VLM 并支持部分命中合并；<br/>3. 识题记录完整留存原图、题目、答案、解析并可 FTS5 检索与导出 MD/JSON/CSV。 |
| **M5** | **CC Switch × 热力图 Token 用量面板** | 4 联 KPI 卡片、缓存占比条、按天柱状图、Token 活动热力图与高峰时间轴、集中度洞察、供应商/模型汇总、虚拟滚动请求日志表与单价回算 | 1. 造 5 万条模拟日志压测，面板首屏渲染 ≤ 300ms、日志表滚动 60fps；<br/>2. 点击柱状图/热力图日期可联动筛选下方日志，点击日志行可直达对应识题记录；<br/>3. 浅/深双主题下视觉密度、对齐与可读性达到设计文档标准。 |
| **M6** | **多端零终端协同（插件一键安装同步 & 安卓扫码直连 & APK 改版）** | `18766` 插件桥接与配置同步 SSE、双同步模式（`desktop_proxy`/`full_offline`）、浏览器探测与双轨安装引导、`desktop-bridge.js`、内置免终端 `18765` 接收服务（矢量二维码/APK 下载/物理网卡过滤/Cloudflared/MiPush 钥匙串）、`apps/android/web/` 与 APK Apple Liquid Glass × Codex 样式改版 | 1. 点击「安装插件」自动拉起默认 Chromium 浏览器（非 Chromium 降级选择已装浏览器），安装后自动握手变绿；<br/>2. 桌面端切换主备模型后，插件 1s 内自动同步且代理模式不泄露 API Key、消耗统一计入桌面 Token 面板；<br/>3. 零 Python 零终端直接用安卓 APK 扫码配对并收到推送，且 `390×844` 深浅双主题下样式与原生插件/通知全部回归通过。 |
| **M7** | **演练沙盒、Monorepo 收口与双端打包签名** | 自动监测（dHash）、内置模拟考场演练窗、首次引导与权限跳转、旧扩展 JSON / QuizLens `qbank.db` 导入、可选 PP-OCRv6 插件、按第 7.2 节收口标准 Monorepo 结构、双端打包签名 | 1. 在模拟考场演练窗中实测自动监测与框选识题全通；<br/>2. 成功导入旧版扩展配置和 QuizLens `qbank.db`；<br/>3. 完成标准 Monorepo 结构归位，输出 macOS Universal `.dmg`（签名+公证就绪）与 Windows `.exe`/`.msi`（NSIS/WiX），基础包体 ≤ 30 MB。 |

---

## 9. 双端打包、权限声明与测试矩阵

- **macOS 打包与权限**：
  - 产物：Universal Binary（`aarch64-apple-darwin` + `x86_64-apple-darwin`）`.dmg`。
  - `Info.plist` 必含：`NSScreenCaptureUsageDescription`（屏幕识题）、`NSAppleEventsUsageDescription`（一键跳转系统屏幕录制设置页）、`NSRequiresAquaSystemAppearance = false`（完整深浅色支持）。
  - 注意：`Developer ID Application` 签名与 Apple Notarization 完成后，macOS 屏幕录制权限在版本小升级间才不会频繁失效。
- **Windows 打包与权限**：
  - 产物：NSIS 安装包（`x64` 为主，兼顾 `arm64`），内嵌 WebView2 Bootstrapper 保证 Win10 裸机开箱即用；声明 `PerMonitorV2` DPI Awareness，确保多屏混合缩放不模糊。
- **双端验收必测矩阵**：
  1. **防录屏专项**：macOS QuickTime / OBS / 腾讯会议共享整个桌面；Windows 11/10（2004+）OBS Window/Display Capture / Teams 共享桌面。
  2. **不抢焦点专项**：浏览器打开含 `window.onblur` / `visibilitychange` 监控的测试页，点击浮窗复制、展开解析、切换透明度与翻看历史，验证目标网页触发 `0` 次失焦事件。
  3. **多屏 DPI 专项**：主屏 200% + 副屏 100% 跨屏框选与拔插外接屏窗口坐标归位。
  4. **高数据量专项**：导入 2 万道题库 + 5 万条请求日志，验证启动、搜索、匹配、图表与滚动性能。
  5. **三端协同专项**：在默认 Chrome/Edge 与默认 Safari 降级场景分别实测「一键安装插件」流程；桌面端切换主/备模型与考纲后验证插件 ≤ 1s 自动同步且 `desktop_proxy` 模式下浏览器存储零明文 API Key；免开终端直接用安卓 APK 扫码配对并验证实时推送与口令重置踢出；在 `390×844` 视口（深/浅双主题）与实机验证改版后的 APK/Mobile Web 排版、长题干滚动、扫码、前台通知与 MiPush 零回归；用普通网页脚本请求 `127.0.0.1:18766/bridge/config` 验证被 `Origin`/令牌校验严格拒绝。
