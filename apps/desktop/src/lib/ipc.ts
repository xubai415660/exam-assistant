import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ThemeMode = "system" | "light" | "dark";

export interface DbDiagnostics {
  path: string;
  journalMode: string;
  sqliteVersion: string;
  tableCount: number;
  bankCount: number;
  questionCount: number;
  providerCount: number;
  solveRecordCount: number;
  requestLogCount: number;
}

export interface HudStateSnapshot {
  visible: boolean;
  sharingProtected: boolean;
  actualSharingType: number;
  alpha: number;
  bossHidden: boolean;
  themeMode: ThemeMode;
  registeredShortcuts: string[];
}

export interface ScreenPermissionStatus {
  granted: boolean;
  platform: string;
  detail: string;
}

export interface SystemDiagnostics {
  os: string;
  arch: string;
  appVersion: string;
  db: DbDiagnostics;
  hud: HudStateSnapshot;
  screenPermission: ScreenPermissionStatus;
}

export interface OcrLine {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrProbeResult {
  ok: boolean;
  engine: string;
  latencyMs: number;
  lines: OcrLine[];
  fullText: string;
  imageDataUrl?: string | null;
  error?: string | null;
}

export interface DbSelfTestResult {
  ok: boolean;
  walEnabled: boolean;
  ftsTrigramHits: number;
  shortKeywordHits: number;
  elapsedMs: number;
}

export interface VaultRoundtripResult {
  ok: boolean;
  backend: string;
  maskedPreview: string;
  cleanedUp: boolean;
  error?: string | null;
}

export interface HudDisplayPayload {
  status: "idle" | "loading" | "done" | "error";
  answer: string;
  qtype: string;
  sourceLabel: string;
  model: string;
  reason: string;
  question: string;
  latencyMs: number;
  timestamp: number;
}

export interface BankSummary {
  id: string;
  name: string;
  description: string;
  tags: string[];
  sourceFile: string;
  enabled: boolean;
  priority: number;
  totalCount: number;
  singleCount: number;
  multiCount: number;
  judgeCount: number;
  hitCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface QuestionRow {
  id: number;
  bankId: string;
  bankName: string;
  seqNo: string;
  qtype: string;
  category: string;
  prompt: string;
  options: string[];
  answer: string;
  judgeValue?: string | null;
  explanation: string;
  updatedAt: number;
}

export interface QuestionQueryFilter {
  bankId?: string;
  qtype?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface QuestionPageResult {
  items: QuestionRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UpsertQuestionPayload {
  id?: number;
  bankId: string;
  seqNo?: string;
  qtype: string;
  category?: string;
  prompt: string;
  options: string[];
  answer: string;
  explanation?: string;
}

export interface ImportIssue {
  sheet: string;
  row: number;
  field: string;
  message: string;
}

export interface ImportPreviewResponse {
  draftId: string;
  fingerprint: string;
  suggestedName: string;
  sourceFile: string;
  duplicate: boolean;
  totalValid: number;
  counts: { single: number; multi: number; judge: number; other: number };
  invalidRows: number;
  invalidSheets: number;
  issues: ImportIssue[];
  sampleQuestions: Array<{
    number: string;
    type: string;
    prompt: string;
    options: string[];
    answer: string;
    explanation: string;
    category: string;
  }>;
}

export interface QuizLensImportSummary {
  importedBanks: number;
  skippedDuplicates: number;
  importedQuestions: number;
  bankNames: string[];
}

export interface LiveMatchResult {
  status: "hit" | "miss" | "uncertain" | "conflict";
  reason?: string | null;
  type?: string | null;
  bankId?: string | null;
  bankName?: string | null;
  bankNames: string[];
  mapped?: {
    letters: string;
    answerDisplay: string;
    singleAnswerOnly: string;
    qaAnswer: string;
    reordered: boolean;
    fuzzyScore?: number | null;
  } | null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const ipc = {
  getDiagnostics: () => invoke<SystemDiagnostics>("system_get_diagnostics"),
  setTheme: (mode: ThemeMode) => invoke<HudStateSnapshot>("window_set_theme", { mode }),
  toggleHud: () => invoke<HudStateSnapshot>("window_hud_toggle"),
  showHud: () => invoke<HudStateSnapshot>("window_hud_show"),
  hideHud: () => invoke<HudStateSnapshot>("window_hud_hide"),
  setHudProtection: (enabled: boolean) => invoke<HudStateSnapshot>("window_hud_set_protection", { enabled }),
  setHudOpacity: (alpha: number) => invoke<HudStateSnapshot>("window_hud_set_opacity", { alpha }),
  toggleBoss: () => invoke<HudStateSnapshot>("window_boss_toggle"),
  pushHudPayload: (payload: HudDisplayPayload, ensureVisible = true) =>
    invoke<HudStateSnapshot>("hud_push_payload", { payload, ensureVisible }),
  openScreenCaptureSettings: () => invoke<boolean>("permission_open_screen_capture"),
  runSampleOcrProbe: (sampleText?: string) => invoke<OcrProbeResult>("ocr_run_sample_probe", { sampleText }),
  captureScreenAndOcr: () => invoke<OcrProbeResult>("ocr_capture_screen"),
  runDbSelfTest: () => invoke<DbSelfTestResult>("db_run_self_test"),
  testVaultRoundtrip: (sampleSecret?: string) => invoke<VaultRoundtripResult>("vault_test_roundtrip", { sampleSecret }),

  // M2: 题库管理与本地匹配
  listBanks: () => invoke<BankSummary[]>("bank_list"),
  previewBankImport: (filePath: string) => invoke<ImportPreviewResponse>("bank_preview_import", { filePath }),
  commitBankImport: (draftId: string, customName?: string, description?: string) =>
    invoke<BankSummary>("bank_commit_import", { draftId, customName, description }),
  discardBankDraft: (draftId: string) => invoke<void>("bank_discard_draft", { draftId }),
  importQuizLensDb: (dbPath: string) => invoke<QuizLensImportSummary>("bank_import_quizlens_db", { dbPath }),
  createEmptyBank: (name: string, description?: string) =>
    invoke<BankSummary>("bank_create_empty", { name, description }),
  toggleBankEnabled: (id: string, enabled: boolean) => invoke<void>("bank_toggle_enabled", { id, enabled }),
  updateBankMeta: (id: string, name: string, description: string, priority: number) =>
    invoke<void>("bank_update_meta", { id, name, description, priority }),
  deleteBank: (id: string) => invoke<void>("bank_delete", { id }),
  queryQuestions: (filter: QuestionQueryFilter) => invoke<QuestionPageResult>("bank_query_questions", { filter }),
  upsertQuestion: (payload: UpsertQuestionPayload) => invoke<number>("bank_upsert_question", { payload }),
  deleteQuestion: (questionId: number) => invoke<void>("bank_delete_question", { questionId }),
  exportBankJson: (bankId: string, outputPath: string) =>
    invoke<number>("bank_export_json", { bankId, outputPath }),
  exportBankTemplate: (outputPath: string) => invoke<void>("bank_export_template", { outputPath }),
  matchLiveBank: (
    pageQuestion: { pageNumber?: number; type?: string; stem: string; options: Array<{ letter: string; text: string }> },
    options?: { ocrTolerance?: boolean; resolveConflictByPriority?: boolean }
  ) => invoke<LiveMatchResult>("bank_match_live", { pageQuestion, options }),

  onHudState: (cb: (snap: HudStateSnapshot) => void): Promise<UnlistenFn> =>
    listen<HudStateSnapshot>("lucid:hud-state", (e) => cb(e.payload)),
  onHudPayload: (cb: (payload: HudDisplayPayload) => void): Promise<UnlistenFn> =>
    listen<HudDisplayPayload>("lucid:hud-payload", (e) => cb(e.payload)),
  onThemeChanged: (cb: (mode: ThemeMode) => void): Promise<UnlistenFn> =>
    listen<ThemeMode>("lucid:theme-changed", (e) => cb(e.payload))
};
