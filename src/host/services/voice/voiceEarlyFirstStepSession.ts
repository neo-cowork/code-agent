import { dropQueuedApproval } from './voiceNarrationQueue';
import { createLogger } from '../infra/logger';
import { dispatchVoiceIntent, hasLiveNonEarlyVoiceWork } from './voiceAgentCoordinator';
import type {
  VoiceEarlyFirstStepRejection,
  VoiceInterruptCandidate,
} from './voiceInterruptCandidates';
import type { ActiveSession } from './voiceSessionTypes';
import {
  detectEarlyFirstStepRetraction,
  extractEarlyFirstStepCandidates,
  isVoiceEarlyFirstStepEnabled,
  judgeVoiceEarlyFirstStepWithJev,
  voiceEarlyFirstStepJudgeReady,
  type VoiceEarlyFirstStepJudgeDiagnostics,
} from './voiceEarlyFirstStepJev';
import { canonicalEarlyActionKey } from './voiceEarlyFirstStepPolicy';

const logger = createLogger('VoiceSession');

interface EarlyFirstStepTranscriptOutcome {
  suppressResponse: boolean;
}

/**
 * Speaker verification gate for speculative early execution:
 * - While voiceprint is still loading (`pendingActivation === true`): fail-closed (`false`).
 * - When voiceprint is disabled/unavailable (`tracker === null` and `!pendingActivation`):
 *   speaker verification does not apply (`true`).
 * - When `tracker` is active: require an actual `'match'` verdict (computed via pre-stop
 *   `evaluatePartial` on buffered audio or prior evaluation). `'unknown'` and `'mismatch'`
 *   both stay fail-closed and defer to the full turn.
 */
async function resolveSpeakerVerifiedForEarlyOpen(
  session: ActiveSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  speakerMismatch: boolean,
): Promise<boolean> {
  if (speakerMismatch) return false;
  if (session.speaker.pendingActivation) return false;
  const tracker = session.speaker.tracker;
  if (!tracker) return true;
  const current = tracker.verdictFor(candidateId);
  if (current === 'match') return true;
  if (current === 'mismatch') return false;
  if (typeof tracker.evaluatePartial === 'function') {
    const partialVerdict = await tracker.evaluatePartial(candidateId, candidate.startedAt);
    return partialVerdict === 'match';
  }
  return false;
}

export function isSpeakerReadySync(
  session: ActiveSession,
  candidateId: string,
  speakerMismatch: boolean,
): boolean {
  if (speakerMismatch) return false;
  if (session.speaker.pendingActivation) return false;
  const tracker = session.speaker.tracker;
  if (!tracker) return true;
  return tracker.verdictFor(candidateId) === 'match';
}

const NO_SCORES = { kindConfidence: null, targetConfidence: null, readyNoul: null } as const;

/**
 * 覆盖式记录最近一次评估的拒绝定案。字幕随说随改，只有最新一条输入的定案
 * 能回答「这句为什么没提前开」——所以后写的覆盖先写的，不做 merge。
 */
function recordEarlyFirstStepRejection(candidate: VoiceInterruptCandidate, rejection: VoiceEarlyFirstStepRejection): void {
  candidate.earlyOpenRejection = rejection;
}

/**
 * 没走到任何评估定案时的兜底原因：停顿检测（输入时机）这一关的答案。
 * 分辨「说完前根本没来过能用的 partial」和「partial 姗姗来迟、到时窗口已关」。
 */
function fallbackInputRejection(candidate: VoiceInterruptCandidate): VoiceEarlyFirstStepRejection {
  if (!candidate.earlyOpenPreStopInputSeen) {
    return {
      stage: 'input',
      reason: candidate.earlyOpenLatePartialSeen ? 'late_partial' : 'no_pre_stop_partial',
      ...NO_SCORES,
    };
  }
  // 输入是有的，但评估链在停说前没给出任何定案（声纹/判官还在路上窗口就关了）。
  return { stage: 'stale', reason: 'decision_incomplete', ...NO_SCORES };
}

/**
 * 一段没拿到提前打开的定案回执——每段最多一条，只在「再不可能接受」的时刻落：
 *   - final 字幕到时（此时 partial 流已尽，判决链的形状已经定死）；
 *   - 或判官在 final 之后才回来，在 finally 里补落。
 * 接受了（dispatched）和用户自己反悔（retracted）都不是拒绝，不出回执；
 * 功能被显式关掉时整条链根本不在决策，也不出。字幕、目标、prompt 一律不进字段。
 */
