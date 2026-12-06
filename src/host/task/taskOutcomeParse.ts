import type { TaskOutcome } from '../../shared/contract/backgroundTask';
import { removeTaskOutcomeMarkerTokens, stripTaskOutcomeMarker, TASK_OUTCOME_MARKER } from './taskOutcomeMarkerStrip';

const OUTCOME_STATUSES = new Set(['done', 'partial', 'failed']);
const OUTCOME_REASON_MAX_CHARS = 300;

/** 读第一行的结构化结局标记并返回剥掉标记后的文本；别处出现的标记只剥不认。 */
export function extractTaskOutcome(text: string | undefined): { text: string; outcome?: TaskOutcome; remainingWork?: true; otherWork?: string } {
  const source = text?.trim() ?? '';
  if (!source.includes(TASK_OUTCOME_MARKER)) return { text: source };
  const lines = source.split('\n');
  let outcome: TaskOutcome | undefined;
  let remainingWork: true | undefined;
  let otherWork: string | undefined;
  const first = lines[0]?.trim() ?? '';
  if (first.startsWith(TASK_OUTCOME_MARKER)) {
    try {
      const parsed = JSON.parse(first.slice(TASK_OUTCOME_MARKER.length)) as Partial<Record<'status' | 'reason' | 'remainingWork' | 'otherWork', unknown>>;
      if (typeof parsed.status === 'string' && OUTCOME_STATUSES.has(parsed.status)) {
        const reason = typeof parsed.reason === 'string'
          ? removeTaskOutcomeMarkerTokens(parsed.reason).trim().slice(0, OUTCOME_REASON_MAX_CHARS)
          : '';
        outcome = { status: parsed.status as TaskOutcome['status'], ...(reason ? { reason } : {}) };
        if (parsed.remainingWork === true) remainingWork = true;
        if (typeof parsed.otherWork === 'string') otherWork = parsed.otherWork.trim();
      }
    } catch {
      // 标记坏了：仍然剥掉，不当作任何结局。
    }
  }
  const kept = stripTaskOutcomeMarker(source);
  return { text: kept, outcome, remainingWork, otherWork };
}

