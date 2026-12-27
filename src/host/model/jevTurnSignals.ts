import type { JevQuestionSpec, JevSystemOneCall } from '../../shared/constants/jevQuestions';
import { TURN_JEV } from '../../shared/constants/jevTurnQuestions';
import { guardSensitiveText } from '../security/sensitiveDataGuard';
import { isJevFeatureOn, createProductionJevCall } from './jevFeatures';
import { resolveJevRoute } from './providers/typesafeProvider';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('TurnSignals');

export function turnJudgeReady(): boolean {
  if (!isJevFeatureOn('router')) return false;
  try {
    return resolveJevRoute() !== null;
  } catch {
    // Terminal results may arrive during startup or restore, before settings
    // are available. Keep settlement synchronous and use the event evidence.
    logger.warn('Turn classification route unavailable');
    return false;
  }
}

// Request-local result only. Never cache by text or session: two identical messages
// can refer to different tasks. No model-selected IDs, actions or prose are consumed.
export async function readTurnSignals<K extends string>(
  subject: 'user' | 'caller' | 'worker',
  current: string,
  questions: Record<K, JevQuestionSpec>,
  call?: JevSystemOneCall,
  previous?: string,
): Promise<Partial<Record<K, boolean>>> {
  const result: Partial<Record<K, boolean>> = {};
  if (!current.trim() || current.length > TURN_JEV.maxChars) return result;
  try {
    const feature = subject === 'caller' ? 'voiceInterrupt' : 'router';
    if (!call) {
      if (!isJevFeatureOn(feature)) return result;
      call = createProductionJevCall(feature);
    }
    const guard = (value: string) => guardSensitiveText(value, { surface: 'telemetry', mode: 'model-context' });
    const state = { subject, current: guard(current), ...(previous && previous.length <= TURN_JEV.maxChars ? { previous_user_context_only: guard(previous) } : {}) };
    const answers = await call(state, questions, { timeoutMs: TURN_JEV.timeoutMs });
    for (const key of Object.keys(questions) as K[]) {
      const answer = answers[key];
      if (!answer || typeof answer !== 'object' || !('noul' in answer) || 'choice' in answer || 'score' in answer) continue;
      const p = answer.noul;
      if (!Number.isFinite(p) || p < 0 || p > 1) continue;
      if (p >= TURN_JEV.yes || p <= TURN_JEV.no) result[key] = p >= TURN_JEV.yes;
    }
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code !== 'TYPESAFE_KEY_MISSING') logger.warn('Turn classification unavailable', { timeout: code === 'TYPESAFE_TIMEOUT' });
  }
  return result;
}
