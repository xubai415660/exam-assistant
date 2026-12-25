import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import { applyDocumentTheme, watchSystemTheme } from "./lib/theme";

interface MockQuestion {
  id: number;
  qtype: string;
  tag: string;
  inSampleBank: boolean;
  stem: string;
  options: Array<{ letter: string; text: string }>;
  refAnswer: string;
}

const MOCK_QUESTIONS: MockQuestion[] = [
  {
    id: 1,
    qtype: "单选题",
    tag: "配套示例题库 · 0 Token 命中",
    inSampleBank: true,
    stem: "在 SQLite 数据库开启 WAL（Write-Ahead Logging）模式后，下列哪项特性最符合其并发读写行为？",
    options: [
      { letter: "A", text: "读操作与写操作可以并发执行，互不阻塞" },
      { letter: "B", text: "任何时候都只能允许单一读连接访问数据库" },
      { letter: "C", text: "写入操作不再需要落盘，进程崩溃后会丢失已提交事务" },
      { letter: "D", text: "开启 WAL 模式会自动禁用外键约束检查" }
    ],
    refAnswer: "A"
  },
  {
    id: 2,
    qtype: "多选题",
    tag: "配套示例题库 · 多选验证",
    inSampleBank: true,
    stem: "本地 127.0.0.1 桥接服务为防止任意网页跨站窃取敏感配置，应当同时落实以下哪些防护措施？",
    options: [
      { letter: "A", text: "严格校验 Host 白名单并拒绝一切代理转发头" },
      { letter: "B", text: "校验 Origin 仅放行受信任的浏览器扩展协议前缀" },
      { letter: "C", text: "使用一次性配对码换取持久令牌且仅落盘令牌哈希" },
      { letter: "D", text: "在所有接口响应头设置 Access-Control-Allow-Origin: * 并附带明文密钥" }
    ],
    refAnswer: "ABC"
  },
  {
    id: 3,
    qtype: "判断题",
    tag: "配套示例题库 · 否定词严格匹配",
    inSampleBank: true,
    stem: "在 JavaScript 中，使用 const 声明对象引用后，该对象内部的属性值绝对无法被修改。",
    options: [
      { letter: "A", text: "正确" },
      { letter: "B", text: "错误" }
    ],
    refAnswer: "错误"
  },
  {
    id: 4,
    qtype: "单选题",
    tag: "配套示例题库 · 换题测 dHash 自动监测",
    inSampleBank: true,
    stem: "在 HTTP/2 协议中，实现单条 TCP 连接上多请求并发传输、消除应用层队头阻塞的核心机制是？",
    options: [
      { letter: "A", text: "短连接轮询（Short Polling）" },
      { letter: "B", text: "二进制分帧与多路复用（Multiplexing）" },
      { letter: "C", text: "明文分块传输编码（Chunked Transfer）" },
      { letter: "D", text: "强制为每个静态资源新建独立 TCP 握手" }
    ],
    refAnswer: "B"
  },
  {
    id: 5,
    qtype: "单选题",
    tag: "VLM 大模型视觉兜底题",
    inSampleBank: false,
    stem: "某跨平台桌面应用在 macOS Retina（200%）与外接 1080p（100%）双屏环境下实现跨屏区域截屏，以下哪种坐标处理方式能避免截屏偏移？",
    options: [
      { letter: "A", text: "所有显示器统一乘以主屏 scaleFactor = 2.0" },
      { letter: "B", text: "记录目标显示器 ID 与逻辑/物理双坐标，截屏前按当前显示器缩放比动态校正" },
      { letter: "C", text: "固定只截取坐标 (0, 0) 到 (1920, 1080) 的左上角区域" },
      { letter: "D", text: "忽略外接显示器偏移量直接按鼠标屏幕坐标裁剪" }
    ],
    refAnswer: "B"
  },
  {
    id: 6,
    qtype: "单选题",
    tag: "VLM 长题干推理验证",
    inSampleBank: false,
    stem: "在大型前端微前端沙箱场景中，子应用卸载后若未清理通过原生 addEventListener 注册的 window 监听器与在途 fetch 请求，最可能导致下列哪类线上故障？",
    options: [
      { letter: "A", text: "子应用闭包无法释放导致内存持续泄漏，且旧请求回调污染新页面状态" },
      { letter: "B", text: "浏览器自动拒绝加载所有 HTTPS 静态资源" },
      { letter: "C", text: "所有 CSS 变量会立即退回浏览器默认样式" },
      { letter: "D", text: "本地 IndexedDB 中的历史表会被系统清空" }
    ],
    refAnswer: "A"
  }
];

