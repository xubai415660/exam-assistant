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

export interface AccessibilityPermissionStatus {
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
  accessibilityPermission?: AccessibilityPermissionStatus;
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
  requestId?: number | null;
  recordId?: string | null;
  status: "idle" | "loading" | "done" | "error";
  answer: string;
  qtype: string;
  sourceLabel: string;
  model: string;
  reason: string;
  question: string;
  latencyMs: number;
  timestamp: number;
  usedBackup?: boolean | null;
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

// M3: 模型供应商、模型池、主备路由与考前体检
export type ProviderProtocol = "openai_compatible" | "anthropic" | "gemini";
export type ReasoningEffort = "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
export type ImageDetail = "auto" | "low" | "high";
export type PriceCurrency = "USD" | "CNY";

export interface ModelItem {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string;
  supportsVision: boolean | null;
  visionInferred: boolean;
  supportsReasoning: boolean;
  contextWindow: number | null;
  priceCurrency: PriceCurrency;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
  cacheReadPricePerM: number | null;
  cacheWritePricePerM: number | null;
  isCustom: boolean;
  enabled: boolean;
  lastTestedAt: number | null;
  lastTestLatencyMs: number | null;
}

export interface ProviderItem {
  id: string;
  name: string;
  presetType: string;
  protocol: ProviderProtocol;
  endpoint: string;
  resolvedChatUrl: string;
  keyringRef: string;
  iconKey: string;
  extraHeaders: Record<string, string>;
  enabled: boolean;
  sortOrder: number;
  hasKey: boolean;
  maskedApiKey: string;
  models: ModelItem[];
  createdAt: number;
  updatedAt: number;
}

export interface ProviderUpsertPayload {
  id?: string;
  name: string;
  presetType?: string;
  protocol: ProviderProtocol;
  endpoint: string;
  iconKey?: string;
  extraHeaders?: Record<string, string>;
  enabled?: boolean;
  sortOrder?: number;
}

export interface ModelUpsertPayload {
  id?: string;
  providerId: string;
  modelId: string;
  displayName?: string;
  supportsVision: boolean | null;
  supportsReasoning?: boolean;
  contextWindow?: number | null;
  priceCurrency?: PriceCurrency;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
  cacheReadPricePerM: number | null;
  cacheWritePricePerM: number | null;
  isCustom?: boolean;
  enabled?: boolean;
}

export interface RouteSlot {
  providerId: string;
  modelId: string;
  reasoningEffort: ReasoningEffort;
  imageDetail: ImageDetail;
}

export interface ActiveRouteConfig {
  primary: RouteSlot;
  backupEnabled: boolean;
  backup: RouteSlot | null;
  configVersion: number;
}

export interface ProviderMutationResponse {
  provider: ProviderItem;
  configVersion: number;
}

export interface ModelMutationResponse {
  model: ModelItem;
  configVersion: number;
}

export interface FetchModelsResult {
  providerId: string;
  usedUrl: string;
  fetchedCount: number;
  addedCount: number;
  configVersion: number;
  models: ModelItem[];
}

export interface VisionTestResult {
  ok: boolean;
  target: "primary" | "backup";
  providerId: string;
  providerName: string;
  modelId: string;
  usedUrl: string;
  visionSupported: boolean | null;
  paramFallback: boolean;
  latencyMs: number;
  reply: string;
  visionError: string | null;
  error: string | null;
  usageSource: string;
  totalTokens: number;
}

export interface HealthCheckItem {
  id: string;
  label: string;
  level: "ok" | "warn" | "error" | "muted";
  summary: string;
  detail: string;
  latencyMs: number | null;
}

export interface HealthCheckReport {
  overall: "ok" | "warn" | "error";
  checkedAt: number;
  items: HealthCheckItem[];
}

// M4: 跨屏截屏、监控区、三级识题流水线与识题记录复盘
export interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PhysicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorDescriptor {
  id: string;
  name: string;
  isPrimary: boolean;
  scaleFactor: number;
  logicalRect: LogicalRect;
  physicalRect: PhysicalRect;
}

export interface CaptureRegion {
  monitorId: string;
  monitorName: string;
  scaleFactor: number;
  logicalRect: LogicalRect;
  physicalRect: PhysicalRect;
}

export interface WatchStateSnapshot {
  enabled: boolean;
  hasRegion: boolean;
  region: CaptureRegion | null;
  pausedByBoss?: boolean;
}

export interface BankHitRecord {
  pageNumber: number;
  bankId: string;
  bankName: string;
  questionId?: number | null;
  reordered: boolean;
  qtype: string;
  answerDisplay: string;
  multiToken: string;
  singleAnswerOnly: string;
  qaAnswer: string;
  explanation: string;
  prompt: string;
  options: string[];
}

export interface SolveRequestLogBrief {
  id: string;
  createdAt: number;
  providerId: string;
  providerName: string;
  modelId: string;
  reasoningEffort: string;
  isBackup: boolean;
  statusCode: number | null;
  status: string;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  usageSource: string;
  costUsd: number | null;
  costCny: number | null;
  ttftMs: number | null;
  reasoningMs: number | null;
  totalMs: number;
  tokensPerSec: number | null;
  errorMessage: string;
}

export interface SolveRecordSummary {
  id: string;
  createdAt: number;
  triggerSource: string;
  layout: "single" | "multi" | string;
  resultSource: "bank" | "model" | "hybrid" | "error" | string;
  status: "done" | "error" | "cancelled" | string;
  screenshotPath: string | null;
  thumbPath: string | null;
  qtype: string;
  questionText: string;
  options: string[];
  answer: string;
  reason: string;
  bankHits: BankHitRecord[];
  displayModel: string;
  usedBackup: boolean;
  totalDurationMs: number;
  isFavorite: boolean;
  isWrong: boolean;
  masteryStatus: "unreviewed" | "reviewing" | "mastered" | string;
  userNote: string;
  totalTokens: number;
  costUsd: number | null;
  costCny: number | null;
}

export interface SolveRecordDetail extends SolveRecordSummary {
  ocrText: string;
  rawOutput: string;
  imageDhash: string | null;
  screenshotDataUrl: string | null;
  thumbDataUrl: string | null;
  requestLogs: SolveRequestLogBrief[];
}

export interface HistoryFilter {
  keyword?: string;
  resultSource?: string;
  qtype?: string;
  timeRange?: "all" | "today" | "7d" | "30d";
  favoriteOnly?: boolean;
  wrongOnly?: boolean;
  masteryStatus?: string;
}

export interface HistoryPageResult {
  items: SolveRecordSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReviewPatch {
  isFavorite?: boolean;
  isWrong?: boolean;
  masteryStatus?: "unreviewed" | "reviewing" | "mastered";
  userNote?: string;
}

export interface SolveStatusEvent {
  requestId: number;
  stage: string;
  message: string;
  triggerSource: string;
  model: string;
  isBackup: boolean;
}

export interface SolveChunkEvent {
  requestId: number;
  phase: "thinking" | "content" | "failover" | "done" | string;
  delta: string;
  accumulated: string;
  isBackup: boolean;
  model: string;
}

export interface SolveDoneEvent {
  requestId: number;
  record: SolveRecordSummary;
  hudPayload: HudDisplayPayload;
}

export interface SolveErrorEvent {
  requestId: number;
  error: string;
  recordId: string | null;
}

// M5: 用量统计、热力图分析与单价回算
export type UsageRangePreset = "today" | "7d" | "30d" | "this_month" | "this_year" | "all" | "custom";
export type HeatmapPaletteKey = "amethyst" | "aurora" | "emerald" | "amber";

export interface UsageQuery {
  range?: UsageRangePreset;
  startDate?: string;
  endDate?: string;
  exactDate?: string;
  scenario?: string;
  providerIds?: string[];
  modelId?: string;
  statusGroup?: "all" | "2xx" | "4xx" | "5xx" | "timeout";
}

export interface UsagePreferences {
  fxRateUsdCny: number;
  displayCurrency: "CNY" | "USD";
  heatmapPalette: HeatmapPaletteKey;
  monthlyBudgetCny: number | null;
}

export interface DailyUsagePoint {
  date: string;
  requestCount: number;
  successCount: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  costCny: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface PeakDayInsight {
  date: string;
  tokens: number;
  sharePct: number;
}

export interface ConcentrationWindow {
  startDate: string;
  endDate: string;
  days: number;
  tokens: number;
  sharePct: number;
  peakDate: string;
  peakTokens: number;
  peakSharePct: number;
}

export interface ScaleRulerInfo {
  totalTokens: number;
  logPosition: number;
  tierLabel: string;
}

export interface ProviderUsageChip {
  providerId: string;
  providerName: string;
  requestCount: number;
  totalTokens: number;
}

export interface ModelUsageOption {
  providerId: string;
  modelId: string;
  requestCount: number;
}

export interface UsageOverview {
  startDate: string;
  endDate: string;
  naturalDays: number;
  activeDays: number;
  firstUseDate: string | null;
  preferences: UsagePreferences;

