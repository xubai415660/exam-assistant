import { AlertTriangle, CheckCircle2, FileSpreadsheet, X } from "lucide-react";
import { useState } from "react";
import type { ImportPreviewResponse } from "../../lib/ipc";

export function ImportPreviewModal({
  preview,
  committing,
  onConfirm,
  onCancel
}: {
  preview: ImportPreviewResponse;
  committing: boolean;
  onConfirm: (name: string, description: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(preview.suggestedName);
  const [description, setDescription] = useState("");
  const canCommit = preview.totalValid > 0 && !preview.duplicate;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(10, 12, 18, 0.52)", backdropFilter: "blur(6px)" }}
    >
      <div
        className="glass-hud flex max-h-[84vh] w-full max-w-[660px] flex-col overflow-hidden rounded-2xl"
        style={{ background: "var(--bg-surface)" }}
      >
        {/* 顶栏 */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={16} style={{ color: "var(--accent-primary)" }} />
            <h3 className="text-[14.5px] font-semibold">题库导入校验预览</h3>
            <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              {preview.sourceFile}
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="flex h-7 w-7 items-center justify-center rounded-lg"
            style={{ color: "var(--text-muted)" }}
          >
            <X size={15} />
          </button>
        </div>

        {/* 内容滚动区 */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {preview.duplicate && (
            <div
              className="flex items-start gap-2 rounded-xl border p-3 text-[12.5px]"
              style={{
                background: "var(--semantic-warning-soft)",
                borderColor: "var(--semantic-warning)",
                color: "var(--semantic-warning)"
              }}
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-semibold">检测到相同内容题库（SHA-256 指纹重复）</div>
                <div className="mt-0.5 opacity-90">此前保存的题库已完整保留，无需重复导入。</div>
              </div>
            </div>
          )}

          {/* 统计摘要 */}
          <div className="grid grid-cols-4 gap-2.5">
            <StatPill label="有效题目" value={preview.totalValid} tone="accent" />
            <StatPill label="单选题" value={preview.counts.single} />
            <StatPill label="多选题" value={preview.counts.multi} />
            <StatPill label="判断题" value={preview.counts.judge} />
          </div>

          {/* 命名与备注 */}
          {canCommit && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[12px]">
                <span style={{ color: "var(--text-secondary)" }}>题库名称</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="rounded-lg border px-3 py-1.5 text-[13px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                />
              </label>
              <label className="flex flex-col gap-1 text-[12px]">
                <span style={{ color: "var(--text-secondary)" }}>备注（可选）</span>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="例如：2026 秋季模拟卷"
                  className="rounded-lg border px-3 py-1.5 text-[13px] outline-none"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)"
                  }}
                />
              </label>
            </div>
          )}

          {/* 校验异常明细 */}
          {preview.issues.length > 0 ? (
            <div
              className="rounded-xl border p-3"
              style={{
                background: "var(--semantic-danger-soft)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <div className="flex items-center justify-between text-[12px] font-semibold" style={{ color: "var(--semantic-danger)" }}>
                <span>
                  发现 {preview.issues.length} 处校验提示
                  {preview.invalidRows > 0 ? `（${preview.invalidRows} 行将被跳过）` : ""}
                  {preview.invalidSheets > 0 ? `（${preview.invalidSheets} 张工作表表头异常）` : ""}
                </span>
              </div>
              <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto font-mono-num text-[11.5px]" style={{ color: "var(--text-primary)" }}>
                {preview.issues.slice(0, 80).map((issue, i) => (
                  <li key={i}>
                    工作表「{issue.sheet}」第 {issue.row} 行 · {issue.field}：{issue.message}
                  </li>
                ))}
                {preview.issues.length > 80 && (
                  <li style={{ color: "var(--text-muted)" }}>… 其余 {preview.issues.length - 80} 条已省略</li>
                )}
              </ul>
            </div>
          ) : (
            preview.totalValid > 0 && (
              <div
                className="flex items-center gap-2 rounded-xl border px-3 py-2 text-[12.5px]"
                style={{
                  background: "var(--semantic-success-soft)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--semantic-success)"
                }}
              >
                <CheckCircle2 size={14} />
                <span>全部题目校验通过，可直接入库并刷新本地匹配索引。</span>
              </div>
            )
          )}

          {/* 抽样预览 */}
          {preview.sampleQuestions.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>
                前 {Math.min(5, preview.sampleQuestions.length)} 道题目预览
              </div>
              <div className="space-y-1.5">
                {preview.sampleQuestions.slice(0, 5).map((q, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border px-3 py-2 text-[12px]"
                    style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">
                        {q.number}. [{q.type}] {q.prompt}
                      </span>
                      <span className="shrink-0 font-mono-num font-semibold" style={{ color: "var(--semantic-success)" }}>
                        答案 {q.answer}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 底部动作栏 */}
        <div
          className="flex items-center justify-end gap-2 border-t px-5 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border px-3.5 py-1.5 text-[12.5px] font-medium"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)"
            }}
          >
            取消
          </button>
          {canCommit && (
            <button
              type="button"
              disabled={committing || !name.trim()}
              onClick={() => onConfirm(name.trim(), description.trim())}
              className="rounded-lg px-4 py-1.5 text-[12.5px] font-medium text-white disabled:opacity-50"
              style={{ background: "var(--accent-primary)" }}
            >
              {committing
                ? "正在写入 SQLite…"
                : preview.issues.length > 0
                  ? `仅导入有效题目 (${preview.totalValid} 道)`
                  : `确认导入 (${preview.totalValid} 道)`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function StatPill({ label, value, tone }: { label: string; value: number; tone?: "accent" }) {
  return (
    <div
      className="rounded-xl border px-3 py-2"
      style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
    >
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        {label}
      </div>
      <div
        className="font-mono-num mt-0.5 text-[18px] font-bold"
        style={{ color: tone === "accent" ? "var(--accent-primary)" : "var(--text-primary)" }}
      >
        {value}
      </div>
    </div>
  );
}
