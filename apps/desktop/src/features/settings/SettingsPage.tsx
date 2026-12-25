import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  ExternalLink,
  FileJson,
  FlaskConical,
  HardDrive,
  KeyRound,
  RotateCcw,
  ScanText,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ipc,
  isTauriRuntime,
  type DbSelfTestResult,
  type HudDisplayPayload,
  type MaintenanceSettings,
  type SystemDiagnostics,
  type VaultRoundtripResult
} from "../../lib/ipc";

interface SettingsPageProps {
  diag: SystemDiagnostics | null;
  onRefreshAll: () => Promise<void>;
  onOpenOnboarding: () => void;
  onNavigate: (nav: "banks" | "models" | "connect") => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function SettingsPage({
  diag,
  onRefreshAll,
  onOpenOnboarding,
  onNavigate
}: SettingsPageProps) {
  const [settings, setSettings] = useState<MaintenanceSettings | null>(null);
  const [includeCaptures, setIncludeCaptures] = useState(false);
  const [busy, setBusy] = useState("");
  const [toast, setToast] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [advancedDiagOpen, setAdvancedDiagOpen] = useState(false);
  const [dbTest, setDbTest] = useState<DbSelfTestResult | null>(null);
  const [vaultTest, setVaultTest] = useState<VaultRoundtripResult | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const loadSettings = async () => {
    if (!isTauriRuntime()) return;
    try {
      const s = await ipc.getMaintenanceSettings();
      setSettings(s);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadSettings();
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (kind: "ok" | "warn" | "err", text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 5000);
  };

  const isMac =
    (diag?.os ?? (navigator.platform.toLowerCase().includes("mac") ? "macos" : "windows")) ===
    "macos";

  const handleOpenMockExam = async () => {
    if (!isTauriRuntime()) return;
    try {
      await ipc.openMockExamWindow();
      showToast("ok", "已打开内置模拟考场演练窗（普通窗口，可安全验证框选、自动监测与防录屏浮窗）。");
    } catch (err) {
      showToast("err", String(err));
    }
  };

  const handleSeedMockBank = async () => {
    if (!isTauriRuntime()) return;
    setBusy("seed");
    try {
      const bank = await ipc.seedMockExamBank();
      await onRefreshAll();
      showToast("ok", `已同步写入「${bank.name}」（共 ${bank.totalCount} 题）。`);
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusy("");
    }
  };

  const handleImportLegacyConfig = async () => {
    if (!isTauriRuntime()) return;
    const picked = await openDialog({
      title: "选择旧版浏览器扩展导出的配置 JSON",
      filters: [{ name: "JSON 配置文件", extensions: ["json"] }],
      multiple: false
    });
    if (!picked || typeof picked !== "string") return;
    setBusy("import_legacy");
    try {
      const res = await ipc.importLegacyExtensionConfig(picked);
      await onRefreshAll();
      const parts = [
        res.importedPrimary ? `主线 ${res.primaryModel}` : null,
        res.importedBackup ? `备线 ${res.backupModel}` : null,
        res.syllabusImported ? "考纲配置" : null
      ].filter(Boolean);
      showToast(
        "ok",
        `已成功迁移旧版扩展配置（${parts.join(" + ")}，密钥已安全存入系统钥匙串，配置版本 v${res.configVersion}）。`
      );
    } catch (err) {
      showToast("err", `导入旧版配置失败：${String(err)}`);
    } finally {
      setBusy("");
    }
  };

  const handleSetRetention = async (days: number) => {
    if (!isTauriRuntime()) return;
    setBusy("retention");
    try {
      const next = await ipc.setCaptureRetention(days);
      setSettings(next);
      showToast(
        "ok",
        days === -1
          ? "原图保留策略已设为「永久保留」。"
          : days === 0
            ? "已设为「不保留历史原图」并执行清理。"
            : `原图保留策略已设为「${days} 天自动过期」并执行一次清理。`
      );
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusy("");
    }
  };

  const handlePurgeCaptures = async () => {
    if (!isTauriRuntime()) return;
    setConfirmPurge(false);
    setBusy("purge");
    try {
      const res = await ipc.purgeAllCaptures();
      await loadSettings();
      await onRefreshAll();
      showToast(
        "warn",
        `已清空 ${res.removedFiles} 个历史截图文件，释放 ${formatBytes(res.freedBytes)} 磁盘空间。`
      );
    } catch (err) {
      showToast("err", String(err));
    } finally {
      setBusy("");
    }
  };

  const handleExportBackup = async () => {
    if (!isTauriRuntime()) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const output = await saveDialog({
      title: "导出 .lucidbackup 本地一致性快照",
      defaultPath: `lucid-backup-${stamp}.lucidbackup`,
      filters: [{ name: "Lucid 备份包", extensions: ["lucidbackup"] }]
    });
    if (!output) return;
    setBusy("backup_export");
    try {
      const res = await ipc.exportLucidBackup(output, includeCaptures);
      showToast(
        "ok",
        `备份已导出（${formatBytes(res.totalBytes)}，脱敏不含明文密钥${res.manifest.includesCaptures ? `，含 ${res.manifest.captureFiles} 张截图` : ""}）。`
      );
    } catch (err) {
      showToast("err", `导出备份失败：${String(err)}`);
    } finally {
      setBusy("");
    }
  };

  const handleRestoreBackup = async () => {
    if (!isTauriRuntime()) return;
    const picked = await openDialog({
      title: "选择要恢复的 .lucidbackup 备份文件",
      filters: [{ name: "Lucid 备份包", extensions: ["lucidbackup", "zip"] }],
      multiple: false
    });
    if (!picked || typeof picked !== "string") return;
    setBusy("backup_restore");
    try {
      const res = await ipc.restoreLucidBackup(picked);
      await loadSettings();
      await onRefreshAll();
      showToast(
        "ok",
        `已校验并恢复备份（恢复 ${res.restoredCaptures} 张截图，题库内存索引已重建，恢复前副本已留存）。`
      );
    } catch (err) {
      showToast("err", `恢复备份失败：${String(err)}`);
    } finally {
      setBusy("");
    }
  };

  const handleExportDiagnostics = async () => {
    if (!isTauriRuntime()) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const output = await saveDialog({
      title: "导出最近 24h 脱敏诊断日志包",
      defaultPath: `lucid-diagnostics-24h-${stamp}.json`,
      filters: [{ name: "JSON 诊断日志", extensions: ["json"] }]
    });
    if (!output) return;
    setBusy("diag_export");
    try {
      const res = await ipc.exportDiagnosticsBundle(output);
      showToast(
        "ok",
        `已导出 24h 脱敏诊断日志（含 ${res.logCount24h} 条请求记录，${formatBytes(res.totalBytes)}，敏感密钥已自动脱敏）。`
      );
    } catch (err) {
      showToast("err", `导出诊断日志失败：${String(err)}`);
    } finally {
      setBusy("");
    }
  };

  const handlePushSampleHud = async () => {
    if (!isTauriRuntime()) return;
    const payload: HudDisplayPayload = {
      status: "done",
      answer: "1:A  2:ABD  3:A对",
      qtype: "同屏多题(3道)",
      sourceLabel: "题库 + 模型混合",
      model: "题库+qwen3-vl-plus",
      reason: "1: 命中本地题库\n2: 命中本地题库\n3: 模型补齐（let/const 存在 TDZ）",
      question: "同屏多题混合演示",
      latencyMs: 680,
      timestamp: Date.now(),
      usedBackup: false
    };
    await ipc.pushHudPayload(payload, true);
    showToast("ok", "已推送同屏多题演示数据至独立防录屏浮窗。");
  };

  return (
    <div className="mx-auto flex max-w-[1040px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">设置与生态</h1>
          <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
            离线模拟考场演练、首次启动引导、旧版扩展配置迁移、原图隐私策略、快照备份与底层高级诊断。
          </p>
        </div>
        <span
          className="rounded-full border px-2.5 py-1 font-mono-num text-[11px]"
          style={{
            background: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)"
          }}
        >
          v{diag?.appVersion || "3.0.3"} · {diag?.os || "desktop"}/{diag?.arch || "arch"}
        </span>
      </div>

      {toast && (
        <div
          className="flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-[12px]"
          style={{
            background:
              toast.kind === "ok"
                ? "var(--semantic-success-soft)"
                : toast.kind === "warn"
                  ? "var(--semantic-warning-soft)"
                  : "var(--semantic-danger-soft)",
            borderColor:
              toast.kind === "ok"
                ? "var(--semantic-success)"
                : toast.kind === "warn"
                  ? "var(--semantic-warning)"
                  : "var(--semantic-danger)",
            color:
              toast.kind === "ok"
                ? "var(--semantic-success)"
                : toast.kind === "warn"
                  ? "var(--semantic-warning)"
                  : "var(--semantic-danger)"
          }}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="text-[11px] opacity-80">
            关闭
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* 卡 1：演练沙盒、新手引导与系统权限 */}
        <section className="codex-card flex flex-col gap-4 p-5">
          <div className="flex items-center gap-2.5">
            <FlaskConical size={17} style={{ color: "var(--accent-primary)" }} />
            <h2 className="text-[15px] font-semibold">演练沙盒、新手引导与系统权限</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleOpenMockExam()}
              className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
            >
              <ExternalLink size={13} />
              <span>打开模拟考场演练窗 ↗</span>
            </button>
            <button
              type="button"
              disabled={busy === "seed"}
              onClick={() => void handleSeedMockBank()}
              className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
            >
              写入 4 题配套示例库
            </button>
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
            >
              <Sparkles size={12.5} />
              <span>重新打开 3 步引导</span>
            </button>
          </div>

          <div className="space-y-2 text-[12px]">
            <div
              className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <span className="flex items-center gap-1.5">
                {diag?.screenPermission.granted ? (
                  <CheckCircle2 size={13.5} style={{ color: "var(--semantic-success)" }} />
                ) : (
                  <AlertTriangle size={13.5} style={{ color: "var(--semantic-warning)" }} />
                )}
                <span>屏幕录制权限</span>
              </span>
              {isMac && !diag?.screenPermission.granted ? (
                <button
                  type="button"
                  onClick={() => void ipc.openScreenCaptureSettings()}
                  className="text-[11.5px] font-semibold"
                  style={{ color: "var(--accent-primary)" }}
                >
                  去系统设置 ↗
                </button>
              ) : (
                <span className="font-mono-num text-[11px]" style={{ color: "var(--semantic-success)" }}>
                  已就绪
                </span>
              )}
            </div>

            <div
              className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              <span className="flex items-center gap-1.5">
                {diag?.accessibilityPermission?.granted ?? !isMac ? (
                  <CheckCircle2 size={13.5} style={{ color: "var(--semantic-success)" }} />
                ) : (
                  <AlertTriangle size={13.5} style={{ color: "var(--semantic-warning)" }} />
                )}
                <span>{isMac ? "辅助功能权限（全局快捷键增强）" : "全局快捷键"}</span>
              </span>
              {isMac && !(diag?.accessibilityPermission?.granted ?? false) ? (
                <button
                  type="button"
                  onClick={() => void ipc.openAccessibilitySettings()}
                  className="text-[11.5px] font-semibold"
                  style={{ color: "var(--accent-primary)" }}
                >
                  打开辅助功能 ↗
                </button>
              ) : (
                <span className="font-mono-num text-[11px]" style={{ color: "var(--semantic-success)" }}>
                  已就绪
                </span>
              )}
            </div>
          </div>
        </section>

        {/* 卡 2：旧版配置与题库迁移 */}
        <section className="codex-card flex flex-col justify-between gap-4 p-5">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <FileJson size={17} style={{ color: "var(--accent-primary)" }} />
              <h2 className="text-[15px] font-semibold">旧版数据一键迁移</h2>
            </div>
            <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              支持无缝导入旧版浏览器扩展导出的{" "}
              <code className="font-mono-num">exam-assistant-v9-config.json</code>（自动识别供应商并将 API Key 加密转存至系统钥匙串），以及 QuizLens{" "}
              <code className="font-mono-num">qbank.db</code> 与标准 Excel 题库。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy === "import_legacy"}
              onClick={() => void handleImportLegacyConfig()}
              className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            >
              <Upload size={13} />
              <span>{busy === "import_legacy" ? "导入中…" : "导入旧版扩展配置 JSON"}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate("banks")}
              className="rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
            >
              导入 QuizLens / Excel 题库 ↗
            </button>
          </div>
        </section>

