// 知微 · Lucid 三端共享协议契约（单一事实源）
// 对齐 18765（安卓 APK v2.5+ / Mobile Web）与 18766（浏览器插件双向桥接）

export const BRIDGE_DEFAULT_PORT = 18766;
export const RECEIVER_DEFAULT_PORT = 18765;

export const BRIDGE_TOKEN_HEADER = "X-Lucid-Bridge-Token";
export const RECEIVER_TOKEN_HEADER = "X-Token";

// ========== 18766：浏览器插件桥接与配置同步协议 ==========

/** 插件与桌面端的同步模式：默认代理模式不向浏览器下发 API Key */
export type BridgeSyncMode = "desktop_proxy" | "full_offline";

export interface BridgeHealthResponse {
  ok: boolean;
  appVersion: string;
  configVersion: number;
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

export interface BridgeConfigSnapshot {
  configVersion: number;
  syncMode: BridgeSyncMode;
  primary: BridgeModelRoute;
  backupEnabled: boolean;
  backup?: BridgeModelRoute;
  syllabusMode: string;
  customPrompt?: string;
  autoRecognizeEnabled: boolean;
  enabledBankCount: number;
  updatedAt: number;
}

export type BridgeEventType =
  | "config_updated"
  | "status_updated"
  | "bank_updated"
  | "revoked";

export interface BridgeSolveRequest {
  requestId: string;
  imageDataUrl?: string;
  questionText?: string;
  options?: string[];
  layout?: "single" | "multi";
  forceModel?: boolean;
}

export interface BridgeReportRequest {
  requestId: string;
  status: "idle" | "loading" | "done" | "error" | "ping";
  answer?: string;
  reason?: string;
  questionText?: string;
  displayModel?: string;
  durationMs?: number;
  timestamp?: number;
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
