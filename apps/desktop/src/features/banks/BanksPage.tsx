import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileDown,
  FolderPlus,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BankSummary,
  type ImportPreviewResponse,
  type QuestionPageResult,
  type QuestionRow,
  type UpsertQuestionPayload
} from "../../lib/ipc";
import { ImportPreviewModal } from "./ImportPreviewModal";
import { QuestionEditorModal } from "./QuestionEditorModal";

const LETTERS = ["A", "B", "C", "D", "E", "F"];
const PAGE_SIZE = 25;

export function BanksPage({
  banks,
  onBanksChanged
}: {
  banks: BankSummary[];
  onBanksChanged: () => Promise<void>;
}) {
  const [selectedBankId, setSelectedBankId] = useState<string>("");
  const [qtypeFilter, setQtypeFilter] = useState<string>("");
  const [keyword, setKeyword] = useState<string>("");
  const [debouncedKw, setDebouncedKw] = useState<string>("");
  const [page, setPage] = useState<number>(0);
  const [quizMode, setQuizMode] = useState<boolean>(true);
  const [revealedIds, setRevealedIds] = useState<Set<number>>(new Set());

  const [questionPage, setQuestionPage] = useState<QuestionPageResult>({
    items: [],
    total: 0,
    page: 0,
    pageSize: PAGE_SIZE
  });
  const [loadingQuestions, setLoadingQuestions] = useState(false);

  const [banner, setBanner] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [committing, setCommitting] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<QuestionRow | null>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);

  const [newBankOpen, setNewBankOpen] = useState(false);
  const [newBankName, setNewBankName] = useState("");
  const [newBankDesc, setNewBankDesc] = useState("");
  const [seedingMock, setSeedingMock] = useState(false);
  const querySeqRef = useRef<number>(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedKw(keyword);
      setPage(0);
    }, 180);
    return () => clearTimeout(t);
  }, [keyword]);

  const loadQuestions = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const seq = ++querySeqRef.current;
    setLoadingQuestions(true);
    try {
      const res = await ipc.queryQuestions({
        bankId: selectedBankId || undefined,
        qtype: qtypeFilter || undefined,
        keyword: debouncedKw || undefined,
        page,
        pageSize: PAGE_SIZE
      });
      if (seq !== querySeqRef.current) return;
      setQuestionPage(res);
    } catch (err) {
      if (seq !== querySeqRef.current) return;
      setBanner({ tone: "err", text: `加载题目失败：${String(err)}` });
    } finally {
      if (seq === querySeqRef.current) {
        setLoadingQuestions(false);
      }
    }
  }, [selectedBankId, qtypeFilter, debouncedKw, page]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions, banks]);

  const handlePickImportFile = async () => {
    if (!isTauriRuntime()) return;
    try {
      const selected = await openDialog({
        title: "选择题库文件（Excel / CSV / JSON）",
        multiple: false,
        filters: [{ name: "题库文件", extensions: ["xlsx", "xls", "csv", "json"] }]
      });
      if (!selected || typeof selected !== "string") return;
      setBanner({ tone: "info", text: "正在解析并校验题库文件…" });
      const prev = await ipc.previewBankImport(selected);
      setBanner(null);
      setPreview(prev);
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleCommitImport = async (customName: string, description: string) => {
    if (!preview) return;
    setCommitting(true);
    try {
      const created = await ipc.commitBankImport(preview.draftId, customName, description);
      setPreview(null);
      setSelectedBankId(created.id);
      setPage(0);
      await onBanksChanged();
      setBanner({
        tone: "ok",
        text: `已导入「${created.name}」（共 ${created.totalCount} 道题），Rust 匹配索引已实时刷新。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `导入失败：${String(err)}` });
    } finally {
      setCommitting(false);
    }
  };

  const handleCancelImport = async () => {
    if (preview) {
      await ipc.discardBankDraft(preview.draftId).catch(() => {});
      setPreview(null);
    }
  };

  const handleImportQuizLens = async () => {
    if (!isTauriRuntime()) return;
    try {
      const selected = await openDialog({
        title: "选择 QuizLens 数据库（qbank.db）",
        multiple: false,
        filters: [{ name: "SQLite 题库", extensions: ["db", "sqlite", "sqlite3"] }]
      });
      if (!selected || typeof selected !== "string") return;
      setBanner({ tone: "info", text: "正在从 QuizLens 数据库迁移题库…" });
      const res = await ipc.importQuizLensDb(selected);
      await onBanksChanged();
      setBanner({
        tone: "ok",
        text: `迁移完成：新增 ${res.importedBanks} 个题库（共 ${res.importedQuestions} 题），跳过重复 ${res.skippedDuplicates} 个。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleExportTemplate = async () => {
    if (!isTauriRuntime()) return;
    const output = await saveDialog({
      title: "保存标准题库导入模板",
      defaultPath: "知微标准题库模板.csv",
      filters: [{ name: "CSV 表格", extensions: ["csv"] }]
    });
    if (!output) return;
    try {
      await ipc.exportBankTemplate(output);
      setBanner({ tone: "ok", text: `标准模板已保存至 ${output}（Excel / Numbers 可直接打开编辑）` });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleToggleBank = async (bank: BankSummary) => {
    try {
      await ipc.toggleBankEnabled(bank.id, !bank.enabled);
      await onBanksChanged();
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleDeleteBank = async (bank: BankSummary) => {
    if (!window.confirm(`确定删除题库「${bank.name}」（共 ${bank.totalCount} 题）吗？此操作不可撤销。`)) return;
    try {
      await ipc.deleteBank(bank.id);
      if (selectedBankId === bank.id) setSelectedBankId("");
      await onBanksChanged();
      setBanner({ tone: "ok", text: `已删除题库「${bank.name}」并刷新匹配索引。` });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleExportBankJson = async (bank: BankSummary) => {
    const output = await saveDialog({
      title: `导出题库「${bank.name}」`,
      defaultPath: `${bank.name}.json`,
      filters: [{ name: "JSON 题库", extensions: ["json"] }]
    });
    if (!output) return;
    try {
      const count = await ipc.exportBankJson(bank.id, output);
      setBanner({ tone: "ok", text: `已导出「${bank.name}」共 ${count} 道题目。` });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleCreateEmptyBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBankName.trim()) return;
    try {
      const created = await ipc.createEmptyBank(newBankName.trim(), newBankDesc.trim());
      setNewBankName("");
      setNewBankDesc("");
      setNewBankOpen(false);
      setSelectedBankId(created.id);
      await onBanksChanged();
      setBanner({ tone: "ok", text: `已创建空白题库「${created.name}」，现在可手动添加或后续收录错题。` });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const handleSeedMockBank = async () => {
    if (!isTauriRuntime() || seedingMock) return;
    setSeedingMock(true);
    try {
      const bank = await ipc.seedMockExamBank();
      setSelectedBankId(bank.id);
      setPage(0);
      await onBanksChanged();
      setBanner({
        tone: "ok",
        text: `已写入并启用内置示例库「${bank.name}」（${bank.totalCount} 题），现可在模拟考场体验 0 Token 秒匹配。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `写入示例题库失败：${String(err)}` });
    } finally {
      setSeedingMock(false);
    }
  };

  const handleSaveQuestion = async (payload: UpsertQuestionPayload) => {
    setSavingQuestion(true);
    try {
      await ipc.upsertQuestion(payload);
      setEditorOpen(false);
      setEditingQuestion(null);
      await onBanksChanged();
      await loadQuestions();
      setBanner({ tone: "ok", text: payload.id ? "题目已更新并刷新索引。" : "新题目已保存并加入索引。" });
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    } finally {
      setSavingQuestion(false);
    }
  };

  const handleDeleteQuestion = async (q: QuestionRow) => {
    if (!window.confirm("确定删除这道题目吗？")) return;
    try {
      await ipc.deleteQuestion(q.id);
      await onBanksChanged();
      await loadQuestions();
    } catch (err) {
      setBanner({ tone: "err", text: String(err) });
    }
  };

  const toggleReveal = (id: number) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const totalPages = Math.max(1, Math.ceil(questionPage.total / PAGE_SIZE));
  const enabledBanks = banks.filter((b) => b.enabled);
  const enabledQuestions = enabledBanks.reduce((sum, b) => sum + b.totalCount, 0);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* 顶部标题与状态提示 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">题库中心</h1>
          <p className="text-[12px]" style={{ color: "var(--text-secondary)" }}>
            共 {banks.length} 个题库 · 已启用 {enabledBanks.length} 个（参与本地 0 Token 秒匹配：{" "}
            <span className="font-mono-num font-semibold" style={{ color: "var(--accent-primary)" }}>
              {enabledQuestions}
            </span>{" "}
            题）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePickImportFile}
            className="btn-primary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
          >
            <Upload size={13} />
            <span>导入题库 (.xlsx / .csv / .json)</span>
          </button>
          <button
            type="button"
            onClick={handleImportQuizLens}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            <Database size={13} />
            <span>导入 QuizLens</span>
          </button>
          <button
            type="button"
            onClick={handleExportTemplate}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-secondary)"
            }}
          >
            <FileDown size={13} />
            <span>导出模板</span>
          </button>
          <button
            type="button"
            onClick={() => setNewBankOpen((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-secondary)"
            }}
          >
            <FolderPlus size={13} />
            <span>新建空库</span>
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
            borderColor: "var(--border-subtle)",
            color:
              banner.tone === "ok"
                ? "var(--semantic-success)"
                : banner.tone === "err"
                  ? "var(--semantic-danger)"
                  : "var(--accent-primary)"
          }}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="ml-3 opacity-70 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {newBankOpen && (
        <form
          onSubmit={handleCreateEmptyBank}
          className="codex-card flex flex-wrap items-center gap-2 p-3"
        >
          <input
            type="text"
            required
            value={newBankName}
            onChange={(e) => setNewBankName(e.target.value)}
            placeholder="新题库名称（如：错题收录本）"
            className="min-w-[200px] flex-1 rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          />
          <input
            type="text"
            value={newBankDesc}
            onChange={(e) => setNewBankDesc(e.target.value)}
            placeholder="备注（可选）"
            className="min-w-[160px] flex-1 rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          />
          <button
            type="submit"
            className="btn-primary rounded-lg px-3.5 py-1.5 text-[12px] font-medium"
          >
            创建
          </button>
        </form>
      )}

      {/* 主体左右双栏 */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[288px_minmax(0,1fr)]">
        {/* 左栏：题库启停与管理列表 */}
        <section className="codex-card flex min-h-0 flex-col overflow-hidden">
          <div
            className="border-b px-3.5 py-2.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="flex items-center justify-between text-[12px] font-semibold">
              <span>本地题库列表</span>
              <button
                type="button"
                onClick={() => {
                  setSelectedBankId("");
                  setPage(0);
                }}
                className="rounded px-2 py-0.5 text-[11px]"
                style={{
                  background: selectedBankId === "" ? "var(--accent-soft)" : "transparent",
                  color: selectedBankId === "" ? "var(--accent-primary)" : "var(--text-muted)"
                }}
              >
                查看全部
              </button>
            </div>
            <p className="mt-1 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
              开启右侧开关的题库将参与识题时的本地 0 Token 优先匹配
            </p>
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
            {banks.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-3 py-10 text-center">
                <BookOpen size={24} style={{ color: "var(--text-muted)" }} />
                <p className="mt-2 text-[12.5px] font-medium">尚未导入题库</p>
                <p className="mt-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                  可导入自有 Excel / CSV / JSON 或 QuizLens，也可先写入 4 题示例库快速演练
                </p>
                <button
                  type="button"
                  disabled={seedingMock}
                  onClick={() => void handleSeedMockBank()}
                  className="btn-primary mt-3 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-semibold disabled:opacity-50"
                >
                  <Sparkles size={12} />
                  <span>{seedingMock ? "写入中…" : "一键写入 4 题示例库"}</span>
                </button>
              </div>
            ) : (
              banks.map((bank) => {
                const selected = selectedBankId === bank.id;
                return (
                  <div
                    key={bank.id}
                    onClick={() => {
                      setSelectedBankId(bank.id);
                      setPage(0);
                    }}
                    className="cursor-pointer rounded-xl border p-3 transition-colors"
                    style={{
                      background: selected ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                      borderColor: selected ? "var(--accent-primary)" : "var(--border-subtle)"
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold">{bank.name}</div>
                        <div className="mt-0.5 truncate text-[11px]" style={{ color: "var(--text-muted)" }}>
                          {bank.sourceFile || "本地题库"}
                        </div>
                      </div>
                      {/* 独立启用/停用 Switch */}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={bank.enabled}
                        title={bank.enabled ? "已启用：参与识题匹配（点击停用）" : "已停用（点击启用）"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleBank(bank);
                        }}
                        className="relative h-5 w-9 shrink-0 rounded-full transition-colors"
                        style={{
                          background: bank.enabled ? "var(--semantic-success)" : "var(--border-strong)"
                        }}
                      >
                        <span
                          className="absolute top-0.5 h-4 w-4 rounded-full shadow transition-transform"
                          style={{
                            left: bank.enabled ? "18px" : "2px",
                            background: bank.enabled ? "var(--btn-success-fg)" : "var(--text-primary)"
                          }}
                        />
                      </button>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 font-mono-num text-[10.5px]">
                      <span
                        className="rounded px-1.5 py-0.5 font-semibold"
                        style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
                      >
                        {bank.totalCount} 题
                      </span>
                      <span style={{ color: "var(--text-muted)" }}>
                        单{bank.singleCount} · 多{bank.multiCount} · 判{bank.judgeCount}
                      </span>
                      {bank.hitCount > 0 && (
                        <span className="ml-auto" style={{ color: "var(--semantic-success)" }}>
                          命中 {bank.hitCount}
                        </span>
                      )}
                    </div>

                    <div
                      className="mt-2 flex items-center justify-end gap-1 border-t pt-1.5"
                      style={{ borderColor: "var(--border-subtle)" }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => handleExportBankJson(bank)}
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:opacity-80"
                        style={{ color: "var(--text-secondary)" }}
                        title="导出为 JSON"
                      >
                        <Download size={11} /> 导出
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBank(bank)}
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:opacity-80"
                        style={{ color: "var(--semantic-danger)" }}
                        title="删除题库"
                      >
                        <Trash2 size={11} /> 删除
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 右栏：题目检索、刷题与单题编辑 */}
        <section className="codex-card flex min-h-0 flex-col overflow-hidden">
          {/* 检索过滤工具栏 */}
          <div
            className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div
              className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
            >
              <Search size={13.5} style={{ color: "var(--text-muted)" }} />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="全文检索题干、选项或解析（支持中文 FTS5）…"
                className="w-full bg-transparent text-[12.5px] outline-none"
                style={{ color: "var(--text-primary)" }}
              />
            </div>

            <select
              value={qtypeFilter}
              onChange={(e) => {
                setQtypeFilter(e.target.value);
                setPage(0);
              }}
              className="rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)"
              }}
            >
              <option value="">全部题型</option>
              <option value="单选题">单选题</option>
              <option value="多选题">多选题</option>
              <option value="判断题">判断题</option>
              <option value="填空题">填空题</option>
              <option value="简答题">简答题</option>
            </select>

            <button
              type="button"
              onClick={() => {
                setQuizMode((v) => !v);
                setRevealedIds(new Set());
              }}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
              style={{
                background: quizMode ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)",
                color: quizMode ? "var(--accent-primary)" : "var(--text-secondary)"
              }}
              title="刷题模式默认隐藏答案；核对模式直接展开答案与解析"
            >
              {quizMode ? <EyeOff size={13} /> : <Eye size={13} />}
              <span>{quizMode ? "刷题模式" : "核对模式"}</span>
            </button>

            <button
              type="button"
              disabled={banks.length === 0}
              onClick={() => {
                setEditingQuestion(null);
                setEditorOpen(true);
              }}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium disabled:opacity-40"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            >
              <Plus size={13} />
              <span>新增题目</span>
            </button>
          </div>

          {/* 题目列表 */}
          <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
            {loadingQuestions ? (
              <div className="py-12 text-center text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                检索中…
              </div>
            ) : questionPage.items.length === 0 ? (
              <div className="py-14 text-center text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                {banks.length === 0 ? "导入题库后，这里将展示可离线搜索与刷题复习的全部题目。" : "没有匹配当前筛选条件的题目。"}
              </div>
            ) : (
              questionPage.items.map((q) => {
                const showAns = !quizMode || revealedIds.has(q.id);
                const ansSet = new Set(q.answer.toUpperCase().split(""));
                return (
                  <article
                    key={q.id}
                    className="rounded-xl border p-3.5"
                    style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span
                          className="rounded px-1.5 py-0.5 font-semibold"
                          style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
                        >
                          {q.qtype}
                        </span>
                        {q.seqNo && (
                          <span className="font-mono-num" style={{ color: "var(--text-muted)" }}>
                            #{q.seqNo}
                          </span>
                        )}
                        <span style={{ color: "var(--text-muted)" }}>{q.bankName}</span>
                        {q.category && (
                          <span
                            className="rounded px-1.5 py-0.5"
                            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                          >
                            {q.category}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingQuestion(q);
                            setEditorOpen(true);
                          }}
                          className="rounded p-1 hover:opacity-80"
                          style={{ color: "var(--text-muted)" }}
                          title="编辑题目"
                        >
                          <Edit3 size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteQuestion(q)}
                          className="rounded p-1 hover:opacity-80"
                          style={{ color: "var(--semantic-danger)" }}
                          title="删除题目"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <p className="mt-2 select-text text-[13.5px] leading-relaxed font-medium whitespace-pre-wrap">
                      {q.prompt}
                    </p>

                    {q.options.some((o) => o.trim()) && (
                      <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {q.options.map((opt, idx) => {
                          if (!opt.trim()) return null;
                          const letter = LETTERS[idx] || String(idx + 1);
                          const isCorrect = showAns && ansSet.has(letter);
                          return (
                            <div
                              key={idx}
                              className="select-text rounded-lg border px-2.5 py-1.5 text-[12.5px]"
                              style={{
                                background: isCorrect ? "var(--semantic-success-soft)" : "var(--bg-surface)",
                                borderColor: isCorrect ? "var(--semantic-success)" : "var(--border-subtle)"
                              }}
                            >
                              <span
                                className="mr-1.5 font-mono-num font-bold"
                                style={{ color: isCorrect ? "var(--semantic-success)" : "var(--text-muted)" }}
                              >
                                {letter}.
                              </span>
                              <span>{opt}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      {quizMode && (
                        <button
                          type="button"
                          onClick={() => toggleReveal(q.id)}
                          className="rounded-md border px-2.5 py-1 text-[11.5px] font-medium"
                          style={{
                            background: "var(--bg-surface)",
                            borderColor: "var(--border-strong)",
                            color: "var(--text-primary)"
                          }}
                        >
                          {showAns ? "隐藏答案" : "查看答案"}
                        </button>
                      )}
                      {showAns && (
                        <div className="flex flex-1 flex-wrap items-center gap-2 text-[12.5px]">
                          <span
                            className="rounded-md px-2 py-0.5 font-mono-num font-bold"
                            style={{ background: "var(--semantic-success-soft)", color: "var(--semantic-success)" }}
                          >
                            正确答案：{q.answer}
                          </span>
                          {q.explanation && (
                            <span className="select-text text-[12px]" style={{ color: "var(--text-secondary)" }}>
                              解析：{q.explanation}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>

          {/* 底部分页条 */}
          <div
            className="flex items-center justify-between border-t px-4 py-2 text-[12px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <span className="font-mono-num" style={{ color: "var(--text-muted)" }}>
              共 {questionPage.total} 道题
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="flex h-7 w-7 items-center justify-center rounded-md border disabled:opacity-40"
                style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
              >
                <ChevronLeft size={14} />
              </button>
              <span className="font-mono-num px-2 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {page + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="flex h-7 w-7 items-center justify-center rounded-md border disabled:opacity-40"
                style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </section>
      </div>

      {preview && (
        <ImportPreviewModal
          preview={preview}
          committing={committing}
          onConfirm={handleCommitImport}
          onCancel={handleCancelImport}
        />
      )}

      {editorOpen && (
        <QuestionEditorModal
          banks={banks}
          defaultBankId={selectedBankId}
          editing={editingQuestion}
          saving={savingQuestion}
          onSave={handleSaveQuestion}
          onClose={() => {
            setEditorOpen(false);
            setEditingQuestion(null);
          }}
        />
      )}
    </div>
  );
}
