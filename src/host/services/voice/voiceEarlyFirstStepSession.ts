import { createLogger } from '../infra/logger';
import { dispatchVoiceIntent, hasLiveNonEarlyVoiceWork } from './voiceAgentCoordinator';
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

/**
 * When speaker verification (voiceprint tracker) is active on the call, early speculative
 * execution requires a confirmed `'match'` verdict for this utterance. `'unknown'` (e.g.,
 * before speech ends / insufficient audio) and `'mismatch'` both defer to the full turn.
 */
function hasUsableSpeakerEvidenceForEarlyOpen(
  session: ActiveSession,
  candidateId: string,
  speakerMismatch: boolean,
): boolean {
  if (speakerMismatch) return false;
  const tracker = session.speaker.tracker;
  if (!tracker) return true;
  return tracker.verdictFor(candidateId) === 'match';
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

  const latestCandidates = trimmed ? extractEarlyFirstStepCandidates(trimmed) : [];

  // 1) Explicit retraction or replacement cue.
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
    candidate.earlyOpenRetractionMode = retraction;
    const isFollowUpStop = retraction === 'stop' && !candidate.earlyOpenDispatched && !candidate.earlyOpenJudging;
    if (isFollowUpStop) {
      for (const [otherId, other] of session.interruption.candidates.entries()) {
        if (otherId !== candidateId && other.earlyOpenDispatched && !other.earlyOpenRetracted) {
          other.earlyOpenRetracted = true;
          other.earlyOpenRetractionMode = 'stop';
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
    if (retraction === 'stop' && !hasLiveNonEarlyVoiceWork()) {
      return { suppressResponse: true };
    }
    return { suppressResponse: false };
  }

  // 2) Direct target rewrite or ambiguity without cue words (e.g. "Open Calculator" -> "Open Notes"
  //    or "Open Calculator or Notes"): cancel superseded pending work on this utterance.
  if (candidate.earlyOpenDispatched && !candidate.earlyOpenRetracted && candidate.earlyOpenActionKey && trimmed) {
    const becameAmbiguous = latestCandidates.length > 1;
    const rewroteTarget = latestCandidates.length === 1
      && canonicalEarlyActionKey(latestCandidates[0].action) !== candidate.earlyOpenActionKey;
    if (becameAmbiguous || rewroteTarget) {
      candidate.earlyOpenRetracted = true;
      candidate.earlyOpenRetractionMode = 'replace';
      void dispatchVoiceIntent({
        kind: 'retract_early_first_step',
        utteranceId: candidateId,
        ...(candidate.itemId ? { turnId: candidate.itemId } : {}),
        mode: 'replace',
      });
    }
  }

  if (stage === 'final') {
    if (
      candidate.earlyOpenRetracted
      && candidate.earlyOpenRetractionMode === 'stop'
      && retraction !== 'replace'
      && !hasLiveNonEarlyVoiceWork()
    ) {
      return { suppressResponse: true };
    }
    return { suppressResponse: false };
  }

  // 3) Partial stage: consider triggering one bounded reversible early open.
  if (
    !trimmed
    || !hasUsableSpeakerEvidenceForEarlyOpen(session, candidateId, speakerMismatch)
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

  // Require an unambiguous single candidate in the partial before invoking early open.
  if (latestCandidates.length === 0) {
    return { suppressResponse: false };
  }

  candidate.earlyOpenJudging = true;
  candidate.earlyOpenLastEvaluatedText = trimmed;
  const snapshotItemId = candidate.itemId;
  const snapshotCandidateKeys = latestCandidates.map((item) => canonicalEarlyActionKey(item.action));

  void judgeVoiceEarlyFirstStepWithJev({
    text: trimmed,
    stage: 'partial',
    assistantSaying,
    candidates: latestCandidates,
  }).then((verdict) => {
    candidate.earlyOpenJudging = false;
    if (!verdict) return;

    // Stale / late verdict guards: ignore obsolete transcript, prior turn, speech ended,
    // retracted utterance, missing/mismatched speaker evidence, or ended call.
    if (
      !isSessionLive(session)
      || session.ending
      || session.interruption.currentCandidateId !== candidateId
      || candidate.speechStopped
      || candidate.finalReceived
      || candidate.earlyOpenRetracted
      || candidate.earlyOpenDispatched
      || !hasUsableSpeakerEvidenceForEarlyOpen(
        session,
        candidateId,
        session.speaker.tracker?.verdictFor(candidateId) === 'mismatch',
      )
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
    // Re-check latest transcript candidates: if a later partial introduced another target
    // ("Open Calculator" -> "Open Calculator or Notes") or rewrote the target ("Open Notes"),
    // invalidate the obsolete verdict and execute zero actions.
    const currentCandidates = extractEarlyFirstStepCandidates(latestText);
    const chosenKey = canonicalEarlyActionKey(verdict.action);
    const singleUnchangedTarget =
      currentCandidates.length === 1
      && snapshotCandidateKeys.length === 1
      && canonicalEarlyActionKey(currentCandidates[0].action) === chosenKey
      && snapshotCandidateKeys[0] === chosenKey;
    if (!singleUnchangedTarget) {
      logger.info('voice early first step verdict invalidated by updated transcript', {
        voiceSessionId: session.id,
        candidateId,
      });
      return;
    }

    candidate.earlyOpenDispatched = true;
    candidate.earlyOpenActionKey = chosenKey;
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
