import { diffChars } from 'diff';
import { CRON_RESULT_PUSH } from '../../shared/constants/memory';
import { cronPushChange, JEV_TIMEOUT_MS, type JevSystemOneCall } from '../../shared/constants/jevQuestions';
import { createProductionJevCall, isJevFeatureOn } from '../model/jevFeatures';
import { guardSensitiveText } from '../security/sensitiveDataGuard';
import { createLogger } from '../services/infra/logger';
import { truncateUtf8Snapshot } from './cronAgentPrompt';

const logger = createLogger('CronPushChangeGate');

const guardOptions = { surface: 'telemetry', mode: 'model-context' } as const;

export function guardLongReport(text: string): string | undefined {
  const limit = CRON_RESULT_PUSH.MAX_COMPARISON_BYTES;
  if (Buffer.byteLength(text) > limit) return undefined;
  // Reject overflows instead of comparing an implicitly truncated mask.
  const guarded = guardSensitiveText(text, { ...guardOptions, maxLength: limit + 1 });
  return Buffer.byteLength(guarded) <= limit ? guarded : undefined;
}

// Remove only identical spans, retaining context on both sides of every edit.
// Bound diff work and fail open if either side still exceeds the Jev field budget.
function comparisonFields(previous: string, current: string) {
  const fits = (value: string) => !truncateUtf8Snapshot(value).truncated;
  if (fits(previous) && fits(current)) return { lastPushed: previous, current };
  const edits = diffChars(previous, current, { maxEditLength: CRON_RESULT_PUSH.MAX_EDIT_LENGTH });
  if (!edits) return;
  let before = '';
  let after = '';
  for (const { value, added, removed } of edits) {
    const chars = Array.from(value);
    const part = !added && !removed && chars.length > 256
      ? chars.slice(0, 96).join('') + ' … ' + chars.slice(-96).join('')
      : value;
    if (!added) before += part;
    if (!removed) after += part;
  }
  if (fits(before) && fits(after)) return { lastPushed: before, current: after };
}

/** Only a confident negative answer can suppress a delivery. Never log report content. */
export async function isCronPushUnchanged(
  jobId: string,
  prompt: string,
  lastPushed: string,
  current: string,
  call?: JevSystemOneCall,
  longReport = false,
): Promise<boolean> {
  function push(reason: string, confidence?: number): false {
    logger.warn('Cron comparison fallback', { jobId, reason, confidence });
    return false;
  }

  try {
    if (!isJevFeatureOn('cronPushChange')) return push('disabled');
    const previous = guardLongReport(lastPushed);
    const report = guardLongReport(current);
    if (!previous || !report) return push('comparison-limit');
    if (longReport) {
      // A changed count outside the snapshot must survive even a false negative from Jev.
      const numbers = (text: string) => (text.match(/\d+/g) ?? []).sort().join(',');
      if (numbers(previous) !== numbers(report)) return push('numbers-changed');
    }
    const fields = comparisonFields(previous, report);
    if (!fields) return push('comparison-limit');
    const judge = call ?? createProductionJevCall('cronPushChange');
    const answers = await judge(
      { task: truncateUtf8Snapshot(guardSensitiveText(prompt, guardOptions)).value, ...fields },
      cronPushChange.questions,
      { timeoutMs: JEV_TIMEOUT_MS },
    );
    const answer = answers?.hasNews;
    if (!answer || typeof answer !== 'object' || !('choice' in answer)
      || (answer.choice !== 'yes' && answer.choice !== 'no')
      || !Number.isFinite(answer.confidence) || answer.confidence < 0 || answer.confidence > 1) {
      return push('malformed');
    }
    const { choice, confidence } = answer;
    if (confidence < cronPushChange.minConfidence) return push('low-confidence', confidence);
    logger.info('Cron report comparison', { jobId, choice, confidence });
    return choice === 'no';
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'TYPESAFE_TIMEOUT' || (error instanceof Error && error.name === 'TimeoutError')) return push('timeout');
    if (code === 'TYPESAFE_BAD_SHAPE') return push('malformed');
    return push(code === 'TYPESAFE_KEY_MISSING' ? 'unavailable' : 'judge-error');
  }
}
