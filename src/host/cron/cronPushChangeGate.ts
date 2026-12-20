import { cronPushChange, JEV_TIMEOUT_MS, type JevSystemOneCall } from '../../shared/constants/jevQuestions';
import { createProductionJevCall, isJevFeatureOn } from '../model/jevFeatures';
import { guardSensitiveText } from '../security/sensitiveDataGuard';
import { createLogger } from '../services/infra/logger';
import { truncateUtf8Snapshot } from './cronAgentPrompt';

const logger = createLogger('CronPushChangeGate');

function safeField(text: string) {
  return truncateUtf8Snapshot(guardSensitiveText(text, { surface: 'telemetry', mode: 'model-context' }));
}

/** Only a confident negative answer can suppress a delivery. Never log report content. */
export async function isCronPushUnchanged(
  jobId: string,
  prompt: string,
  lastPushed: string,
  current: string,
  call?: JevSystemOneCall,
): Promise<boolean> {
  function push(reason: string, confidence?: number): false {
    logger.warn('Cron comparison fallback', { jobId, reason, confidence });
    return false;
  }

  try {
    if (!isJevFeatureOn('cronPushChange')) return push('disabled');
    const previous = safeField(lastPushed);
    const report = safeField(current);
    if (previous.truncated || report.truncated) return push('truncated');
    const judge = call ?? createProductionJevCall('cronPushChange');
    const answers = await judge(
      { task: safeField(prompt).value, lastPushed: previous.value, current: report.value },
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
