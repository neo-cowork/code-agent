// ============================================================================
// HttpFailureMessage - HTTP 失败 → 用户可见一句话（zh/en）
// ============================================================================
// transport 层对非 2xx 只保留状态码、错误码和冲突原因，文案在这里按语言给；
// HTML 错误页与未捕获异常的文本永远不进气泡。代码位映射（如
// PROJECT_SOURCE_TRUST）优先于状态位映射；400/422 的业务文案由
// i18n/agentRunErrors.rejectedRequestMessage 在更上层按 code 分流，这里不重复。
// 唯一保留服务端文本的口子是 domainFailureMessage：域协议自己的业务错误信封。
// N-FIX-ATTACHMENT-ONLY-SEND-MISSING-PROMPT-FU1 复用同一份映射。
// ============================================================================

import { RUN_SESSION_CONFLICT_REASON } from '@shared/contract/agentRunErrors';
import type { Language } from '../i18n';
import { httpFailureCopy, projectSourceTrustCopy, uploadCopy } from '../i18n/agentRunErrors';

/** 上传通道非 2xx → 一句话人话；retryAfterSeconds 来自 Retry-After 头或 429 响应体（跨域读不到头时兜底）。 */
export function uploadFailureMessage(input: { status: number; retryAfterSeconds?: number; language: Language }): string {
  const { status, retryAfterSeconds, language } = input;
  const lang: Language = language === 'en' ? 'en' : 'zh';
  if (status === 429) {
    if (retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      return uploadCopy.rateLimitedSeconds[lang](Math.ceil(retryAfterSeconds));
    }
    return uploadCopy.rateLimited[lang];
  }
  if (status === 413) return uploadCopy.tooLarge[lang];
  return uploadCopy.generic[lang];
}

/** getPathForFile 上传失败：userMessage 永远是人话一句，调用方直接展示，不要展示 err.message 以外的底层文本。 */
export class UploadFailureError extends Error {
  readonly userMessage: string;
  constructor(userMessage: string) {
    super(userMessage);
    this.name = 'UploadFailureError';
    this.userMessage = userMessage;
  }
}

/** 读 Retry-After：优先响应头，其次 JSON 体的 retryAfterSeconds；都没有返回 undefined。 */
export function readRetryAfterSeconds(headerValue: string | null | undefined, body: string): number | undefined {
  const fromHeader = Number(headerValue);
  if (headerValue && Number.isFinite(fromHeader) && fromHeader > 0) return fromHeader;
  try {
    const parsed = JSON.parse(body) as { retryAfterSeconds?: unknown };
    const n = parsed?.retryAfterSeconds;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

export interface HttpFailureMessageInput {
  status: number;
  code?: string;
  conflictReason?: string;
  language: Language;
}

/** status/code → 一句话人话；未映射的状态回落到通用失败句（始终有返回）。 */
export function httpFailureMessage(input: HttpFailureMessageInput): string {
  const { status, code, language } = input;
  const pick = (copy: Record<Language, string>): string => copy[language] ?? copy.zh;
  if (code === 'PROJECT_SOURCE_TRUST') return pick(projectSourceTrustCopy);
  if (code === 'RUN_SESSION_CONFLICT') {
    return pick(input.conflictReason === RUN_SESSION_CONFLICT_REASON.AWAITING_CONFIRMATION
      ? httpFailureCopy.sessionHeldByOldRun
      : httpFailureCopy.sessionHeldByUnfinishedRun);
  }
  if (status === 401 || status === 403) return pick(httpFailureCopy.accessDenied);
  if (status === 409) return pick(httpFailureCopy.busy);
  if (status === 429) return pick(httpFailureCopy.tooManyRequests);
  return pick(httpFailureCopy.genericFailure);
}

// 域路由（src/web/routes/domain.ts）与终端错误处理（serverErrors.ts）自己的故障位：
// 带这些 code 的信封 message 是未捕获异常 / 鉴权 / 路由缺失的内部文本，不是业务答复。
const DOMAIN_ROUTE_FAILURE_CODES = new Set(['HANDLER_ERROR', 'NOT_FOUND', 'FORBIDDEN', 'INTERNAL_SERVER_ERROR']);

export function readErrorEnvelope(body: string): { code?: string; message?: string; conflictReason?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const record = parsed as { code?: unknown; error?: unknown; conflictReason?: unknown };
  const error = record.error && typeof record.error === 'object'
    ? record.error as { code?: unknown; message?: unknown }
    : undefined;
  const code = typeof record.code === 'string' ? record.code
    : typeof error?.code === 'string' ? error.code : undefined;
  const message = typeof error?.message === 'string' && error.message.trim() ? error.message : undefined;
  const conflictReason = typeof record.conflictReason === 'string' ? record.conflictReason : undefined;
  return { code, message, conflictReason };
}

/**
 * domain 通道非 2xx → 信封 message。响应体本身是域协议的错误信封（error.message）且不带
 * 路由故障位时，是 handler 写给用户的业务答复，与 200 + success:false 同等对待、原样保留；
 * 其余（HTML 错误页、路由故障位、非信封 JSON）只按 status/code 出一句话。
 */
export function domainFailureMessage(input: { status: number; body: string; language: Language }): string {
  const { code, message } = readErrorEnvelope(input.body);
  if (message && code !== 'PROJECT_SOURCE_TRUST' && !(code && DOMAIN_ROUTE_FAILURE_CODES.has(code))) {
    return message;
  }
  return httpFailureMessage({ status: input.status, code, language: input.language });
}

/** 发送失败是不是旧项目 Source 身份快照缺失（失败气泡据此挂「确认并重发」入口）。 */
export function isProjectSourceTrustFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { code?: unknown }).code === 'PROJECT_SOURCE_TRUST';
}

