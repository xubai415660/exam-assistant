import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cpu,
  DownloadCloud,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type ActiveRouteConfig,
  type ImageDetail,
  type ModelItem,
  type PriceCurrency,
  type ProviderItem,
  type ProviderProtocol,
  type ProviderUpsertPayload,
  type ReasoningEffort,
  type RouteSlot,
  type VisionTestResult
} from "../../lib/ipc";
import { AddProviderModal } from "./AddProviderModal";
import {
  EFFORT_OPTIONS,
  IMAGE_DETAIL_OPTIONS,
  PROTOCOL_LABELS,
  formatUnitPrice,
  isBuiltinProvider,
  resolveChatEndpointPreview,
  thinkingHint
} from "./helpers";

interface PricingEditDraft {
  modelRowId: string;
  currency: PriceCurrency;
  inputPrice: string;
  outputPrice: string;
  cacheReadPrice: string;
  cacheWritePrice: string;
}

function parseOptionalPrice(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function ModelsPage({
  providers,
  activeRoute,
  onDataChanged
}: {
  providers: ProviderItem[];
  activeRoute: ActiveRouteConfig | null;
  onDataChanged: () => Promise<void>;
}) {
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [addProviderOpen, setAddProviderOpen] = useState(false);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  // 路由草稿状态
  const [primarySlot, setPrimarySlot] = useState<RouteSlot>({
    providerId: "qwen",
    modelId: "qwen3-vl-plus",
    reasoningEffort: "",
    imageDetail: "auto"
  });
  const [backupEnabled, setBackupEnabled] = useState(false);
  const [backupSlot, setBackupSlot] = useState<RouteSlot>({
    providerId: "gemini",
    modelId: "gemini-2.5-flash",
    reasoningEffort: "",
    imageDetail: "auto"
  });
  const [savingRoute, setSavingRoute] = useState(false);

  // 识图测速状态
  const [testingTarget, setTestingTarget] = useState<"primary" | "backup" | null>(null);
  const [primaryTest, setPrimaryTest] = useState<VisionTestResult | null>(null);
  const [backupTest, setBackupTest] = useState<VisionTestResult | null>(null);

  // 供应商右侧详情编辑态
  const [editName, setEditName] = useState("");
  const [editProtocol, setEditProtocol] = useState<ProviderProtocol>("openai_compatible");
  const [editEndpoint, setEditEndpoint] = useState("");
  const [editApiKey, setEditApiKey] = useState("");
  const [apiKeyDirty, setApiKeyDirty] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [headersOpen, setHeadersOpen] = useState(false);
  const [editHeadersJson, setEditHeadersJson] = useState("{}");
  const [savingProvider, setSavingProvider] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);

  // 模型池筛选与编辑态
  const [modelSearch, setModelSearch] = useState("");
  const [visionOnly, setVisionOnly] = useState(false);
  const [addingModel, setAddingModel] = useState(false);
  const [newModelId, setNewModelId] = useState("");
  const [newModelDisplay, setNewModelDisplay] = useState("");
  const [newModelVision, setNewModelVision] = useState<"auto" | "yes" | "no">("yes");
  const [newModelReasoning, setNewModelReasoning] = useState(false);
  const [newModelCurrency, setNewModelCurrency] = useState<PriceCurrency>("CNY");
  const [newModelIn, setNewModelIn] = useState("");
  const [newModelOut, setNewModelOut] = useState("");
  const [newModelCr, setNewModelCr] = useState("");
  const [newModelCw, setNewModelCw] = useState("");

  const [pricingDraft, setPricingDraft] = useState<PricingEditDraft | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "err" | "info"; text: string } | null>(null);

  // 同步外部 activeRoute
  useEffect(() => {
    if (!activeRoute) return;
    setPrimarySlot(activeRoute.primary);
    setBackupEnabled(activeRoute.backupEnabled);
    if (activeRoute.backup) {
      setBackupSlot(activeRoute.backup);
    }
  }, [activeRoute]);

  // 默认选中第一个供应商或当前主线供应商
  useEffect(() => {
    if (!providers.length) return;
    const stillExists = providers.some((p) => p.id === selectedProviderId);
    if (!stillExists) {
      const preferred =
        providers.find((p) => p.id === activeRoute?.primary.providerId)?.id ?? providers[0].id;
      setSelectedProviderId(preferred);
    }
  }, [providers, selectedProviderId, activeRoute]);

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) ?? null,
    [providers, selectedProviderId]
  );

  // 切换选中供应商时重置表单
  useEffect(() => {
    if (!selectedProvider) return;
    setEditName(selectedProvider.name);
    setEditProtocol(selectedProvider.protocol);
    setEditEndpoint(selectedProvider.endpoint);
    setEditApiKey("");
    setApiKeyDirty(false);
    setRevealedKey(null);
    setEditHeadersJson(
      Object.keys(selectedProvider.extraHeaders || {}).length
        ? JSON.stringify(selectedProvider.extraHeaders, null, 2)
        : "{}"
    );
    setPricingDraft(null);
    setAddingModel(false);
  }, [selectedProvider?.id, selectedProvider?.updatedAt]);

  const primaryProvider = useMemo(
    () => providers.find((p) => p.id === primarySlot.providerId) ?? null,
    [providers, primarySlot.providerId]
  );
  const backupProvider = useMemo(
    () => providers.find((p) => p.id === backupSlot.providerId) ?? null,
    [providers, backupSlot.providerId]
  );

  const persistRoute = async (
    nextPrimary: RouteSlot,
    nextBackupEnabled: boolean,
    nextBackup: RouteSlot | null,
    successHint?: string
  ) => {
    setPrimarySlot(nextPrimary);
    setBackupEnabled(nextBackupEnabled);
    if (nextBackup) setBackupSlot(nextBackup);
    if (!isTauriRuntime()) return;
    setSavingRoute(true);
    try {
      const saved = await ipc.setActiveRoute(nextPrimary, nextBackupEnabled, nextBackup);
      await onDataChanged();
      if (successHint) {
        setBanner({ tone: "ok", text: `${successHint}（配置版本 v${saved.configVersion}）` });
      }
    } catch (err) {
      setBanner({ tone: "err", text: `保存路由配置失败：${String(err)}` });
    } finally {
      setSavingRoute(false);
    }
  };

  const handlePrimaryProviderChange = (providerId: string) => {
    const prov = providers.find((p) => p.id === providerId);
    const firstModel = prov?.models.find((m) => m.supportsVision !== false)?.modelId ?? prov?.models[0]?.modelId ?? "";
    void persistRoute(
      { ...primarySlot, providerId, modelId: firstModel },
      backupEnabled,
      backupSlot,
      `已切换主线供应商为「${prov?.name ?? providerId}」`
    );
  };

  const handleBackupProviderChange = (providerId: string) => {
    const prov = providers.find((p) => p.id === providerId);
    const firstModel = prov?.models.find((m) => m.supportsVision !== false)?.modelId ?? prov?.models[0]?.modelId ?? "";
    void persistRoute(
      primarySlot,
      backupEnabled,
      { ...backupSlot, providerId, modelId: firstModel },
      `已切换备线供应商为「${prov?.name ?? providerId}」`
    );
  };

  const handleTestVision = async (target: "primary" | "backup") => {
    if (!isTauriRuntime()) return;
    const slot = target === "primary" ? primarySlot : backupSlot;
    setTestingTarget(target);
    setBanner(null);
    try {
      const res = await ipc.testRouteVision(target, slot);
      if (target === "primary") setPrimaryTest(res);
      else setBackupTest(res);
      await onDataChanged();
    } catch (err) {
      const fallbackErr: VisionTestResult = {
        ok: false,
        target,
        providerId: slot.providerId,
        providerName: (target === "primary" ? primaryProvider?.name : backupProvider?.name) ?? slot.providerId,
        modelId: slot.modelId,
        usedUrl: "",
        visionSupported: null,
        paramFallback: false,
        latencyMs: 0,
        reply: "",
        visionError: String(err),
        error: String(err),
        usageSource: "none",
        totalTokens: 0
      };
      if (target === "primary") setPrimaryTest(fallbackErr);
      else setBackupTest(fallbackErr);
    } finally {
      setTestingTarget(null);
    }
  };

  const handleSaveProvider = async () => {
    if (!selectedProvider || !isTauriRuntime()) return;
    let parsedHeaders: Record<string, string> = {};
    try {
      const raw = JSON.parse(editHeadersJson.trim() || "{}");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === "string") parsedHeaders[k] = v;
        }
      } else {
        throw new Error("额外请求头须为 JSON 键值对对象");
      }
    } catch (err) {
      setBanner({ tone: "err", text: `额外请求头格式错误：${String(err)}` });
      return;
    }

    setSavingProvider(true);
    try {
      const res = await ipc.upsertProvider(
        {
          id: selectedProvider.id,
          name: editName.trim() || selectedProvider.name,
          presetType: selectedProvider.presetType,
          protocol: editProtocol,
          endpoint: editEndpoint.trim(),
          iconKey: selectedProvider.iconKey,
          extraHeaders: parsedHeaders,
          enabled: selectedProvider.enabled,
          sortOrder: selectedProvider.sortOrder
        },
        apiKeyDirty ? editApiKey : null
      );
      setApiKeyDirty(false);
      setEditApiKey("");
      setRevealedKey(null);
      await onDataChanged();
      setBanner({
        tone: "ok",
        text: `已保存「${res.provider.name}」配置（密钥安全存于系统钥匙串，configVersion v${res.configVersion}）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `保存供应商失败：${String(err)}` });
    } finally {
      setSavingProvider(false);
    }
  };

  const handleClearApiKey = async () => {
    if (!selectedProvider || !isTauriRuntime()) return;
    setSavingProvider(true);
    try {
      const res = await ipc.upsertProvider(
        {
          id: selectedProvider.id,
          name: selectedProvider.name,
          presetType: selectedProvider.presetType,
          protocol: selectedProvider.protocol,
          endpoint: selectedProvider.endpoint,
          iconKey: selectedProvider.iconKey,
          extraHeaders: selectedProvider.extraHeaders,
          enabled: selectedProvider.enabled,
          sortOrder: selectedProvider.sortOrder
        },
        ""
      );
      setRevealedKey(null);
      setEditApiKey("");
      setApiKeyDirty(false);
      await onDataChanged();
      setBanner({
        tone: "info",
        text: `已从系统钥匙串移除「${res.provider.name}」的 API Key（v${res.configVersion}）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `清空密钥失败：${String(err)}` });
    } finally {
      setSavingProvider(false);
    }
  };

  const handleToggleRevealKey = async () => {
    if (!selectedProvider || !isTauriRuntime()) return;
    if (revealedKey !== null) {
      setRevealedKey(null);
      return;
    }
    try {
      const plain = await ipc.revealProviderKey(selectedProvider.id);
      setRevealedKey(plain);
    } catch (err) {
      setBanner({ tone: "err", text: `读取钥匙串失败：${String(err)}` });
    }
  };

  const handleCreateCustomProvider = async (payload: ProviderUpsertPayload, apiKey: string) => {
    if (!isTauriRuntime()) return;
    setSavingProvider(true);
    try {
      const res = await ipc.upsertProvider(payload, apiKey ? apiKey : null);
      setAddProviderOpen(false);
      setSelectedProviderId(res.provider.id);
      await onDataChanged();
      setBanner({
        tone: "ok",
        text: `已创建自定义供应商「${res.provider.name}」（configVersion v${res.configVersion}）。`
      });
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = async () => {
    if (!selectedProvider || !isTauriRuntime()) return;
    if (isBuiltinProvider(selectedProvider.id)) return;
    try {
      const ver = await ipc.deleteProvider(selectedProvider.id);
      setSelectedProviderId("");
      await onDataChanged();
      setBanner({
        tone: "info",
        text: `已删除自定义供应商「${selectedProvider.name}」并清理钥匙串密钥（v${ver}）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `删除供应商失败：${String(err)}` });
    }
  };

  const handleFetchModels = async () => {
    if (!selectedProvider || !isTauriRuntime()) return;
    setFetchingModels(true);
    setBanner({ tone: "info", text: `正在从「${selectedProvider.name}」拉取 /models 列表…` });
    try {
      const res = await ipc.fetchProviderModels(selectedProvider.id);
      await onDataChanged();
      setBanner({
        tone: "ok",
        text: `已拉取 ${res.fetchedCount} 个模型（新增 ${res.addedCount} 个，已自动标注视觉/推理能力与参考单价，v${res.configVersion}）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `拉取模型列表失败：${String(err)}` });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleAddModel = async () => {
    if (!selectedProvider || !isTauriRuntime()) return;
    if (!newModelId.trim()) {
      setBanner({ tone: "err", text: "请填写模型 ID。" });
      return;
    }
    try {
      const visionVal = newModelVision === "yes" ? true : newModelVision === "no" ? false : null;
      const res = await ipc.upsertModel({
        providerId: selectedProvider.id,
        modelId: newModelId.trim(),
        displayName: newModelDisplay.trim() || newModelId.trim(),
        supportsVision: visionVal,
        supportsReasoning: newModelReasoning,
        priceCurrency: newModelCurrency,
        inputPricePerM: parseOptionalPrice(newModelIn),
        outputPricePerM: parseOptionalPrice(newModelOut),
        cacheReadPricePerM: parseOptionalPrice(newModelCr),
        cacheWritePricePerM: parseOptionalPrice(newModelCw),
        isCustom: true,
        enabled: true
      });
      setNewModelId("");
      setNewModelDisplay("");
      setNewModelIn("");
      setNewModelOut("");
      setNewModelCr("");
      setNewModelCw("");
      setAddingModel(false);
      await onDataChanged();
      setBanner({
        tone: "ok",
        text: `已添加模型「${res.model.modelId}」（v${res.configVersion}）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `添加模型失败：${String(err)}` });
    }
  };

  const handleCycleVision = async (model: ModelItem) => {
    if (!isTauriRuntime()) return;
    const nextVision: boolean | null =
      model.supportsVision === true ? false : model.supportsVision === false ? null : true;
    try {
      await ipc.upsertModel({
        id: model.id,
        providerId: model.providerId,
        modelId: model.modelId,
        displayName: model.displayName,
        supportsVision: nextVision,
        supportsReasoning: model.supportsReasoning,
        contextWindow: model.contextWindow,
        priceCurrency: model.priceCurrency,
        inputPricePerM: model.inputPricePerM,
        outputPricePerM: model.outputPricePerM,
        cacheReadPricePerM: model.cacheReadPricePerM,
        cacheWritePricePerM: model.cacheWritePricePerM,
        isCustom: model.isCustom,
        enabled: model.enabled
      });
      await onDataChanged();
    } catch (err) {
      setBanner({ tone: "err", text: `更新视觉能力标注失败：${String(err)}` });
    }
  };

  const startPricingEdit = (m: ModelItem) => {
    setPricingDraft({
      modelRowId: m.id,
      currency: m.priceCurrency,
      inputPrice: m.inputPricePerM == null ? "" : String(m.inputPricePerM),
      outputPrice: m.outputPricePerM == null ? "" : String(m.outputPricePerM),
      cacheReadPrice: m.cacheReadPricePerM == null ? "" : String(m.cacheReadPricePerM),
      cacheWritePrice: m.cacheWritePricePerM == null ? "" : String(m.cacheWritePricePerM)
    });
  };

  const commitPricingEdit = async (m: ModelItem) => {
    if (!pricingDraft || pricingDraft.modelRowId !== m.id || !isTauriRuntime()) return;
    try {
      const res = await ipc.upsertModel({
        id: m.id,
        providerId: m.providerId,
        modelId: m.modelId,
        displayName: m.displayName,
        supportsVision: m.supportsVision,
        supportsReasoning: m.supportsReasoning,
        contextWindow: m.contextWindow,
        priceCurrency: pricingDraft.currency,
        inputPricePerM: parseOptionalPrice(pricingDraft.inputPrice),
        outputPricePerM: parseOptionalPrice(pricingDraft.outputPrice),
        cacheReadPricePerM: parseOptionalPrice(pricingDraft.cacheReadPrice),
        cacheWritePricePerM: parseOptionalPrice(pricingDraft.cacheWritePrice),
        isCustom: m.isCustom,
        enabled: m.enabled
      });
      setPricingDraft(null);
      await onDataChanged();
      setBanner({
        tone: "ok",
        text: `已更新「${m.modelId}」计费单价（v${res.configVersion}）。`
      });
    } catch (err) {
      setBanner({ tone: "err", text: `保存单价失败：${String(err)}` });
    }
  };

  const handleDeleteModel = async (m: ModelItem) => {
    if (!isTauriRuntime()) return;
    try {
      const ver = await ipc.deleteModel(m.id);
      await onDataChanged();
      setBanner({ tone: "info", text: `已移除模型「${m.modelId}」（v${ver}）。` });
    } catch (err) {
      setBanner({ tone: "err", text: `删除模型失败：${String(err)}` });
    }
  };

  const filteredModels = useMemo(() => {
    const list = selectedProvider?.models ?? [];
    const kw = modelSearch.trim().toLowerCase();
    return list.filter((m) => {
      if (visionOnly && m.supportsVision === false) return false;
      if (visionOnly && m.supportsVision === null && !m.visionInferred) return false;
      if (!kw) return true;
      return (
        m.modelId.toLowerCase().includes(kw) || m.displayName.toLowerCase().includes(kw)
      );
    });
  }, [selectedProvider, modelSearch, visionOnly]);

  const resolvedPreview = resolveChatEndpointPreview(editEndpoint, editProtocol);
  const primaryHint = primaryProvider
    ? thinkingHint(primaryProvider.endpoint, primaryProvider.protocol, primarySlot.modelId)
    : "";
  const backupHint = backupProvider
    ? thinkingHint(backupProvider.endpoint, backupProvider.protocol, backupSlot.modelId)
    : "";
  const anyProviderHasKey = useMemo(() => providers.some((p) => p.hasKey), [providers]);

  const jumpToProviderKey = (providerId: string) => {
    setSelectedProviderId(providerId);
    setTimeout(() => {
      apiKeyInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      apiKeyInputRef.current?.focus();
    }, 60);
  };

  return (
    <div className="mx-auto flex max-w-[1140px] flex-col gap-5">
      {/* 顶部标题与配置版本 */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[19px] font-semibold tracking-tight">模型与路由中心</h1>
          <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
            管理多厂商密钥、模型池与单价表，配置主/备双线路 SSE 流式容灾与精准 Token 遥测。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className="rounded-full border px-2.5 py-1 font-mono-num text-[11px]"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            配置版本 v{activeRoute?.configVersion ?? 1}
          </span>
          {savingRoute && (
            <span className="text-[11.5px]" style={{ color: "var(--accent-primary)" }}>
              同步路由中…
            </span>
          )}
        </div>
      </div>

      {/* 1-2-3 紧凑上手引导条 */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-[11.5px]"
        style={{
          background: anyProviderHasKey ? "var(--bg-surface)" : "var(--semantic-warning-soft)",
          borderColor: anyProviderHasKey ? "var(--border-subtle)" : "rgba(240, 194, 123, 0.34)",
          color: anyProviderHasKey ? "var(--text-secondary)" : "var(--text-primary)"
        }}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold" style={{ color: anyProviderHasKey ? "var(--text-primary)" : "var(--semantic-warning)" }}>
            {anyProviderHasKey ? "快速上手" : "首次配置 3 步"}
          </span>
          <span>① 下方选供应商填 API Key（存系统钥匙串）</span>
          <span>→ ② 在主线槽位选带「视觉」标识的模型</span>
          <span>→ ③ 点「测试识图 (OK)」确认连通与延迟</span>
        </div>
        {!anyProviderHasKey && primaryProvider && (
          <button
            type="button"
            onClick={() => jumpToProviderKey(primaryProvider.id)}
            className="shrink-0 font-semibold"
            style={{ color: "var(--semantic-warning)" }}
          >
            去填写 {primaryProvider.name} Key ↓
          </button>
        )}
      </div>

      {banner && (
        <div
          className="flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-[12px]"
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
          <button type="button" onClick={() => setBanner(null)} className="opacity-70 hover:opacity-100">
            <X size={13} />
          </button>
        </div>
      )}

      {/* 顶部「生效路由栏」（双槽位卡片） */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* 主线槽位卡片 */}
        <section className="codex-card flex flex-col gap-3.5 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-lg"
                style={{ background: "var(--accent-soft)", color: "var(--accent-primary)" }}
              >
                <Cpu size={14} />
              </span>
              <div>
                <h2 className="text-[14px] font-semibold">主线识题槽位</h2>
                <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  流式默认携带 usage 遥测，400/422 扩展参数拒绝自动降级重试
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={testingTarget !== null}
              onClick={() => void handleTestVision("primary")}
              className="btn-primary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-opacity disabled:opacity-50"
              title={!primaryProvider?.hasKey ? "请先在下方为当前主线供应商保存 API Key" : "发送固定 OK 测试图校验视觉能力与延迟"}
            >
              {testingTarget === "primary" ? (
                <RefreshCw size={12} className="animate-spin" />
              ) : (
                <Play size={12} />
              )}
              <span>{testingTarget === "primary" ? "测速中…" : "测试识图 (OK)"}</span>
            </button>
          </div>

          {primaryProvider && !primaryProvider.hasKey && (
            <div
              className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
              style={{
                background: "var(--semantic-warning-soft)",
                borderColor: "rgba(240, 194, 123, 0.3)",
                color: "var(--semantic-warning)"
              }}
            >
              <span>主线供应商「{primaryProvider.name}」尚未保存 API Key</span>
              <button
                type="button"
                onClick={() => jumpToProviderKey(primaryProvider.id)}
                className="shrink-0 font-semibold underline-offset-2 hover:underline"
              >
                去填写 Key ↓
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: "var(--text-secondary)" }}>主线供应商</span>
              <select
                value={primarySlot.providerId}
                onChange={(e) => handlePrimaryProviderChange(e.target.value)}
                className="rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.hasKey ? "●" : "（未配 Key）"}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: "var(--text-secondary)" }}>主线模型</span>
              <select
                value={primarySlot.modelId}
                onChange={(e) =>
                  void persistRoute(
                    { ...primarySlot, modelId: e.target.value },
                    backupEnabled,
                    backupSlot,
                    `主线模型已切换为 ${e.target.value}`
                  )
                }
                className="rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                {primaryProvider &&
                  !primaryProvider.models.some((m) => m.modelId === primarySlot.modelId) &&
                  primarySlot.modelId && (
                    <option value={primarySlot.modelId}>{primarySlot.modelId}</option>
                  )}
                {(primaryProvider?.models ?? []).map((m) => (
                  <option key={m.id} value={m.modelId}>
                    {m.modelId}
                    {m.supportsVision === true
                      ? " [视觉]"
                      : m.supportsVision === false
                        ? " [仅文本]"
                        : m.visionInferred
                          ? " [~视觉]"
                          : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* 思考强度分段控制器 */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11.5px]">
              <span style={{ color: "var(--text-secondary)" }}>思考推理强度</span>
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {EFFORT_OPTIONS.find((o) => o.value === primarySlot.reasoningEffort)?.desc}
              </span>
            </div>
            <div
              className="grid grid-cols-7 gap-1 rounded-lg border p-1"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
            >
              {EFFORT_OPTIONS.map((opt) => {
                const active = primarySlot.reasoningEffort === opt.value;
                return (
                  <button
                    key={opt.value || "default"}
                    type="button"
                    onClick={() =>
                      void persistRoute(
                        { ...primarySlot, reasoningEffort: opt.value as ReasoningEffort },
                        backupEnabled,
                        backupSlot
                      )
                    }
                    className="rounded-md py-1 text-[11.5px] font-medium transition-all"
                    style={{
                      background: active ? "var(--bg-surface)" : "transparent",
                      color: active ? "var(--accent-primary)" : "var(--text-secondary)",
                      boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none"
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {primaryHint && (
              <p
                className="rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed"
                style={{ background: "var(--bg-surface-elevated)", color: "var(--text-secondary)" }}
              >
                {primaryHint}
              </p>
            )}
          </div>

          {/* 图片清晰度分段 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              图片清晰度
            </span>
            <div
              className="flex items-center gap-1 rounded-lg border p-0.5"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
            >
              {IMAGE_DETAIL_OPTIONS.map((opt) => {
                const active = primarySlot.imageDetail === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    title={opt.hint}
                    onClick={() =>
                      void persistRoute(
                        { ...primarySlot, imageDetail: opt.value as ImageDetail },
                        backupEnabled,
                        backupSlot
                      )
                    }
                    className="rounded-md px-3 py-1 text-[11.5px] font-medium transition-all"
                    style={{
                      background: active ? "var(--bg-surface)" : "transparent",
                      color: active ? "var(--accent-primary)" : "var(--text-secondary)",
                      boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none"
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {primaryTest && <VisionTestBadge result={primaryTest} />}
        </section>

        {/* 备线容灾槽位卡片 */}
        <section className="codex-card flex flex-col gap-3.5 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-lg"
                style={{
                  background: backupEnabled ? "var(--semantic-success-soft)" : "var(--bg-surface-elevated)",
                  color: backupEnabled ? "var(--semantic-success)" : "var(--text-muted)"
                }}
              >
                <ShieldCheck size={14} />
              </span>
              <div>
                <h2 className="text-[14px] font-semibold">备线自动容灾槽位</h2>
                <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  支持同源或跨供应商异构容灾（如 Qwen3-VL 主线 + Gemini 备线）
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void persistRoute(
                    primarySlot,
                    !backupEnabled,
                    backupSlot,
                    !backupEnabled ? "已开启备线自动容灾" : "已暂停备线容灾"
                  )
                }
                className="flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                style={{
                  background: backupEnabled ? "var(--semantic-success-soft)" : "var(--bg-surface-elevated)",
                  borderColor: backupEnabled ? "var(--semantic-success)" : "var(--border-strong)",
                  color: backupEnabled ? "var(--semantic-success)" : "var(--text-secondary)"
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    background: backupEnabled ? "var(--semantic-success)" : "var(--text-muted)"
                  }}
                />
                <span>{backupEnabled ? "已启用" : "未启用"}</span>
              </button>

              <button
                type="button"
                disabled={testingTarget !== null}
                onClick={() => void handleTestVision("backup")}
                className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition-opacity disabled:opacity-50"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                {testingTarget === "backup" ? (
                  <RefreshCw size={12} className="animate-spin" />
                ) : (
                  <Play size={12} />
                )}
                <span>测试备线</span>
              </button>
            </div>
          </div>

          <div
            className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 ${!backupEnabled ? "opacity-65" : ""}`}
          >
            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: "var(--text-secondary)" }}>备线供应商</span>
              <select
                value={backupSlot.providerId}
                onChange={(e) => handleBackupProviderChange(e.target.value)}
                className="rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.hasKey ? "●" : "（未配 Key）"}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: "var(--text-secondary)" }}>备线模型</span>
              <select
                value={backupSlot.modelId}
                onChange={(e) =>
                  void persistRoute(
                    primarySlot,
                    backupEnabled,
                    { ...backupSlot, modelId: e.target.value },
                    `备线模型已设为 ${e.target.value}`
                  )
                }
                className="rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none"
                style={{
                  background: "var(--bg-surface-elevated)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)"
                }}
              >
                {backupProvider &&
                  !backupProvider.models.some((m) => m.modelId === backupSlot.modelId) &&
                  backupSlot.modelId && (
                    <option value={backupSlot.modelId}>{backupSlot.modelId}</option>
                  )}
                {(backupProvider?.models ?? []).map((m) => (
                  <option key={m.id} value={m.modelId}>
                    {m.modelId}
                    {m.supportsVision === true
                      ? " [视觉]"
                      : m.supportsVision === false
                        ? " [仅文本]"
                        : m.visionInferred
                          ? " [~视觉]"
                          : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className={`flex flex-col gap-1.5 ${!backupEnabled ? "opacity-65" : ""}`}>
            <span className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              备线思考档位
            </span>
            <div
              className="grid grid-cols-7 gap-1 rounded-lg border p-1"
              style={{ background: "var(--bg-surface-elevated)", borderColor: "var(--border-subtle)" }}
            >
              {EFFORT_OPTIONS.map((opt) => {
                const active = backupSlot.reasoningEffort === opt.value;
                return (
                  <button
                    key={opt.value || "default"}
                    type="button"
                    onClick={() =>
                      void persistRoute(primarySlot, backupEnabled, {
                        ...backupSlot,
                        reasoningEffort: opt.value as ReasoningEffort
                      })
                    }
                    className="rounded-md py-1 text-[11.5px] font-medium transition-all"
                    style={{
                      background: active ? "var(--bg-surface)" : "transparent",
                      color: active ? "var(--accent-primary)" : "var(--text-secondary)",
                      boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none"
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {backupHint && (
              <p
                className="rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed"
                style={{ background: "var(--bg-surface-elevated)", color: "var(--text-secondary)" }}
              >
                {backupHint}
              </p>
            )}
          </div>

          {/* 容灾阈值摘要 */}
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2 text-[11px]"
            style={{
              background: "var(--bg-surface-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)"
            }}
          >
            <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
              自动容灾阈值：
            </span>
            <span className="font-mono-num">首字 12s / 高思考 24s</span>
            <span>·</span>
            <span className="font-mono-num">总耗时 28s / 45s</span>
            <span>·</span>
            <span className="font-mono-num">HTTP 408 / 429 / 5xx 无感切备线并双记日志</span>
          </div>

          {backupTest && <VisionTestBadge result={backupTest} />}
        </section>
      </div>

      {/* 下方「供应商与模型池」（左侧供应商列表 + 右侧配置与模型表） */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[248px_minmax(0,1fr)]">
        {/* 左侧供应商列表 */}
        <aside className="codex-card flex flex-col gap-2 p-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[12px] font-semibold">供应商列表</span>
            <span className="font-mono-num text-[11px]" style={{ color: "var(--text-muted)" }}>
              {providers.length} 家
            </span>
          </div>

          <div className="flex flex-col gap-1">
            {providers.map((p) => {
              const selected = p.id === selectedProviderId;
              const isPrimary = primarySlot.providerId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedProviderId(p.id)}
                  className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors"
                  style={{
                    background: selected ? "var(--accent-soft)" : "transparent",
                    borderColor: selected ? "var(--accent-primary)" : "transparent",
                    color: selected ? "var(--accent-primary)" : "var(--text-primary)"
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      title={p.hasKey ? "已配置 API Key" : "尚未配置 API Key"}
                      style={{
                        background: p.hasKey ? "var(--semantic-success)" : "var(--border-strong)"
                      }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium">{p.name}</span>
                        {isPrimary && (
                          <span
                            className="rounded px-1 text-[9.5px] font-semibold"
                            style={{
                              background: "var(--accent-primary)",
                              color: "var(--btn-accent-fg)"
                            }}
                          >
                            主
                          </span>
                        )}
                      </div>
                      <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
                        {PROTOCOL_LABELS[p.protocol]}
                      </div>
                    </div>
                  </div>
                  <span
                    className="shrink-0 rounded-full px-1.5 py-0.5 font-mono-num text-[10.5px]"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      color: "var(--text-secondary)"
                    }}
                  >
                    {p.models.length}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setAddProviderOpen(true)}
            className="mt-1 flex items-center justify-center gap-1.5 rounded-lg border border-dashed py-2 text-[12px] font-medium transition-colors hover:opacity-90"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--accent-primary)",
              background: "var(--bg-surface-elevated)"
            }}
          >
            <Plus size={13} />
            <span>添加自定义供应商</span>
          </button>
        </aside>

        {/* 右侧：供应商配置 + 可搜索/可改价模型表 */}
        {selectedProvider && (
          <div className="flex min-w-0 flex-col gap-4">
            {/* 供应商基础信息与钥匙串密钥 */}
            <section className="codex-card flex flex-col gap-3.5 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-[14.5px] font-semibold">{selectedProvider.name}</h3>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                    style={{
                      background: selectedProvider.hasKey
                        ? "var(--semantic-success-soft)"
                        : "var(--semantic-warning-soft)",
                      color: selectedProvider.hasKey
                        ? "var(--semantic-success)"
                        : "var(--semantic-warning)"
                    }}
                  >
                    {selectedProvider.hasKey ? "钥匙串已保存密钥" : "待配置 API Key"}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isBuiltinProvider(selectedProvider.id) && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteProvider()}
                      className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium"
                      style={{
                        background: "var(--semantic-danger-soft)",
                        borderColor: "transparent",
                        color: "var(--semantic-danger)"
                      }}
                    >
                      <Trash2 size={12} />
                      <span>删除供应商</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={fetchingModels}
                    onClick={() => void handleFetchModels()}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  >
                    <DownloadCloud size={13} className={fetchingModels ? "animate-pulse" : ""} />
                    <span>{fetchingModels ? "拉取中…" : "拉取 /models"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingProvider}
                    onClick={() => void handleSaveProvider()}
                    className="btn-primary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium disabled:opacity-50"
                  >
                    <Save size={13} />
                    <span>{savingProvider ? "保存中…" : "保存配置"}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1 text-[11.5px]">
                  <span style={{ color: "var(--text-secondary)" }}>显示名称</span>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11.5px]">
                  <span style={{ color: "var(--text-secondary)" }}>协议类型</span>
                  <select
                    value={editProtocol}
                    onChange={(e) => setEditProtocol(e.target.value as ProviderProtocol)}
                    className="rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  >
                    {(Object.keys(PROTOCOL_LABELS) as ProviderProtocol[]).map((k) => (
                      <option key={k} value={k}>
                        {PROTOCOL_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-[11.5px] md:col-span-2">
                  <span style={{ color: "var(--text-secondary)" }}>API Endpoint（支持填写基础域名，自动补全路径）</span>
                  <input
                    type="text"
                    value={editEndpoint}
                    onChange={(e) => setEditEndpoint(e.target.value)}
                    className="rounded-lg border px-3 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <span
                    className="truncate font-mono-num text-[11px]"
                    style={{ color: resolvedPreview.valid ? "var(--text-muted)" : "var(--semantic-danger)" }}
                  >
                    完整请求地址：{resolvedPreview.text}
                  </span>
                </label>

                {/* API Key 钥匙串输入 */}
                <div className="flex flex-col gap-1.5 text-[11.5px] md:col-span-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                      <KeyRound size={12} />
                      <span>API Key</span>
                      <span
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono-num text-[10px]"
                        style={{
                          background: "var(--semantic-success-soft)",
                          color: "var(--semantic-success)"
                        }}
                      >
                        <Lock size={10} />
                        {selectedProvider.keyringRef}
                      </span>
                    </span>
                    {selectedProvider.hasKey && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleRevealKey()}
                          className="flex items-center gap-1 text-[11px]"
                          style={{ color: "var(--accent-primary)" }}
                        >
                          {revealedKey !== null ? <EyeOff size={12} /> : <Eye size={12} />}
                          <span>{revealedKey !== null ? "隐藏明文" : "查看密钥"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleClearApiKey()}
                          className="text-[11px]"
                          style={{ color: "var(--semantic-danger)" }}
                        >
                          清空密钥
                        </button>
                      </div>
                    )}
                  </div>

                  <input
                    ref={apiKeyInputRef}
                    type={revealedKey !== null && !apiKeyDirty ? "text" : "password"}
                    value={
                      apiKeyDirty
                        ? editApiKey
                        : revealedKey !== null
                          ? revealedKey
                          : ""
                    }
                    onChange={(e) => {
                      setApiKeyDirty(true);
                      setRevealedKey(null);
                      setEditApiKey(e.target.value);
                    }}
                    placeholder={
                      selectedProvider.hasKey
                        ? `当前已存钥匙串：${selectedProvider.maskedApiKey}（输入新密钥可覆盖保存）`
                        : "输入 API Key 后点击右上角「保存配置」写入系统钥匙串"
                    }
                    className="rounded-lg border px-3 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                </div>
              </div>

              {/* 可选自定义额外请求头 */}
              <div>
                <button
                  type="button"
                  onClick={() => setHeadersOpen((v) => !v)}
                  className="text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {headersOpen ? "▾ 收起额外请求头 (JSON)" : "▸ 高级：自定义额外请求头 (JSON)"}
                </button>
                {headersOpen && (
                  <textarea
                    rows={3}
                    value={editHeadersJson}
                    onChange={(e) => setEditHeadersJson(e.target.value)}
                    placeholder='{"HTTP-Referer": "https://example.com"}'
                    className="mt-1.5 w-full rounded-lg border p-2 font-mono-num text-[11.5px] outline-none"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                )}
              </div>
            </section>

            {/* 模型列表与行内改价矩阵 */}
            <section className="codex-card flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-1 items-center gap-2">
                  <div
                    className="flex max-w-[260px] flex-1 items-center gap-1.5 rounded-lg border px-2.5 py-1.5"
                    style={{
                      background: "var(--bg-surface-elevated)",
                      borderColor: "var(--border-strong)"
                    }}
                  >
                    <Search size={13} style={{ color: "var(--text-muted)" }} />
                    <input
                      type="text"
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      placeholder="搜索模型 ID 或名称…"
                      className="w-full bg-transparent text-[12px] outline-none"
                      style={{ color: "var(--text-primary)" }}
                    />
                  </div>

                  <label className="flex cursor-pointer items-center gap-1.5 text-[12px]">
                    <input
                      type="checkbox"
                      checked={visionOnly}
                      onChange={(e) => setVisionOnly(e.target.checked)}
                    />
                    <span style={{ color: "var(--text-secondary)" }}>仅看视觉模型</span>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => setAddingModel((v) => !v)}
                  className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
                  style={{
                    background: addingModel ? "var(--accent-soft)" : "var(--bg-surface-elevated)",
                    borderColor: addingModel ? "var(--accent-primary)" : "var(--border-strong)",
                    color: addingModel ? "var(--accent-primary)" : "var(--text-primary)"
                  }}
                >
                  <Plus size={13} />
                  <span>手动添加模型</span>
                </button>
              </div>

              {addingModel && (
                <div
                  className="grid grid-cols-1 gap-2 rounded-xl border p-3 sm:grid-cols-6"
                  style={{
                    background: "var(--bg-surface-elevated)",
                    borderColor: "var(--border-strong)"
                  }}
                >
                  <input
                    type="text"
                    value={newModelId}
                    onChange={(e) => setNewModelId(e.target.value)}
                    placeholder="模型 ID（必填，如 gpt-4.1）"
                    className="rounded-lg border px-2.5 py-1.5 font-mono-num text-[12px] outline-none sm:col-span-2"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <input
                    type="text"
                    value={newModelDisplay}
                    onChange={(e) => setNewModelDisplay(e.target.value)}
                    placeholder="展示名（可选）"
                    className="rounded-lg border px-2.5 py-1.5 text-[12px] outline-none sm:col-span-2"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <select
                    value={newModelVision}
                    onChange={(e) => setNewModelVision(e.target.value as "auto" | "yes" | "no")}
                    className="rounded-lg border px-2 py-1.5 text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  >
                    <option value="yes">支持视觉</option>
                    <option value="auto">待验证</option>
                    <option value="no">仅文本</option>
                  </select>
                  <label className="flex items-center justify-center gap-1.5 text-[12px]">
                    <input
                      type="checkbox"
                      checked={newModelReasoning}
                      onChange={(e) => setNewModelReasoning(e.target.checked)}
                    />
                    <span>支持思考</span>
                  </label>

                  <select
                    value={newModelCurrency}
                    onChange={(e) => setNewModelCurrency(e.target.value as PriceCurrency)}
                    className="rounded-lg border px-2 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  >
                    <option value="CNY">CNY (¥/1M)</option>
                    <option value="USD">USD ($/1M)</option>
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    value={newModelIn}
                    onChange={(e) => setNewModelIn(e.target.value)}
                    placeholder="输入单价"
                    className="rounded-lg border px-2 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={newModelOut}
                    onChange={(e) => setNewModelOut(e.target.value)}
                    placeholder="输出单价"
                    className="rounded-lg border px-2 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={newModelCr}
                    onChange={(e) => setNewModelCr(e.target.value)}
                    placeholder="缓存读单价"
                    className="rounded-lg border px-2 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={newModelCw}
                    onChange={(e) => setNewModelCw(e.target.value)}
                    placeholder="缓存写单价"
                    className="rounded-lg border px-2 py-1.5 font-mono-num text-[12px] outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)"
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddModel()}
                    className="btn-primary rounded-lg px-3 py-1.5 text-[12px] font-semibold"
                  >
                    确认添加
                  </button>
                </div>
              )}

              {/* 模型表格 */}
              <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "var(--border-subtle)" }}>
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-[11px]"
                      style={{
                        background: "var(--bg-surface-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-muted)"
                      }}
                    >
                      <th className="px-3 py-2 font-semibold">模型 ID</th>
                      <th className="px-2.5 py-2 font-semibold">能力标注</th>
                      <th className="px-2.5 py-2 font-semibold" title="双击单价区域可快速修改（每 1M Tokens）">
                        输入 / 输出 / 缓存读 / 缓存写（/1M）
                      </th>
                      <th className="px-3 py-2 text-right font-semibold">快捷路由与操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredModels.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-4 py-8 text-center text-[12px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          暂无匹配模型。可点击上方「拉取 /models」或「手动添加模型」。
                        </td>
                      </tr>
                    ) : (
                      filteredModels.map((m) => {
                        const isPrimary =
                          primarySlot.providerId === m.providerId && primarySlot.modelId === m.modelId;
                        const isBackup =
                          backupSlot.providerId === m.providerId && backupSlot.modelId === m.modelId;
                        const editing = pricingDraft?.modelRowId === m.id;

                        return (
                          <tr
                            key={m.id}
                            className="border-b last:border-b-0"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <td className="px-3 py-2.5">
                              <div className="flex flex-col">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono-num text-[12px] font-semibold">
                                    {m.modelId}
                                  </span>
                                  {m.lastTestLatencyMs != null && (
                                    <span
                                      className="rounded px-1.5 py-0.5 font-mono-num text-[10px]"
                                      style={{
                                        background:
                                          m.lastTestLatencyMs > 8500
                                            ? "var(--semantic-warning-soft)"
                                            : "var(--semantic-success-soft)",
                                        color:
                                          m.lastTestLatencyMs > 8500
                                            ? "var(--semantic-warning)"
                                            : "var(--semantic-success)"
                                      }}
                                    >
                                      {m.lastTestLatencyMs}ms
                                    </span>
                                  )}
                                </div>
                                {m.displayName !== m.modelId && (
                                  <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                                    {m.displayName}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-2.5 py-2.5">
                              <div className="flex flex-wrap items-center gap-1">
                                <button
                                  type="button"
                                  title="点击切换视觉支持标记"
                                  onClick={() => void handleCycleVision(m)}
                                  className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                  style={
                                    m.supportsVision === true
                                      ? {
                                          background: "var(--semantic-success-soft)",
                                          color: "var(--semantic-success)"
                                        }
                                      : m.supportsVision === false
                                        ? {
                                            background: "var(--bg-surface-elevated)",
                                            color: "var(--text-muted)"
                                          }
                                        : m.visionInferred
                                          ? {
                                              background: "var(--semantic-cache-soft)",
                                              color: "var(--semantic-cache)"
                                            }
                                          : {
                                              background: "var(--semantic-warning-soft)",
                                              color: "var(--semantic-warning)"
                                            }
                                  }
                                >
                                  {m.supportsVision === true
                                    ? "视觉"
                                    : m.supportsVision === false
                                      ? "仅文本"
                                      : m.visionInferred
                                        ? "~推测视觉"
                                        : "待验证"}
                                </button>
                                {m.supportsReasoning && (
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                    style={{
                                      background: "var(--accent-soft)",
                                      color: "var(--accent-primary)"
                                    }}
                                  >
                                    思考
                                  </span>
                                )}
                              </div>
                            </td>

                            <td
                              className="px-2.5 py-2.5"
                              onDoubleClick={() => startPricingEdit(m)}
                              title="双击编辑 4 项单价"
                            >
                              {editing && pricingDraft ? (
                                <div className="flex flex-wrap items-center gap-1">
                                  <select
                                    value={pricingDraft.currency}
                                    onChange={(e) =>
                                      setPricingDraft({
                                        ...pricingDraft,
                                        currency: e.target.value as PriceCurrency
                                      })
                                    }
                                    className="rounded border px-1 py-0.5 font-mono-num text-[11px]"
                                    style={{
                                      background: "var(--bg-surface-elevated)",
                                      borderColor: "var(--border-strong)",
                                      color: "var(--text-primary)"
                                    }}
                                  >
                                    <option value="CNY">¥</option>
                                    <option value="USD">$</option>
                                  </select>
                                  {(
                                    [
                                      ["inputPrice", "入"],
                                      ["outputPrice", "出"],
                                      ["cacheReadPrice", "缓读"],
                                      ["cacheWritePrice", "缓写"]
                                    ] as const
                                  ).map(([field, ph]) => (
                                    <input
                                      key={field}
                                      type="number"
                                      step="0.01"
                                      value={pricingDraft[field]}
                                      onChange={(e) =>
                                        setPricingDraft({
                                          ...pricingDraft,
                                          [field]: e.target.value
                                        })
                                      }
                                      placeholder={ph}
                                      className="w-[54px] rounded border px-1.5 py-0.5 font-mono-num text-[11px]"
                                      style={{
                                        background: "var(--bg-surface-elevated)",
                                        borderColor: "var(--border-strong)",
                                        color: "var(--text-primary)"
                                      }}
                                    />
                                  ))}
                                  <button
                                    type="button"
                                    onClick={() => void commitPricingEdit(m)}
                                    className="btn-success-solid flex h-6 w-6 items-center justify-center rounded"
                                    title="保存单价"
                                  >
                                    <Check size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPricingDraft(null)}
                                    className="flex h-6 w-6 items-center justify-center rounded border"
                                    style={{
                                      borderColor: "var(--border-strong)",
                                      color: "var(--text-muted)"
                                    }}
                                    title="取消"
                                  >
                                    <X size={12} />
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono-num text-[11.5px]" style={{ color: "var(--text-primary)" }}>
                                    {formatUnitPrice(m.inputPricePerM, m.priceCurrency)} /{" "}
                                    {formatUnitPrice(m.outputPricePerM, m.priceCurrency)} /{" "}
                                    <span style={{ color: "var(--semantic-cache)" }}>
                                      {formatUnitPrice(m.cacheReadPricePerM, m.priceCurrency)}
                                    </span>{" "}
                                    /{" "}
                                    <span style={{ color: "var(--text-muted)" }}>
                                      {formatUnitPrice(m.cacheWritePricePerM, m.priceCurrency)}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => startPricingEdit(m)}
                                    className="rounded p-1 opacity-60 hover:opacity-100"
                                    style={{ color: "var(--text-secondary)" }}
                                    title="修改 4 项单价"
                                  >
                                    <Edit3 size={11.5} />
                                  </button>
                                </div>
                              )}
                            </td>

                            <td className="px-3 py-2.5 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void persistRoute(
                                      {
                                        ...primarySlot,
                                        providerId: m.providerId,
                                        modelId: m.modelId
                                      },
                                      backupEnabled,
                                      backupSlot,
                                      `已将「${m.modelId}」设为当前主线`
                                    )
                                  }
                                  className="rounded-md border px-2 py-1 text-[11px] font-medium"
                                  style={{
                                    background: isPrimary ? "var(--accent-primary)" : "var(--bg-surface-elevated)",
                                    borderColor: isPrimary ? "transparent" : "var(--border-strong)",
                                    color: isPrimary ? "var(--btn-accent-fg)" : "var(--text-primary)"
                                  }}
                                >
                                  {isPrimary ? "当前主线" : "设为主线"}
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    void persistRoute(
                                      primarySlot,
                                      true,
                                      {
                                        ...backupSlot,
                                        providerId: m.providerId,
                                        modelId: m.modelId
                                      },
                                      `已将「${m.modelId}」设为备线并开启容灾`
                                    )
                                  }
                                  className="rounded-md border px-2 py-1 text-[11px] font-medium"
                                  style={{
                                    background: isBackup ? "var(--semantic-success-soft)" : "var(--bg-surface-elevated)",
                                    borderColor: isBackup ? "var(--semantic-success)" : "var(--border-strong)",
                                    color: isBackup ? "var(--semantic-success)" : "var(--text-secondary)"
                                  }}
                                >
                                  {isBackup ? "当前备线" : "设为备线"}
                                </button>

                                <button
                                  type="button"
                                  onClick={() => void handleDeleteModel(m)}
                                  className="rounded-md p-1 opacity-65 hover:opacity-100"
                                  style={{ color: "var(--semantic-danger)" }}
                                  title="删除模型"
                                >
                                  <Trash2 size={12.5} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                提示：双击任意行单价可直接修改（未设置输入/输出单价时，请求日志成本记为未定价 <code className="font-mono-num">NULL</code>；未设置缓存读/写时分别按输入单价 10% / 100% 估算）。
              </p>
            </section>
          </div>
        )}
      </div>

      <AddProviderModal
        open={addProviderOpen}
        busy={savingProvider}
        onClose={() => setAddProviderOpen(false)}
        onSubmit={handleCreateCustomProvider}
      />
    </div>
  );
}

function VisionTestBadge({ result }: { result: VisionTestResult }) {
  const slow = result.ok && result.visionSupported === true && result.latencyMs > 8500;
  const isOk = result.ok && result.visionSupported === true;
  const isTextOnly = result.ok && result.visionSupported === false;

  const toneBg = isOk
    ? slow
      ? "var(--semantic-warning-soft)"
      : "var(--semantic-success-soft)"
    : "var(--semantic-danger-soft)";
  const toneColor = isOk
    ? slow
      ? "var(--semantic-warning)"
      : "var(--semantic-success)"
    : "var(--semantic-danger)";

  return (
    <div
      className="flex flex-col gap-1 rounded-lg border px-3 py-2 text-[11.5px]"
      style={{ background: toneBg, borderColor: toneColor, color: toneColor }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
        <div className="flex items-center gap-1.5">
          {isOk ? (
            slow ? (
              <AlertTriangle size={13} />
            ) : (
              <CheckCircle2 size={13} />
            )
          ) : (
            <ShieldAlert size={13} />
          )}
          <span>
            {isOk
              ? `识图校验通过（回复 ${result.reply}）`
              : isTextOnly
                ? "仅支持纯文本，不支持图片输入"
                : "连通测试失败"}
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono-num text-[11px]">
          {result.paramFallback && (
            <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5" style={{ background: "var(--bg-surface)" }}>
              <Sparkles size={10} />
              参数自动降级
            </span>
          )}
          <span>{result.latencyMs}ms</span>
          {result.totalTokens > 0 && <span>{result.totalTokens} tok</span>}
        </div>
      </div>
      {(slow || result.visionError || result.error) && (
        <div className="text-[11px] opacity-90">
          {slow
            ? "首轮识图延迟超过 8.5s，建议调低思考档位或改选「省流」画质。"
            : result.visionError || result.error}
        </div>
      )}
    </div>
  );
}
