// 插话判官（N-VOICE-INTERRUPT-JEV）：规则层只靠 L2 证据档下结论的那一桶，交 Jev 按
// 「这句话是不是冲助手来的」改判。判官不可用、超时、答案形状不对 → 返回 null，调用方按规则层原结论走。
import {
  VOICE_INTERRUPT_JEV_QUESTIONS,
  type JevChoiceAnswer,
  type JevSystemOneCall,
} from '../../../shared/constants/jevQuestions';
import { VOICE_INTERRUPT_JEV_TIMEOUT_MS } from '../../../shared/constants/voice';
import { createProductionJevCall, isJevFeatureOn } from '../../model/jevFeatures';
import { resolveJevRoute } from '../../model/providers/typesafeProvider';
import { guardSensitiveText } from '../../security/sensitiveDataGuard';
import { createLogger } from '../infra/logger';

const logger = createLogger('VoiceInterruptJev');

export type VoiceInterruptJevVerdict = 'to_assistant' | 'backchannel' | 'not_to_assistant';
const VERDICTS = new Set<string>(Object.keys(VOICE_INTERRUPT_JEV_QUESTIONS.speech_kind.criteria ?? {}));

/** 只带助手最近说的这一截：对照实验喂的是「打断时已播到的那一段」，太长反而稀释。 */
const ASSISTANT_TAIL_CHARS = 80;

let productionCall: JevSystemOneCall | undefined;

/**
 * 同步预检：开关关或没有判官路由（无 key / 用户关总开关 / 托管限流退避）时不走异步改判，
 * 判定与接入判官前逐字节一致。无路由的原因由 resolveJevRoute 每进程留一条 warn。
 */
export function voiceInterruptJudgeReady(): boolean {
  return isJevFeatureOn('voiceInterrupt') && resolveJevRoute() !== null;
}

export async function judgeVoiceInterruptWithJev(
  input: { text: string; assistantSaying: string },
  call?: JevSystemOneCall,
): Promise<VoiceInterruptJevVerdict | null> {
  const systemOne = call ?? (productionCall ??= createProductionJevCall('voiceInterrupt'));
  // 通话内容发往第三方判官前先脱敏（与权限分类同口径）。
  const guard = (value: string) => guardSensitiveText(value, { surface: 'telemetry', mode: 'model-context' });
  const state: Record<string, unknown> = { new_speech_heard: guard(input.text.trim()) };
  const saying = input.assistantSaying.trim().slice(-ASSISTANT_TAIL_CHARS);
  if (saying) state.assistant_currently_saying = guard(saying);
  try {
    const answers = await systemOne(state, VOICE_INTERRUPT_JEV_QUESTIONS, { timeoutMs: VOICE_INTERRUPT_JEV_TIMEOUT_MS });
    const choice = (answers.speech_kind as JevChoiceAnswer | undefined)?.choice;
    if (typeof choice === 'string' && VERDICTS.has(choice)) return choice as VoiceInterruptJevVerdict;
    logger.warn('voice interrupt judge answer malformed; falling back to rules');
    return null;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    // 无路由的降级 warn 已由 jevFeatures 每进程留一条，这里不再刷。
    if (code !== 'TYPESAFE_KEY_MISSING') {
      logger.warn('voice interrupt judge failed; falling back to rules', {
        code: typeof code === 'string' ? code : 'unknown',
      });
    }
    return null;
  }
}
