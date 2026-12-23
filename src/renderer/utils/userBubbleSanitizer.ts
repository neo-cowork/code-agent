import type { Message, MessageMetadata } from '@shared/contract';

/**
 * 系统独有的内部结构化协议包裹标签（不含用户原话 <user_request>）。
 * 仅在消息开头以系统协议块形式出现时拦截，绝不匹配自然语言问句中间提及的标签名
 * （如「请问 <background_task_hidden_wake> 标签有什么用？」）。
 */
const INTERNAL_PROTOCOL_TAG_NAMES = [
  'background_task_hidden_wake',
  'delegated_task_prompt',
  'drafted_task_plan',
  'original_user_request',
  'failed-run-continuation-context',
].join('|');

const INTERNAL_PROTOCOL_LEADING_PAIRED_RE = new RegExp(
  `^<(${INTERNAL_PROTOCOL_TAG_NAMES})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>(?:\\s|$)`,
  'i',
);

const INTERNAL_PROTOCOL_LEADING_BLOCK_RE = new RegExp(
  `^<(?:${INTERNAL_PROTOCOL_TAG_NAMES})(?:\\s[^>]*)?>\\r?\\n`,
  'i',
);

const DELEGATED_SCOPE_PREFIX = 'This task covers only the objective in <drafted_task_plan>;';
const DELEGATION_TOOL_NAMES = new Set(['delegate_task', 'spawn_task', 'steer_task']);
const DELEGATED_PREFIX_MATCH_MIN_CHARS = 80;
const POSIX_USER_HOME_PREFIX_RE = /\/(?:Users|home)\/[^/\s"'`<>]+\//g;
const WINDOWS_USER_HOME_PREFIX_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>]+\\/g;
const REDACTION_TOKEN_RE = /\[[^\]]*(?:hidden|redacted)[^\]]*\]/gi;

