import { IPC_CHANNELS } from '../../shared/ipc';
import { WEB_SERVER_SERVICE } from '../../shared/constants';
import { getStringField, isRecord } from './httpPayloadNormalizers';

type ServerSentEventPayload = {
  channel: string;
  args: unknown;
};

type WrappedHttpResponse = {
  success: boolean;
  data?: unknown;
  error?: unknown;
};

export function parseJsonValue(raw: string): unknown | undefined {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function syncRuntimeDataDir(rawDataDir: string | null | undefined): void {
  if (typeof window === 'undefined' || typeof rawDataDir !== 'string') return;
  const trimmed = rawDataDir.trim();
  if (!trimmed) return;
  const win = window as unknown as Record<string, unknown>;
  const existing = win.__CODE_AGENT_DATA_DIR__;
  if (typeof existing === 'string' && existing.trim() === trimmed) return;
  try {
    win.__CODE_AGENT_DATA_DIR__ = trimmed;
  } catch {
    // Ignore read-only window property in custom test harnesses.
  }
}

export function syncRuntimeDataDirFromResponse(response: Response): void {
  const encoded = response.headers?.get?.(WEB_SERVER_SERVICE.DATA_DIR_HEADER);
  if (!encoded) return;
  try {
    syncRuntimeDataDir(decodeURIComponent(encoded));
  } catch {
    // Ignore malformed header values.
  }
}

export function readJsonResponse(response: Response): Promise<unknown> {
  syncRuntimeDataDirFromResponse(response);
  return response.json() as Promise<unknown>;
}

export function parseSSEPayload(raw: string): ServerSentEventPayload | null {
  const parsed = parseJsonValue(raw);
  if (!isRecord(parsed) || typeof parsed.channel !== 'string') {
    return null;
  }
  return {
    channel: parsed.channel,
    args: parsed.args,
  };
}

export function isWrappedHttpResponse(value: unknown): value is WrappedHttpResponse {
  return isRecord(value) && typeof value.success === 'boolean';
}

export function expectsIpcResultEnvelope(channel: string): boolean {
  return channel.startsWith('marketplace:') || channel.startsWith('capability-package:');
}

/**
 * 审批应答通道的「未送达」是业务信号，不是传输故障：宿主把迟到点击（最常见是
 * 手机已先答、island 里这条已不在）回报为 `{success:false, error:{code}}`，renderer
 * 靠它识别「别处已裁决」并拒绝记成本机决定。这里若像其他通道一样坍缩成 undefined，
 * 迟到点击就会被当成正常送达。送达路径不受影响（success:true 照常解包 data）。
 */
export function preservesUndeliveredPermissionEnvelope(channel: string): boolean {
  return channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE;
}

/** 审批应答的传输故障必须上抛而非坍缩成 undefined（FB-419：卡消失、宿主等到超时否认）。 */
export class PermissionSendFailure extends Error {}

/**
 * skill 装载 caution 门把「待确认」当业务信封原样回给调用方：HTTP 200 +
 * {success:false, code:'SKILL_CAUTION_CONFIRMATION_REQUIRED', cautionHits,
 * confirmationToken}（domain 兜底路由原样 sendJson，见 skill.ipc.ts 的 catch）。
 * renderer 靠这个信封弹确认页并携 token 重发——这里若像普通失败一样坍缩成
 * undefined 并记 transport failure，确认流在真机上永远打不开（PR #2361 UI
 * 验收实机撞到）。与审批未送达信封同类：业务信号，不是传输故障。
 */
export function isSkillCautionConfirmationEnvelope(value: WrappedHttpResponse): boolean {
  return (value as { code?: unknown }).code === 'SKILL_CAUTION_CONFIRMATION_REQUIRED';
}

export function normalizeIpcResultEnvelope(channel: string, value: unknown): unknown {
  if (!expectsIpcResultEnvelope(channel) || isWrappedHttpResponse(value)) {
    return value;
  }
  return { success: true, data: value };
}

export function extractUploadedPath(value: unknown): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const directPath = getStringField(value, 'path');
  if (directPath) {
    return directPath;
  }
  return isRecord(value.data) ? getStringField(value.data, 'path') : undefined;
}

export function parseHttpErrorMessage(errorBody: string): string {
  if (!errorBody) return '';
  const parsed = parseJsonValue(errorBody);
  if (isRecord(parsed)) {
    if (typeof parsed.error === 'string') return parsed.error;
    if (isRecord(parsed.error)) {
      if (typeof parsed.error.message === 'string') return parsed.error.message;
      if (typeof parsed.error.code === 'string') return parsed.error.code;
    }
    if (typeof parsed.message === 'string') return parsed.message;
  }
  return errorBody;
}

export function parseHttpErrorCode(errorBody: string): string | undefined {
  const parsed = parseJsonValue(errorBody);
  if (!isRecord(parsed)) return undefined;
  if (typeof parsed.code === 'string') return parsed.code;
  return isRecord(parsed.error) && typeof parsed.error.code === 'string'
    ? parsed.error.code
    : undefined;
}