  totalCostUsd: number;
  totalCostCny: number;
  dailyAvgCostUsd: number;
  dailyAvgCostCny: number;
  activeDailyAvgCostUsd: number;
  activeDailyAvgCostCny: number;

  totalRequests: number;
  successRequests: number;
  failedRequests: number;
  backupRequests: number;
  estimatedRequests: number;
  bankSavedCount: number;
  bankSavedEstCny: number;

  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cacheHitRate: number;

  todayTokens: number;
  monthTokens: number;
  yearTokens: number;
  monthCostCny: number;

  daily: DailyUsagePoint[];
  topPeaks: PeakDayInsight[];
  concentration: ConcentrationWindow | null;
  scaleRuler: ScaleRulerInfo;
  availableProviders: ProviderUsageChip[];
  availableModels: ModelUsageOption[];
  queryElapsedMs: number;
}

export interface UsageBreakdownRow {
  key: string;
  label: string;
  providerId: string;
  providerName: string;
  modelId: string | null;
  requestCount: number;
  successCount: number;
  failedCount: number;
  backupCount: number;
  successRate: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  tokenSharePct: number;
  cacheHitRate: number;
  costUsd: number;
  costCny: number;
  costSharePct: number;
  hasUnpricedLogs: boolean;
  avgTtftMs: number | null;
  avgTotalMs: number;
  avgTokensPerSec: number | null;
}

export interface LogCursor {
  createdAt: number;
  id: string;
}

export interface ApiRequestLogRow {
  id: string;
  solveRecordId: string | null;
  createdAt: number;
  localDate: string;
  scenario: string;
  providerId: string;
  providerName: string;
  modelId: string;
  reasoningEffort: string;
  imageDetail: string;
  isBackup: boolean;
  statusCode: number | null;
  status: string;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  usageSource: "exact" | "estimated" | "none" | string;
  costUsd: number | null;
  costCny: number | null;
  ttftMs: number | null;
  reasoningMs: number | null;
  totalMs: number;
  tokensPerSec: number | null;
  errorMessage: string;
}

export interface UsageLogsPage {
  items: ApiRequestLogRow[];
  total: number;
  nextCursor: LogCursor | null;
  hasMore: boolean;
}

export interface RecalculateCostResult {
  updatedLogs: number;
  updatedRollups: number;
  elapsedMs: number;
}

// === M6-A: 浏览器插件 18766 安全桥接与一键安装 ===

export type BridgeSyncMode = "desktop_proxy" | "full_offline";
export type SolveMode = "bank_only" | "hybrid" | "model_only";

export interface DetectedBrowser {
  id: string;
  name: string;
  appPath: string;
  isChromium: boolean;
  isDefault: boolean;
  extensionsUrl: string;
  downloadUrl: string;
}

export interface BrowserDetectionResult {
  defaultBrowserId: string;
  defaultBrowserName: string;
  defaultIsChromium: boolean;
  recommendedBrowserId: string | null;
  browsers: DetectedBrowser[];
}

export interface InstallLaunchResult {
  ok: boolean;
  mode: string;
  browserId: string;
  browserName: string;
  installDir: string;
  clipboardCopied: boolean;
  openedUrl: string;
  guideUrl: string;
  extensionsUrl: string;
  pairNonce: string;
  note: string;
}

export interface ExportExtensionResult {
  ok: boolean;
  format: "crx" | "zip" | string;
  outputPath: string;
  bytes: number;
  revealed: boolean;
  note: string;
}

export interface PrepareExtensionResult {
  ready: boolean;
  installDir: string;
  displayPath: string;
  fileCount: number;
  pairNonce: string;
  nativeDragSupported: boolean;
  legacyCleaned: boolean;
}

export interface OpenExtensionsPageResult {
  ok: boolean;
  openedDirectly: boolean;
  fallbackUsed: boolean;
  clipboardCopied: boolean;
  browserId: string;
  browserName: string;
  extensionsUrl: string;
  note: string;
}

export interface SolveModeChangedEvent {
  solveMode: SolveMode | string;
  configVersion: number;
  updatedAt: number;
}

export interface WatchNoticeEvent {
  kind: "occluded" | "skipped" | "miss" | "invalid" | string;
  recordId?: string;
  message: string;
  timestamp: number;
}

export interface SolveTriggerOptions {
  region?: CaptureRegion | null;
  forceModel?: boolean;
  sampleText?: string | null;
  solveModeOverride?: SolveMode | null;
}

export interface PairedClientItem {
  id: string;
  clientType: string;
  name: string;
  clientIdentifier: string;
  syncMode: BridgeSyncMode | string;
  lastConfigVersion: number;
  lastSeenAt: number | null;
  createdAt: number;
  online: boolean;
}

export type BridgeConnectionState =
  | "online"
  | "standby"
  | "revoked"
  | "unpaired"
  | "port_conflict";

export interface BridgeStatusSnapshot {
  running: boolean;
  port: number;
  bindError: string | null;
  connectionState?: BridgeConnectionState | string;
  lastSeenAt?: number | null;
  hasRevokedClients?: boolean;
  syncMode: BridgeSyncMode | string;
  solveMode?: SolveMode | string;
  autoSync: boolean;
  forwardHud: boolean;
  configVersion: number;
  banksVersion?: number;
  onlineCount: number;
  pairedClients: PairedClientItem[];
  installDir: string;
  activePairNonce: string;
}

export interface BridgeHandshakeEvent {
  clientId: string;
  browserName: string;
  extensionId: string;
  syncMode: BridgeSyncMode | string;
  configVersion: number;
  primaryModel: string;
  enabledBankCount: number;
}

// === M6-B: 内置零终端 18765 安卓/手机接收服务 ===

export interface LanInterfaceItem {
  name: string;
  ip: string;
  label: string;
  isPreferred: boolean;
}

export interface LanDiscoveryResult {
  recommendedIp: string;
  interfaces: LanInterfaceItem[];
  skippedVirtual: string[];
}

export interface TunnelStatusSnapshot {
  binaryFound: boolean;
  binaryPath: string;
  enabled: boolean;
  status: "stopped" | "starting" | "connected" | "error" | string;
  protocol: "auto" | "http2" | "quic" | string;
  publicUrl: string;
  lastError: string;
}

export interface MiPushStoredConfig {
  enabled: boolean;
  regId: string;
  channelId: string;
  templateId: string;
}

export interface MiPushConfigView extends MiPushStoredConfig {
  hasSecret: boolean;
  maskedSecret: string;
  configured: boolean;
}

export interface MiPushSendResult {
  status: string;
  traceId: string;
  receiptId: string;
  detail: string;
}

export interface ReceiverPairingSnapshot {
  running: boolean;
  autoStart: boolean;
  port: number;
  bindError: string | null;
  lanIp: string;
  lanUrl: string;
  publicUrl: string;
  token: string;
  qrContent: string;
  apkDownloadUrl: string;
  apkAvailable: boolean;
  pairJson: string;
  onlineClients: number;
  lastClientSeenAt: number | null;
  interfaces: LanInterfaceItem[];
  skippedVirtual: string[];
  tunnel: TunnelStatusSnapshot;
  mipush: MiPushConfigView;
}

export interface ReceiverClientsChangedEvent {
  onlineClients: number;
  lastClientSeenAt: number | null;
}

export interface ReceiverTestPushResult {
  ok: boolean;
  seq: number;
  onlineClients: number;
  mipush: MiPushSendResult | null;
}

// === M7: 自动监测、模拟考场、旧版迁移、本地备份与脱敏诊断 ===

export interface MaintenanceSettings {
  captureRetentionDays: number;
  onboardingCompleted: boolean;
  captureFileCount: number;
  captureTotalBytes: number;
}

export interface PurgeCapturesResult {
  removedFiles: number;
  freedBytes: number;
}

export interface LegacyConfigImportResult {
  importedPrimary: boolean;
  importedBackup: boolean;
  primaryModel: string;
  backupModel: string;
  providerIds: string[];
  syllabusImported: boolean;
  configVersion: number;
  warnings: string[];
}

export interface BackupManifest {
  format: string;
  schemaVersion: number;
  appVersion: string;
  exportedAt: number;
  dbSha256: string;
  includesSecrets: boolean;
  includesCaptures: boolean;
  captureFiles: number;
}

export interface BackupExportResult {
  outputPath: string;
  totalBytes: number;
  manifest: BackupManifest;
}

export interface BackupRestoreResult {
  ok: boolean;
  restoredCaptures: number;
  preRestoreBackupPath: string;
  manifest: BackupManifest;
}

export interface DiagnosticsExportResult {
  outputPath: string;
  logCount24h: number;
  totalBytes: number;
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
  openAccessibilitySettings: () => invoke<boolean>("permission_open_accessibility"),
  openMockExamWindow: () => invoke<void>("window_open_mock_exam"),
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

