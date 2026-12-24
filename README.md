# 知微 · Lucid

- [`apps/desktop/`](apps/desktop/) 保存跨平台桌面客户端（Tauri v2，本地中枢端：内置 `18765` 手机服务与 `18766` 插件桥接）。
- [`apps/extension/`](apps/extension/) 保存 Chrome / Microsoft Edge 扩展源码（原 `chrome-extension/`），macOS 和 Windows 共用。
- [`apps/android/`](apps/android/) 为 Android 移动端预留目录（现阶段直接复用发布包 APK）。
- [`packages/shared-core/`](packages/shared-core/) 与 [`packages/protocol/`](packages/protocol/) 保存跨端共享核心算法与 `18765` / `18766` 协议契约。
- [`scripts/`](scripts/) 保存资源同步（`sync-bundle-assets.mjs`）与扩展打包（`pack-extension.mjs`）脚本。
- [`fixtures/question-banks/`](fixtures/question-banks/) 收纳开发与测试示例 `.xlsx` 题库。
- [`legacy/anti-record-receiver/`](legacy/anti-record-receiver/) 归档旧版电脑接收端源码和两端终端启动脚本（原 `anti-record-receiver/`，只读参考）。
- [`prompt/`](prompt/) 保存产品 PRD、UI 设计与技术架构文档。
- [`releases/`](releases/) 收录 [浏览器扩展 2.5](releases/chrome-extension-v2.5.zip) 和 [Android 接收端 2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)。

## 安装浏览器扩展（Chrome / Microsoft Edge / Brave / Opera / Vivaldi）

1. 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）并开启开发者模式，选择「加载已解压的扩展程序」，指向项目里的 `apps/extension`。在另一台电脑上可先把 ZIP 解压，再选择包含 `manifest.json` 的扩展目录。
2. 更新前可在旧版导出配置，再到新版导入。如果 Chrome 已经从当前源码目录加载，点「重新加载」并刷新页面。
3. 在「模型与容灾」选择 DeepSeek、阿里云百炼、智谱或自定义兼容接口。填写 API Key 后用「测试主线」或「测试备用线路」验证识图。备用接口与主线不同源时单独填写 Key。

## 题库复习

1. 点击扩展弹窗顶部的「题库」，在新标签页点击「导入 Excel」，选择电脑上的 `.xlsx` 文件。
2. 第一条非空行应包含「序号、题型、题目、选项A、选项B、选项C、选项D、答案」。列顺序、工作表名和文件名可以调整。题型填写「单选题」「多选题」或「判断题」。判断题既支持选项 A/B 填「对/错」且答案填 `A`/`B`，也支持选项 A–D 全部留空且答案直接填「正确/错误」。答案填写选项字母如 `A`、`ABC`、`ABCD` 或判断题「正确/错误」。
3. 核对预览中的题库名称、题型数量和校验详情后点击「确认导入」。如果有异常，可根据工作表、行号和字段修正原文件，也可以选择「仅导入有效题目」。重复导入相同内容会保留原题库；选中指定题库后可通过「删除所选题库」清理旧版题库。导入或删除题库会自动刷新匹配索引并清空各标签页旧识题缓存。
4. 识题时默认优先检索本地题库：严格核对题型、题干与选项内容（仅忽略题号、空白、全半角与句末标点，保留否定词与数字），选项换序自动重映射字母，判断题按页面实际选项映射而不默认 `A=正确`；同屏多题支持逐题匹配并按页面题号合并结果（部分命中时仅未命中题回退模型，命中题强制采用题库答案）；未命中、匹配不确定或多题库答案冲突时自动回退至模型作答。
5. 按题干关键词、题型或题库筛选。点开题目查看选项，再点击「查看答案」。题库存储在当前浏览器配置中，重启后仍可离线查看。升级时保留同一扩展安装目录并点击「重新加载」，以继续访问原题库。

## 结果显示与快捷键

