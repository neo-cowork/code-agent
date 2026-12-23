import { INTERACTION_TIMEOUTS } from '../../shared/constants/timeouts';
import type { ToolExecutorConfig } from './toolExecutor';
import { beginApprovalWait, endApprovalWait } from './toolExecutionTelemetry';

// Never serialize the signal on the approval card. Host transports that do
// not support withdrawal still cannot turn a late answer into a grant.
export function nestedApproval(
  ask: ToolExecutorConfig['requestPermission'], parentId: string | undefined,
  signal: AbortSignal, stop: () => void,
): ToolExecutorConfig['requestPermission'] {
  return async request => {
    if (signal.aborted) return { approved: false, denialSource: 'cancelled' };
    const timeout = new AbortController();
    const combined = AbortSignal.any([signal, timeout.signal]);
    const timer = setTimeout(() => timeout.abort(), INTERACTION_TIMEOUTS.PARKED_APPROVAL);
    let cancel!: () => void;
    const withdrawn = new Promise<false>(resolve => {
      cancel = () => resolve(false);
      combined.addEventListener('abort', cancel, { once: true });
    });
    beginApprovalWait(parentId);
    try {
      const answer = await Promise.race([withdrawn, ask(request, combined)]);
      if (combined.aborted) {
        stop();
        return { approved: false, denialSource: timeout.signal.aborted ? 'timeout' : 'cancelled' };
      }
      if (!(typeof answer === 'boolean' ? answer : answer.approved)) stop();
      return answer;
    } catch (error) {
      stop();
      throw error;
    } finally {
      endApprovalWait(parentId);
      clearTimeout(timer);
      combined.removeEventListener('abort', cancel);
    }
  };
}