  // M3: 模型供应商、模型池、主备路由与考前体检
  listProviders: () => invoke<ProviderItem[]>("provider_list"),
  upsertProvider: (payload: ProviderUpsertPayload, apiKey?: string | null) =>
    invoke<ProviderMutationResponse>("provider_upsert", {
      payload,
      apiKey: apiKey === undefined ? null : apiKey
    }),
  deleteProvider: (id: string) => invoke<number>("provider_delete", { id }),
  revealProviderKey: (id: string) => invoke<string>("provider_reveal_key", { id }),
  fetchProviderModels: (providerId: string) =>
    invoke<FetchModelsResult>("provider_fetch_models", { providerId }),
  upsertModel: (payload: ModelUpsertPayload) =>
    invoke<ModelMutationResponse>("model_upsert", { payload }),
  deleteModel: (id: string) => invoke<number>("model_delete", { id }),
  getActiveRoute: () => invoke<ActiveRouteConfig>("route_get_active"),
  setActiveRoute: (primary: RouteSlot, backupEnabled: boolean, backup: RouteSlot | null) =>
    invoke<ActiveRouteConfig>("route_set_active", { primary, backupEnabled, backup }),
  testRouteVision: (target: "primary" | "backup", slotOverride?: RouteSlot | null) =>
    invoke<VisionTestResult>("route_test_vision", {
      target,
      slotOverride: slotOverride ?? null
    }),
  runHealthCheck: (testModels = true) =>
    invoke<HealthCheckReport>("health_run_check", { testModels }),

