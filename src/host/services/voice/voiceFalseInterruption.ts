import type { WebSocket as WsSocket } from 'ws';
import { VOICE_FALSE_INTERRUPTION_MAX_HOLD_MS, VOICE_FALSE_INTERRUPTION_TIMEOUT_MS } from '../../../shared/constants/voice';
import type { VoiceEvent } from '../../../shared/contract/voice';
import { createLogger } from '../infra/logger';
import type { VoiceInterruptCandidate } from './voiceInterruptCandidates';
import {
  handleNarrationPlaybackInterrupted,
  type NarrationSession,
} from './voiceNarrationQueue';

const logger = createLogger('VoiceSession');

interface FalseInterruptionSession extends NarrationSession {
  clientRef: { current: WsSocket };
}

function send(session: FalseInterruptionSession, event: VoiceEvent): void {
  const client = session.clientRef.current;
  if (client.readyState === client.OPEN) client.send(JSON.stringify(event));
}

export function confirmHeldInterrupt(
  session: FalseInterruptionSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  reason: 'final_transcript' | 'continued_speech',
): void {
  if (candidate.falseInterruptionState !== 'held') return;
  if (candidate.falseInterruptionTimer) clearTimeout(candidate.falseInterruptionTimer);
  candidate.falseInterruptionTimer = undefined;
  candidate.falseInterruptionState = 'confirmed';
  if (candidate.cancelledResponseId) {
    send(session, {
      type: 'response.cancelled',
      responseId: candidate.cancelledResponseId,
      reason: 'interrupt',
    });
  }
  send(session, { type: 'interrupt.confirm', candidateId });
  handleNarrationPlaybackInterrupted(session);
  logger.info('voice interrupt delayed discard confirmed', {
    voiceSessionId: session.id,
    candidateId,
    layer: 'false_interruption',
    reason,
  });
}

export function beginFalseInterruptionWindow(
  session: FalseInterruptionSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  isActive: () => boolean,
): void {
  candidate.falseInterruptionState = 'held';
  // 反悔窗从用户停口算起：partial 阶段就 hold 时人还在说，这时计时会在说话中途误判反悔、
  // 恢复旧回答（真机：「等一下，你刚才说的那个指标是什么意思？」没说完助手就接回原话）。
  armFalseInterruptionRevoke(session, candidateId, candidate, isActive,
    candidate.speechStopped ? VOICE_FALSE_INTERRUPTION_TIMEOUT_MS : VOICE_FALSE_INTERRUPTION_MAX_HOLD_MS);
}

/** speech.stopped 时调用：已 hold 的把上限计时换成从这一刻起的反悔窗。 */
export function startFalseInterruptionWindowOnSpeechStopped(
  session: FalseInterruptionSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  isActive: () => boolean,
): void {
  if (candidate.falseInterruptionState === 'held' && !candidate.speechStopped) {
    clearFalseInterruptionWindow(candidate);
    armFalseInterruptionRevoke(session, candidateId, candidate, isActive, VOICE_FALSE_INTERRUPTION_TIMEOUT_MS);
  }
  candidate.speechStopped = true;
}

/** 用户还在出字（新 partial）时把上限往后推：上限只兜「上游漏发 speech.stopped」，不该在人说话中途触发。 */
export function extendFalseInterruptionMaxHold(
  session: FalseInterruptionSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  isActive: () => boolean,
): void {
  if (candidate.falseInterruptionState !== 'held' || candidate.speechStopped) return;
  clearFalseInterruptionWindow(candidate);
  armFalseInterruptionRevoke(session, candidateId, candidate, isActive, VOICE_FALSE_INTERRUPTION_MAX_HOLD_MS);
}

function armFalseInterruptionRevoke(
  session: FalseInterruptionSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  isActive: () => boolean,
  timeoutMs: number,
): void {
  candidate.falseInterruptionTimer = setTimeout(() => {
    if (!isActive() || candidate.falseInterruptionState !== 'held') return;
    candidate.falseInterruptionTimer = undefined;
    candidate.falseInterruptionState = 'revoked';
    send(session, { type: 'interrupt.revoke', candidateId });
    logger.info('voice interrupt delayed discard revoked', {
      voiceSessionId: session.id,
      candidateId,
      layer: 'false_interruption',
      reason: candidate.speechStopped ? 'silence_timeout' : 'max_hold_without_speech_stopped',
      timeoutMs,
    });
  }, timeoutMs);
}

export function clearFalseInterruptionWindow(candidate: VoiceInterruptCandidate): void {
  if (candidate.falseInterruptionTimer) clearTimeout(candidate.falseInterruptionTimer);
}
