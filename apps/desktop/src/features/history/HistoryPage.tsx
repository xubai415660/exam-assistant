import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  BookOpen,
  BookPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Crosshair,
  Download,
  Flag,
  Image as ImageIcon,
  Play,
  RotateCcw,
  Save,
  Search,
  Star,
  Trash2,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BankSummary,
  type HistoryFilter,
  type HistoryPageResult,
  type ProviderItem,
  type ReasoningEffort,
  type SolveRecordDetail,
  type SolveRecordSummary
} from "../../lib/ipc";
import { EFFORT_OPTIONS } from "../models/helpers";
import { diagnoseSolveError, isDiagnosticRecord, sourceBadgeStyle } from "../workspace/WorkspacePage";
import { AddToBankModal } from "./AddToBankModal";

const PAGE_SIZE = 25;

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function HistoryPage({
  banks,
  providers,
  refreshSignal,
  latestRecordId = "",
  initialRecordId,
  onNavigate,
  onSeedMockBank,
  onTriggerCrop,
  onTriggerSampleSolve,
  onRecordsChanged
}: {
  banks: BankSummary[];
  providers: ProviderItem[];
  refreshSignal: number;
  latestRecordId?: string;
  initialRecordId?: string | null;
  onNavigate?: (target: "workspace" | "history" | "banks" | "models" | "usage" | "connect" | "settings") => void;
  onSeedMockBank?: () => Promise<void>;
  onTriggerCrop?: () => void;
  onTriggerSampleSolve?: () => void;
  onRecordsChanged: () => Promise<void>;
}) {
  const [keyword, setKeyword] = useState("");
  const [debouncedKw, setDebouncedKw] = useState("");
  const [timeRange, setTimeRange] = useState<"all" | "today" | "7d" | "30d">("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [qtypeFilter, setQtypeFilter] = useState<string>("all");
  const [quickTab, setQuickTab] = useState<"all" | "favorite" | "wrong">("all");
  const [page, setPage] = useState(0);

  const [listRes, setListRes] = useState<HistoryPageResult>({
    items: [],
    total: 0,
    page: 0,
    pageSize: PAGE_SIZE
  });
  const [loading, setLoading] = useState(false);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});

  // 右侧详情抽屉
  const [selectedId, setSelectedId] = useState<string | null>(initialRecordId ?? null);

  useEffect(() => {
    if (initialRecordId) {
      setSelectedId(initialRecordId);
    }
  }, [initialRecordId]);
  const [detail, setDetail] = useState<SolveRecordDetail | null>(null);
  const [drawerTab, setDrawerTab] = useState<"answer" | "question" | "ocr">("answer");
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [addBankOpen, setAddBankOpen] = useState(false);

  // 换模型重识选择
  const [retryOpen, setRetryOpen] = useState(false);
  const [retryProviderId, setRetryProviderId] = useState("");
  const [retryModelId, setRetryModelId] = useState("");
  const [retryEffort, setRetryEffort] = useState<ReasoningEffort>("");

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  const [unreadNewCount, setUnreadNewCount] = useState<number>(0);
  const listReqSeqRef = useRef<number>(0);
  const detailReqSeqRef = useRef<number>(0);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledRef = useRef<boolean>(false);
  const lastRefreshSignalRef = useRef<number>(refreshSignal);
  const lastKnownHeadIdRef = useRef<string>(latestRecordId);
  const listItemsRef = useRef<SolveRecordSummary[]>([]);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    listItemsRef.current = listRes.items;
  }, [listRes.items]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedKw(keyword);
      setPage(0);
    }, 180);
    return () => clearTimeout(t);
  }, [keyword]);

  const currentFilter = useMemo<HistoryFilter>(
    () => ({
      keyword: debouncedKw || undefined,
      timeRange,
      resultSource: sourceFilter !== "all" ? sourceFilter : undefined,
      qtype: qtypeFilter !== "all" ? qtypeFilter : undefined,
      favoriteOnly: quickTab === "favorite" ? true : undefined,
      wrongOnly: quickTab === "wrong" ? true : undefined
    }),
    [debouncedKw, timeRange, sourceFilter, qtypeFilter, quickTab]
  );

  const loadList = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const seq = ++listReqSeqRef.current;
    setLoading(true);
    try {
      const res = await ipc.listHistory(currentFilter, page, PAGE_SIZE);
      if (seq !== listReqSeqRef.current) return;
      setListRes(res);
    } catch (err) {
      if (seq !== listReqSeqRef.current) return;
      setBanner({ tone: "err", text: `加载识题记录失败：${String(err)}` });
    } finally {
      if (seq === listReqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [currentFilter, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    const headChanged = Boolean(latestRecordId) && latestRecordId !== lastKnownHeadIdRef.current;
    const isGenuinelyNewRecord =
      headChanged &&
      Boolean(lastKnownHeadIdRef.current) &&
      !listItemsRef.current.some((item) => item.id === latestRecordId);
    if (latestRecordId) {
      lastKnownHeadIdRef.current = latestRecordId;
    }

    if (refreshSignal === lastRefreshSignalRef.current && !headChanged) return;
    lastRefreshSignalRef.current = refreshSignal;

    // 用户正在向下翻看历史（scrollTop > 40px）或翻到非第 1 页时，仅真实新增记录才累加 +N 提示，避免收藏/标错/删改误触发（BUG-017）
    if (userScrolledRef.current || page > 0) {
      if (isGenuinelyNewRecord) {
        setUnreadNewCount((c) => c + 1);
      }
      return;
    }
    void loadList();
  }, [refreshSignal, latestRecordId, page, loadList]);

  const handleJumpLatestHistory = () => {
    userScrolledRef.current = false;
    setUnreadNewCount(0);
    if (page !== 0) {
      setPage(0);
    } else {
      void loadList();
    }
    if (listScrollRef.current) {
      listScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // 按需懒加载可见列表缩略图
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const missing = listRes.items.filter((i) => i.thumbPath && !thumbs[i.id]);
    if (missing.length === 0) return;
    let alive = true;
    void Promise.all(
      missing.slice(0, 20).map(async (item) => {
        try {
          const url = await ipc.readHistoryImage(item.thumbPath!);
          return [item.id, url] as const;
        } catch {
          return null;
        }
      })
    ).then((pairs) => {
      if (!alive) return;
      const next: Record<string, string> = {};
      for (const p of pairs) {
        if (p) next[p[0]] = p[1];
      }
      if (Object.keys(next).length > 0) {
        setThumbs((prev) => ({ ...prev, ...next }));
      }
    });
    return () => {
      alive = false;
    };
  }, [listRes.items]);

  const loadDetail = useCallback(async (id: string) => {
    if (!isTauriRuntime()) return;
    const seq = ++detailReqSeqRef.current;
    try {
      const d = await ipc.getHistoryDetail(id);
      if (seq !== detailReqSeqRef.current) return;
      setDetail(d);
      setNoteDraft(d.userNote || "");
    } catch (err) {
      if (seq !== detailReqSeqRef.current) return;
      setBanner({ tone: "err", text: `读取记录详情失败：${String(err)}` });
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail, refreshSignal]);

  useEffect(() => {
    if (!retryProviderId && providers.length > 0) {
      const first = providers.find((p) => p.hasKey) ?? providers[0];
      setRetryProviderId(first.id);
      setRetryModelId(first.models[0]?.modelId ?? "");
    }
  }, [providers, retryProviderId]);

  const handleQuickPatch = async (
    item: SolveRecordSummary,
    patch: { isFavorite?: boolean; isWrong?: boolean; masteryStatus?: "unreviewed" | "reviewing" | "mastered" }
  ) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.updateHistoryReview(item.id, patch);
      await loadList();
      if (selectedId === item.id) {
        await loadDetail(item.id);
      }
      await onRecordsChanged();
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleSaveNote = async () => {
    if (!detail || !isTauriRuntime()) return;
    setSavingNote(true);
    try {
      await ipc.updateHistoryReview(detail.id, { userNote: noteDraft });
      await loadDetail(detail.id);
      await loadList();
      setBanner({ tone: "ok", text: "个人复盘笔记已保存。" });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    } finally {
      setSavingNote(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.deleteHistoryRecord(id);
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
      await loadList();
      await onRecordsChanged();
      setBanner({ tone: "info", text: "已删除该条识题记录及其原图。" });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleExport = async (format: "md" | "json" | "csv") => {
    if (!isTauriRuntime()) return;
    try {
      const extMap = { md: "md", json: "json", csv: "csv" };
      const outPath = await saveDialog({
        title: `导出识题记录 (${format.toUpperCase()})`,
        defaultPath: `lucid-history-${new Date().toISOString().slice(0, 10)}.${extMap[format]}`,
        filters: [{ name: format.toUpperCase(), extensions: [extMap[format]] }]
      });
      if (!outPath) return;
      const count = await ipc.exportHistory(currentFilter, format, outPath);
      setBanner({ tone: "ok", text: `已导出 ${count} 条识题记录至 ${outPath}` });
    } catch (err) {
      setBanner({ tone: "err", text: `导出失败：${String(err)}` });
    }
  };

  const handleCleanupImages = async () => {
    if (!isTauriRuntime()) return;
    try {
      const removed = await ipc.cleanupOldCaptures(30);
      setBanner({ tone: "info", text: `已清理 30 天前的过期截图文件 ${removed} 个（保留文本记录）。` });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleRetryWithModel = async () => {
    if (!detail || !isTauriRuntime()) return;
    try {
      await ipc.retrySolve(detail.id, {
        providerIdOverride: retryProviderId || null,
        modelIdOverride: retryModelId || null,
        effortOverride: retryEffort || null,
        forceModel: true
      });
      setRetryOpen(false);
      setBanner({ tone: "info", text: `已触发「${retryModelId}」基于原图重新识题，可在浮窗或工作台查看实时输出。` });
    } catch (err) {
      setBanner({ tone: "err", text: `重识失败：${String(err)}` });
    }
  };

  const handleCopy = async (id: string, answer: string) => {
    await navigator.clipboard.writeText(answer);
    setCopiedId(id);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1000);
  };

  const totalPages = Math.max(1, Math.ceil(listRes.total / PAGE_SIZE));
  const retryProvider = providers.find((p) => p.id === retryProviderId) ?? null;

  return (
    <div className="mx-auto flex h-full max-w-[1220px] flex-col gap-4">
      {/* 顶部标题与导出 */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[19px] font-semibold tracking-tight">识题记录与复盘中心</h1>
          <p className="mt-0.5 text-[12px]" style={{ color: "var(--text-secondary)" }}>
            SQLite FTS5 全文检索（支持题干、答案、解析、OCR 原文与笔记），关联每次模型调用的真实 Token 与成本。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(["md", "json", "csv"] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={() => void handleExport(fmt)}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            >
              <Download size={12} />
              <span>导出 {fmt.toUpperCase()}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => void handleCleanupImages()}
            className="rounded-lg border px-2.5 py-1.5 text-[11.5px]"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            清理 30 天前原图
          </button>
        </div>
      </div>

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
            borderColor:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)",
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

      {/* 筛选工具栏 */}
      <div className="codex-card flex flex-wrap items-center gap-2 p-3">
        <div
          className="flex min-w-[220px] flex-1 items-center gap-1.5 rounded-lg border px-2.5 py-1.5"
          style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)" }}
        >
          <Search size={13} style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="FTS5 全文搜索题干 / 答案 / 解析 / 笔记…"
            className="w-full bg-transparent text-[12px] outline-none"
            style={{ color: "var(--text-primary)" }}
          />
        </div>

        <select
          value={timeRange}
          onChange={(e) => {
            setTimeRange(e.target.value as "all" | "today" | "7d" | "30d");
            setPage(0);
          }}
          className="rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
          style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
        >
          <option value="all">全部时间</option>
          <option value="today">今天</option>
          <option value="7d">近 7 天</option>
          <option value="30d">近 30 天</option>
        </select>

        <select
          value={sourceFilter}
          onChange={(e) => {
            setSourceFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
          style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
        >
          <option value="all">全部来源</option>
          <option value="bank">本地题库</option>
          <option value="model">视觉模型</option>
          <option value="hybrid">题库+模型混合</option>
          <option value="error">失败记录</option>
        </select>

        <select
          value={qtypeFilter}
          onChange={(e) => {
            setQtypeFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
          style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
        >
          <option value="all">全部题型</option>
          <option value="单选题">单选题</option>
          <option value="多选题">多选题</option>
          <option value="判断题">判断题</option>
          <option value="多题">同屏多题</option>
        </select>

        <div
          className="flex items-center rounded-lg border p-0.5"
          style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
        >
          {(
            [
              ["all", "全部"],
              ["favorite", "★ 收藏"],
              ["wrong", "✕ 错题本"]
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setQuickTab(key);
                setPage(0);
              }}
              className="rounded-md px-2.5 py-1 text-[11.5px] font-medium"
              style={{
                background: quickTab === key ? "var(--bg-surface)" : "transparent",
                color: quickTab === key ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Master-Detail 主区 */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_460px]">
        {/* 左侧主列表 */}
        <section className="codex-card flex flex-col overflow-hidden">
          {unreadNewCount > 0 && (
            <button
              type="button"
              onClick={handleJumpLatestHistory}
              className="flex items-center justify-center gap-1.5 border-b px-3 py-1.5 text-[11.5px] font-semibold"
              style={{
                background: "var(--accent-soft)",
                borderColor: "var(--border-subtle)",
                color: "var(--accent-primary)"
              }}
            >
              <span>↑ 有 {unreadNewCount} 条新结果 · 查看最新</span>
            </button>
          )}
          <div
            ref={listScrollRef}
            onScroll={(e) => {
              const top = e.currentTarget.scrollTop;
              userScrolledRef.current = top > 40;
              if (top <= 8 && page === 0 && unreadNewCount > 0) {
                handleJumpLatestHistory();
              }
            }}
            className="flex-1 divide-y overflow-y-auto"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            {loading && listRes.items.length === 0 ? (
              <div className="py-16 text-center text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                加载识题记录中…
              </div>
            ) : listRes.items.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
                <p className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>
                  {debouncedKw || sourceFilter !== "all" || qtypeFilter !== "all" || quickTab !== "all" || timeRange !== "all"
                    ? "没有符合当前筛选条件的识题记录"
                    : "还没有识题记录"}
                </p>
                <p className="max-w-[340px] text-[12px]" style={{ color: "var(--text-muted)" }}>
                  {debouncedKw || sourceFilter !== "all" || qtypeFilter !== "all" || quickTab !== "all" || timeRange !== "all"
                    ? "尝试清空关键词或切换筛选维度。"
                    : "完成任意一次框选识题或免权限演示演练后，这里会自动留存原图、OCR、答案与 Token 耗时明细。"}
                </p>
                {!(debouncedKw || sourceFilter !== "all" || qtypeFilter !== "all" || quickTab !== "all" || timeRange !== "all") &&
                  (onTriggerCrop || onTriggerSampleSolve) && (
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                      {onTriggerCrop && (
                        <button
                          type="button"
                          onClick={onTriggerCrop}
                          className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                        >
                          <Crosshair size={12.5} />
                          <span>开始框选识题</span>
                        </button>
                      )}
                      {onTriggerSampleSolve && (
                        <button
                          type="button"
                          onClick={onTriggerSampleSolve}
                          className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                        >
                          <Play size={12} />
                          <span>演示题图演练</span>
                        </button>
                      )}
                    </div>
                  )}
              </div>
            ) : (
              listRes.items.map((item) => {
                const selected = item.id === selectedId;
                const thumbUrl = thumbs[item.id];
                const isErr = isDiagnosticRecord(item.resultSource, item.answer, item.reason);
                const badge = sourceBadgeStyle(item.resultSource, item.usedBackup);
                const errDiag = isErr ? diagnoseSolveError(item.reason, item.answer, item.resultSource) : null;
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 transition-colors"
                    style={{
                      background: selected ? "var(--accent-soft)" : "transparent",
                      borderColor: "var(--border-subtle)"
                    }}
                  >
                    {/* 56x40 缩略图 */}
                    <div
                      className="flex h-[40px] w-[56px] shrink-0 items-center justify-center overflow-hidden rounded-lg border"
                      style={{
                        background: "var(--bg-surface-elevated)",
                        borderColor: "var(--border-subtle)"
                      }}
                    >
                      {thumbUrl ? (
                        <img src={thumbUrl} alt="缩略图" className="h-full w-full object-cover" />
                      ) : (
                        <ImageIcon size={15} style={{ color: "var(--text-muted)" }} />
                      )}
                    </div>

                    {/* 中间两行高信噪比摘要 */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            background: isErr ? badge.bg : "var(--bg-surface-elevated)",
                            color: isErr ? badge.color : "var(--text-secondary)"
                          }}
                        >
                          {isErr ? badge.short : item.qtype || "题目"}
                        </span>
                        <span className="truncate text-[12.5px] font-medium">
                          {isErr
                            ? errDiag?.title || "本次识题未完成"
                            : item.questionText || item.reason || "（未提取题干）"}
                        </span>
                        {!isErr && item.isFavorite && (
                          <Star size={12} className="shrink-0" style={{ color: "var(--semantic-warning)" }} fill="currentColor" />
                        )}
                        {!isErr && item.isWrong && (
                          <Flag size={12} className="shrink-0" style={{ color: "var(--semantic-danger)" }} />
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                        {isErr ? (
                          <span className="truncate" style={{ color: "var(--text-muted)" }}>
                            {errDiag?.summary || item.reason || "点击右侧查看修复步骤"}
                          </span>
                        ) : (
                          <>
                            <span
                              className="rounded px-1.5 py-0.5 font-mono-num font-bold"
                              style={{
                                background: "var(--semantic-success-soft)",
                                color: "var(--semantic-success)"
                              }}
                            >
                              {item.answer || "—"}
                            </span>
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                              style={{ background: badge.bg, color: badge.color }}
                            >
                              {badge.short}
                            </span>
                            <span style={{ color: "var(--text-secondary)" }}>
                              {item.displayModel || badge.label}
                              {item.usedBackup ? " (备线)" : ""}
                            </span>
                            <span className="font-mono-num" style={{ color: "var(--text-muted)" }}>
                              {item.totalDurationMs > 0 ? `${item.totalDurationMs}ms · ` : ""}
                              {item.totalTokens > 0 ? `${item.totalTokens} tok` : "0 tok"}
                              {item.costCny != null ? ` · ¥${item.costCny.toFixed(4)}` : ""}
                            </span>
                          </>
                        )}
                        <span className="ml-auto font-mono-num text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                          {formatDateTime(item.createdAt)}
                        </span>
                      </div>
                    </div>

                    {/* 右侧快捷动作 */}
                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!isErr && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleCopy(item.id, item.answer)}
                            className="rounded p-1.5 hover:opacity-100"
                            style={{ color: copiedId === item.id ? "var(--semantic-success)" : "var(--text-muted)" }}
                            title="复制答案"
                          >
                            {copiedId === item.id ? <Check size={13} /> : <Copy size={13} />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleQuickPatch(item, { isFavorite: !item.isFavorite })}
                            className="rounded p-1.5"
                            style={{ color: item.isFavorite ? "var(--semantic-warning)" : "var(--text-muted)" }}
                            title="收藏/取消"
                          >
                            <Star size={13} fill={item.isFavorite ? "currentColor" : "none"} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleQuickPatch(item, { isWrong: !item.isWrong })}
                            className="rounded p-1.5"
                            style={{ color: item.isWrong ? "var(--semantic-danger)" : "var(--text-muted)" }}
                            title="标错/取消"
                          >
                            <Flag size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* 分页栏 */}
          <div
            className="flex items-center justify-between border-t px-3.5 py-2 text-[11.5px]"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
          >
            <span className="font-mono-num">
              共 {listRes.total} 条 · 第 {page + 1}/{totalPages} 页
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={page <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="flex h-6 w-6 items-center justify-center rounded border disabled:opacity-40"
                style={{ borderColor: "var(--border-strong)" }}
              >
                <ChevronLeft size={13} />
              </button>
              <button
                type="button"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="flex h-6 w-6 items-center justify-center rounded border disabled:opacity-40"
                style={{ borderColor: "var(--border-strong)" }}
              >
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
        </section>

        {/* 右侧 460px 详情抽屉 */}
        <aside className="codex-card flex flex-col gap-3 p-4">
          {detail ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-semibold">{detail.qtype || "识题详情"}</span>
                    <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {formatDateTime(detail.createdAt)}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="rounded p-1"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X size={14} />
                </button>
              </div>

              {/* 原图预览 */}
              {detail.screenshotDataUrl && (
                <div
                  onClick={() => setLightboxOpen(true)}
                  className="flex max-h-[168px] cursor-zoom-in items-center justify-center overflow-hidden rounded-xl border"
                  style={{ background: "var(--bg-canvas)", borderColor: "var(--border-subtle)" }}
                >
                  <img
                    src={detail.screenshotDataUrl}
                    alt="原题截图"
                    className="max-h-[168px] w-full object-contain"
                  />
                </div>
              )}

              {/* 标签切换 */}
              <div className="flex items-center gap-1 border-b pb-2" style={{ borderColor: "var(--border-subtle)" }}>
                {(
                  [
                    ["answer", "答案与解析"],
                    ["question", "题干与选项"],
                    ["ocr", "OCR 原文"]
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setDrawerTab(k)}
                    className="rounded-md px-2.5 py-1 text-[11.5px] font-medium"
                    style={{
                      background: drawerTab === k ? "var(--accent-soft)" : "transparent",
                      color: drawerTab === k ? "var(--accent-primary)" : "var(--text-secondary)"
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="max-h-[260px] overflow-y-auto text-[12.5px] leading-relaxed select-text">
                {drawerTab === "answer" &&
                  (isDiagnosticRecord(detail.resultSource, detail.answer, detail.reason) ? (
                    (() => {
                      const errDiag = diagnoseSolveError(detail.reason, detail.answer, detail.resultSource);
                      const isSoft = errDiag.kind === "bank_miss" || errDiag.kind === "non_question";
                      return (
                        <div
                          className="space-y-2.5 rounded-xl border p-3"
                          style={{
                            background: isSoft ? "var(--semantic-warning-soft)" : "var(--semantic-danger-soft)",
                            borderColor: isSoft
                              ? "rgba(240, 194, 123, 0.28)"
                              : "rgba(255, 123, 123, 0.24)"
                          }}
                        >
                          <div className="flex items-start gap-2">
                            <AlertCircle
                              size={15}
                              className="mt-0.5 shrink-0"
                              style={{ color: isSoft ? "var(--semantic-warning)" : "var(--semantic-danger)" }}
                            />
                            <div className="min-w-0">
                              <div className="text-[13px] font-semibold" style={{ color: "var(--text-primary)" }}>
                                {errDiag.title}
                              </div>
                              <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                                {errDiag.summary}
                              </p>
                            </div>
                          </div>

                          <ol className="space-y-1 pl-4 text-[11.5px] list-decimal" style={{ color: "var(--text-secondary)" }}>
                            {errDiag.steps.map((s, idx) => (
                              <li key={idx}>{s}</li>
                            ))}
                          </ol>

                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {errDiag.kind === "bank_miss" && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!isTauriRuntime()) return;
                                  void ipc.retrySolve(detail.id, {
                                    forceModel: true,
                                    solveModeOverride: "model_only"
                                  });
                                }}
                                className="btn-primary rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                              >
                                本次改用模型补答
                              </button>
                            )}
                            {onNavigate && (errDiag.kind === "no_model" || errDiag.kind === "auth" || errDiag.kind === "network") && (
                              <button
                                type="button"
                                onClick={() => onNavigate("models")}
                                className="btn-primary flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                              >
                                <Cpu size={12} />
                                <span>配置视觉模型</span>
                              </button>
                            )}
                            {errDiag.kind === "permission" && (
                              <button
                                type="button"
                                onClick={() => void ipc.openScreenCaptureSettings()}
                                className="btn-primary rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                              >
                                前往系统设置授权 ↗
                              </button>
                            )}
                            {onSeedMockBank && errDiag.kind === "no_model" && (
                              <button
                                type="button"
                                onClick={() => void onSeedMockBank()}
                                className="btn-secondary flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium"
                              >
                                <BookOpen size={12} />
                                <span>写入 4 题示例库</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    <div className="space-y-2">
                      <div
                        className="rounded-lg border px-3 py-2 font-mono-num text-[20px] font-bold"
                        style={{
                          background: "var(--bg-surface-elevated)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--semantic-success)"
                        }}
                      >
                        {detail.answer || "—"}
                      </div>
                      {detail.reason && <p className="whitespace-pre-wrap">{detail.reason}</p>}
                    </div>
                  ))}

                {drawerTab === "question" && (
                  <div className="space-y-1.5 whitespace-pre-wrap" style={{ color: "var(--text-secondary)" }}>
                    {detail.questionText || "（未提取结构化题干）"}
                  </div>
                )}

                {drawerTab === "ocr" && (
                  <pre className="whitespace-pre-wrap font-mono-num text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                    {detail.ocrText || "（无本地 OCR 原文）"}
                  </pre>
                )}
              </div>

              {/* Token 与耗时性能条 */}
              <div
                className="rounded-xl border p-2.5 text-[11px]"
                style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between font-semibold">
                  <span>调用遥测与 Token 明细</span>
                  {detail.totalDurationMs > 0 && (
                    <span className="font-mono-num" style={{ color: "var(--text-muted)" }}>
                      端到端 {detail.totalDurationMs}ms
                    </span>
                  )}
                </div>
                {detail.requestLogs.length === 0 ? (
                  <div
                    className="mt-1"
                    style={{
                      color:
                        isDiagnosticRecord(detail.resultSource, detail.answer, detail.reason)
                          ? "var(--text-muted)"
                          : "var(--semantic-success)"
                    }}
                  >
                    {isDiagnosticRecord(detail.resultSource, detail.answer, detail.reason)
                      ? "本次未发起外部模型请求（0 Token）。"
                      : "本地题库命中，未发起外部模型请求（0 Token · ¥0.00）"}
                  </div>
                ) : (
                  <div className="mt-1.5 space-y-1">
                    {detail.requestLogs.map((log) => (
                      <div
                        key={log.id}
                        className="flex flex-wrap items-center justify-between gap-1 rounded border px-2 py-1 font-mono-num text-[10.5px]"
                        style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
                      >
                        <span>
                          {log.isBackup ? "[备线] " : ""}
                          {log.modelId} · {log.status}
                          {log.statusCode ? `(${log.statusCode})` : ""}
                        </span>
                        <span style={{ color: "var(--text-secondary)" }}>
                          入{log.uncachedInputTokens}/缓{log.cacheReadTokens}/出{log.outputTokens}
                          {log.ttftMs != null ? ` · TTFT ${log.ttftMs}ms` : ""}
                          {log.costCny != null ? ` · ¥${log.costCny.toFixed(4)}` : " · 未定价"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 掌握度与个人笔记 */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span style={{ color: "var(--text-secondary)" }}>掌握度</span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ["unreviewed", "未复习"],
                        ["reviewing", "待巩固"],
                        ["mastered", "已掌握"]
                      ] as const
                    ).map(([st, label]) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => void handleQuickPatch(detail, { masteryStatus: st })}
                        className="rounded px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          background:
                            detail.masteryStatus === st ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                          color: detail.masteryStatus === st ? "var(--accent-primary)" : "var(--text-secondary)"
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex gap-1.5">
                  <textarea
                    rows={2}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder="记录易错点或个人复盘笔记…"
                    className="flex-1 rounded-lg border p-2 text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <button
                    type="button"
                    disabled={savingNote}
                    onClick={() => void handleSaveNote()}
                    className="flex shrink-0 items-center justify-center rounded-lg border px-2.5 text-[11.5px] font-medium"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--accent-primary)"
                    }}
                    title="保存笔记"
                  >
                    <Save size={13} />
                  </button>
                </div>
              </div>

              {/* 换模型重识折叠选择器 */}
              {retryOpen && (
                <div
                  className="flex flex-col gap-2 rounded-xl border p-2.5 text-[11.5px]"
                  style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-strong)" }}
                >
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={retryProviderId}
                      onChange={(e) => {
                        const pid = e.target.value;
                        setRetryProviderId(pid);
                        const p = providers.find((x) => x.id === pid);
                        setRetryModelId(p?.models[0]?.modelId ?? "");
                      }}
                      className="rounded border px-2 py-1 text-[11.5px]"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    >
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={retryModelId}
                      onChange={(e) => setRetryModelId(e.target.value)}
                      className="rounded border px-2 py-1 font-mono-num text-[11px]"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    >
                      {(retryProvider?.models ?? []).map((m) => (
                        <option key={m.id} value={m.modelId}>
                          {m.modelId}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={retryEffort}
                      onChange={(e) => setRetryEffort(e.target.value as ReasoningEffort)}
                      className="rounded border px-2 py-1 text-[11.5px]"
                      style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)", color: "var(--text-primary)" }}
                    >
                      {EFFORT_OPTIONS.map((o) => (
                        <option key={o.value || "default"} value={o.value}>
                          思考：{o.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleRetryWithModel()}
                      className="btn-primary rounded-lg px-3 py-1 text-[11.5px] font-semibold"
                    >
                      立即重识
                    </button>
                  </div>
                </div>
              )}

              {/* 底部动作栏 */}
              <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRetryOpen((v) => !v)}
                    className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
                    style={{
                      background: retryOpen ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                      borderColor: retryOpen ? "var(--accent-primary)" : "var(--border-strong)",
                      color: retryOpen ? "var(--accent-primary)" : "var(--text-primary)"
                    }}
                  >
                    <RotateCcw size={12} />
                    <span>换模型重识</span>
                  </button>
                  {!isDiagnosticRecord(detail.resultSource, detail.answer, detail.reason) && (
                    <button
                      type="button"
                      onClick={() => setAddBankOpen(true)}
                      className="btn-primary flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium"
                    >
                      <BookPlus size={12} />
                      <span>收录到题库</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleDelete(detail.id)}
                  className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11.5px]"
                  style={{ color: "var(--semantic-danger)" }}
                >
                  <Trash2 size={12.5} />
                  <span>删除</span>
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              <span>点击左侧任意识题记录查看原图、OCR、Token 耗时与复盘操作</span>
            </div>
          )}
        </aside>
      </div>

      {/* 原图灯箱 */}
      {lightboxOpen && detail?.screenshotDataUrl && (
        <div
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: "rgba(8, 10, 16, 0.78)", backdropFilter: "blur(8px)" }}
        >
          <img
            src={detail.screenshotDataUrl}
            alt="原题大图"
            className="max-h-[90vh] max-w-[92vw] rounded-xl border shadow-2xl"
            style={{ borderColor: "rgba(255,255,255,0.2)" }}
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
          setBanner({ tone: "ok", text: `已将本题收录至「${bankName}」并刷新匹配索引。` });
        }}
      />
    </div>
  );
}