  // M4 / M11: 截屏、框选、统一三模式、三级识题流水线、监控区与历史复盘
  getSolveMode: () => invoke<SolveMode>("solve_get_mode"),
  setSolveMode: (mode: SolveMode) =>
    invoke<BridgeStatusSnapshot>("solve_set_mode", { mode }),
  listMonitors: () => invoke<MonitorDescriptor[]>("capture_list_monitors"),
  openCropOverlay: (purpose: "solve" | "watch_region" = "solve", forceModel = false) =>
    invoke<number>("crop_open_overlay", { purpose, forceModel }),
  cancelCropOverlay: () => invoke<void>("crop_cancel"),
  triggerSolve: (
    mode: "crop" | "region" | "quick" | "fullscreen" | "sample",
    options?: SolveTriggerOptions
  ) =>
    invoke<number>("solve_trigger", {
      mode,
      region: options?.region ?? null,
      forceModel: options?.forceModel ?? false,
      sampleText: options?.sampleText ?? null,
      solveModeOverride: options?.solveModeOverride ?? null
    }),
  cancelSolve: (requestId?: number) =>
    invoke<boolean>("solve_cancel", { requestId: requestId ?? null }),
  retrySolve: (
    recordId: string,
    overrides?: {
      providerIdOverride?: string | null;
      modelIdOverride?: string | null;
      effortOverride?: string | null;
      forceModel?: boolean;
      solveModeOverride?: SolveMode | null;
    }
  ) =>
    invoke<number>("solve_retry", {
      recordId,
      providerIdOverride: overrides?.providerIdOverride ?? null,
      modelIdOverride: overrides?.modelIdOverride ?? null,
      effortOverride: overrides?.effortOverride ?? null,
      forceModel: overrides?.forceModel ?? true,
      solveModeOverride: overrides?.solveModeOverride ?? null
    }),
  getWatchState: () => invoke<WatchStateSnapshot>("watch_get_state"),
  setWatchRegion: (region: CaptureRegion | null) =>
    invoke<WatchStateSnapshot>("watch_set_region", { region }),
  setWatchEnabled: (enabled: boolean) =>
    invoke<WatchStateSnapshot>("watch_set_enabled", { enabled }),
  listHistory: (filter?: HistoryFilter, page = 0, pageSize = 30) =>
    invoke<HistoryPageResult>("history_list", {
      filter: filter ?? {},
      page,
      pageSize
    }),
  getHistoryDetail: (id: string) => invoke<SolveRecordDetail>("history_get_detail", { id }),
  readHistoryImage: (relPath: string) => invoke<string>("history_read_image", { relPath }),
  updateHistoryReview: (id: string, patch: ReviewPatch) =>
    invoke<SolveRecordSummary>("history_update_review", { id, patch }),
  deleteHistoryRecord: (id: string) => invoke<void>("history_delete", { id }),
  cleanupOldCaptures: (olderThanDays: number) =>
    invoke<number>("history_cleanup_captures", { olderThanDays }),
  exportHistory: (filter: HistoryFilter, format: "md" | "json" | "csv", outputPath: string) =>
    invoke<number>("history_export", { filter, format, outputPath }),

