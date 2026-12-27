import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  BookPlus,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Cpu,
  Crosshair,
  Eye,
  Flag,
  FlaskConical,
  History,
  Image as ImageIcon,
  Loader2,
  Pin,
  PinOff,
  Play,
  Radio,
  RotateCcw,
  Shield,
  Sparkles,
  Star,
  Trash2,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ActiveRouteConfig,
  type BankSummary,
  type ProviderItem,
  type SolveMode,
  type SolveRecordDetail,
  type SolveRecordSummary,
  type SystemDiagnostics,
  type WatchNoticeEvent,
  type WatchStateSnapshot
} from "../../lib/ipc";
import { AddToBankModal } from "../history/AddToBankModal";

export interface LiveSolveViewState {
  requestId: number;
  stage: string;
  message: string;
  model: string;
  isBackup: boolean;
  thinkingText: string;
  contentText: string;
}

function formatRelTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function isDiagnosticRecord(
  source?: string | null,
  answer?: string | null,
  reason?: string | null
): boolean {
  if (source === "error" || source === "miss" || source === "invalid") return true;
  const ans = (answer || "").trim();
  if (!ans) return true;
  const compactChoice = ans.toUpperCase().replace(/[\s,，、]/g, "");
  if (/^[A-F]{1,6}$/.test(compactChoice) || ["正确", "错误", "对", "错"].includes(ans)) {
    return false;
  }
  const markers = [
    "滚屏重识",
    "题目不完整或被遮挡",
    "题目不完整",
    "无题目可答",
    "未发现考题",
    "未包含考题",
    "未识别出有效答案",
    "无法作答",
    "无法识别",
    "非考题",
    "截图为手机桌面",
    "无有效考题"
  ];
  if (markers.some((m) => ans.includes(m))) return true;
  const rsn = (reason || "").trim();
  if ((ans === "无" || ans === "无答案") && (!rsn || markers.some((m) => rsn.includes(m)))) {
    return true;
  }
  return false;
}

export function sourceBadgeStyle(source: string, usedBackup: boolean) {
  if (source === "bank") {
    return {
      short: "题库",
      label: "本地题库 · 0 Token",
      bg: "var(--semantic-success-soft)",
      color: "var(--semantic-success)"
    };
  }
  if (source === "hybrid") {
    return {
      short: "混合",
      label: "题库 + 模型混合",
      bg: "var(--semantic-cache-soft)",
      color: "var(--semantic-cache)"
    };
  }
  if (source === "miss") {
    return {
      short: "未命中",
      label: "仅题库未命中 · 0 Token",
      bg: "var(--semantic-warning-soft)",
      color: "var(--semantic-warning)"
    };
  }
  if (source === "invalid") {
    return {
      short: "无考题",
      label: "未检测到有效考题",
      bg: "var(--bg-surface-elevated)",
      color: "var(--text-secondary)"
    };
  }
  if (source === "error") {
    return {
      short: "未完成",
      label: "本次识题未完成",
      bg: "var(--semantic-danger-soft)",
      color: "var(--semantic-danger)"
    };
  }
  if (usedBackup) {
    return {
      short: "备线",
      label: "备线容灾作答",
      bg: "var(--semantic-warning-soft)",
      color: "var(--semantic-warning)"
    };
  }
  return {
    short: "模型",
    label: "视觉模型作答",
    bg: "var(--accent-soft)",
    color: "var(--accent-primary)"
  };
}

export interface SolveErrorDiagnosis {
  kind: "bank_miss" | "non_question" | "no_model" | "auth" | "permission" | "network" | "other";
  title: string;
  summary: string;
  steps: string[];
}

export function diagnoseSolveError(
  reason?: string | null,
  answer?: string | null,
  source?: string | null
): SolveErrorDiagnosis {
  const raw = `${reason || ""} ${answer || ""}`.trim();
  const lower = raw.toLowerCase();

  if (source === "miss" || raw.includes("仅题库模式")) {
    return {
      kind: "bank_miss",
      title: "仅题库模式未命中（0 Token）",
      summary: reason?.trim() || "本地启用题库中未找到严格匹配的题目，已按策略拦截外部模型调用。",
      steps: [
        "点击下方「本次改用模型补答」可单次交由视觉模型作答（不改变全局仅题库策略）。",
        "如需日常优先题库、未命中自动兜底模型，可一键切回「混合·题库优先」模式。"
      ]
    };
  }

  if (
    source === "invalid" ||
    raw.includes("无题目可答") ||
    raw.includes("未发现考题") ||
    raw.includes("未包含考题") ||
    raw.includes("滚屏重识") ||
    raw.includes("题目不完整") ||
    raw.includes("手机桌面") ||
    raw.includes("无法作答")
  ) {
    return {
      kind: "non_question",
      title: raw.includes("不完整") || raw.includes("滚屏")
        ? "题目不完整或被遮挡"
        : "截图未包含有效考题",
      summary:
        reason?.trim() ||
        answer?.trim() ||
        "当前抓取区域可能是空白页面、遮挡窗口或残缺选项，已隔离为诊断提示，不污染有效答题记录。",
      steps: [
        "请确认监控区完整覆盖题干与选项，且未被客户端窗口或其他桌面应用遮挡。",
        "滚动页面使完整题目露出后，可重新划定监控区或点击「重新识题」。"
      ]
    };
  }

  if (
    lower.includes("api key") ||
    lower.includes("未配置") ||
    lower.includes("未选择") ||
    lower.includes("尚未配置") ||
    lower.includes("no provider") ||
    lower.includes("missing key") ||
    lower.includes("钥匙串")
  ) {
    return {
      kind: "no_model",
      title: "尚未配置可用的视觉模型",
      summary: raw || "当前未命中本地题库，且主模型尚未填写有效的 API Key。",
      steps: [
        "前往「模型与路由」选择任意供应商（如阿里云百炼 / DeepSeek / OpenAI），填入 API Key 并设为主线模型。",
        "若暂不配置模型，也可先一键写入内置「4 题示例库」，在模拟考场体验 0 Token 本地题库秒出。"
      ]
    };
  }

  if (lower.includes("屏幕录制") || lower.includes("permission") || lower.includes("screencapture")) {
    return {
      kind: "permission",
      title: "尚未获得系统屏幕录制权限",
      summary: raw || "系统拦截了桌面区域截屏，因此无法提取屏幕题目。",
      steps: [
        "前往系统设置勾选「知微 · Lucid」的屏幕录制权限，保存后重启客户端。",
        "授权前可直接点击下方「演示题图演练」免权限体验完整识题流水线。"
      ]
    };
  }

  if (lower.includes("401") || lower.includes("403") || lower.includes("unauthorized") || lower.includes("invalid_api_key")) {
    return {
      kind: "auth",
      title: "模型接口鉴权失败（401 / 403）",
      summary: raw || "远端模型服务拒绝了当前 API Key 或模型权限。",
      steps: [
        "检查「模型与路由」中当前供应商的 API Key 是否完整、余额充足且已开通对应视觉模型。",
        "点击「测试识图」验证返回 OK 后即可重新识题。"
      ]
    };
  }

  if (lower.includes("timeout") || lower.includes("超时") || lower.includes("429") || lower.includes("502") || lower.includes("503") || lower.includes("network") || lower.includes("连接")) {
    return {
      kind: "network",
      title: "模型接口请求超时或限流",
      summary: raw || "远端服务响应超时或返回临时限流错误。",
      steps: [
        "可直接点击「重新识题」重试，或在「模型与路由」开启备线容灾模型实现自动降级切换。",
        "若网络受限，可将高频题库导入本地题库，命中时 0 Token 离线秒出。"
      ]
    };
  }

  return {
    kind: "other",
    title: "本次识题未完成",
    summary: raw || "未能从当前截图中识别出有效题干或答案，请调整框选范围后重试。",
    steps: [
      "确保框选区域完整覆盖题干与选项（A–D/F），避开过多无关页面背景。",
      "若尚未配置视觉模型，可先前往「模型与路由」完成配置，或先写入示例题库演练。"
    ]
  };
}