function maybeEmitEarlyFirstStepRejection(
  session: ActiveSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
): void {
  if (candidate.earlyOpenRejectEmitted) return;
  if (!isVoiceEarlyFirstStepEnabled()) return;
  if (candidate.earlyOpenDispatched || candidate.earlyOpenRetracted) return;
  if (candidate.earlyOpenJudging) return;
  if (!candidate.finalReceived) return;
  candidate.earlyOpenRejectEmitted = true;
  const rejection = candidate.earlyOpenRejection ?? fallbackInputRejection(candidate);
  logger.info('voice early first step rejected', {
    voiceSessionId: session.id,
    candidateId,
    stage: rejection.stage,
    reason: rejection.reason,
    kindConfidence: rejection.kindConfidence,
    targetConfidence: rejection.targetConfidence,
    readyNoul: rejection.readyNoul,
  });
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
  const { isSessionLive, session, candidateId, candidate, text, stage, assistantSaying } = input;
  const trimmed = text.trim();
  if (stage === 'partial' && candidate.finalReceived) return { suppressResponse: false };
  if (trimmed) candidate.latestTranscriptText = trimmed;
  if (stage === 'partial' && trimmed) {
    if (candidate.speechStopped) candidate.earlyOpenLatePartialSeen = true;
    else candidate.earlyOpenPreStopInputSeen = true;
  }
  if (stage === 'final') candidate.finalReceived = true;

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
    // Cumulative deltas can still extend "cancel" into "cancel my meeting".
    // Abort speculative work now, but only a final stop can silence this turn.
    if (stage === 'partial' && retraction === 'stop') {
      void dispatchVoiceIntent({
        kind: 'retract_early_first_step',
        utteranceId: candidateId,
        mode: 'cancel_pending',
        fallbackToRecent: !candidate.earlyOpenDispatched && !candidate.earlyOpenJudging,
      });
      return { suppressResponse: false };
    }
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
      dropQueuedAppApproval: workItemId => dropQueuedApproval(session, workItemId),
      ...(isFollowUpStop ? { fallbackToRecent: true } : {}),
    });
    if (retraction === 'stop' && !hasLiveNonEarlyVoiceWork()) {
      return { suppressResponse: true };
    }
    return { suppressResponse: false };
  }

  // 2) Substantive transcript revision without cue words: if the target was rewritten
  //    ("Open Calendar" -> "Open Notes"), became ambiguous ("Open Calendar or Notes"),
  //    or was removed entirely ("What time is it?"), cancel any superseded pending work.
  if (candidate.earlyOpenDispatched && !candidate.earlyOpenRetracted && candidate.earlyOpenActionKey && trimmed) {
    const targets = extractEarlyFirstStepCandidates(trimmed);
    const retainsTarget = targets.some(
      ({ action }) => canonicalEarlyActionKey(action) === candidate.earlyOpenActionKey,
    );
    // A choice suspends speculation, but doesn't supersede either option.
    // An additional requested open leaves the original approval/dedup intact.
    const offersChoice = /\bor\b|\u6216\u8005|\u8fd8\u662f/i.test(trimmed);
    if (retainsTarget ? offersChoice : stage === 'partial') {
      void dispatchVoiceIntent({
        kind: 'retract_early_first_step', utteranceId: candidateId, mode: 'cancel_pending',
      });
    } else if (!retainsTarget) {
      candidate.earlyOpenRetracted = true;
      candidate.earlyOpenRetractionMode = 'replace';
      void dispatchVoiceIntent({
        kind: 'retract_early_first_step',
        utteranceId: candidateId,
        ...(candidate.itemId ? { turnId: candidate.itemId } : {}),
        mode: 'replace',
      });
    } else if (candidate.earlyOpenActionKey.startsWith('open_application:')) {
      void dispatchVoiceIntent({
        kind: 'update_early_focus', utteranceId: candidateId,
        transcript: targets.length === 1 ? trimmed : '',
      });
    }
  }

  if (stage === 'final') {
    maybeEmitEarlyFirstStepRejection(session, candidateId, candidate);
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

  if (trimmed) {
    candidate.earlyOpenAssistantSaying = assistantSaying;
    tryEarlyOpen(isSessionLive, session, candidateId, candidate, input.speakerMismatch);
  }
  return { suppressResponse: false };
}