const PROJECT_SOURCE_TRUST_KINDS = new Set(['source_missing', 'identity_changed', 'not_trusted']);

export interface ProjectSourceTrustHttpFields {
  kind?: 'source_missing' | 'identity_changed' | 'not_trusted';
  folderName?: string;
}

/** Basename only. A value that still looks like a path is dropped so it cannot reach the bubble. */
function safeProjectFolderName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  if (!name || name === '.' || name === '..' || name === '/' || name === '\\') return undefined;
  if (name.includes('/') || name.includes('\\')) return undefined;
  return name;
}

function trustKind(value: unknown): ProjectSourceTrustHttpFields['kind'] {
  return typeof value === 'string' && PROJECT_SOURCE_TRUST_KINDS.has(value)
    ? value as ProjectSourceTrustHttpFields['kind']
    : undefined;
}

/** 从 422 JSON 取出 kind 与文件夹名，供 transport 挂到抛出的错误上。非信任门响应返回空对象。 */
export function readProjectSourceTrustHttpFields(errorBody: string): ProjectSourceTrustHttpFields {
  let parsed: unknown;
  try {
    parsed = JSON.parse(errorBody);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const record = parsed as { code?: unknown; kind?: unknown; folderName?: unknown };
  if (record.code !== 'PROJECT_SOURCE_TRUST') return {};
  const kind = trustKind(record.kind);
  const folderName = safeProjectFolderName(record.folderName);
  return {
    ...(kind ? { kind } : {}),
    ...(folderName ? { folderName } : {}),
  };
}

/** 读 transport 挂在错误对象上的 kind / 文件夹名。 */
export function projectSourceTrustFieldsOf(error: unknown): ProjectSourceTrustHttpFields | undefined {
  if (!isProjectSourceTrustFailure(error)) return undefined;
  const record = error as { kind?: unknown; folderName?: unknown };
  const kind = trustKind(record.kind);
  const folderName = safeProjectFolderName(record.folderName);
  if (!kind && !folderName) return undefined;
  return {
    ...(kind ? { kind } : {}),
    ...(folderName ? { folderName } : {}),
  };
}

/** 发送失败是不是会话被没结束的旧任务占着（失败说明下挂「放弃 / 重试」两个按钮）。 */
export function isSessionConflictFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { code?: unknown }).code === 'RUN_SESSION_CONFLICT';
}