const LEGACY_BACKGROUND_WAKE_PATTERNS: readonly RegExp[] = [
  /^后台任务[\s\S]{1,120}?已完成，结果摘要：/,
  /^Background task[\s\S]{1,120}?completed\b/i,
  /^\[Background task\b/i,
];

const LEGACY_WORKSPACE_DIRECTIVE_LEADING_RE = /^(?:请)?在\s+(?:~\/|\/(?:Users|home)\/|[A-Za-z]:\\Users\\)/;

const LEGACY_DELEGATED_BRIEF_SIGNALS: readonly RegExp[] = [
  /交付物必须为[：:]/,
  /验证要求[：:]/,
  /不要修改工作目录之外的用户文件/,
  /window\.__INTERACTIVE_(?:TEST|META)__/,
  /完成后用中文简要汇报每个交付物路径/,
  /并自行验证[。！!]/,
];

interface SessionInternalDispatchIndex {
  readonly exactKeys: ReadonlySet<string>;
  readonly truncatedPrefixes: readonly string[];
}

interface UserBubbleProvenanceContext {
  messageId?: string;
  isMeta?: boolean;
  turnSource?: string | null;
  sessionInternalIndex?: SessionInternalDispatchIndex;
}

function hasRelayedInputProvenance(relayedInput: unknown): boolean {
  if (typeof relayedInput === 'string') {
    return relayedInput.trim().length > 0;
  }
  return Boolean(relayedInput && typeof relayedInput === 'object');
}

function isNonUserTurnSource(turnSource: unknown): boolean {
  if (typeof turnSource !== 'string') return false;
  const normalized = turnSource.trim().toLowerCase();
  return normalized.length > 0 && normalized !== 'user';
}

function isLegacyTelemetryRecoveredRecord(
  messageId: string | undefined,
  metadata?: MessageMetadata,
): boolean {
  const metaRecord = metadata as Record<string, unknown> | undefined;
  if (metaRecord?.telemetryRecovered === true) return true;
  return typeof messageId === 'string' && messageId.startsWith('telemetry-user-');
}

function isLeadingInternalProtocolEnvelope(text: string): boolean {
  if (INTERNAL_PROTOCOL_LEADING_PAIRED_RE.test(text) || INTERNAL_PROTOCOL_LEADING_BLOCK_RE.test(text)) {
    return true;
  }
  return text.startsWith(DELEGATED_SCOPE_PREFIX) && /<\/drafted_task_plan>/i.test(text);
}

function unwrapDelegatedPlan(text: string): string {
  if (!text.startsWith(DELEGATED_SCOPE_PREFIX)) return text;
  const start = text.lastIndexOf('<drafted_task_plan>');
  const end = text.lastIndexOf('</drafted_task_plan>');
  if (start < 0 || end < start) return text;
  return text.slice(start + '<drafted_task_plan>'.length, end).trim();
}

function normalizePromptForInternalMatch(content: string): string {
  return content
    .replace(/\r\n/g, '\n')
    .trim()
    .replace(POSIX_USER_HOME_PREFIX_RE, '~/')
    .replace(WINDOWS_USER_HOME_PREFIX_RE, '~/');
}

function matchesRedactedPromptSkeleton(existingNormalized: string, candidateNormalized: string): boolean {
  if (!REDACTION_TOKEN_RE.test(candidateNormalized)) return false;
  REDACTION_TOKEN_RE.lastIndex = 0;
  const literalParts = candidateNormalized.split(REDACTION_TOKEN_RE).filter((part) => part.length > 0);
  if (literalParts.length === 0) return false;
  const literalChars = literalParts.reduce((sum, part) => sum + part.length, 0);
  if (literalChars < Math.max(8, Math.floor(candidateNormalized.length * 0.4))) return false;
  let cursor = 0;
  for (const part of literalParts) {
    const found = existingNormalized.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return true;
}

function extractDelegatedPromptsFromArgs(args: unknown, out: string[]): void {
  if (!args) return;
  if (typeof args === 'string') {
    try {
      extractDelegatedPromptsFromArgs(JSON.parse(args), out);
      return;
    } catch {
      const match = /"(?:prompt|instruction)"\s*:\s*"((?:\\.|[^"\\])*)/u.exec(args);
      if (match?.[1]) {
        const unescaped = match[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
        if (unescaped) out.push(`${unescaped}...[truncated]`);
      }
      return;
    }
  }
  if (typeof args !== 'object') return;
  const record = args as Record<string, unknown>;
  if (typeof record.prompt === 'string' && record.prompt.trim()) out.push(record.prompt);
  if (typeof record.instruction === 'string' && record.instruction.trim()) out.push(record.instruction);
}

function isLegacyTelemetryDelegatedBrief(text: string): boolean {
  if (LEGACY_BACKGROUND_WAKE_PATTERNS.some((pattern) => pattern.test(text))) {
    return true;
  }
  if (!LEGACY_WORKSPACE_DIRECTIVE_LEADING_RE.test(text)) {
    return false;
  }
  let matchedSignals = 0;
  for (const signal of LEGACY_DELEGATED_BRIEF_SIGNALS) {
    if (signal.test(text)) {
      matchedSignals++;
      if (matchedSignals >= 2) return true;
    }
  }
  return false;
}

function matchesSessionInternalDispatchIndex(
  text: string,
  index: SessionInternalDispatchIndex | undefined,
): boolean {
  if (!index || (index.exactKeys.size === 0 && index.truncatedPrefixes.length === 0)) {
    return false;
  }
  const normalized = normalizePromptForInternalMatch(text);
  if (!normalized) return false;
  if (index.exactKeys.has(normalized)) return true;
  if (index.truncatedPrefixes.some((prefix) => normalized.startsWith(prefix))) return true;
  for (const existing of index.exactKeys) {
    if (matchesRedactedPromptSkeleton(existing, normalized)) return true;
  }
  return false;
}

/**
 * 仅在会话消息中存在历史 telemetry 回填记录（id='telemetry-user-*' 或 metadata.telemetryRecovered）时，
 * 收集同会话的 isMeta / relayedInput 内部消息及 delegate_task/spawn_task/steer_task 派单正文，
 * 用于在投影层识别已落库的 R3 历史误回填后台指令（正常用户消息绝不会命中）。
 */
