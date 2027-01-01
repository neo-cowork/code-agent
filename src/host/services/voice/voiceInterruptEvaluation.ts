// voiceSessionService 的打断判定与回应路由（N-MAXLINES-MINEFIELD-2-FU1-S3 逐字拆出）。
// 唯一的形状变化：原函数直接读 voiceSessionService 的模块级 `active`，拆出后改为
// 由调用方传入 isSessionLive（同一判据 `active?.id === session.id` 的参数化）。
import type { WebSocket as WsSocket } from 'ws';
import type { VoiceEvent } from '../../../shared/contract/voice';
import { createLogger } from '../infra/logger';
import { judgeVoiceControl, rememberVoiceControl, buildVoiceTurnPrompt, detectVoiceReceptionAmbiguity, requiresVoiceActionTool, resolveVoiceActionRoute } from './voiceRouting';
import { executeVoiceTool } from './voiceTools';
import { resolveInterruptCandidate, type VoiceInterruptCandidate } from './voiceInterruptCandidates';
import type { VoiceInterruptEvidence } from './voiceInterruptEvidence';
import { judgeVoiceInterruptWithJev, voiceInterruptJudgeReady, type VoiceInterruptJevVerdict } from './voiceInterruptJev';
import { persistTranscript } from './voiceTranscriptPersistence';
import type { VoiceInterruptDecision } from './voiceTurnTaking';
import {
  evaluateVoiceInterruptDecision,
  logVoiceInterruptDecision,
  recordVoiceInterruptDecisionSample,
} from './voiceInterruptDecision';
import { beginFalseInterruptionWindow, confirmHeldInterrupt, extendFalseInterruptionMaxHold } from './voiceFalseInterruption';
import { handleVoiceEarlyFirstStepTranscript, isSpeakerReadySync } from './voiceEarlyFirstStepSession';
import { flushNarrationQueue } from './voiceNarrationQueue';
import type { ActiveSession } from './voiceSessionTypes';
import { VOICE_INTERRUPT_EARLY_JUDGE_MIN_CHARS } from '../../../shared/constants/voice';

const logger = createLogger('VoiceSession');

export function send(client: WsSocket, event: VoiceEvent): void {
  if (client.readyState === client.OPEN) client.send(JSON.stringify(event));
}

export function rememberCancelledResponse(session: ActiveSession, responseId: string): void {
  session.cancelledResponseIds.add(responseId);
  session.pendingAssistantFinals.delete(responseId);
  session.transcriptBuf.assistantByResponse.delete(responseId);
  session.narrationResponses.delete(responseId);
  while (session.cancelledResponseIds.size > 32) {
    const oldest = session.cancelledResponseIds.values().next().value as string | undefined;
    if (!oldest) break;
    session.cancelledResponseIds.delete(oldest);
  }
}

async function requestResponse(
  isSessionLive: (session: ActiveSession) => boolean,
  session: ActiveSession,
  userFinal: string,
  candidateId?: string,
): Promise<void> {
  if (session.upstream.kind !== 'relay') return;
  const latest = userFinal.trim();
  const control = judgeVoiceControl(latest);
  rememberVoiceControl(session, isSessionLive, candidateId, control);
  const bindOrigin = (outstanding: boolean) => session.responseOrigins?.requested(latest, candidateId, outstanding);
  const ambiguity = detectVoiceReceptionAmbiguity(latest);
  const openTurn = candidateId && session.voiceToolsAvailable && isSpeakerReadySync(
    session, candidateId, session.speaker.tracker?.verdictFor(candidateId) === 'mismatch',
  ) ? candidateId : undefined;
  const route = ambiguity ? undefined : resolveVoiceActionRoute(latest, openTurn, control);
  if (route && session.voiceToolsAvailable) {
    logger.info('voice action tool accepted', { provider: session.upstream.provider, origin: 'host_routed', toolName: route.toolName });
    const output = await executeVoiceTool(route.toolName, route.rawArguments, 'host_routed', candidateId);
    if (!isSessionLive(session) || session.ending || session.upstream.kind !== 'relay') return;
    session.upstream.respond(`Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：${latest}\n工具结果：${output}`, 'auto', bindOrigin); return;
  }
  session.upstream.respond(
    buildVoiceTurnPrompt(latest, control),
    !ambiguity && requiresVoiceActionTool(latest, control) ? 'required' : 'auto',
    bindOrigin,
  );
}