- 扩展弹窗顶部常驻「**自动识别**」总开关（默认关闭）。关闭后切换页面、切换标签页、刷新或浏览其他网站都不会触发自动识别，并立即中止尚未完成的自动识别任务；手动识题（弹窗「立即识题 / 框选识题」、快捷键、双击修饰键与浮窗按钮）仍可正常使用。
- 打开「插件内显示结果」后，可在扩展弹窗查看最新答案，并**支持多选显示通道（例如同时开启通道 C 页内浮窗与通道 D 书签栏）**。通道 B 使用图标角标，通道 C 使用页内浮窗，通道 D 使用浏览器书签栏 / Edge 收藏夹栏。共享整个屏幕时，这些内容都可能入镜。
- 使用通道 D 时，答案会直接追加在自定义名称后面（单题如 `Web课程A`，多题如 `Web课程1A 2C`，去掉拼接时的 `-` 和 `:` 并保留原名称已有符号与多题空格）；切题、按老板键或关闭通道 D 时自动恢复原名。弹窗内支持直接新建书签文件夹、重命名文件夹与文件夹内书签，并可选任意书签或文件夹作为答案展示位。启用浏览器书签同步时，书签名称也可能同步到其他设备。
- Windows 默认用 `Alt+Shift+1/2/3/4`，macOS 默认用 `Option+Shift+1/2/3/4`，依次触发识题、框选、清屏或恢复、切换显示模式；页内默认用 `Option+5`（Windows `Alt+5`）切换「自动识别」，`Option+6`（`Alt+6`）一键开启/关闭「通道 B 图标角标」，`Option+7`（`Alt+7`）切换「工具栏图标透明隐身/显示」（因 Chrome/Edge 禁止扩展通过 API 取消固定图标，隐身模式采用全透明图标并清除角标/标题实现视觉隐藏，如需彻底移除占位请在拼图菜单手动取消固定）。全部键位均可在「考纲与快捷键」或浏览器扩展快捷键页自定义。
- 同屏多题按题号汇总。「识题历史」可查看最近 200 条结果，支持一键清空及导出 Markdown 或 JSON。

## 手机配对与接收

1. 在运行 Chrome 的电脑上准备 Python 3.9 或更新版本。Mac 双击 `legacy/anti-record-receiver/启动手机接收端.command`，Windows 双击 `legacy/anti-record-receiver/start-receiver-windows.cmd`。
2. 在 Android 安装 [2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)（与旧版使用同一调试签名证书，可直接覆盖安装并保留原配对与通知设置）。从 App 的「设置 → 连接电脑」扫码或粘贴终端中的配对 JSON。在手机或电脑浏览器打开配对链接同样可使用接收端内置的自适应 Web App（均支持实时接收、识题历史检索与一键清空、字号/深浅主题/内容模式设置，以及与插件同步的「自动识别」状态展示）。
3. 在 Chrome 扩展打开「手机 App 推送」，保留地址 `http://127.0.0.1:18765/answer`，点击「测试推送」。在前台 App 查看测试结果。

需要在不同网络上配对时，在电脑上安装 `cloudflared` 并加入 PATH。接收端启动后会打印可用的公网配对地址。Quick Tunnel 域名重启后会变化，届时用新二维码重新配对。设置 `RECEIVER_NO_TUNNEL=1` 可以只用局域网；若网络限制 UDP 7844，可设置 `RECEIVER_TUNNEL_PROTOCOL=http2` 改用 TCP 7844。配对链接含访问口令，请只发给需要访问的设备。

本目录的手机交付物为 APK。重新构建 Android、iOS 或 PWA 需要另外取得完整手机端源码。

## Mac 原生防录屏窗（macOS）

1. **自动拉起（推荐，一次性注册）**：双击运行一次 `legacy/anti-record-receiver/安装Mac原生窗自动拉起.command`（会在非 TCC 受限目录 `~/Library/Application Support/ExamAssistantMacWindow/` 安装已编译运行时，并向 Chrome / Edge / Brave / Vivaldi / Chromium 写入官方 Native Messaging 配置）。之后回到扩展管理页点一次「重新加载」，每次在扩展弹窗「考场与防录屏」中开启「**Mac 原生窗**」即会自动启动，关闭开关即自动退出，无需再手动开终端；重启浏览器后点击「考前一键体检」或触发识题也会自动拉起。
2. **手动启动（备选）**：也可以直接双击 `legacy/anti-record-receiver/启动Mac原生窗.command` 手动运行。
3. 程序仅监听本机回环 `http://127.0.0.1:18766`（`/answer`、`/status`、`/window`、`/quit`、`/health`），校验本机 Host 与扩展 Origin，拒绝跨站网页与代理请求。
4. 浮窗采用非激活置顶面板（`NSPanel`，点击、拖动与切历史均不抢占浏览器焦点，不触发网页切屏检测）并默认开启系统级防录屏保护（`NSWindow.sharingType = .none`，从标准系统录屏与屏幕共享接口中排除）；支持纯答案/含解析切换、按需展开解析、三档字号、四档透明度、一键复制、历史翻看以及右上角菜单栏显隐/清屏/退出。

