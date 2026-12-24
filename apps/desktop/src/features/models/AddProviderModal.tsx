import { KeyRound, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import type { ProviderProtocol, ProviderUpsertPayload } from "../../lib/ipc";
import { PROTOCOL_LABELS, resolveChatEndpointPreview } from "./helpers";

export function AddProviderModal({
  open,
  busy,
  onClose,
  onSubmit
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: ProviderUpsertPayload, apiKey: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [protocol, setProtocol] = useState<ProviderProtocol>("openai_compatible");
  const [endpoint, setEndpoint] = useState("https://");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState("");

  if (!open) return null;

  const preview = resolveChatEndpointPreview(endpoint, protocol);

  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写自定义供应商名称。");
      return;
    }
    if (!preview.valid) {
      setError("请填写有效的 HTTP/HTTPS 接口地址。");
      return;
    }
    setError("");
    try {
      await onSubmit(
        {
          name: name.trim(),
          presetType: "compatible",
          protocol,
          endpoint: endpoint.trim(),
          iconKey: "custom"
        },
        apiKey.trim()
      );
      setName("");
      setEndpoint("https://");
      setApiKey("");
      setProtocol("openai_compatible");
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(15, 23, 42, 0.45)", backdropFilter: "blur(6px)" }}
    >
      <div
        className="glass-hud flex w-full max-w-[480px] flex-col gap-4 rounded-2xl p-5"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-[15px] font-semibold">添加自定义供应商</h3>
            <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              支持任意 OpenAI 兼容中转站或 Anthropic 原生端点，密钥仅存入系统钥匙串。
            </p>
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

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">供应商名称</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：我的自建中转 / OpenRouter"
              className="rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
          </label>

          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">接口协议类型</span>
            <select
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as ProviderProtocol)}
              className="rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            >
              {(Object.keys(PROTOCOL_LABELS) as ProviderProtocol[]).map((key) => (
                <option key={key} value={key}>
                  {PROTOCOL_LABELS[key]}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium">API Base URL</span>
            <input
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://api.example.com/v1"
              className="rounded-lg border px-3 py-1.5 font-mono-num text-[12px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
            <span
              className="truncate font-mono-num text-[11px]"
              style={{ color: preview.valid ? "var(--text-muted)" : "var(--semantic-danger)" }}
            >
              请求地址：{preview.text}
            </span>
          </label>

          <label className="flex flex-col gap-1 text-[12px]">
            <span className="flex items-center gap-1.5 font-medium">
              <KeyRound size={12} />
              <span>API Key（可选，随时可补填）</span>
            </span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              className="rounded-lg border px-3 py-1.5 font-mono-num text-[12px] outline-none"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)"
              }}
            />
            <span className="flex items-center gap-1 text-[11px]" style={{ color: "var(--semantic-success)" }}>
              <ShieldCheck size={12} />
              <span>通过 Keyring 加密存入系统钥匙串，严禁写入本地明文数据库</span>
            </span>
          </label>
        </div>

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
            disabled={busy}
            onClick={() => void handleSave()}
            className="rounded-lg px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--accent-primary)" }}
          >
            {busy ? "保存中…" : "创建供应商"}
          </button>
        </div>
      </div>
    </div>
  );
}