  // M5: 用量统计、热力图分析与单价回算
  getUsageOverview: (query?: UsageQuery) =>
    invoke<UsageOverview>("usage_get_overview", { query: query ?? {} }),
  getUsageBreakdown: (query: UsageQuery | undefined, groupBy: "provider" | "model") =>
    invoke<UsageBreakdownRow[]>("usage_get_breakdown", { query: query ?? {}, groupBy }),
  listUsageLogs: (query: UsageQuery | undefined, cursor?: LogCursor | null, limit = 100) =>
    invoke<UsageLogsPage>("usage_list_logs", {
      query: query ?? {},
      cursor: cursor ?? null,
      limit
    }),
  recalculateUsageCost: (providerId?: string | null, modelId?: string | null) =>
    invoke<RecalculateCostResult>("usage_recalculate_cost", {
      providerId: providerId ?? null,
      modelId: modelId ?? null
    }),
  getUsagePreferences: () => invoke<UsagePreferences>("usage_get_preferences"),
  setUsagePreferences: (preferences: UsagePreferences) =>
    invoke<UsagePreferences>("usage_set_preferences", { preferences }),
  exportUsageReport: (query: UsageQuery | undefined, format: "csv" | "json", outputPath: string) =>
    invoke<number>("usage_export_report", { query: query ?? {}, format, outputPath }),

