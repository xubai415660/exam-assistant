import { Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { BankSummary, QuestionRow, UpsertQuestionPayload } from "../../lib/ipc";

const LETTERS = ["A", "B", "C", "D", "E", "F"];
const QTYPES = ["单选题", "多选题", "判断题", "填空题", "简答题"];

export function QuestionEditorModal({
  banks,
  defaultBankId,
  editing,
  saving,
  onSave,
  onClose
}: {
  banks: BankSummary[];
  defaultBankId: string;
  editing: QuestionRow | null;
  saving: boolean;
  onSave: (payload: UpsertQuestionPayload) => void;
  onClose: () => void;
}) {
  const [bankId, setBankId] = useState(editing?.bankId || defaultBankId || banks[0]?.id || "");
  const [qtype, setQtype] = useState(editing?.qtype || "单选题");
  const [seqNo, setSeqNo] = useState(editing?.seqNo || "");
  const [category, setCategory] = useState(editing?.category || "");
  const [prompt, setPrompt] = useState(editing?.prompt || "");
  const [options, setOptions] = useState<string[]>(
    editing?.options?.length ? editing.options : ["", "", "", ""]
  );
  const [answer, setAnswer] = useState(editing?.answer || "");
  const [explanation, setExplanation] = useState(editing?.explanation || "");

  const isChoice = qtype === "单选题" || qtype === "多选题" || qtype === "判断题";

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankId || !prompt.trim() || !answer.trim()) return;
    onSave({
      id: editing?.id,
      bankId,
      seqNo: seqNo.trim(),
      qtype,
      category: category.trim(),
      prompt: prompt.trim(),
      options: isChoice ? options : [],
      answer: answer.trim(),
      explanation: explanation.trim()
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end"
      style={{ background: "rgba(10, 12, 18, 0.45)", backdropFilter: "blur(5px)" }}
    >
      <form
        onSubmit={handleSubmit}
        className="flex h-full w-full max-w-[520px] flex-col border-l shadow-2xl"
        style={{ background: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <h3 className="text-[14.5px] font-semibold">{editing ? "编辑题目" : "新增题目"}</h3>
          <button type="button" onClick={onClose} style={{ color: "var(--text-muted)" }}>
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto p-5 text-[12.5px]">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span style={{ color: "var(--text-secondary)" }}>所属题库</span>
              <select
                value={bankId}
                disabled={Boolean(editing)}
                onChange={(e) => setBankId(e.target.value)}
                className="rounded-lg border px-2.5 py-1.5 outline-none disabled:opacity-60"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span style={{ color: "var(--text-secondary)" }}>题型</span>
              <select
                value={qtype}
                onChange={(e) => setQtype(e.target.value)}
                className="rounded-lg border px-2.5 py-1.5 outline-none"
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

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span style={{ color: "var(--text-secondary)" }}>题号（可选）</span>
              <input
                type="text"
                value={seqNo}
                onChange={(e) => setSeqNo(e.target.value)}
                placeholder="如 101"
                className="rounded-lg border px-2.5 py-1.5 outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span style={{ color: "var(--text-secondary)" }}>章节 / 分类（可选）</span>
              <input
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="如 前端基础 / 网络"
                className="rounded-lg border px-2.5 py-1.5 outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span style={{ color: "var(--text-secondary)" }}>题干内容 *</span>
            <textarea
              rows={3}
              required
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="输入完整题干…"
              className="rounded-lg border p-2.5 outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
          </label>

          {isChoice && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span style={{ color: "var(--text-secondary)" }}>
                  选项内容{qtype === "判断题" ? "（判断题可全部留空）" : ""}
                </span>
                {options.length < 6 && (
                  <button
                    type="button"
                    onClick={() => setOptions((prev) => [...prev, ""])}
                    className="flex items-center gap-1 text-[11.5px] font-medium"
                    style={{ color: "var(--accent-primary)" }}
                  >
                    <Plus size={12} /> 添加选项
                  </button>
                )}
              </div>
              {options.map((opt, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="w-5 text-center font-mono-num font-semibold" style={{ color: "var(--text-muted)" }}>
                    {LETTERS[idx]}
                  </span>
                  <input
                    type="text"
                    value={opt}
                    onChange={(e) =>
                      setOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                    }
                    placeholder={`选项 ${LETTERS[idx]}`}
                    className="flex-1 rounded-lg border px-2.5 py-1.5 outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  {options.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setOptions((prev) => prev.filter((_, i) => i !== idx))}
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <label className="flex flex-col gap-1">
            <span style={{ color: "var(--text-secondary)" }}>
              正确答案 *（单选填如 A，多选填如 ACD，判断填 正确/错误 或 A/B）
            </span>
            <input
              type="text"
              required
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 font-mono-num font-semibold outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--semantic-success)"
              }}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span style={{ color: "var(--text-secondary)" }}>考点解析（可选）</span>
            <textarea
              rows={3}
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              placeholder="补充解题要点与易错提示…"
              className="rounded-lg border p-2.5 outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
          </label>
        </div>

        <div
          className="flex items-center justify-end gap-2 border-t px-5 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border px-3.5 py-1.5 text-[12.5px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !prompt.trim() || !answer.trim()}
            className="rounded-lg px-4 py-1.5 text-[12.5px] font-medium text-white disabled:opacity-50"
            style={{ background: "var(--accent-primary)" }}
          >
            {saving ? "保存中…" : "保存并刷新索引"}
          </button>
        </div>
      </form>
    </div>
  );
}