function MockExamApp() {
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [showRef, setShowRef] = useState(false);
  const [blurCount, setBlurCount] = useState(0);
  const [hiddenCount, setHiddenCount] = useState(0);
  const [lastBlurAt, setLastBlurAt] = useState<string>("");
  const [animating, setAnimating] = useState(false);

  useEffect(() => {
    applyDocumentTheme("light");
    const stop = watchSystemTheme(() => "system");
    const onBlur = () => {
      setBlurCount((c) => c + 1);
      setLastBlurAt(new Date().toLocaleTimeString("zh-CN"));
    };
    const onVis = () => {
      if (document.hidden) setHiddenCount((c) => c + 1);
    };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const current = MOCK_QUESTIONS[index];
  const isMac = navigator.platform.toLowerCase().includes("mac");

  const goQuestion = (nextIdx: number) => {
    const safe = (nextIdx + MOCK_QUESTIONS.length) % MOCK_QUESTIONS.length;
    setAnimating(true);
    setShowRef(false);
    setTimeout(() => {
      setIndex(safe);
      setAnimating(false);
    }, 180);
  };

  return (
    <div
      className="flex h-full flex-col overflow-y-auto"
      style={{ background: "#F8FAFC", color: "#0F172A" }}
    >
      {/* 顶栏：演练状态与窗口失焦监测（实测防录屏浮窗 0 失焦红线） */}
      <header
        className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3"
        style={{ background: "#FFFFFF", borderColor: "#E2E8F0" }}
      >
        <div className="flex items-center gap-2.5">
          <span
            className="rounded-lg px-2 py-0.5 text-[11px] font-bold text-white"
            style={{ background: "#2563EB" }}
          >
            模拟考场沙盒
          </span>
          <h1 className="text-[14.5px] font-semibold">
            知微 · 离线演练考卷（普通窗口 · 不排除录屏）
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span
            className="rounded-full border px-2.5 py-1 font-mono-num font-semibold"
            style={{
              background: blurCount === 0 ? "#ECFDF5" : "#FEF3C7",
              borderColor: blurCount === 0 ? "#A7F3D0" : "#FDE68A",
              color: blurCount === 0 ? "#047857" : "#B45309"
            }}
            title="点击防录屏浮窗内的任意按钮应保持失焦计数为 0"
          >
            window.onblur 失焦次数：{blurCount}
            {lastBlurAt ? ` (${lastBlurAt})` : ""}
          </span>
          <span
            className="rounded-full border px-2.5 py-1 font-mono-num"
            style={{
              background: "#F1F5F9",
              borderColor: "#E2E8F0",
              color: "#475569"
            }}
          >
            切屏次数：{hiddenCount}
          </span>
          <button
            type="button"
            onClick={() => {
              setBlurCount(0);
              setHiddenCount(0);
              setLastBlurAt("");
            }}
            className="rounded-lg border px-2 py-1 text-[11.5px] font-medium"
            style={{ background: "#FFFFFF", borderColor: "#CBD5E1", color: "#334155" }}
          >
            归零
          </button>
        </div>
      </header>

      {/* 操作引导条 */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2 text-[12px]"
        style={{ background: "#EFF6FF", borderColor: "#BFDBFE", color: "#1E40AF" }}
      >
        <span>
          <strong>演练指引：</strong>
          ① 按 <code className="font-mono-num font-bold">{isMac ? "⌥⇧2" : "Alt+Shift+2"}</code> 框选下方题目区；
          ② 或按 <code className="font-mono-num font-bold">{isMac ? "⌥⇧R" : "Alt+Shift+R"}</code> 锁定题目区后开启「自动监测」，点「下一题」观察 dHash 自动秒出；
          ③ 唤出防录屏浮窗后点其内部按钮，核验右上角 <code>onblur = 0</code>。
        </span>
      </div>

      {/* 主考题画布（故意设计成清晰高对比考题区域，适合 OCR + dHash 演练） */}
      <main className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-between gap-5 p-6">
        <section
          className="rounded-2xl border p-7 shadow-sm transition-opacity duration-150"
          style={{
            background: "#FFFFFF",
            borderColor: "#CBD5E1",
            opacity: animating ? 0.35 : 1
          }}
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="rounded-md px-2.5 py-0.5 font-mono-num text-[12px] font-bold text-white"
                style={{ background: "#0F172A" }}
              >
                第 {current.id} 题 / 共 {MOCK_QUESTIONS.length} 题
              </span>
              <span
                className="rounded-md px-2 py-0.5 text-[12px] font-semibold"
                style={{ background: "#EFF6FF", color: "#1D4ED8" }}
              >
                {current.qtype}
              </span>
            </div>
            <span
              className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
              style={{
                background: current.inSampleBank ? "#ECFDF5" : "#F5F3FF",
                color: current.inSampleBank ? "#047857" : "#6D28D9"
              }}
            >
              {current.tag}
            </span>
          </div>

          <h2 className="text-[19px] font-semibold leading-[1.6] tracking-[-0.01em] text-[#0F172A]">
            {current.id}. {current.stem}
          </h2>

          <div className="mt-5 space-y-3">
            {current.options.map((opt) => {
              const selected = picked[current.id] === opt.letter;
              return (
                <button
                  key={opt.letter}
                  type="button"
                  onClick={() => setPicked((prev) => ({ ...prev, [current.id]: opt.letter }))}
                  className="flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left text-[15.5px] leading-[1.55] transition-colors"
                  style={{
                    background: selected ? "#EFF6FF" : "#F8FAFC",
                    borderColor: selected ? "#2563EB" : "#E2E8F0",
                    color: "#0F172A"
                  }}
                >
                  <span
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono-num text-[13px] font-bold"
                    style={{
                      background: selected ? "#2563EB" : "#E2E8F0",
                      color: selected ? "#FFFFFF" : "#334155"
                    }}
                  >
                    {opt.letter}
                  </span>
                  <span>{opt.text}</span>
                </button>
              );
            })}
          </div>

          {showRef && (
            <div
              className="mt-5 rounded-xl border px-4 py-2.5 text-[13px]"
              style={{
                background: "#ECFDF5",
                borderColor: "#A7F3D0",
                color: "#065F46"
              }}
            >
              参考答案：<strong className="font-mono-num">{current.refAnswer}</strong>
            </div>
          )}
        </section>

        {/* 底部翻页与题号栏 */}
        <footer className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {MOCK_QUESTIONS.map((q, idx) => (
              <button
                key={q.id}
                type="button"
                onClick={() => goQuestion(idx)}
                className="h-8 w-8 rounded-lg border font-mono-num text-[12.5px] font-semibold"
                style={{
                  background: idx === index ? "#2563EB" : "#FFFFFF",
                  borderColor: idx === index ? "#2563EB" : "#CBD5E1",
                  color: idx === index ? "#FFFFFF" : "#334155"
                }}
              >
                {q.id}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRef((v) => !v)}
              className="rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
              style={{ background: "#FFFFFF", borderColor: "#CBD5E1", color: "#334155" }}
            >
              {showRef ? "隐藏参考答案" : "核对参考答案"}
            </button>
            <button
              type="button"
              onClick={() => goQuestion(index - 1)}
              className="rounded-lg border px-3.5 py-1.5 text-[12.5px] font-medium"
              style={{ background: "#FFFFFF", borderColor: "#CBD5E1", color: "#0F172A" }}
            >
              ← 上一题
            </button>
            <button
              type="button"
              onClick={() => goQuestion(index + 1)}
              className="rounded-lg px-4 py-1.5 text-[12.5px] font-semibold text-white"
              style={{ background: "#2563EB" }}
            >
              下一题（测自动监测）→
            </button>
          </div>
        </footer>
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MockExamApp />
  </React.StrictMode>
);
