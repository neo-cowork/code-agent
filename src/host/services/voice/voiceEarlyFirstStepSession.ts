import { createLogger } from '../infra/logger';
import { dispatchVoiceIntent } from './voiceAgentCoordinator';
import type { VoiceInterruptCandidate } from './voiceInterruptCandidates';
import type { ActiveSession } from './voiceSessionTypes';
import {
  detectEarlyFirstStepRetraction,
  extractEarlyFirstStepCandidates,
  judgeVoiceEarlyFirstStepWithJev,
  voiceEarlyFirstStepJudgeReady,
} from './voiceEarlyFirstStepJev';
import { canonicalEarlyActionKey } from './voiceEarlyFirstStepPolicy';

const logger = createLogger('VoiceSession');

interface EarlyFirstStepTranscriptOutcome {
  suppressResponse: boolean;
}

export function handleVoiceEarlyFirstStepTranscript(input: {
  isSessionLive: (session: ActiveSession) => boolean;
  session: ActiveSession;
  candidateId: string;
  candidate: VoiceInterruptCandidate;
  text: string;
  stage: 'partial' | 'final';
  assistantSaying: string;
  speakerMismatch: boolean;
}): EarlyFirstStepTranscriptOutcome {
  const { isSessionLive, session, candidateId, candidate, text, stage, assistantSaying, speakerMismatch } = input;
  const trimmed = text.trim();
  if (trimmed) candidate.latestTranscriptText = trimmed;
  if (stage === 'final') candidate.finalReceived = true;

  // Retraction/replacement check runs before any judge or response dispatch.
  const retraction = trimmed ? detectEarlyFirstStepRetraction(trimmed) : null;
  const hasPriorEarlyOpen = [...session.interruption.candidates.entries()].some(
    ([otherId, other]) => otherId !== candidateId && other.earlyOpenDispatched && !other.earlyOpenRetracted,
  );
  if (retraction && (
    candidate.earlyOpenDispatched
    || candidate.earlyOpenJudging
    || candidate.earlyOpenRetracted
    || (retraction === 'stop' && hasPriorEarlyOpen)
  )) {
    candidate.earlyOpenRetracted = true;
    const isFollowUpStop = retraction === 'stop' && !candidate.earlyOpenDispatched && !candidate.earlyOpenJudging;
    if (isFollowUpStop) {
      for (const [otherId, other] of session.interruption.candidates.entries()) {
        if (otherId !== candidateId && other.earlyOpenDispatched && !other.earlyOpenRetracted) {
          other.earlyOpenRetracted = true;
        }
      }
    }
    void dispatchVoiceIntent({
      kind: 'retract_early_first_step',
      utteranceId: candidateId,
      ...(candidate.itemId ? { turnId: candidate.itemId } : {}),
      mode: retraction,
      ...(isFollowUpStop ? { fallbackToRecent: true } : {}),
    });
    if (retraction === 'stop') {
      return { suppressResponse: true };
    }
  }

  if (stage === 'final') {
    if (candidate.earlyOpenRetracted && retraction !== 'replace') {
      return { suppressResponse: true };
    }
    return { suppressResponse: false };
  }

  // Partial stage: consider triggering one bounded reversible early open.
  if (
    !trimmed
    || speakerMismatch
    || candidate.speechStopped
    || candidate.finalReceived
    || candidate.earlyOpenRetracted
    || candidate.earlyOpenDispatched
    || candidate.earlyOpenJudging
    || session.interruption.currentCandidateId !== candidateId
    || !voiceEarlyFirstStepJudgeReady()
  ) {
    return { suppressResponse: false };
  }

  if (candidate.earlyOpenLastEvaluatedText === trimmed) {
    return { suppressResponse: false };
  }

  const candidates = extractEarlyFirstStepCandidates(trimmed);
  if (candidates.length === 0) {
    return { suppressResponse: false };
  }

  candidate.earlyOpenJudging = true;
  candidate.earlyOpenLastEvaluatedText = trimmed;
  const snapshotItemId = candidate.itemId;

  void judgeVoiceEarlyFirstStepWithJev({
    text: trimmed,
    stage: 'partial',
    assistantSaying,
    candidates,
  }).then((verdict) => {
    candidate.earlyOpenJudging = false;
    if (!verdict) return;

    // Stale / late verdict guards: ignore obsolete transcript, prior turn, speech ended,
    // retracted utterance, speaker mismatch, or ended call.
    if (
      !isSessionLive(session)
      || session.ending
      || session.interruption.currentCandidateId !== candidateId
      || candidate.speechStopped
      || candidate.finalReceived
      || candidate.earlyOpenRetracted
      || candidate.earlyOpenDispatched
      || session.speaker.tracker?.verdictFor(candidateId) === 'mismatch'
    ) {
      logger.info('voice early first step verdict ignored as stale', {
        voiceSessionId: session.id,
        candidateId,
      });
      return;
    }

    const latestText = candidate.latestTranscriptText ?? trimmed;
    if (detectEarlyFirstStepRetraction(latestText) !== null) {
      return;
    }
    const latestCandidates = extractEarlyFirstStepCandidates(latestText);
    const chosenKey = canonicalEarlyActionKey(verdict.action);
    const stillPresent = latestCandidates.some((item) => canonicalEarlyActionKey(item.action) === chosenKey);
    if (!stillPresent) {
      logger.info('voice early first step verdict ignored after transcript changed', {
        voiceSessionId: session.id,
        candidateId,
      });
      return;
    }

    candidate.earlyOpenDispatched = true;
    logger.info('voice early first step accepted', {
      voiceSessionId: session.id,
      candidateId,
      actionKind: verdict.action.kind,
      kindConfidence: verdict.kindConfidence,
      targetConfidence: verdict.targetConfidence,
      readyNoul: verdict.readyNoul,
    });
    void dispatchVoiceIntent({
      kind: 'early_first_step',
      utteranceId: candidateId,
      ...((candidate.itemId ?? snapshotItemId) ? { turnId: candidate.itemId ?? snapshotItemId } : {}),
      action: verdict.action,
      transcript: latestText,
      speakerMismatch: false,
    });
  });

  return { suppressResponse: false };
}
