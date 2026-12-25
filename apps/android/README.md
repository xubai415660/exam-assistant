# apps/android（移动端预留位）

本目录为 **知微 · Lucid Android** 源码与原生工程的预留位置。

## 当前交付形态

- 现阶段直接使用安卓基座包：[`base/exam-assistant-v2.5-android-debug.apk`](base/exam-assistant-v2.5-android-debug.apk)（新版预览 APK 由 `scripts/repack-android-apk.mjs` 基于此基座与 `web/` 重打包生成）。
- 桌面端内置的 `18765` HTTP/SSE 接收服务将通过 [`../../packages/protocol/`](../../packages/protocol/) 定义的契约，100% 兼容该 v2.5 APK 直接扫码配对（免装 Python、免开终端）。

## 配对协议速查

- 二维码格式：`{target}/?token={token}#pair={base64url_nopad(json({lanUrl,publicUrl,token}))}`
- 读取与订阅：`GET /api/state`、`GET /latest`、`GET /api/meta`、`GET /api/stream`（SSE：`state` / `meta` / `update` / `heartbeat`）
- 清空历史：`POST /api/history/clear`
- 鉴权方式：查询参数 `?token=<token>` 或请求头 `X-Token`
