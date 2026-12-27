// 知微 · Lucid 三端共享协议契约（单一事实源）
// 对齐 18765（安卓 APK v2.5+ / Mobile Web）与 18766（浏览器插件双向桥接）

export const BRIDGE_DEFAULT_PORT = 18766;
export const RECEIVER_DEFAULT_PORT = 18765;

export const BRIDGE_TOKEN_HEADER = "X-Lucid-Bridge-Token";
export const BRIDGE_EXTENSION_ORIGIN_HEADER = "X-Lucid-Extension-Origin";
export const RECEIVER_TOKEN_HEADER = "X-Token";

// ========== 18766：浏览器插件桥接与配置同步协议 ==========

/** 插件与桌面端的同步模式：默认代理模式不向浏览器下发 API Key */
export type BridgeSyncMode = "desktop_proxy" | "full_offline";

/** 识题策略模式：仅题库（零模型消耗） / 混合（题库优先未命中回退模型） / 纯大模型 */
export type SolveMode = "bank_only" | "hybrid" | "model_only";

/** 桌面端视角下的插件四维语义在线态（不再把 MV3 正常休眠误报为断连） */
export type BridgeConnectionState =
  | "online"
  | "standby"
  | "revoked"
  | "unpaired"
  | "port_conflict";

export interface BridgeSolveModeRequest {
  solveMode: SolveMode;
}

export interface BridgeSolveModeResponse {
  ok: boolean;
  solveMode: SolveMode;
  configVersion: number;
}

export interface BridgeHealthResponse {
  ok: boolean;
  appVersion: string;
  configVersion: number;
  banksVersion?: number;
  supportedModes: BridgeSyncMode[];
  paired: boolean;
}

export interface BridgePairRequest {
  pairNonce: string;
  extensionId: string;
  browserName: string;
}

export interface BridgePairResponse {
  ok: boolean;
  bridgeToken: string;
  syncMode: BridgeSyncMode;
  configVersion: number;
}

export interface BridgeModelRoute {
  providerId?: string;
  providerName?: string;
  endpoint?: string;
  /** 仅在 full_offline 模式且用户显式授权时下发 */
  apiKey?: string;
  model: string;
  reasoningEffort?: string;
  imageDetail?: "auto" | "low" | "high";
}

export interface BridgeReceiverStatus {
  running: boolean;
  port: number;
  lanUrl: string;
  publicUrl: string;
  answerUrl: string;
  onlineClients: number;
  pushRecommended: boolean;
}

export interface BridgeConfigSnapshot {
  configVersion: number;
  banksVersion?: number;
  syncMode: BridgeSyncMode;
  solveMode: SolveMode;
  solveModeUpdatedAt?: number;
  primary: BridgeModelRoute;
  backupEnabled: boolean;
  backup?: BridgeModelRoute;
  syllabusMode: string;
  customPrompt?: string;
  autoRecognizeEnabled: boolean;
  enabledBankCount: number;
  totalEnabledQuestions?: number;
  receiver?: BridgeReceiverStatus;
  updatedAt: number;
}

export type BridgeEventType =
  | "config_updated"
  | "status_updated"
  | "bank_updated"
  | "solve_synced"
  | "revoked";

export interface BridgeOptionItem {
  letter?: string;
  text: string;
}

export interface BridgePageQuestion {
  pageNumber?: number | null;
  type?: string;
  stem: string;
  options: Array<BridgeOptionItem | string>;
  complete?: boolean;
}

export interface BridgeMappedOption {
  pageLetter: string;
  bankLetter: string;
  text: string;
}

export interface BridgeSolveRequest {
  requestId: string;
  imageDataUrl?: string;
  questionText?: string;
  /** 支持结构化 { letter, text }[]（透传真实 A-F 字母），同时向后兼容旧版 string[] */
  options?: Array<BridgeOptionItem | string>;
  /** 支持同屏多题透传至桌面端题库匹配与合并 */
  questions?: BridgePageQuestion[];
  layout?: "single" | "multi";
  solveMode?: SolveMode;
  forceModel?: boolean;
}

export interface BridgeSolveResponse {
  ok: boolean;
  requestId: string;
  recordId?: string;
  source: "bank" | "model" | "hybrid" | "miss" | "error";
  answer: string;
  qtype: string;
  reason: string;
  question: string;
  displayModel: string;
  usedBackup: boolean;
  latencyMs: number;
  reordered?: boolean;
  mappedOptions?: BridgeMappedOption[];
  bankName?: string;
  missReason?: string;
  missDetail?: string;
  error?: string;
}

