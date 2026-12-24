import { BookPlus, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type BankSummary,
  type SolveRecordDetail
} from "../../lib/ipc";

const LETTERS = ["A", "B", "C", "D", "E", "F"];
const QTYPES = ["单选题", "多选题", "判断题", "填空题", "简答题"];

export function AddToBankModal({
  open,
  record,
  banks,
  onClose,
  onAdded
}: {
  open: boolean;
  record: SolveRecordDetail | null;
  banks: BankSummary[];
  onClose: () => void;
  onAdded: (bankName: string) => Promise<void>;
}) {
  const [bankId, setBankId] = useState("");
  const [qtype, setQtype] = useState("单选题");
  const [category, setCategory] = useState("");
  const [prompt, setPrompt] = useState("");
  const [options, setOptions] = useState<string[]>(["", "", "", ""]);
  const [answer, setAnswer] = useState("");
  const [explanation, setExplanation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !record) return;
    setBankId((prev) => (banks.some((b) => b.id === prev) ? prev : banks[0]?.id ?? ""));
    const detectedType = QTYPES.find((t) => record.qtype.includes(t.replace("题", ""))) ?? "单选题";
    setQtype(detectedType);
    setCategory("");
    setPrompt(record.questionText || record.ocrText || "");
    const opts = record.options.length >= 2 ? [...record.options] : ["", "", "", ""];
    while (opts.length < 4 && detectedType !== "判断题") opts.push("");
    setOptions(opts.slice(0, 6));
    setAnswer(record.answer.replace(/[（(][^）)]*[）)]/g, "").trim());
    setExplanation(record.reason || "");
    setError("");
  }, [open, record, banks]);

  if (!open || !record) return null;

  const handleCommit = async () => {
    if (!isTauriRuntime()) return;
    if (!bankId) {
      setError("请先在「题库中心」创建或导入至少一个本地题库。");
      return;
    }
    if (!prompt.trim() || !answer.trim()) {
      setError("题干与答案均不能为空。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const cleanOpts = options.map((o) => o.trim()).filter(Boolean);
      await ipc.upsertQuestion({
        bankId,
        qtype,
        category: category.trim(),
        prompt: prompt.trim(),
        options: cleanOpts,
        answer: answer.trim(),
        explanation: explanation.trim()
      });
      const bankName = banks.find((b) => b.id === bankId)?.name ?? "本地题库";
      await onAdded(bankName);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(15, 23, 42, 0.48)", backdropFilter: "blur(6px)" }}
    >
      <div
        className="glass-hud flex max-h-[86vh] w-full max-w-[560px] flex-col gap-3.5 overflow-y-auto rounded-2xl p-5"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookPlus size={16} style={{ color: "var(--accent-primary)" }} />
            <h3 className="text-[15px] font-semibold">一键收录至本地题库</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg border"
            style={{ borderColor: "var(--border-subtle)", color: "var(--text-muted)" }}
          >
            <X size={14} />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">目标本地题库</span>
            <select
              value={bankId}
              onChange={(e) => setBankId(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            >
              {banks.length === 0 ? (
                <option value="">（尚无本地题库）</option>
              ) : (
                banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.totalCount}题)
                  </option>
                ))
              )}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">题型</span>
            <select
              value={qtype}
              onChange={(e) => setQtype(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            >
              {QTYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="flex flex-col gap-1 text-[12px]">
          <span className="font-medium">题干</span>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="rounded-lg border p-2.5 text-[12.5px] outline-none"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          />
        </label>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium">选项（选填，留空自动忽略）</span>
            {options.length < 6 && (
              <button
                type="button"
                onClick={() => setOptions((prev) => [...prev, ""])}
                className="text-[11px]"
                style={{ color: "var(--accent-primary)" }}
              >
                + 增加选项
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {options.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <span className="w-5 font-mono-num text-[11.5px] font-semibold" style={{ color: "var(--text-muted)" }}>
                  {LETTERS[idx]}.
                </span>
                <input
                  type="text"
                  value={opt}
                  onChange={(e) =>
                    setOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                  }
                  placeholder={`选项 ${LETTERS[idx]}`}
                  className="flex-1 rounded-lg border px-2 py-1 text-[12px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">标准答案（如 A / ABC / 正确）</span>
            <input
              type="text"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 font-mono-num text-[12.5px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">分类 / 章节（可选）</span>
            <input
              type="text"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="例如：CSS / ES6"
              className="rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-[12px]">
          <span className="font-medium">考点解析</span>
          <textarea
            rows={2}
            value={explanation}
            onChange={(e) => setExplanation(e.target.value)}
            className="rounded-lg border p-2.5 text-[12px] outline-none"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          />
        </label>

        {error && (
          <div
            className="rounded-lg border px-3 py-2 text-[12px]"
            style={{
              background: "var(--semantic-danger-soft)",
              borderColor: "var(--semantic-danger)",
              color: "var(--semantic-danger)"
            }}
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border px-3.5 py-1.5 text-[12px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving || banks.length === 0}
            onClick={() => void handleCommit()}
            className="rounded-lg px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--accent-primary)" }}
          >
            {saving ? "收录中…" : "确认入库并刷新索引"}
          </button>
        </div>
      </div>
    </div>
  );
}
