import type { MessageMetadata } from '@shared/contract';

/**
 * 系统独有的内部结构化协议包裹标签（不含用户原话 <user_request>）。
 * 仅用于拦截历史脏数据或异常回填漏到用户气泡的协议信封，绝不匹配自然语言技术词。
 */
const INTERNAL_PROTOCOL_TAG_NAMES = [
  'background_task_hidden_wake',
  'delegated_task_prompt',
  'drafted_task_plan',
  'original_user_request',
  'failed-run-continuation-context',
].join('|');

const INTERNAL_PROTOCOL_PAIRED_RE = new RegExp(
  `<(?:${INTERNAL_PROTOCOL_TAG_NAMES})(?:\\s[^>]*)?>[\\s\\S]*?<\\/(?:${INTERNAL_PROTOCOL_TAG_NAMES})>`,
  'i',
);

const INTERNAL_PROTOCOL_LEADING_RE = new RegExp(
  `^<(?:${INTERNAL_PROTOCOL_TAG_NAMES})(?:\\s[^>]*)?>`,
  'i',
);

interface UserBubbleProvenanceContext {
  isMeta?: boolean;
  turnSource?: string | null;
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

/**
 * 识别内部后台调度/协议消息，防止被渲染成普通用户气泡（NEO-087）。
 * 仅依赖可信来源元数据（isMeta / metadata.relayedInput / 非 user 的 turnSource）
 * 以及系统独有的内部结构化协议包裹标签，绝不使用通用自然语言关键词黑名单。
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
  return INTERNAL_PROTOCOL_PAIRED_RE.test(text) || INTERNAL_PROTOCOL_LEADING_RE.test(text);
}