export function evaluateInterrupt(
  isSessionLive: (session: ActiveSession) => boolean,
  session: ActiveSession,
  text: string,
  stage: 'partial' | 'final',
  identity: {
    candidateId?: string;
    itemId?: string;
    classificationSource?: 'empty-text-fallback' | 'transcript';
    onUserFinalReleased?: (text: string) => void;
  } = {},
): void {
  const resolved = resolveInterruptCandidate(session.interruption, identity);
  const candidateId = resolved?.candidateId;
  if (!candidateId) {
    if (stage === 'final' && text.trim()) void requestResponse(isSessionLive, session, text, candidateId);
    return;
  }
  const candidate = resolved.candidate;
  if (stage === 'partial' && text.trim()) extendFalseInterruptionMaxHold(session, candidateId, candidate, () => isSessionLive(session));
  if (stage === 'final' && candidate.finalGraceTimer) {
    clearTimeout(candidate.finalGraceTimer);
    candidate.finalGraceTimer = undefined;
  }
  const assistantPlaying = candidate.assistantPlaying
    ?? (session.upstream.kind === 'relay' && session.upstream.isResponding());
  const speakerMismatch = session.speaker.tracker?.verdictFor(candidateId) === 'mismatch';
  const { decision, evidence: interruptEvidence, priorStartedAt } = evaluateVoiceInterruptDecision({
    candidate,
    candidates: session.interruption.candidates.values(),
    assistantPlaying,
    text,
    stage,
    speakerMismatch,
  });

  const earlyStep = handleVoiceEarlyFirstStepTranscript({
    isSessionLive,
    session,
    candidateId,
    candidate,
    text,
    stage,
    assistantSaying: assistantSayingNow(session),
    speakerMismatch,
  });

  if (stage === 'partial' && !decision.terminal) {
    maybeEarlyPause(isSessionLive, session, candidateId, candidate, text, assistantPlaying);
  }

  // 用途一读图重点：在 no_playback 轮真的开口对话的人，当场纳入活跃集，不设观察期
  // ——中途换人第一句就被接纳（判据 4），电视永远不参与对话轮所以进不来。
  if (decision.classification === 'no_playback' && stage === 'final' && text.trim()) {
    session.speaker.tracker?.admitCandidate(candidateId);
  }

  // 规则层只靠证据档下的结论（unverified / 兜底真打断）交 Jev 改判；判的这几百毫秒里
  // renderer 已在 speech.started 压低了播放音量。字幕先按 unverified 压住，判官说「冲助手来的」再补发。
  if (stage === 'final' && decision.judgeable && !candidate.decided && !candidate.judging && text.trim()
    && voiceInterruptJudgeReady()) {
    candidate.judging = true;
    // 与 voiceSessionService 的字幕抑制同一判据：没带 itemId、空字兜底触发过的那句不压，也就不用补发。
    const subtitleHeld = Boolean(identity.itemId) && !candidate.emptyTextFallbackObserved;
    candidate.classification = 'unverified';
    void judgeVoiceInterruptWithJev({ text, assistantSaying: assistantSayingNow(session) }).then((verdict) => {
      candidate.judging = false;
      if (!isSessionLive(session) || candidate.decided) return;
      candidate.classification = undefined;
      const judged = verdict ? judgedDecision(verdict) : decision;
      logger.info('voice interrupt judged', { voiceSessionId: session.id, candidateId, verdict: verdict ?? 'fallback_rules', classification: judged.classification });
      if (judged.shouldRespond && subtitleHeld) {
        releaseUserFinal(session, text, candidateId, identity.itemId);
        identity.onUserFinalReleased?.(text);
      }
      applyInterruptDecision(isSessionLive, session, { candidateId, candidate, assistantPlaying, priorStartedAt, text, stage, identity, decision: judged, evidence: interruptEvidence, suppressResponse: earlyStep.suppressResponse });
    });
    return;
  }
  applyInterruptDecision(isSessionLive, session, { candidateId, candidate, assistantPlaying, priorStartedAt, text, stage, identity, decision, evidence: interruptEvidence, suppressResponse: earlyStep.suppressResponse });
}

/** 回复文字常比音频先到齐、response.done 时缓冲就删了，播放尾段插话时退到已落定的最后一条助手字幕。 */
function assistantSayingNow(session: ActiveSession): string {
  return [...session.transcriptBuf.assistantByResponse.values()].pop()
    ?? session.lastAssistantText
    ?? '';
}

/**
 * 用户还在说：拿已出的字先问一次判官，判出冲助手来就让 renderer 先暂停（可撤回）。
 * 不算判定、不取消上游——最终仍按 final 的判定收尾，判错了只是多停一下或照旧小声讲完。
 */