  // M6-A: 浏览器插件探测、一键安装与 18766 安全配置桥接
  detectBrowsers: () => invoke<BrowserDetectionResult>("extension_detect_browsers"),
  getBridgeStatus: () => invoke<BridgeStatusSnapshot>("extension_get_status"),
  syncBridgeNow: () => invoke<BridgeStatusSnapshot>("extension_sync_now"),
  setBridgeSyncMode: (mode: BridgeSyncMode) =>
    invoke<BridgeStatusSnapshot>("extension_set_sync_mode", { mode }),
  setBridgeSolveMode: (mode: SolveMode) =>
    invoke<BridgeStatusSnapshot>("extension_set_solve_mode", { mode }),
  setBridgeOptions: (options: { autoSync?: boolean; forwardHud?: boolean }) =>
    invoke<BridgeStatusSnapshot>("extension_set_options", {
      autoSync: options.autoSync ?? null,
      forwardHud: options.forwardHud ?? null
    }),
  revokeBridgeClient: (id: string) =>
    invoke<BridgeStatusSnapshot>("extension_revoke_client", { id }),
  issueBridgePairNonce: (copyToClipboard = false) =>
    invoke<string>("extension_issue_pair_nonce", { copyToClipboard }),
  prepareExtensionInstall: () =>
    invoke<PrepareExtensionResult>("extension_prepare_install"),
  openExtensionsPage: (browserId?: string | null) =>
    invoke<OpenExtensionsPageResult>("extension_open_extensions_page", {
      browserId: browserId ?? null
    }),
  startExtensionDrag: () => invoke<boolean>("extension_start_drag"),
  openExtensionInstallDir: () => invoke<string>("extension_open_install_dir"),
  exportExtensionPackage: (format: "crx" | "zip", outputPath: string) =>
    invoke<ExportExtensionResult>("extension_export_package", {
      format,
      outputPath
    }),
  restartBridge: () => invoke<BridgeStatusSnapshot>("extension_restart_bridge"),
  launchExtensionInstall: (browserId?: string | null) =>
    invoke<InstallLaunchResult>("extension_install_launch", {
      browserId: browserId ?? null
    }),