export function WorkspacePage({
  diag,
  banks,
  providers,
  activeRoute,
  watchState,
  solveMode = "hybrid",
  watchNotice = null,
  extConnectionState = "unpaired",
  recentRecords,
  totalHistoryCount,
  liveSolve,
  onSwitchSolveMode,
  onTriggerCrop,
  onTriggerQuickSolve,
  onTriggerSampleSolve,
  onOpenMockExam,
  onSeedMockBank,
  onCancelSolve,
  onToggleWatch,
  onClearWatchRegion,
  onNavigate,
  onRecordsChanged
}: {
  diag: SystemDiagnostics | null;
  banks: BankSummary[];
  providers: ProviderItem[];
  activeRoute: ActiveRouteConfig | null;
  watchState: WatchStateSnapshot | null;
  solveMode?: SolveMode;
  watchNotice?: WatchNoticeEvent | null;
  extConnectionState?: string;
  recentRecords: SolveRecordSummary[];
  totalHistoryCount: number;
  liveSolve: LiveSolveViewState | null;
  onSwitchSolveMode?: (mode: SolveMode) => Promise<void>;
  onTriggerCrop: (purpose: "solve" | "watch_region", forceModel?: boolean) => Promise<void>;
  onTriggerQuickSolve: (forceModel?: boolean) => Promise<void>;
  onTriggerSampleSolve: (forceModel?: boolean) => Promise<void>;
  onOpenMockExam: () => Promise<void>;
  onSeedMockBank: () => Promise<void>;
  onCancelSolve: () => Promise<void>;
  onToggleWatch: () => Promise<void>;
  onClearWatchRegion: () => Promise<void>;
  onNavigate: (nav: "history" | "banks" | "models" | "connect" | "settings") => void;
  onRecordsChanged: () => Promise<void>;
}) {
  const hasValidRecord = useMemo(
    () =>
      recentRecords.some(
        (r) => !isDiagnosticRecord(r.resultSource, r.answer, r.reason)
      ),
    [recentRecords]
  );
  const [viewMode, setViewMode] = useState<"guide" | "focus">(
    liveSolve || hasValidRecord ? "focus" : "guide"
  );
  const [selectedId, setSelectedId] = useState<string>("");
  const [autoFollowLatest, setAutoFollowLatest] = useState<boolean>(true);
  const [unreadNewCount, setUnreadNewCount] = useState<number>(0);
  const [detail, setDetail] = useState<SolveRecordDetail | null>(null);
  const [detailTab, setDetailTab] = useState<"explain" | "ocr" | "image">("explain");
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [addBankOpen, setAddBankOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [banner, setBanner] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);

  const prevHeadIdRef = useRef<string>(recentRecords[0]?.id || "");
  const hydratedRef = useRef<boolean>(recentRecords.length > 0);
  const autoFollowRef = useRef<boolean>(true);
  const historyListRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const isMac = diag?.os === "macos";

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    autoFollowRef.current = autoFollowLatest;
  }, [autoFollowLatest]);

  const activePrimaryProvider = useMemo(
    () => providers.find((p) => p.id === activeRoute?.primary.providerId) ?? null,
    [providers, activeRoute]
  );
  const modelReady = Boolean(activePrimaryProvider?.hasKey && activeRoute?.primary.modelId);
  const enabledBanksCount = banks.filter((b) => b.enabled).length;
  const enabledQuestionsCount = banks.filter((b) => b.enabled).reduce((s, b) => s + b.totalCount, 0);
  const hudProtected = diag?.hud.sharingProtected ?? true;
  const screenGranted = !isMac || Boolean(diag?.screenPermission.granted);
  const solverReady = modelReady || enabledQuestionsCount > 0;
  const allReady = hudProtected && screenGranted && solverReady;

  // 新任务开始时，仅在自动跟随模式下自动切到聚焦态（阅读锁定时不打断旧题复盘，BUG-017）
  useEffect(() => {
    if (liveSolve && autoFollowRef.current) {
      setViewMode("focus");
    }
  }, [liveSolve]);

  useEffect(() => {
    const headId = recentRecords[0]?.id || "";
    if (!hydratedRef.current) {
      if (recentRecords.length > 0) {
        hydratedRef.current = true;
        prevHeadIdRef.current = headId;
        setSelectedId(headId);
        // 冷启动首次水合：若仅有旧失败/无效记录，继续停留在引导 Hero 避免直接弹出报错卡
        if (hasValidRecord) {
          setViewMode("focus");
        }
      }
      return;
    }
    if (headId && headId !== prevHeadIdRef.current) {
      if (autoFollowRef.current) {
        setSelectedId(headId);
        setViewMode("focus");
        setUnreadNewCount(0);
      } else {
        // 阅读锁定态：保持用户当前正在看的旧题不动，仅累加新结果胶囊计数（BUG-017 / AC-M11-04）
        const prevIdx = recentRecords.findIndex((r) => r.id === prevHeadIdRef.current);
        const added = prevIdx > 0 ? prevIdx : 1;
        setUnreadNewCount((c) => c + added);
      }
    }
    prevHeadIdRef.current = headId;
  }, [recentRecords, hasValidRecord]);

  const jumpToLatestRecord = () => {
    const headId = recentRecords[0]?.id || "";
    setAutoFollowLatest(true);
    setUnreadNewCount(0);
    if (headId) {
      setSelectedId(headId);
      setViewMode("focus");
    }
    if (historyListRef.current) {
      historyListRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // 默认跟踪最新一条识题记录；若锁定记录被删除或滑出窗口，回落到最新条并同步清除旧未读提示
  useEffect(() => {
    if (recentRecords.length === 0) {
      setSelectedId("");
      setDetail(null);
      setAutoFollowLatest(true);
      setUnreadNewCount(0);
      return;
    }
    const stillExists = recentRecords.some((r) => r.id === selectedId);
    if (!stillExists) {
      setSelectedId(recentRecords[0].id);
      setAutoFollowLatest(true);
      setUnreadNewCount(0);
    }
  }, [recentRecords, selectedId]);

  useEffect(() => {
    if (!selectedId || !isTauriRuntime()) return;
    let alive = true;
    void ipc
      .getHistoryDetail(selectedId)
      .then((d) => {
        if (alive) setDetail(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [selectedId, recentRecords]);

  const handleSeedDemo = async () => {
    if (!isTauriRuntime() || seeding) return;
    setSeeding(true);
    try {
      await onSeedMockBank();
      setBanner({ tone: "ok", text: "已写入内置「4 题示例库」并自动启用，现在可立即演练 0 Token 秒出。" });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    } finally {
      setSeeding(false);
    }
  };

  const handleCopyAnswer = async () => {
    const text = detail?.answer || "";
    if (!text || isDiagnosticRecord(detail?.resultSource, detail?.answer, detail?.reason)) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1100);
  };

  const handleToggleReview = async (field: "isFavorite" | "isWrong") => {
    if (!detail || isDiagnosticRecord(detail.resultSource, detail.answer, detail.reason) || !isTauriRuntime()) return;
    try {
      await ipc.updateHistoryReview(detail.id, {
        [field]: !detail[field]
      });
      await onRecordsChanged();
      const refreshed = await ipc.getHistoryDetail(detail.id);
      setDetail(refreshed);
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleRetryCurrent = async (forceModelOverride?: boolean) => {
    if (!detail || !isTauriRuntime()) return;
    try {
      const useModel =
        forceModelOverride !== undefined
          ? forceModelOverride
          : detail.resultSource === "miss" || detail.resultSource !== "error";
      await ipc.retrySolve(detail.id, {
        forceModel: useModel,
        solveModeOverride: useModel ? "model_only" : undefined
      });
      setAutoFollowLatest(true);
      setUnreadNewCount(0);
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleDeleteCurrent = async () => {
    if (!detail || !isTauriRuntime()) return;
    try {
      await ipc.deleteHistoryRecord(detail.id);
      setDetail(null);
      await onRecordsChanged();
      if (recentRecords.length <= 1) {
        setViewMode("guide");
      }
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const badge = detail ? sourceBadgeStyle(detail.resultSource, detail.usedBackup) : null;
  const isErrorDetail = detail
    ? isDiagnosticRecord(detail.resultSource, detail.answer, detail.reason)
    : false;
  const errorDiagnosis = isErrorDetail
    ? diagnoseSolveError(detail?.reason, detail?.answer, detail?.resultSource)
    : null;
  const multiTokens =
    detail && !isErrorDetail && detail.layout === "multi"
      ? detail.answer.split(/\s{2,}/).filter(Boolean)
      : [];

  return (
    <div className="mx-auto flex max-w-[1120px] flex-col gap-4">
      {/* 极简页面头部：仅保留视图切换与在途任务中止，严禁与顶栏重复堆砌大按钮 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">识题工作台</h1>
          <p className="mt-0.5 text-[12px]" style={{ color: "var(--text-secondary)" }}>
            本地题库 0 Token 优先命中，未命中自动切换视觉模型流式容灾，实时同步防录屏浮窗。
          </p>
        </div>

        <div className="flex items-center gap-2">
          {liveSolve && (
            <button
              type="button"
              onClick={() => void onCancelSolve()}
              className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-[12px] font-semibold"
              style={{
                background: "var(--semantic-danger-soft)",
                color: "var(--semantic-danger)"
              }}
            >
              <X size={13} />
              <span>中止识题</span>
            </button>
          )}

          <div
            className="flex items-center rounded-lg border p-0.5 text-[11.5px]"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)"
            }}
          >
            <button
              type="button"
              onClick={() => setViewMode("guide")}
              className="rounded-md px-2.5 py-1 font-medium transition-colors"
              style={{
                background: viewMode === "guide" ? "var(--sidebar-accent)" : "transparent",
                color: viewMode === "guide" ? "var(--sidebar-accent-fg)" : "var(--text-muted)"
              }}
            >
              启动指引
            </button>
            <button
              type="button"
              onClick={() => setViewMode("focus")}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors"
              style={{
                background: viewMode === "focus" ? "var(--sidebar-accent)" : "transparent",
                color: viewMode === "focus" ? "var(--sidebar-accent-fg)" : "var(--text-muted)"
              }}
            >
              <span>当前结果</span>
              {recentRecords.length > 0 && (
                <span className="font-mono-num text-[10.5px] opacity-75">{recentRecords.length}</span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* M11 Phase 3 首页轻量控制与状态条：就绪模式 → 自动监测/监控区 → 插件同步状态 */}
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2 text-[12px]"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border-subtle)"
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          {watchState?.hasRegion ? (
            <button
              type="button"
              onClick={() => void onToggleWatch()}
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-colors"
              style={{
                background: watchState.enabled
                  ? "var(--semantic-success-soft)"
                  : "var(--bg-surface-elevated)",
                borderColor: watchState.enabled
                  ? "var(--semantic-success)"
                  : "var(--border-strong)",
                color: watchState.enabled ? "var(--semantic-success)" : "var(--text-secondary)"
              }}
            >
              <Radio size={11} className={watchState.enabled ? "animate-pulse" : ""} />
              <span>{watchState.enabled ? "自动监测:开" : "自动监测:关"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void onTriggerCrop("watch_region", false)}
              className="flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
              style={{
                background: "var(--semantic-warning-soft)",
                color: "var(--semantic-warning)"
              }}
            >
              <Crosshair size={11} />
              <span>划定监控区以开启自动监测</span>
            </button>
          )}

          {watchState?.region && (
            <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
              监控区 {Math.round(watchState.region.logicalRect.width)}×
              {Math.round(watchState.region.logicalRect.height)}
              <button
                type="button"
                onClick={() => void onTriggerCrop("watch_region", false)}
                className="ml-1.5 underline decoration-dotted hover:opacity-80"
                style={{ color: "var(--accent-primary)" }}
              >
                重划
              </button>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <span style={{ color: "var(--text-muted)" }}>
            当前策略：
            <strong style={{ color: "var(--text-primary)" }}>
              {solveMode === "bank_only"
                ? "仅题库（0 Token）"
                : solveMode === "model_only"
                  ? "纯大模型"
                  : "混合·题库优先"}
            </strong>
          </span>
          <span style={{ color: "var(--border-strong)" }}>|</span>
          <button
            type="button"
            onClick={() => onNavigate("connect")}
            className="flex items-center gap-1 hover:opacity-80"
            style={{
              color:
                extConnectionState === "online"
                  ? "var(--semantic-success)"
                  : extConnectionState === "standby"
                    ? "var(--accent-primary)"
                    : "var(--text-muted)"
            }}
          >
            <span>
              插件：
              {extConnectionState === "online"
                ? "实时在线"
                : extConnectionState === "standby"
                  ? "已配对·待机"
                  : extConnectionState === "revoked"
                    ? "已吊销"
                    : "未配对"}
            </span>
          </button>
        </div>
      </div>

      {/* 自动监测遮挡/非考题跳过轻提示 */}
      {watchNotice && (
        <div
          className="flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-[12px]"
          style={{
            background: "var(--semantic-warning-soft)",
            borderColor: "transparent",
            color: "var(--semantic-warning)"
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={13.5} className="shrink-0" />
            <span>{watchNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => void onTriggerCrop("watch_region", false)}
            className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold"
            style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
          >
            重划监控区
          </button>
        </div>
      )}

      {/* macOS 录屏权限横幅：文案与操作按钮同行 100% 匹配（修复 BUG-008） */}
      {isMac && diag && !diag.screenPermission.granted && (
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12px]"
          style={{
            background: "var(--semantic-warning-soft)",
            borderColor: "rgba(240, 194, 123, 0.28)",
            color: "var(--semantic-warning)"
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={14.5} className="shrink-0" />
            <span className="leading-snug">
              尚未授予 macOS 屏幕录制权限，无法截取外部窗口；授权重启前可先点击右侧「立即演练」免权限体验。
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void ipc.openScreenCaptureSettings()}
              className="btn-warning-solid rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
            >
              前往系统设置授权 ↗
            </button>
            <button
              type="button"
              onClick={() => void onTriggerSampleSolve(false)}
              className="btn-secondary rounded-lg px-2.5 py-1 text-[11.5px] font-medium"
            >
              立即演练
            </button>
          </div>
        </div>
      )}

      {banner && (
        <div
          className="flex items-center justify-between rounded-xl border px-3.5 py-2 text-[12px]"
          style={{
            background:
              banner.tone === "ok"
                ? "var(--semantic-success-soft)"
                : banner.tone === "err"
                  ? "var(--semantic-danger-soft)"
                  : "var(--accent-soft)",
            borderColor: "transparent",
            color:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)"
          }}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* ==================== 态 A：居中引导就绪 Hero + 2×2 启动卡 ==================== */}
      {viewMode === "guide" ? (
        <div className="mx-auto flex w-full max-w-[820px] flex-col items-center gap-6 py-6">
          <div className="flex flex-col items-center gap-2.5 text-center">
            <div
              className="flex h-11 w-11 items-center justify-center rounded-2xl border"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <img src="/logo.png" alt="知微 · Lucid" className="h-7 w-7 rounded-lg object-contain" />
            </div>
            <h2 className="text-[22px] font-semibold tracking-tight">
              知微已就绪，今天从哪场练习开始？
            </h2>
            <p className="max-w-[520px] text-[13px]" style={{ color: "var(--text-secondary)" }}>
              本地题库 0 Token 秒出 · 多模态视觉模型流式容灾兜底 · 独立非激活防录屏浮窗零干扰
            </p>

            {/* 3 项可点击就绪胶囊 */}
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <ReadinessPill
                ok={hudProtected}
                label={hudProtected ? "防录屏已保护" : "防录屏未开启"}
                onClick={() => onNavigate("settings")}
              />
              <ReadinessPill
                ok={screenGranted}
                label={screenGranted ? "录屏权限已就绪" : "待授录屏权限"}
                onClick={() => {
                  if (!screenGranted && isMac) void ipc.openScreenCaptureSettings();
                  else onNavigate("settings");
                }}
              />
              <ReadinessPill
                ok={solverReady}
                label={
                  modelReady
                    ? `模型就绪 · ${activeRoute?.primary.modelId}`
                    : enabledQuestionsCount > 0
                      ? `题库就绪 · ${enabledQuestionsCount} 题`
                      : "待配模型或题库"
                }
                onClick={() => onNavigate(modelReady ? "banks" : "models")}
              />
            </div>

            {allReady && (
              <p className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                全部就绪 · 随时按{" "}
                <kbd className="font-mono-num font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {isMac ? "⌥⇧2" : "Alt+Shift+2"}
                </kbd>{" "}
                框选识题，或按{" "}
                <kbd className="font-mono-num font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {isMac ? "⌥⇧1" : "Alt+Shift+1"}
                </kbd>{" "}
                极速识题
              </p>
            )}
          </div>

          {/* 2×2 启动卡 */}
          <div className="grid w-full grid-cols-1 gap-3.5 sm:grid-cols-2">
            {/* 卡 1：配置视觉模型 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => onNavigate("models")}
              onKeyDown={(e) => e.key === "Enter" && onNavigate("models")}
              className="codex-card group flex cursor-pointer flex-col justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--border-strong)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-8 w-8 items-center justify-center rounded-lg"
                    style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
                  >
                    <Cpu size={16} />
                  </div>
                  <div className="text-[14px] font-semibold">配置视觉模型</div>
                </div>
                <span
                  className="rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-medium"
                  style={{
                    background: modelReady ? "var(--semantic-success-soft)" : "var(--semantic-warning-soft)",
                    color: modelReady ? "var(--semantic-success)" : "var(--semantic-warning)"
                  }}
                >
                  {modelReady ? activeRoute?.primary.modelId : "待配置"}
                </span>
              </div>
              <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                绑定阿里云百炼、DeepSeek、OpenAI、Gemini 等 API Key（仅存系统钥匙串），未命中题库时流式容灾补答。
              </p>
              <div
                className="flex items-center gap-1 text-[11.5px] font-medium"
                style={{ color: "var(--accent-primary)" }}
              >
                <span>{modelReady ? "调整模型与容灾路线" : "前往模型中心配置"}</span>
                <ArrowRight size={12} />
              </div>
            </div>

            {/* 卡 2：导入本地题库 / 一键示例库 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => onNavigate("banks")}
              onKeyDown={(e) => e.key === "Enter" && onNavigate("banks")}
              className="codex-card group flex cursor-pointer flex-col justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--border-strong)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-8 w-8 items-center justify-center rounded-lg"
                    style={{
                      background: "var(--semantic-success-soft)",
                      color: "var(--semantic-success)"
                    }}
                  >
                    <BookOpen size={16} />
                  </div>
                  <div className="text-[14px] font-semibold">导入本地题库</div>
                </div>
                <span
                  className="rounded-full px-2 py-0.5 font-mono-num text-[10.5px] font-medium"
                  style={{
                    background:
                      enabledQuestionsCount > 0
                        ? "var(--semantic-success-soft)"
                        : "var(--bg-surface-elevated)",
                    color:
                      enabledQuestionsCount > 0 ? "var(--semantic-success)" : "var(--text-muted)"
                  }}
                >
                  {enabledQuestionsCount > 0 ? `${enabledBanksCount} 库 · ${enabledQuestionsCount} 题` : "0 题"}
                </span>
              </div>
              <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                支持 .xlsx / .csv / .json 与 QuizLens 题库导入，严格匹配数字与否定词并支持选项换序 0 Token 秒出。
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className="flex items-center gap-1 text-[11.5px] font-medium"
                  style={{ color: "var(--semantic-success)" }}
                >
                  <span>管理或导入题库</span>
                  <ArrowRight size={12} />
                </span>
                {banks.length === 0 && (
                  <button
                    type="button"
                    disabled={seeding}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleSeedDemo();
                    }}
                    className="btn-secondary rounded-md px-2 py-0.5 text-[11px] font-medium"
                  >
                    {seeding ? "写入中…" : "一键写入 4 题示例库"}
                  </button>
                )}
              </div>
            </div>

            {/* 卡 3：框选识题与固定监控区 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => void onTriggerCrop("solve", false)}
              onKeyDown={(e) => e.key === "Enter" && void onTriggerCrop("solve", false)}
              className="codex-card group flex cursor-pointer flex-col justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--border-strong)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-8 w-8 items-center justify-center rounded-lg"
                    style={{
                      background: "var(--semantic-cache-soft)",
                      color: "var(--semantic-cache)"
                    }}
                  >
                    <Crosshair size={16} />
                  </div>
                  <div className="text-[14px] font-semibold">框选识题 / 锁定监控区</div>
                </div>
                <kbd
                  className="rounded border px-1.5 py-0.5 font-mono-num text-[10.5px]"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)"
                  }}
                >
                  {isMac ? "⌥⇧2" : "Alt+⇧2"}
                </kbd>
              </div>
              <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                跨屏透明框选任意题目，或划定固定考题区域后开启 800ms dHash 稳定变化自动监测。
              </p>
              <div className="flex items-center justify-between gap-2">
                <span
                  className="flex items-center gap-1 text-[11.5px] font-medium"
                  style={{ color: "var(--semantic-cache)" }}
                >
                  <span>立即框选识题</span>
                  <ArrowRight size={12} />
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onTriggerCrop("watch_region", false);
                  }}
                  className="btn-secondary rounded-md px-2 py-0.5 text-[11px] font-medium"
                >
                  {watchState?.hasRegion ? "重划监控区" : "划定监控区"}
                </button>
              </div>
            </div>

            {/* 卡 4：免权限演示与模拟考场 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => void onTriggerSampleSolve(false)}
              onKeyDown={(e) => e.key === "Enter" && void onTriggerSampleSolve(false)}
              className="codex-card group flex cursor-pointer flex-col justify-between gap-3 p-4 text-left transition-colors hover:border-[var(--border-strong)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-8 w-8 items-center justify-center rounded-lg"
                    style={{
                      background: "var(--semantic-warning-soft)",
                      color: "var(--semantic-warning)"
                    }}
                  >
                    <Play size={15} />
                  </div>
                  <div className="text-[14px] font-semibold">演示题图 / 模拟考场演练</div>
                </div>
                <span
                  className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    color: "var(--text-secondary)"
                  }}
                >
                  免权限
                </span>
              </div>
              <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                无需录屏权限与外部网页，1 秒离线验证本地 OCR、题库命中与防录屏浮窗零失焦表现。
              </p>
              <div className="flex items-center justify-between gap-2">
                <span
                  className="flex items-center gap-1 text-[11.5px] font-medium"
                  style={{ color: "var(--semantic-warning)" }}
                >
                  <span>运行演示题图演练</span>
                  <ArrowRight size={12} />
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onOpenMockExam();
                  }}
                  className="btn-secondary flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium"
                >
                  <FlaskConical size={11} />
                  <span>模拟考场 ↗</span>
                </button>
              </div>
            </div>
          </div>

          {recentRecords.length > 0 && (
            <button
              type="button"
              onClick={() => setViewMode("focus")}
              className="btn-ghost flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]"
            >
              <History size={13} />
              <span>查看最近 {recentRecords.length} 条识题流水 →</span>
            </button>
          )}
        </div>
      ) : (
        /* ==================== 态 B：聚焦识题双栏（68% / 32%，M11 3.11 规范） ==================== */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,17fr)_minmax(0,8fr)]">
          {/* 左栏：当前焦点区（严格区分「流式输出 / 有效答案卡 / 诊断修复卡」，阅读锁定时不切走） */}
          <section className="codex-card flex min-h-[470px] flex-col gap-4 p-5">
            {unreadNewCount > 0 && (
              <div
                className="flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-[12px]"
                style={{
                  background: "var(--accent-soft)",
                  borderColor: "transparent",
                  color: "var(--accent-primary)"
                }}
              >
                <span>
                  ↑ 有 <strong className="font-mono-num">{unreadNewCount}</strong> 条新识题结果到达（当前已锁定旧题阅读）
                </span>
                <button
                  type="button"
                  onClick={jumpToLatestRecord}
                  className="rounded-md px-2.5 py-0.5 text-[11.5px] font-semibold"
                  style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
                >
                  查看最新
                </button>
              </div>
            )}

            {liveSolve && autoFollowLatest ? (
              <div className="flex flex-1 flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[12px] font-semibold"
                    style={{
                      background: liveSolve.isBackup
                        ? "var(--semantic-warning-soft)"
                        : "var(--accent-soft)",
                      color: liveSolve.isBackup ? "var(--semantic-warning)" : "var(--accent-primary)"
                    }}
                  >
                    <Loader2 size={13} className="animate-spin" />
                    <span>{liveSolve.message}</span>
                  </span>
                  <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
                    req #{liveSolve.requestId}
                  </span>
                </div>

                {liveSolve.thinkingText && (
                  <div
                    className="rounded-xl border p-3 text-[12px] leading-relaxed"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)"
                    }}
                  >
                    <div className="mb-1 text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                      模型思考过程
                    </div>
                    <div className="max-h-36 overflow-y-auto whitespace-pre-wrap">
                      {liveSolve.thinkingText}
                    </div>
                  </div>
                )}

                <div
                  className="flex-1 rounded-xl border p-4 font-mono-num text-[13px] leading-relaxed whitespace-pre-wrap"
                  style={{
                    background: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-primary)"
                  }}
                >
                  {liveSolve.contentText || "正在等待首字响应…"}
                </div>
              </div>
            ) : detail && isErrorDetail && errorDiagnosis ? (
              /* ---------- 结构化失败诊断与一键修复卡（彻底消除巨号红字与无效动作按钮） ---------- */
              <div className="flex flex-1 flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold"
                      style={{
                        background: "var(--semantic-danger-soft)",
                        color: "var(--semantic-danger)"
                      }}
                    >
                      <AlertCircle size={12.5} />
                      <span>本次识题未完成</span>
                    </span>
                    <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                      {formatRelTime(detail.createdAt)}
                      {detail.totalDurationMs > 0 ? ` · ${detail.totalDurationMs}ms` : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <IconPill onClick={() => void handleRetryCurrent()} title="重新识题">
                      <RotateCcw size={12} />
                      <span>重试</span>
                    </IconPill>
                    <IconPill tone="danger" onClick={() => void handleDeleteCurrent()} title="删除该失败记录">
                      <Trash2 size={12} />
                      <span>删除</span>
                    </IconPill>
                  </div>
                </div>

                <div
                  className="rounded-xl border p-4"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "rgba(255, 123, 123, 0.24)"
                  }}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                      style={{
                        background: "var(--semantic-danger-soft)",
                        color: "var(--semantic-danger)"
                      }}
                    >
                      <AlertCircle size={18} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="text-[15px] font-semibold">{errorDiagnosis.title}</div>
                      <p
                        className="select-text text-[12.5px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {errorDiagnosis.summary}
                      </p>

                      <ul className="space-y-1 pt-1 text-[12px]" style={{ color: "var(--text-muted)" }}>
                        {errorDiagnosis.steps.map((step, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <span className="font-mono-num">{idx + 1}.</span>
                            <span>{step}</span>
                          </li>
                        ))}
                      </ul>

                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        {errorDiagnosis.kind === "bank_miss" && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleRetryCurrent(true)}
                              className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                            >
                              <Sparkles size={13} />
                              <span>本次改用模型补答</span>
                            </button>
                            {onSwitchSolveMode && (
                              <button
                                type="button"
                                onClick={() => void onSwitchSolveMode("hybrid")}
                                className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                              >
                                <span>切回混合模式</span>
                              </button>
                            )}
                            {enabledBanksCount === 0 && (
                              <button
                                type="button"
                                onClick={() => onNavigate("banks")}
                                className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                              >
                                <BookOpen size={13} />
                                <span>去启用题库</span>
                              </button>
                            )}
                          </>
                        )}
                        {errorDiagnosis.kind === "non_question" && (
                          <button
                            type="button"
                            onClick={() => void onTriggerCrop("watch_region", false)}
                            className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                          >
                            <Crosshair size={13} />
                            <span>重新划定监控区</span>
                          </button>
                        )}
                        {(errorDiagnosis.kind === "no_model" || errorDiagnosis.kind === "auth" || errorDiagnosis.kind === "other") && (
                          <button
                            type="button"
                            onClick={() => onNavigate("models")}
                            className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                          >
                            <Cpu size={13} />
                            <span>前往模型中心配置</span>
                          </button>
                        )}
                        {errorDiagnosis.kind === "permission" && isMac && (
                          <button
                            type="button"
                            onClick={() => void ipc.openScreenCaptureSettings()}
                            className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                          >
                            <Shield size={13} />
                            <span>前往系统设置授权 ↗</span>
                          </button>
                        )}
                        {errorDiagnosis.kind === "no_model" && banks.length === 0 && (
                          <button
                            type="button"
                            disabled={seeding}
                            onClick={() => void handleSeedDemo()}
                            className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                          >
                            <BookOpen size={13} />
                            <span>{seeding ? "写入中…" : "一键写入 4 题示例库"}</span>
                          </button>
                        )}
                        {errorDiagnosis.kind === "network" && (
                          <button
                            type="button"
                            onClick={() => onNavigate("models")}
                            className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                          >
                            <Sparkles size={13} />
                            <span>配置备线模型容灾</span>
                          </button>
                        )}
                        {errorDiagnosis.kind !== "bank_miss" && (
                          <button
                            type="button"
                            onClick={() => void handleRetryCurrent()}
                            className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                          >
                            <RotateCcw size={12.5} />
                            <span>重新识题</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {(detail.ocrText || detail.screenshotDataUrl) && (
                  <div className="space-y-2 text-[12px]">
                    <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                      本次已捕获上下文（便于核对）
                    </div>
                    {detail.ocrText && (
                      <pre
                        className="max-h-36 select-text overflow-y-auto whitespace-pre-wrap rounded-lg border p-3 font-mono-num text-[11.5px]"
                        style={{
                          background: "var(--bg-canvas)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)"
                        }}
                      >
                        {detail.ocrText}
                      </pre>
                    )}
                    {detail.screenshotDataUrl && (
                      <button
                        type="button"
                        onClick={() => setLightboxOpen(true)}
                        className="flex items-center gap-1 text-[11.5px]"
                        style={{ color: "var(--accent-primary)" }}
                      >
                        <Eye size={12} />
                        <span>查看本次截图原图</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : detail && badge ? (
              /* ---------- 有效答案聚焦卡 ---------- */
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold"
                      style={{ background: badge.bg, color: badge.color }}
                    >
                      {badge.label}
                    </span>
                    {detail.qtype && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          background: "var(--bg-surface-elevated)",
                          color: "var(--text-secondary)"
                        }}
                      >
                        {detail.qtype}
                      </span>
                    )}
                    <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                      {detail.displayModel} · {detail.totalDurationMs}ms
                      {detail.totalTokens > 0 ? ` · ${detail.totalTokens} tok` : ""}
                      {detail.costCny != null ? ` · ¥${detail.costCny.toFixed(4)}` : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <IconPill active={copied} onClick={() => void handleCopyAnswer()} title="复制答案">
                      {copied ? <Check size={12.5} /> : <Copy size={12.5} />}
                      <span>{copied ? "已复制" : "复制"}</span>
                    </IconPill>
                    <IconPill
                      active={detail.isFavorite}
                      tone="warning"
                      onClick={() => void handleToggleReview("isFavorite")}
                      title="收藏本题"
                    >
                      <Star size={12.5} fill={detail.isFavorite ? "currentColor" : "none"} />
                    </IconPill>
                    <IconPill
                      active={detail.isWrong}
                      tone="danger"
                      onClick={() => void handleToggleReview("isWrong")}
                      title="标为错题"
                    >
                      <Flag size={12.5} />
                    </IconPill>
                    <IconPill onClick={() => setAddBankOpen(true)} title="收录到本地题库">
                      <BookPlus size={12.5} />
                      <span>收录</span>
                    </IconPill>
                    <IconPill onClick={() => void handleRetryCurrent()} title="基于原图强制模型重识">
                      <RotateCcw size={12.5} />
                      <span>重识</span>
                    </IconPill>
                  </div>
                </div>

                {/* 答案主区 */}
                <div
                  className="rounded-xl border p-4"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-subtle)"
                  }}
                >
                  <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                    最终答案
                  </div>
                  {multiTokens.length >= 2 ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {multiTokens.map((tok, i) => (
                        <span
                          key={i}
                          className="rounded-lg border px-3 py-1.5 font-mono-num text-[22px] font-bold"
                          style={{
                            background: "var(--bg-surface)",
                            borderColor: "var(--border-strong)",
                            color: "var(--semantic-success)"
                          }}
                        >
                          {tok}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div
                      className="mt-1 select-text font-mono-num text-[32px] font-bold leading-tight break-words"
                      style={{ color: "var(--semantic-success)" }}
                    >
                      {detail.answer}
                    </div>
                  )}
                </div>

                {/* 详情切换（解析与题干 / OCR 原文 / 原题截图） */}
                <div
                  className="flex items-center justify-between border-b pb-2"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ["explain", "考点解析与题干"],
                        ["ocr", "OCR 原文"],
                        ["image", "原题截图"]
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setDetailTab(key)}
                        className="rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors"
                        style={{
                          background: detailTab === key ? "var(--sidebar-accent)" : "transparent",
                          color: detailTab === key ? "var(--sidebar-accent-fg)" : "var(--text-secondary)"
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {detail.screenshotDataUrl && (
                    <button
                      type="button"
                      onClick={() => setLightboxOpen(true)}
                      className="flex items-center gap-1 text-[11.5px]"
                      style={{ color: "var(--accent-primary)" }}
                    >
                      <Eye size={12} />
                      <span>灯箱看原图</span>
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto text-[13px] leading-relaxed">
                  {detailTab === "explain" && (
                    <div className="space-y-3 select-text">
                      {detail.reason && (
                        <div>
                          <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                            考点解析
                          </div>
                          <p className="mt-1 whitespace-pre-wrap">{detail.reason}</p>
                        </div>
                      )}
                      {detail.questionText && (
                        <div>
                          <div className="text-[11px] font-semibold" style={{ color: "var(--text-muted)" }}>
                            识别题干与选项
                          </div>
                          <p
                            className="mt-1 whitespace-pre-wrap rounded-lg border p-3 text-[12.5px]"
                            style={{
                              background: "var(--bg-canvas)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)"
                            }}
                          >
                            {detail.questionText}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {detailTab === "ocr" && (
                    <pre
                      className="select-text whitespace-pre-wrap rounded-lg border p-3 font-mono-num text-[12px]"
                      style={{
                        background: "var(--bg-canvas)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)"
                      }}
                    >
                      {detail.ocrText || "（本次识题跳过了本地 OCR 或未提取到文本）"}
                    </pre>
                  )}

                  {detailTab === "image" && (
                    <div className="flex flex-col items-center gap-2">
                      {detail.screenshotDataUrl ? (
                        <img
                          src={detail.screenshotDataUrl}
                          alt="原题截图"
                          onClick={() => setLightboxOpen(true)}
                          className="max-h-[260px] cursor-zoom-in rounded-xl border object-contain"
                          style={{ borderColor: "var(--border-strong)" }}
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1 py-10 text-[12px]" style={{ color: "var(--text-muted)" }}>
                          <ImageIcon size={20} />
                          <span>原图已被清理或不存在</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
                <div
                  className="flex h-11 w-11 items-center justify-center rounded-2xl"
                  style={{ background: "var(--bg-surface-elevated)", color: "var(--text-secondary)" }}
                >
                  <Crosshair size={20} />
                </div>
                <div className="text-[15px] font-semibold">尚无识题结果</div>
                <p className="max-w-[360px] text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
                  按 {isMac ? "⌥⇧2" : "Alt+Shift+2"} 框选任意题目，或返回「启动指引」一键体验演练。
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onTriggerCrop("solve", false)}
                    className="btn-primary rounded-lg px-4 py-1.5 text-[12px] font-semibold"
                  >
                    立即框选识题
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("guide")}
                    className="btn-secondary rounded-lg px-3.5 py-1.5 text-[12px] font-medium"
                  >
                    回到启动指引
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 右栏：固定监控区 + 最近 10 条流水 */}
          <div className="flex flex-col gap-4">
            {/* 固定监控区卡片（无“哑巴灰按钮”，未锁定时清晰给出前置引导） */}
            <section className="codex-card flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Pin size={14.5} style={{ color: "var(--accent-primary)" }} />
                  <h2 className="text-[13.5px] font-semibold">固定监控区与自动监测</h2>
                </div>
                {watchState?.hasRegion ? (
                  <button
                    type="button"
                    onClick={() => void onToggleWatch()}
                    className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                    style={{
                      background: watchState.enabled
                        ? "var(--semantic-success-soft)"
                        : "var(--bg-surface-elevated)",
                      borderColor: watchState.enabled ? "var(--semantic-success)" : "var(--border-strong)",
                      color: watchState.enabled ? "var(--semantic-success)" : "var(--text-secondary)"
                    }}
                  >
                    <Radio size={11} className={watchState.enabled ? "animate-pulse" : ""} />
                    <span>{watchState.enabled ? "自动监测中" : "开启自动监测"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void onTriggerCrop("watch_region", false)}
                    title="需要先框选固定监控区域后才能开启自动监测"
                    className="flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium"
                    style={{
                      background: "var(--semantic-warning-soft)",
                      borderColor: "transparent",
                      color: "var(--semantic-warning)"
                    }}
                  >
                    <Radio size={10.5} />
                    <span>先划定监控区</span>
                  </button>
                )}
              </div>

              {watchState?.region ? (
                <div
                  className="rounded-lg border p-2.5 font-mono-num text-[11.5px]"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)"
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                      {watchState.region.monitorName}
                    </span>
                    <span>DPI {watchState.region.scaleFactor.toFixed(1)}×</span>
                  </div>
                  <div className="mt-1 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    逻辑 {Math.round(watchState.region.logicalRect.width)}×
                    {Math.round(watchState.region.logicalRect.height)} @ (
                    {Math.round(watchState.region.logicalRect.x)},{" "}
                    {Math.round(watchState.region.logicalRect.y)}) · 物理{" "}
                    {watchState.region.physicalRect.width}×{watchState.region.physicalRect.height}px
                  </div>
                </div>
              ) : (
                <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                  尚未锁定监控区。划定考题固定区域后，可按 {isMac ? "⌥⇧1" : "Alt+Shift+1"} 一键复刷或开启 800ms dHash 自动监测。
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void onTriggerCrop("watch_region", false)}
                  className="btn-secondary flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium"
                >
                  <Crosshair size={12.5} />
                  <span>{watchState?.hasRegion ? "重新划定监控区" : "框选固定监控区"}</span>
                </button>

                {watchState?.hasRegion && (
                  <>
                    <button
                      type="button"
                      onClick={() => void onTriggerQuickSolve(false)}
                      className="btn-secondary rounded-lg px-2.5 py-1.5 text-[12px] font-medium"
                    >
                      识别监控区
                    </button>
                    <button
                      type="button"
                      onClick={() => void onClearWatchRegion()}
                      className="btn-ghost flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px]"
                    >
                      <PinOff size={12} />
                      <span>清除</span>
                    </button>
                  </>
                )}
              </div>
            </section>

            {/* 最近 10 条识题流水（修复 error 误标成 [模型] Bug） */}
            <section className="codex-card flex flex-1 flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <History size={14} style={{ color: "var(--text-secondary)" }} />
                  <h2 className="text-[13.5px] font-semibold">最近识题流水</h2>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate("history")}
                  className="text-[11.5px] font-medium"
                  style={{ color: "var(--accent-primary)" }}
                >
                  全部记录 ({totalHistoryCount}) →
                </button>
              </div>

              {unreadNewCount > 0 && (
                <button
                  type="button"
                  onClick={jumpToLatestRecord}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-semibold"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent-primary)"
                  }}
                >
                  <span>↑ 有 {unreadNewCount} 条新结果 · 查看最新</span>
                </button>
              )}

              <div
                ref={historyListRef}
                onScroll={(e) => {
                  const top = e.currentTarget.scrollTop;
                  if (top > 40 && autoFollowLatest) {
                    setAutoFollowLatest(false);
                  } else if (top <= 8 && selectedId === recentRecords[0]?.id && !autoFollowLatest) {
                    setAutoFollowLatest(true);
                    setUnreadNewCount(0);
                  }
                }}
                className="flex max-h-[320px] flex-col gap-1.5 overflow-y-auto pr-0.5"
              >
                {recentRecords.length === 0 ? (
                  <div className="py-10 text-center text-[12px]" style={{ color: "var(--text-muted)" }}>
                    完成首次识题后将在此实时滚动展示
                  </div>
                ) : (
                  recentRecords.slice(0, 10).map((item, idx) => {
                    const active = item.id === selectedId;
                    const isDiag = isDiagnosticRecord(item.resultSource, item.answer, item.reason);
                    const b = sourceBadgeStyle(item.resultSource, item.usedBackup);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSelectedId(item.id);
                          if (idx === 0) {
                            setAutoFollowLatest(true);
                            setUnreadNewCount(0);
                          } else {
                            setAutoFollowLatest(false);
                          }
                        }}
                        className="flex flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors"
                        style={{
                          background: active ? "var(--sidebar-accent)" : "var(--bg-surface-elevated)",
                          borderColor: active ? "var(--border-strong)" : "transparent"
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="truncate font-mono-num text-[12.5px] font-semibold"
                            style={{
                              color: isDiag
                                ? item.resultSource === "error"
                                  ? "var(--semantic-danger)"
                                  : "var(--semantic-warning)"
                                : "var(--semantic-success)"
                            }}
                          >
                            {isDiag ? b.label : item.answer || "—"}
                          </span>
                          <span className="shrink-0 font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                            {formatRelTime(item.createdAt)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate" style={{ color: "var(--text-secondary)" }}>
                            {isDiag
                              ? item.reason || item.questionText || "点击查看诊断与修复建议"
                              : item.questionText || item.displayModel || "（无题干摘要）"}
                          </span>
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                            style={{ background: b.bg, color: b.color }}
                          >
                            {b.short}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* 高清原图灯箱 */}
      {lightboxOpen && detail?.screenshotDataUrl && (
        <div
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: "rgba(8, 10, 16, 0.80)", backdropFilter: "blur(8px)" }}
        >
          <img
            src={detail.screenshotDataUrl}
            alt="原题高清大图"
            className="max-h-[90vh] max-w-[92vw] rounded-xl border shadow-2xl"
            style={{ borderColor: "var(--border-strong)" }}
          />
        </div>
      )}

      <AddToBankModal
        open={addBankOpen}
        record={detail}
        banks={banks}
        onClose={() => setAddBankOpen(false)}
        onAdded={async (bankName) => {
          await onRecordsChanged();
          setBanner({ tone: "ok", text: `已成功收录本题至「${bankName}」，Rust 题库索引已实时刷新。` });
        }}
      />
    </div>
  );
}

function ReadinessPill({
  ok,
  label,
  onClick
}: {
  ok: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium transition-colors hover:opacity-90"
      style={{
        background: ok ? "var(--semantic-success-soft)" : "var(--semantic-warning-soft)",
        borderColor: "transparent",
        color: ok ? "var(--semantic-success)" : "var(--semantic-warning)"
      }}
    >
      {ok ? <CheckCircle2 size={12.5} /> : <Circle size={12} />}
      <span>{label}</span>
    </button>
  );
}

function IconPill({
  children,
  onClick,
  active,
  tone = "accent",
  title
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  tone?: "accent" | "warning" | "danger";
  title?: string;
}) {
  const styles = {
    accent: { bg: "var(--accent-soft)", color: "var(--accent-primary)" },
    warning: { bg: "var(--semantic-warning-soft)", color: "var(--semantic-warning)" },
    danger: { bg: "var(--semantic-danger-soft)", color: "var(--semantic-danger)" }
  }[tone];

  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors"
      style={{
        background: active ? styles.bg : "var(--bg-surface-elevated)",
        borderColor: active ? "transparent" : "var(--border-subtle)",
        color: active ? styles.color : "var(--text-secondary)"
      }}
    >
      {children}
    </button>
  );
}