## 安卓原生通知

在 APK 中「连接电脑」后打开「安卓原生通知」，授予通知权限。App 用安卓前台服务后台接收结果，在通知栏保留一个可停止服务的入口。锁屏时通知正文受手机系统设置控制。Android 15 及以上对 `dataSync` 前台服务有后台时长限制，系统停止服务后可回 App 重新开启。测试使用一题新的正式结果，手环同步此通道时在小米运动健康里勾选「考题实时接收」。

## 小米 14 系统通知与手环 9 Pro

1. 在[小米推送运营平台](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1542)创建 Android 应用 `com.examassistant.receiver`，按实际场景配置通知类别。默认通道有单设备每日限额。小米审核通过的类别可填写 `MIPUSH_CHANNEL_ID`。如果该类别要求模板，请配置 `MIPUSH_TEMPLATE_ID`，在模板正文使用一个名为 `result` 的变量。类别和模板要求详见[小米消息限制](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=1656)与[模板接入说明](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2314)。
2. 在小米 14 安装 [Android 调试版 2.5 APK](releases/exam-assistant-v2.5-android-debug.apk)。打开「设置」→「安卓后台与系统通知」→「小米系统通知」，填写后台的 AppID、AppKey，点击「注册通知」并允许系统通知。注册完成后点击「复制 RegID」。
3. 把 `MIPUSH_APP_SECRET` 和 `MIPUSH_REG_ID` 设在**运行电脑接收端**的终端会话中。可选变量是 `MIPUSH_CHANNEL_ID` 和 `MIPUSH_TEMPLATE_ID`。保持 AppSecret 仅用于电脑，避免写入仓库、APK 或聊天。Mac 与 Windows PowerShell 都需要在同一终端设置后运行启动命令。

   ```zsh
   read -rs 'MIPUSH_APP_SECRET?AppSecret: '; echo
   read -rs 'MIPUSH_REG_ID?RegID: '; echo
   export MIPUSH_APP_SECRET MIPUSH_REG_ID
   bash legacy/anti-record-receiver/启动手机接收端.command
   ```

   上面的命令面向 macOS 默认的 zsh。Windows PowerShell 可用下列命令，变量仅在当前会话生效。

   ```powershell
   $env:MIPUSH_APP_SECRET = (Get-Credential -UserName 'MiPush' -Message '输入 AppSecret').GetNetworkCredential().Password
   $env:MIPUSH_REG_ID = Read-Host '输入 RegID'
   .\legacy\anti-record-receiver\start-receiver-windows.cmd
   ```

4. 在小米 14 的系统设置允许「考题实时接收」发通知和锁屏通知。打开「小米运动健康」→「设备」→「小米手环 9 Pro」→「消息通知」，授权小米运动健康读取通知并选中「考题实时接收」。验收时保持蓝牙连接，按需关闭「仅在手机锁屏时通知」或只在锁屏状态测试。
5. 在扩展里点「测试推送」。手机系统通知正文应显示 `C · 测试编号`，手环消息中核对同一编号。手机端也可以点开通知回到 App 查看完整结果。网页版及 iOS 封装可继续前台接收，小米系统通知入口出现在 Android 原生 App。

系统通知只带简短答案，最多 64 个字符，测试通知附编号。电脑终端出现 `result=accepted` 表示小米平台受理。用手机通知中心和手环正文确认展示。若平台拒绝，先按终端的代码核对包名、RegID、通知类别及剩余配额。锁屏验收可先按 Home 将 App 切后台，另行记录手动强行停止后的表现。
