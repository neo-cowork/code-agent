import type { PermissionRequest } from '../../shared/contract/permission';
import type { SessionOriginKind } from '../../shared/contract/session';
import {
  APPROVAL_USER_REQUEST_LOOKBACK_MESSAGES,
  APPROVAL_USER_REQUEST_MAX_CHARS,
} from '../../shared/constants';
import { stripAppshotBlocks } from '../../shared/contract/appshot';
import { isTelemetryRecoveredMessage } from '../../shared/telemetryRecovery';
import { stripInlineAttachmentBlocks } from '../../shared/utils/messageAttachments';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { getSessionAutomationService } from '../services/sessionAutomation/sessionAutomationService';

const logger = createLogger('ApprovalUserRequest');
const AUTOMATION_ORIGIN_KINDS: ReadonlySet<SessionOriginKind> = new Set(['cron', 'heartbeat', 'headless']);
const MODEL_DRIVEN_ORIGIN_KINDS: ReadonlySet<SessionOriginKind> = new Set(['subagent', 'agent_session_manager']);

/**
 * Automation title, else the origin's own name — but only for origins tied to a real job (`id`).
 * Id-less cron origins (role cadence / first wake) carry an internal tag as `name`, never a task name.
 */
function scheduledTaskName(origin: { id?: string; name?: string }): string | undefined {
  if (!origin.id) return undefined;
  let title: string | undefined;
  try {
    title = getSessionAutomationService().getBySourceRefId(origin.id)?.title?.trim();
  } catch {
    logger.warn('Scheduled-task automation title unavailable; using origin name');
  }
  return title || origin.name?.trim() || undefined;
}

/**
 * Host-owned quote of what the user actually typed. Any incoming
 * quote or origin fields (model or renderer supplied) are discarded first.
 * Scheduled/background sessions have no human typing, so they get a flag instead of a quote.
 *
 * The quote is anchored to `anchorMessageId` — the user message of the turn that
 * started this call — never the newest user row in the session (a later turn may
 * already be saved before an earlier turn's card is built). No anchor → no quote.
 * A meta/telemetry anchor (background brief, synthetic confirm) walks BACKWARD from
 * the anchor to the nearest earlier human user row. Anchor outside the lookback
 * window → no quote.
 */
export function withUserRequestQuote(
  sessionId: string | undefined,
  incoming: PermissionRequest['details'],
  anchorMessageId?: string,
): PermissionRequest['details'] {
  const details = { ...incoming };
  delete details.userRequest;
  delete details.startedByAutomation;
  delete details.startedByFirstWake;
  delete details.scheduledTaskName;
  if (!sessionId) return details;
  try {
    const db = getDatabase();
    // Only non-human origins skip the quote. manual/channel/import/retry sessions are the
    // user's own conversations (fork, IM group chat, import) and keep the quote.
    const origin = db.getSession(sessionId)?.origin;
    if (origin?.metadata?.trigger === 'first_wake') {
      details.startedByFirstWake = true;
      return details;
    }
    const originKind = origin?.kind;
    if (origin && originKind && AUTOMATION_ORIGIN_KINDS.has(originKind)) {
      details.startedByAutomation = true;
      const name = scheduledTaskName(origin);
      if (name) details.scheduledTaskName = name;
      else logger.warn('Scheduled-task approval has no usable task name; card falls back to generic wording', { sessionId, originKind });
      return details;
    }
    // Child-agent sessions: their user rows are briefs written by a model, never the human's words.
    if (originKind && MODEL_DRIVEN_ORIGIN_KINDS.has(originKind)) return details;
    if (!anchorMessageId) return details;
    const recent = db.getRecentMessages(sessionId, APPROVAL_USER_REQUEST_LOOKBACK_MESSAGES);
    const anchorIndex = recent.findIndex((message) => message.id === anchorMessageId);
    if (anchorIndex === -1) return details;
    for (let i = anchorIndex; i >= 0; i -= 1) {
      const message = recent[i];
      // isMeta user rows are host/model-injected (e.g. a delegated-task brief the model wrote), not the human's words.
      if (message.role !== 'user' || message.isMeta || isTelemetryRecoveredMessage(message)) continue;
      if (typeof message.content !== 'string') continue;
      const visible = stripInlineAttachmentBlocks(message.content);
      const text = stripAppshotBlocks(visible).replace(/\s+/g, ' ').trim();
      // 命中的那条只有截图块、没有用户文字：不引用更早的话（用户会按错的原话批准/拒绝），卡片不带引用。
      if (!text && visible.includes('<appshot')) return details;
      if (!text) {
        // 锚点本身就是没有文字的用户行（只贴了附件等）：同上，不借更早一轮的话。
        if (i === anchorIndex) return details;
        continue;
      }
      const chars = Array.from(text);
      const truncated = chars.length > APPROVAL_USER_REQUEST_MAX_CHARS;
      details.userRequest = {
        text: truncated ? chars.slice(0, APPROVAL_USER_REQUEST_MAX_CHARS).join('').trimEnd() : text,
        truncated,
      };
      return details;
    }
  } catch (err) {
    logger.warn('Approval user request quote unavailable', { sessionId, err });
  }
  return details;
}