  // M6-B: 内置 18765 安卓接收服务、网卡、隧道与 MiPush
  getReceiverPairing: () => invoke<ReceiverPairingSnapshot>("receiver_get_pairing"),
  toggleReceiver: (enabled: boolean) =>
    invoke<ReceiverPairingSnapshot>("receiver_toggle", { enabled }),
  setReceiverAutoStart: (enabled: boolean) =>
    invoke<ReceiverPairingSnapshot>("receiver_set_auto_start", { enabled }),
  setReceiverPort: (port: number) =>
    invoke<ReceiverPairingSnapshot>("receiver_set_port", { port }),
  rotateReceiverToken: () => invoke<ReceiverPairingSnapshot>("receiver_rotate_token"),
  listReceiverInterfaces: () => invoke<LanDiscoveryResult>("receiver_list_interfaces"),
  setReceiverInterface: (ip: string) =>
    invoke<ReceiverPairingSnapshot>("receiver_set_interface", { ip }),
  toggleReceiverTunnel: (enabled: boolean, protocol?: string) =>
    invoke<TunnelStatusSnapshot>("receiver_toggle_tunnel", {
      enabled,
      protocol: protocol ?? null
    }),
  sendReceiverTest: () => invoke<ReceiverTestPushResult>("receiver_send_test"),
  saveReceiverMiPush: (payload: MiPushStoredConfig, appSecret?: string | null) =>
    invoke<MiPushConfigView>("receiver_save_mipush", {
      payload,
      appSecret: appSecret === undefined ? null : appSecret
    }),
  copyReceiverPairJson: () => invoke<string>("receiver_copy_pair_json"),

  // M7: 迁移、备份、原图清理与 24h 脱敏诊断
  getMaintenanceSettings: () => invoke<MaintenanceSettings>("maintenance_get_settings"),
  setCaptureRetention: (days: number) =>
    invoke<MaintenanceSettings>("maintenance_set_capture_retention", { days }),
  setOnboardingCompleted: (completed: boolean) =>
    invoke<boolean>("maintenance_set_onboarding_completed", { completed }),
  purgeAllCaptures: () => invoke<PurgeCapturesResult>("maintenance_purge_all_captures"),
  importLegacyExtensionConfig: (filePath: string) =>
    invoke<LegacyConfigImportResult>("maintenance_import_extension_config", { filePath }),
  seedMockExamBank: () => invoke<BankSummary>("maintenance_seed_mock_exam_bank"),
  exportLucidBackup: (outputPath: string, includeCaptures: boolean) =>
    invoke<BackupExportResult>("maintenance_export_backup", { outputPath, includeCaptures }),
  restoreLucidBackup: (backupPath: string) =>
    invoke<BackupRestoreResult>("maintenance_restore_backup", { backupPath }),
  exportDiagnosticsBundle: (outputPath: string) =>
    invoke<DiagnosticsExportResult>("maintenance_export_diagnostics", { outputPath }),