        {/* 卡 3：截图原图隐私与保留策略 */}
        <section className="codex-card flex flex-col gap-4 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <HardDrive size={17} style={{ color: "var(--accent-primary)" }} />
              <h2 className="text-[15px] font-semibold">识题原图保留与隐私清理</h2>
            </div>
            <span
              className="font-mono-num text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              当前 {settings?.captureFileCount ?? 0} 个文件 ·{" "}
              {formatBytes(settings?.captureTotalBytes ?? 0)}
            </span>
          </div>

          <div className="space-y-2">
            <div className="text-[12px] font-medium" style={{ color: "var(--text-secondary)" }}>
              原图自动过期周期（每次启动自动执行清理）
            </div>
            <div
              className="grid grid-cols-4 gap-1 rounded-xl border p-1"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-subtle)"
              }}
            >
              {(
                [
                  { days: 0, label: "不保留" },
                  { days: 7, label: "7 天" },
                  { days: 30, label: "30 天(默认)" },
                  { days: -1, label: "永久保留" }
                ] as const
              ).map((opt) => {
                const active = (settings?.captureRetentionDays ?? 30) === opt.days;
                return (
                  <button
                    key={opt.days}
                    type="button"
                    disabled={busy === "retention"}
                    onClick={() => void handleSetRetention(opt.days)}
                    className="rounded-lg py-1.5 text-[11.5px] font-semibold transition-colors"
                    style={{
                      background: active ? "var(--bg-surface)" : "transparent",
                      color: active ? "var(--accent-primary)" : "var(--text-secondary)"
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              仅清空截图原图与缩略图，保留题库、识题文字记录与 Token 账单。
            </span>
            {!confirmPurge ? (
              <button
                type="button"
                onClick={() => setConfirmPurge(true)}
                className="flex shrink-0 items-center gap-1 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium"
                style={{
                  background: "var(--semantic-danger-soft)",
                  borderColor: "transparent",
                  color: "var(--semantic-danger)"
                }}
              >
                <Trash2 size={12} />
                <span>一键清空原图</span>
              </button>
            ) : (
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmPurge(false)}
                  className="rounded-lg border px-2.5 py-1 text-[11px]"
                  style={{ borderColor: "var(--border-strong)" }}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy === "purge"}
                  onClick={() => void handlePurgeCaptures()}
                  className="btn-danger-solid rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                >
                  确认清空
                </button>
              </div>
            )}
          </div>
        </section>

        {/* 卡 4：.lucidbackup 一致性快照备份与 24h 脱敏诊断 */}
        <section className="codex-card flex flex-col gap-4 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <Archive size={17} style={{ color: "var(--accent-primary)" }} />
              <h2 className="text-[15px] font-semibold">本地备份（.lucidbackup）与脱敏诊断</h2>
            </div>
            <span
              className="flex items-center gap-1 text-[11px]"
              style={{ color: "var(--semantic-success)" }}
            >
              <ShieldCheck size={12} />
              <span>默认脱敏无密钥</span>
            </span>
          </div>

          <p className="text-[12px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            通过 SQLite Online Backup API 导出 WAL 一致性快照（自动校验 SHA-256，绝不含系统钥匙串中的明文 API Key 与 MiPush Secret）。
          </p>

          <label className="flex cursor-pointer items-center gap-2 text-[12px]">
            <input
              type="checkbox"
              checked={includeCaptures}
              onChange={(e) => setIncludeCaptures(e.target.checked)}
            />
            <span>备份时一并打包识题截图目录（captures/）</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy === "backup_export"}
              onClick={() => void handleExportBackup()}
              className="btn-primary flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            >
              <Download size={13} />
              <span>{busy === "backup_export" ? "打包中…" : "导出 .lucidbackup"}</span>
            </button>
            <button
              type="button"
              disabled={busy === "backup_restore"}
              onClick={() => void handleRestoreBackup()}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
            >
              <RotateCcw size={12.5} />
              <span>{busy === "backup_restore" ? "恢复中…" : "从备份恢复"}</span>
            </button>
            <button
              type="button"
              disabled={busy === "diag_export"}
              onClick={() => void handleExportDiagnostics()}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                background: "var(--bg-surface-elevated)",
                borderColor: "var(--border-strong)"
              }}
            >
              <Database size={12.5} />
              <span>导出 24h 脱敏诊断包</span>
            </button>
          </div>
        </section>
      </div>

      {/* 开发者与底层高级诊断（从原工作台底部迁入，默认折叠，消除首屏工程术语噪音） */}
      <section className="codex-card px-5 py-3.5">
        <button
          type="button"
          onClick={() => setAdvancedDiagOpen((v) => !v)}
          className="flex w-full items-center justify-between text-[12.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          <span className="flex items-center gap-2">
            <Shield size={14} style={{ color: "var(--semantic-success)" }} />
            <span>高级诊断与系统底座探针（默认折叠 · 供排障使用）</span>
          </span>
          {advancedDiagOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>

        {advancedDiagOpen && (
          <div
            className="mt-3 space-y-3 border-t pt-3"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono-num text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              <span>SQLite: {diag?.db.journalMode.toUpperCase() || "WAL"}</span>
              <span>已注册全局热键: {diag?.hud.registeredShortcuts.length ?? 0} 组</span>
              <span>浮窗防录屏级别: sharingType={diag?.hud.actualSharingType ?? 0}</span>
              <span>数据目录: {diag?.db.path || "local"}</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePushSampleHud()}
                className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]"
              >
                <ScanText size={12.5} />
                <span>推送多题演示至浮窗</span>
              </button>
              <button
                type="button"
                onClick={() => void ipc.runDbSelfTest().then(setDbTest)}
                className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]"
              >
                <Database size={12.5} />
                <span>
                  {dbTest ? `SQLite WAL/FTS5 通过 (${dbTest.elapsedMs}ms)` : "运行 SQLite FTS5 自检"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void ipc.testVaultRoundtrip().then(setVaultTest)}
                className="btn-secondary flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]"
              >
                <KeyRound size={12.5} />
                <span>
                  {vaultTest
                    ? vaultTest.ok
                      ? `Keyring 通过 (${vaultTest.maskedPreview})`
                      : "Keyring 失败"
                    : "测试 Keyring 钥匙串"}
                </span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