function tryEarlyOpen(
  isSessionLive: (session: ActiveSession) => boolean,
  session: ActiveSession,
  candidateId: string,
  candidate: VoiceInterruptCandidate,
  speakerMismatch = session.speaker.tracker?.verdictFor(candidateId) === 'mismatch',
): void {
  const trimmed = candidate.latestTranscriptText;
  const windowOpen = () => isSessionLive(session)
    && !session.ending
    && session.interruption.currentCandidateId === candidateId
    && !candidate.speechStopped
    && !candidate.finalReceived
    && !candidate.earlyOpenRetracted
    && !candidate.earlyOpenDispatched;
  if (!trimmed || candidate.earlyOpenJudging || !windowOpen()
    || candidate.earlyOpenJudgedTexts?.has(trimmed)
    || detectEarlyFirstStepRetraction(trimmed)) return;

  if (speakerMismatch || session.speaker.pendingActivation) {
    recordEarlyFirstStepRejection(candidate, {
      stage: 'speaker',
      reason: speakerMismatch ? 'speaker_mismatch' : 'speaker_unverified',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
    return;
  }
  if (!voiceEarlyFirstStepJudgeReady()) {
    recordEarlyFirstStepRejection(candidate, {
      stage: 'jev',
      reason: 'judge_unavailable',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
    return;
  }

  // Require a single unambiguous candidate before calling the judge.
  const latestCandidates = extractEarlyFirstStepCandidates(trimmed);
  if (latestCandidates.length !== 1) {
    recordEarlyFirstStepRejection(candidate, {
      stage: 'candidates',
      reason: latestCandidates.length === 0 ? 'no_candidate' : 'ambiguous_candidates',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
    return;
  }

  candidate.earlyOpenJudging = true;
  const assistantSaying = candidate.earlyOpenAssistantSaying;
  const snapshotItemId = candidate.itemId;
  const snapshotCandidateKey = canonicalEarlyActionKey(latestCandidates[0].action);

  void (async () => {
    try {
      const speakerOk = await resolveSpeakerVerifiedForEarlyOpen(session, candidateId, candidate, speakerMismatch);
      if (!speakerOk) {
        recordEarlyFirstStepRejection(candidate, {
          stage: 'speaker',
          reason: session.speaker.tracker?.verdictFor(candidateId) === 'mismatch' ? 'speaker_mismatch' : 'speaker_unverified',
          kindConfidence: null,
          targetConfidence: null,
          readyNoul: null,
        });
        return;
      }
      if (!windowOpen() || !isSpeakerReadySync(session, candidateId, false)
        || detectEarlyFirstStepRetraction(candidate.latestTranscriptText ?? trimmed)) {
        // 判官还没开口窗口就关了（停说/换人/收尾）：明确覆盖成 decision_incomplete，
        // 否则回执会留着更早 partial 的旧定案（比如 no_candidate），答非所问。
        // 已接受/已反悔不是拒绝，不写。（12-17 预审 Nit）
        if (!candidate.earlyOpenDispatched && !candidate.earlyOpenRetracted) {
          recordEarlyFirstStepRejection(candidate, {
            stage: 'stale',
            reason: 'decision_incomplete',
            ...NO_SCORES,
          });
        }
        return;
      }

      const judgeDiagnostics: VoiceEarlyFirstStepJudgeDiagnostics = {};
      (candidate.earlyOpenJudgedTexts ??= new Set()).add(trimmed);
      const verdict = await judgeVoiceEarlyFirstStepWithJev({
        text: trimmed,
        stage: 'partial',
        assistantSaying,
        candidates: latestCandidates,
      }, undefined, judgeDiagnostics);
      if (!verdict) {
        const rejection = judgeDiagnostics.rejection ?? {
          reason: 'judge_error' as const,
          kindConfidence: null,
          targetConfidence: null,
          readyNoul: null,
        };
        recordEarlyFirstStepRejection(candidate, { stage: 'jev', ...rejection });
        return;
      }

      // Re-check all stale / speaker / transcript guards after async judge completion.
      if (!windowOpen() || !isSpeakerReadySync(session, candidateId, false)) {
        logger.info('voice early first step verdict ignored as stale', {
          voiceSessionId: session.id,
          candidateId,
        });
        recordEarlyFirstStepRejection(candidate, {
          stage: 'stale',
          reason: 'stale_verdict',
          kindConfidence: verdict.kindConfidence,
          targetConfidence: verdict.targetConfidence,
          readyNoul: verdict.readyNoul,
        });
        return;
      }

      const latestText = candidate.latestTranscriptText ?? trimmed;
      if (detectEarlyFirstStepRetraction(latestText) !== null) {
        return;
      }
      const currentCandidates = extractEarlyFirstStepCandidates(latestText);
      const chosenKey = canonicalEarlyActionKey(verdict.action);
      const singleUnchangedTarget =
        currentCandidates.length === 1
        && canonicalEarlyActionKey(currentCandidates[0].action) === chosenKey
        && snapshotCandidateKey === chosenKey;
      if (!singleUnchangedTarget) {
        logger.info('voice early first step verdict invalidated by updated transcript', {
          voiceSessionId: session.id,
          candidateId,
        });
        recordEarlyFirstStepRejection(candidate, {
          stage: 'stale',
          reason: 'transcript_revised',
          kindConfidence: verdict.kindConfidence,
          targetConfidence: verdict.targetConfidence,
          readyNoul: verdict.readyNoul,
        });
        return;
      }

      candidate.earlyOpenDispatched = true;
      candidate.earlyOpenActionKey = chosenKey;
      logger.info('voice early first step accepted', {
        voiceSessionId: session.id,
        candidateId,
        actionKind: verdict.action.kind,
        transcriptUpdated: latestText !== trimmed,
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
        canFront: () => isSessionLive(session) && !session.ending && !candidate.earlyOpenRetracted
          && session.interruption.currentCandidateId === candidateId && isSpeakerReadySync(session, candidateId, false),
      });
    } finally {
      candidate.earlyOpenJudging = false;
      // Coalesce in-flight updates. Only a changed caption can start another pass.
      if (!candidate.earlyOpenDispatched && candidate.latestTranscriptText !== trimmed) {
        tryEarlyOpen(isSessionLive, session, candidateId, candidate);
      }
      maybeEmitEarlyFirstStepRejection(session, candidateId, candidate);
    }
  })();
}
