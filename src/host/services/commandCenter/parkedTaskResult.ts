import type { PendingApprovalRecord } from '../../../shared/contract/pendingApproval';
import type { PendingApprovalRepository } from '../core/repositories/PendingApprovalRepository';
import type { Message } from '../../../shared/contract';
import { hasConsistentParkedApprovalRef, parseParkedApprovalPayload } from '../../agent/parkedApprovalSurvival';
import { cleanDisplayText } from '../../agent/workspacePathDisplay';
import { redactSecrets } from '../../security/secretRedaction';
import { createLogger } from '../infra/logger';

const logger = createLogger('ParkedTaskResult');

// A background call is in the parent conversation. Its durable child, not the
// conversation, owns the running marker. Never choose between conflicting IDs.
export function parkedTaskIdentity(row: PendingApprovalRecord) {
  if (row.kind !== 'tool_approval') return;
  const payload = parseParkedApprovalPayload(row.payloadJson);
  if (!payload || payload.outsideAgentTurn || !hasConsistentParkedApprovalRef(payload)) return;
  const sessionId = payload.argsRef?.sessionId ?? payload.sessionId;
  const taskId = payload.nativeRunId ?? row.agentId;
  if (!sessionId || !taskId || (row.agentId && row.agentId !== taskId)
    || (row.coordinatorId && row.coordinatorId !== sessionId)) return;
  return { sessionId, taskId, callId: payload.argsRef?.toolCallId ?? payload.toolCallId };
}

export type ParkedTaskDecision = 'executed' | 'already_present' | 'not_executed' | 'declined' | 'closed' | 'user_did_it' | 'failed';

export function parkedTaskResult(
  locale: 'zh' | 'en', decision: ParkedTaskDecision, row: PendingApprovalRecord, messages?: Message[] | null, workspaceRoot?: string,
) {
  const en = locale === 'en';
  if (decision === 'closed' || decision === 'declined' || decision === 'user_did_it') {
    const summary = decision === 'declined'
      ? (en ? 'You declined. The step was not executed.' : '你拒绝了这一步，未执行。')
      : decision === 'user_did_it'
        ? (en ? 'You handled this step. Neo did not execute it.' : '你已自行处理这一步，Neo 未执行。')
        : (en ? 'The request was closed. The step was not executed.' : '请求已关闭，这一步未执行。');
    return { status: 'cancelled' as const, summary };
  }
  const callId = parkedTaskIdentity(row)?.callId;
  const result = callId && messages?.find(m => m.role === 'tool' && m.toolResults?.some(t => t.toolCallId === callId))
    ?.toolResults?.find(t => t.toolCallId === callId);
  if (!result) {
    logger.warn('No persisted result for settled approval', { reason: 'parked_result_missing', requestId: row.id });
    return { status: 'failed' as const, summary: en ? 'Could not verify the outcome of this step.' : '无法确认这一步的执行结果。' };
  }
  const success = result.success && decision !== 'not_executed' && decision !== 'failed';
  const notice = !success ? (en ? 'The approved step failed.' : '获批的这一步未成功。')
    : decision === 'already_present'
      ? (en ? 'This step already had a result and was not repeated.' : '这一步已有结果，未重复执行。')
      : (en ? 'The approved step ran after restart. The original task did not continue.' : '重启后已执行获批的这一步。原任务未继续运行。');
  const detail = success ? result.output : result.userMessage ?? result.error ?? result.output;
  const display = detail && cleanDisplayText(redactSecrets(detail), workspaceRoot);
  const summary = display ? notice + '\n' + display : notice;
  return { status: success ? 'completed' as const : 'failed' as const, summary, ...(!success ? { detail: summary } : {}) };
}

// Each boot rebinds only its own persisted command markers. Hydration must
// not import the command center (or install expiry timers for foreground calls).
type Settlement = (row: PendingApprovalRecord, decision: ParkedTaskDecision, load?: (sessionId: string) => Message[] | null) => Promise<void>;
type Held = { settle: Settlement; expiry?: NodeJS.Timeout };
const held = new WeakMap<PendingApprovalRepository, Map<string, Held>>();

export function holdParkedTask(repo: PendingApprovalRepository, requestId: string, settle: Settlement): void {
  const entries = held.get(repo) ?? new Map<string, Held>();
  clearTimeout(entries.get(requestId)?.expiry);
  entries.set(requestId, { settle });
  held.set(repo, entries);
}

export function watchParkedTask(repo: PendingApprovalRepository, id: string, deadline: number, now: number, expire: () => void): void {
  const entry = held.get(repo)?.get(id);
  if (!entry) return;
  clearTimeout(entry.expiry);
  const schedule = (remaining: number) => {
    entry.expiry = setTimeout(() => {
      const left = deadline - Date.now();
      if (left > 0) schedule(left);
      else expire();
    }, remaining).unref();
  };
  schedule(deadline - now);
}

export async function resolveParkedTask(repo: PendingApprovalRepository, ...args: Parameters<Settlement>): Promise<void> {
  const entries = held.get(repo);
  const entry = entries?.get(args[0].id);
  if (!entry) return;
  clearTimeout(entry.expiry);
  entries?.delete(args[0].id);
  await entry.settle(...args);
}