export function collectSessionInternalDispatchIndex(
  messages: readonly Message[],
): SessionInternalDispatchIndex | undefined {
  const hasLegacyRecoveredUser = messages.some(
    (msg) => msg.role === 'user' && !msg.isMeta && isLegacyTelemetryRecoveredRecord(msg.id, msg.metadata),
  );
  if (!hasLegacyRecoveredUser) return undefined;

  const exactKeys = new Set<string>();
  const truncatedPrefixes: string[] = [];

  const addPrompt = (raw: string | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    if (trimmed.endsWith('...[truncated]') || trimmed.endsWith('…')) {
      const stripped = trimmed.replace(/(?:\.\.\.\[truncated\]|…)+$/, '').trim();
      const prefix = normalizePromptForInternalMatch(unwrapDelegatedPlan(stripped));
      if (prefix.length >= DELEGATED_PREFIX_MATCH_MIN_CHARS) {
        truncatedPrefixes.push(prefix);
      }
      return;
    }
    const normalized = normalizePromptForInternalMatch(trimmed);
    if (normalized) exactKeys.add(normalized);
    const unwrapped = normalizePromptForInternalMatch(unwrapDelegatedPlan(trimmed));
    if (unwrapped && unwrapped !== normalized) exactKeys.add(unwrapped);
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      const metaRecord = msg.metadata as Record<string, unknown> | undefined;
      const msgTurnSource = (msg as Message & { turnSource?: string }).turnSource;
      const isInternalMeta = msg.isMeta === true
        || metaRecord?.isMeta === true
        || hasRelayedInputProvenance(metaRecord?.relayedInput)
        || metaRecord?.internalDispatch === true
        || isNonUserTurnSource(msgTurnSource)
        || isNonUserTurnSource(metaRecord?.turnSource);
      if (isInternalMeta) {
        addPrompt(msg.content);
      }
      continue;
    }

    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls)) {
      const extracted: string[] = [];
      for (const call of msg.toolCalls) {
        if (DELEGATION_TOOL_NAMES.has(call.name)) {
          extractDelegatedPromptsFromArgs(call.arguments, extracted);
        }
      }
      for (const prompt of extracted) {
        addPrompt(prompt);
      }
    }
  }

  return exactKeys.size > 0 || truncatedPrefixes.length > 0
    ? { exactKeys, truncatedPrefixes }
    : undefined;
}

/**
 * 识别内部后台调度/协议消息，防止被渲染成普通用户气泡（NEO-087）。
 * - 普通用户消息：仅依赖可信来源元数据（isMeta / metadata.relayedInput / 非 user 的 turnSource）
 *   以及消息开头的系统独有协议包裹块，绝不因自然语言技术词或句中提及协议标签而误隐藏。
 * - 显式历史回填记录（id='telemetry-user-*' 或 metadata.telemetryRecovered===true）：
 *   额外与同会话内部/委派消息对齐并识别 R3 遗留委派指令结构，防止已落库脏数据泄漏。
 */
export function isInternalBackgroundDispatchPrompt(
  content: string | undefined,
  metadata?: MessageMetadata,
  context?: UserBubbleProvenanceContext,
): boolean {
  const metaRecord = metadata as Record<string, unknown> | undefined;
  if (metaRecord?.voiceDispatch) {
    return false;
  }
  if (context?.isMeta === true || metaRecord?.isMeta === true) {
    return true;
  }
  if (hasRelayedInputProvenance(metaRecord?.relayedInput) || metaRecord?.internalDispatch === true) {
    return true;
  }
  if (isNonUserTurnSource(context?.turnSource) || isNonUserTurnSource(metaRecord?.turnSource)) {
    return true;
  }
  const text = (content ?? '').trim();
  if (!text) return false;
  if (isLeadingInternalProtocolEnvelope(text)) {
    return true;
  }
  if (isLegacyTelemetryRecoveredRecord(context?.messageId, metadata)) {
    if (matchesSessionInternalDispatchIndex(text, context?.sessionInternalIndex)) {
      return true;
    }
    if (isLegacyTelemetryDelegatedBrief(text)) {
      return true;
    }
  }
  return false;
}