  onHudState: (cb: (snap: HudStateSnapshot) => void): Promise<UnlistenFn> =>
    listen<HudStateSnapshot>("lucid:hud-state", (e) => cb(e.payload)),
  onHudPayload: (cb: (payload: HudDisplayPayload) => void): Promise<UnlistenFn> =>
    listen<HudDisplayPayload>("lucid:hud-payload", (e) => cb(e.payload)),
  onHudToggleDetails: (cb: () => void): Promise<UnlistenFn> =>
    listen("lucid:hud-toggle-details", () => cb()),
  onThemeChanged: (cb: (mode: ThemeMode) => void): Promise<UnlistenFn> =>
    listen<ThemeMode>("lucid:theme-changed", (e) => cb(e.payload)),
  onSolveStatus: (cb: (ev: SolveStatusEvent) => void): Promise<UnlistenFn> =>
    listen<SolveStatusEvent>("solve:status", (e) => cb(e.payload)),
  onSolveChunk: (cb: (ev: SolveChunkEvent) => void): Promise<UnlistenFn> =>
    listen<SolveChunkEvent>("solve:chunk", (e) => cb(e.payload)),
  onSolveDone: (cb: (ev: SolveDoneEvent) => void): Promise<UnlistenFn> =>
    listen<SolveDoneEvent>("solve:done", (e) => cb(e.payload)),
  onSolveError: (cb: (ev: SolveErrorEvent) => void): Promise<UnlistenFn> =>
    listen<SolveErrorEvent>("solve:error", (e) => cb(e.payload)),
  onWatchState: (cb: (snap: WatchStateSnapshot) => void): Promise<UnlistenFn> =>
    listen<WatchStateSnapshot>("watch:state", (e) => cb(e.payload)),
  onWatchNotice: (cb: (ev: WatchNoticeEvent) => void): Promise<UnlistenFn> =>
    listen<WatchNoticeEvent>("watch:notice", (e) => cb(e.payload)),
  onCropCancelled: (cb: () => void): Promise<UnlistenFn> =>
    listen("crop:cancelled", () => cb()),
  onHudNotice: (cb: (ev: WatchNoticeEvent) => void): Promise<UnlistenFn> =>
    listen<WatchNoticeEvent>("lucid:hud-notice", (e) => cb(e.payload)),
  onSolveModeChanged: (cb: (ev: SolveModeChangedEvent) => void): Promise<UnlistenFn> =>
    listen<SolveModeChangedEvent>("solve:mode_changed", (e) => cb(e.payload)),
  onBridgeStatusChanged: (cb: (snap: BridgeStatusSnapshot) => void): Promise<UnlistenFn> =>
    listen<BridgeStatusSnapshot>("bridge:status_changed", (e) => cb(e.payload)),
  onBridgeHandshakeDone: (cb: (ev: BridgeHandshakeEvent) => void): Promise<UnlistenFn> =>
    listen<BridgeHandshakeEvent>("bridge:handshake_done", (e) => cb(e.payload)),
  onReceiverPairingUpdated: (cb: (snap: ReceiverPairingSnapshot) => void): Promise<UnlistenFn> =>
    listen<ReceiverPairingSnapshot>("receiver:pairing_updated", (e) => cb(e.payload)),
  onReceiverClientsChanged: (cb: (ev: ReceiverClientsChangedEvent) => void): Promise<UnlistenFn> =>
    listen<ReceiverClientsChangedEvent>("receiver:clients_changed", (e) => cb(e.payload)),
  onOpenAndroidQr: (cb: () => void): Promise<UnlistenFn> =>
    listen("lucid:open-android-qr", () => cb()),
  onNavigateRequest: (cb: (nav: string) => void): Promise<UnlistenFn> =>
    listen<string>("lucid:navigate", (e) => cb(e.payload))
};