export interface BridgeReportRequest {
  requestId: string;
  status: "idle" | "loading" | "done" | "error" | "ping";
  answer?: string;
  reason?: string;
  questionText?: string;
  options?: Array<BridgeOptionItem | string>;
  qtype?: string;
  resultSource?: "bank" | "model" | "hybrid" | "miss" | "error";
  displayModel?: string;
  reordered?: boolean;
  mappedOptions?: BridgeMappedOption[];
  durationMs?: number;
  timestamp?: number;
}

export interface BridgeBankQuestionItem {
  id?: number;
  number: string;
  type: string;
  category?: string;
  prompt: string;
  options: string[];
  answer: string;
  judgeValue?: "true" | "false" | null;
  explanation?: string;
}

export interface BridgeBankItem {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  priority: number;
  totalCount: number;
  updatedAt: number;
  questions: BridgeBankQuestionItem[];
}

export interface BridgeBanksResponse {
  ok: boolean;
  banksVersion: number;
  unchanged: boolean;
  totalBanks: number;
  totalQuestions: number;
  banks: BridgeBankItem[];
}

export interface BridgeBankPushRequest {
  id?: string;
  name: string;
  description?: string;
  questions: BridgeBankQuestionItem[];
}

export interface BridgeHistoryItem {
  id: string;
  createdAt: number;
  triggerSource: string;
  layout: string;
  resultSource: string;
  status: string;
  qtype: string;
  questionText: string;
  options: string[];
  answer: string;
  reason: string;
  displayModel: string;
  usedBackup: boolean;
  totalDurationMs: number;
  reordered?: boolean;
  mappedOptions?: BridgeMappedOption[];
}

export interface BridgeHistoryResponse {
  ok: boolean;
  total: number;
  items: BridgeHistoryItem[];
}

export interface BridgeSolveSyncedEvent {
  recordId: string;
  originClientId?: string;
  triggerSource: string;
  resultSource: string;
  status: string;
  qtype: string;
  questionText: string;
  options?: string[];
  answer: string;
  reason: string;
  displayModel: string;
  usedBackup: boolean;
  durationMs: number;
  reordered?: boolean;
  mappedOptions?: BridgeMappedOption[];
  timestamp: number;
}

// ========== 18765：安卓 APK / Mobile Web 免终端接收协议 ==========

export interface ReceiverPairingPayload {
  lanUrl: string;
  publicUrl: string;
  token: string;
}

export type ReceiverStatus = "idle" | "loading" | "done" | "error" | "ping";

export interface ReceiverAnswerPayload {
  status: ReceiverStatus;
  answer?: string;
  reason?: string;
  questionText?: string;
  model?: string;
  source?: "bank" | "model" | "hybrid" | "error";
  timestamp?: number;
  testNotification?: boolean;
}

export interface ReceiverMetaPayload {
  notificationsConfigured: boolean;
  hasLanUrl: boolean;
  hasPublicUrl: boolean;
  extension?: Record<string, unknown>;
}

/**
 * 将配对对象编码为无填充 URL-safe Base64 片段。
 * 与 legacy/anti-record-receiver/phone_receiver.py 的 encode_pairing 保持 100% 一致。
 */
export function encodePairingFragment(payload: ReceiverPairingPayload): string {
  const raw = JSON.stringify({
    lanUrl: payload.lanUrl,
    publicUrl: payload.publicUrl,
    token: payload.token
  });
  const bytes = new TextEncoder().encode(raw);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** 解析 URL #pair= 片段还原配对信息。 */
export function decodePairingFragment(fragment: string): ReceiverPairingPayload {
  const normalized = fragment.replace(/^#?pair=/, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<ReceiverPairingPayload>;
  return {
    lanUrl: typeof parsed.lanUrl === "string" ? parsed.lanUrl : "",
    publicUrl: typeof parsed.publicUrl === "string" ? parsed.publicUrl : "",
    token: typeof parsed.token === "string" ? parsed.token : ""
  };
}

/**
 * 生成 100% 兼容既有 v2.5 安卓 APK 的扫码配对链接。
 * 优先级：公网地址 > 局域网地址；若两者皆空则返回空字符串。
 */
export function buildPairingQrLink(payload: ReceiverPairingPayload): string {
  const target = (payload.publicUrl || payload.lanUrl || "").replace(/\/+$/, "");
  if (!target) return "";
  const query = new URLSearchParams({ token: payload.token }).toString();
  const fragment = encodePairingFragment(payload);
  return `${target}/?${query}#pair=${fragment}`;
}