function maybeEarlyPause(
  isSessionLive: (session: ActiveSession) => boolean,
  session: ActiveSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  text: string,
  assistantPlaying: boolean,
): void {
  if (!assistantPlaying || candidate.decided || candidate.judging || candidate.earlyJudged || candidate.speechStopped) return;
  if (text.trim().length < VOICE_INTERRUPT_EARLY_JUDGE_MIN_CHARS || !voiceInterruptJudgeReady()) return;
  candidate.earlyJudged = true;
  void judgeVoiceInterruptWithJev({ text, assistantSaying: assistantSayingNow(session) }).then((verdict) => {
    if (!isSessionLive(session) || candidate.decided) return;
    logger.info('voice interrupt early judged', { voiceSessionId: session.id, candidateId, verdict: verdict ?? 'fallback_rules' });
    if (verdict === 'to_assistant') send(session.clientRef.current, { type: 'interrupt.pause', candidateId });
  });
}

function judgedDecision(verdict: VoiceInterruptJevVerdict): VoiceInterruptDecision {
  if (verdict === 'to_assistant') {
    return { classification: 'true_interrupt', terminal: true, cancel: true, shouldRespond: true };
  }
  return {
    classification: verdict === 'backchannel' ? 'acknowledgement' : 'background',
    terminal: true,
    cancel: false,
    shouldRespond: false,
  };
}

/** 判官放行的那句话：同步路径上被当 unverified 压住的字幕、落库、说做一致记账补回来。 */
function releaseUserFinal(session: ActiveSession, text: string, candidateId: string, itemId?: string): void {
  send(session.clientRef.current, { type: 'user.transcript', text, done: true, ...(itemId ? { itemId } : {}) });
  session.sayDoGuard.rememberUserTurn(text, candidateId);
  void persistTranscript(session.neoSessionId, session.id, 'user', text, session.transcriptCounter, session.transcriptMerge, itemId ? { itemId } : undefined);
}

function applyInterruptDecision(
  isSessionLive: (session: ActiveSession) => boolean,
  session: ActiveSession,
  input: {
    candidateId: string;
    candidate: VoiceInterruptCandidate;
    assistantPlaying: boolean;
    priorStartedAt: number[];
    text: string;
    stage: 'partial' | 'final';
    identity: { classificationSource?: 'empty-text-fallback' | 'transcript' };
    decision: VoiceInterruptDecision;
    evidence: VoiceInterruptEvidence;
    suppressResponse?: boolean;
  },
): void {
  const { candidateId, candidate, assistantPlaying, priorStartedAt, text, stage, identity, decision, suppressResponse } = input;
  const interruptEvidence = input.evidence;
  // L2 证据闸：判定与遥测消费同一份 evidence，避免「量的一套、判的另一套」。
  if (decision.terminal && !candidate.decided) {
    recordVoiceInterruptDecisionSample({
      provider: session.upstream.provider,
      voiceSessionId: session.id,
      candidateId,
      candidate,
      assistantPlaying,
      priorStartedAt,
      text,
      decision,
      evidence: interruptEvidence,
    });
  }

  if (decision.terminal && !candidate.decided) {
    candidate.decided = true;
    candidate.classification = decision.classification;
    candidate.classificationSource = identity.classificationSource ?? 'transcript';
    let cancelledResponseId: string | null = null;
    if (decision.cancel) {
      cancelledResponseId = session.upstream.interrupt();
      if (cancelledResponseId) {
        candidate.cancelledResponseId = cancelledResponseId;
        rememberCancelledResponse(session, cancelledResponseId);
      }
    }
    const action = decision.cancel ? 'hold' : 'resume';
    send(session.clientRef.current, {
      type: 'interrupt.decision',
      candidateId,
      classification: decision.classification,
      action,
      ...(cancelledResponseId ? { responseId: cancelledResponseId } : {}),
    });
    if (decision.cancel) {
      beginFalseInterruptionWindow(session, candidateId, candidate, () => isSessionLive(session));
    }
    logVoiceInterruptDecision({
      voiceSessionId: session.id,
      candidateId,
      transcriptStage: stage,
      action,
      responseId: cancelledResponseId ?? undefined,
      decision,
      evidence: interruptEvidence,
    });
  }

  // partial 先触发 hold 时，后续 final 是「用户确实继续说」的确认信号；此时才真丢。
  if (stage === 'final' && text.trim()) {
    confirmHeldInterrupt(session, candidateId, candidate, 'final_transcript');
  }
  if (stage === 'final' && suppressResponse) {
    flushNarrationQueue(session);
  }
  if (stage === 'final' && decision.shouldRespond && !suppressResponse && !candidate.responseRequested) {
    candidate.responseRequested = true;
    void requestResponse(isSessionLive, session, text, candidateId);
  }
}
