import { describe, expect, it } from 'vitest';
import {
  RealtimeCodriveError,
  RealtimeCodriveSessionService,
} from '../../../../src/host/services/surfaceExecution/RealtimeCodriveSessionService';
import { handleRealtimeCodriveIpcAction } from '../../../../src/host/ipc/realtimeCodrive.ipc';
import type {
  RealtimeCodriveScopeRequestV1,
  RealtimeCodrivePendingAction,
} from '../../../../src/shared/contract/realtimeCodrive';

const SCOPE: RealtimeCodriveScopeRequestV1 = {
  version: 1,
  conversationId: 'conv-codrive-1',
  surfaceSessionId: 'surf-codrive-1',
};

describe('RealtimeCodriveSessionService (ADR-092)', () => {
  it('enforces adaptive frame pacing across careful (1fps), balanced (2fps), and fast (4fps) tiers', () => {
    let clock = 10_000;
    const service = new RealtimeCodriveSessionService({ now: () => clock });
    service.start({ ...SCOPE, goal: 'Organize spreadsheet', speedTier: 'careful' });

    const f1 = service.ingestFrame(SCOPE, { capturedAtMs: 10_000, contentHash: 'h1', deltaScore: 0.5 });
    expect(f1.accepted).toBe(true);
    expect(f1.snapshot.targetFps).toBe(1);

    // 700ms later: skipped under careful (1000ms interval)
    const f2 = service.ingestFrame(SCOPE, { capturedAtMs: 10_700, contentHash: 'h2', deltaScore: 0.5 });
    expect(f2.accepted).toBe(false);
    expect(f2.reason).toBe('paced_skip');

    // 1000ms later: accepted under careful
    const f3 = service.ingestFrame(SCOPE, { capturedAtMs: 11_000, contentHash: 'h3', deltaScore: 0.5 });
    expect(f3.accepted).toBe(true);

    // Switch to balanced (500ms interval)
    const balanced = service.updateConfig(SCOPE, { speedTier: 'balanced' });
    expect(balanced.targetFps).toBe(2);
    expect(service.ingestFrame(SCOPE, { capturedAtMs: 11_400, contentHash: 'h4', deltaScore: 0.5 }).reason).toBe('paced_skip');
    expect(service.ingestFrame(SCOPE, { capturedAtMs: 11_500, contentHash: 'h4', deltaScore: 0.5 }).accepted).toBe(true);

    // Switch to fast (250ms interval)
    clock = 12_000;
    const fast = service.updateConfig(SCOPE, { speedTier: 'fast' });
    expect(fast.targetFps).toBe(4);
    expect(service.ingestFrame(SCOPE, { capturedAtMs: 11_700, contentHash: 'h5', deltaScore: 0.5 }).reason).toBe('paced_skip');
    expect(service.ingestFrame(SCOPE, { capturedAtMs: 11_750, contentHash: 'h5', deltaScore: 0.5 }).accepted).toBe(true);
  });

  it('deduplicates identical hashes and sub-threshold visual deltas without consuming token budget', () => {
    const service = new RealtimeCodriveSessionService({ minDeltaScore: 0.05 });
    service.start({ ...SCOPE, goal: 'Review slides', speedTier: 'fast' });

    const first = service.ingestFrame(SCOPE, { capturedAtMs: 1000, contentHash: 'same-hash', deltaScore: 0.8 });
    expect(first.accepted).toBe(true);
    const tokensAfterFirst = first.snapshot.budget.tokensEstimated;

    const dupHash = service.ingestFrame(SCOPE, { capturedAtMs: 1500, contentHash: 'same-hash', deltaScore: 0.9 });
    expect(dupHash.accepted).toBe(false);
    expect(dupHash.reason).toBe('duplicate_hash');

    const lowDelta = service.ingestFrame(SCOPE, { capturedAtMs: 2000, contentHash: 'new-hash', deltaScore: 0.01 });
    expect(lowDelta.accepted).toBe(false);
    expect(lowDelta.reason).toBe('below_delta_threshold');
    expect(lowDelta.snapshot.budget.framesDeduplicated).toBe(2);
    expect(lowDelta.snapshot.budget.tokensEstimated).toBe(tokensAfterFirst);
  });

  it('enforces strict zero-retention privacy mode: drops private/sensitive frames, bounds window, and scrubs on stop', () => {
    const service = new RealtimeCodriveSessionService({ maxWindowFrames: 3 });
    service.start({ ...SCOPE, goal: 'Fill form', speedTier: 'fast' });

    const priv1 = service.ingestFrame(SCOPE, {
      capturedAtMs: 1000,
      contentHash: 'p1',
      privateFrame: true,
      ephemeralPayload: 'secret-frame-bytes',
    });
    expect(priv1.accepted).toBe(false);
    expect(priv1.reason).toBe('privacy_dropped');
    expect(service.getBufferedFrameCount(SCOPE)).toBe(0);

    const priv2 = service.ingestFrame(SCOPE, {
      capturedAtMs: 1500,
      contentHash: 'p2',
      contextHint: 'Bank Login — Enter 2FA OTP password',
      ephemeralPayload: 'secret-login-bytes',
    });
    expect(priv2.accepted).toBe(false);
    expect(priv2.reason).toBe('privacy_dropped');
    expect(priv2.snapshot.budget.framesDroppedPrivacy).toBe(2);

    // Accept 5 clean frames — in-memory sliding window stays capped at 3
    for (let index = 1; index <= 5; index += 1) {
      const res = service.ingestFrame(SCOPE, {
        capturedAtMs: 2000 + index * 300,
        contentHash: `clean-${index}`,
        deltaScore: 0.4,
        contextHint: 'Quarterly dashboard',
        ephemeralPayload: `ephemeral-${index}`,
      });
      expect(res.accepted).toBe(true);
      expect(JSON.stringify(res.snapshot)).not.toContain(`ephemeral-${index}`);
    }

    expect(service.getBufferedFrameCount(SCOPE)).toBe(3);
    expect(service.getState(SCOPE)?.budget.windowFramesBuffered).toBe(3);
    expect(service.getState(SCOPE)?.budget.zeroRetentionEnforced).toBe(true);

    // Stopping scrubs all in-memory frames immediately
    const stopped = service.stop(SCOPE);
    expect(stopped.status).toBe('stopped');
    expect(stopped.budget.windowFramesBuffered).toBe(0);
    expect(service.getBufferedFrameCount(SCOPE)).toBe(0);
  });

  it('pauses cleanly when frame or token budget is exhausted', () => {
    const service = new RealtimeCodriveSessionService({
      maxFramesPerSession: 2,
      maxTokenBudget: 1000,
      tokensPerFrameEstimate: 300,
    });
    service.start({ ...SCOPE, goal: 'Watch build', speedTier: 'fast' });

    expect(service.ingestFrame(SCOPE, { capturedAtMs: 1000, contentHash: 'a' }).accepted).toBe(true);
    expect(service.ingestFrame(SCOPE, { capturedAtMs: 1300, contentHash: 'b' }).accepted).toBe(true);

    const overBudget = service.ingestFrame(SCOPE, { capturedAtMs: 1600, contentHash: 'c' });
    expect(overBudget.accepted).toBe(false);
    expect(overBudget.reason).toBe('budget_exhausted');
    expect(overBudget.snapshot.status).toBe('paused');
  });

  it('supports live voice/text steering without restarting and redirects activeGoal immediately', () => {
    const service = new RealtimeCodriveSessionService();
    const started = service.start({ ...SCOPE, speedTier: 'careful' });
    expect(started.status).toBe('listening');

    const steeredVoice = service.steer(SCOPE, 'Scroll down to the pricing table', 'voice');
    expect(steeredVoice.status).toBe('driving');
    expect(steeredVoice.activeGoal).toBe('Scroll down to the pricing table');
    expect(steeredVoice.lastSteer?.source).toBe('voice');
    expect(steeredVoice.queuedSteerCount).toBe(1);

    // Frame accepted right away even after a previous frame because steer resets pacing gate
    service.ingestFrame(SCOPE, { capturedAtMs: 5000, contentHash: 'f1' });
    const steeredText = service.steer(SCOPE, 'Compare annual plans instead', 'text');
    expect(steeredText.activeGoal).toBe('Compare annual plans instead');
    expect(steeredText.lastSteer?.source).toBe('text');

    const immediateFrame = service.ingestFrame(SCOPE, { capturedAtMs: 5100, contentHash: 'f2' });
    expect(immediateFrame.accepted).toBe(true);

    const firstDrained = service.drainNextSteer(SCOPE);
    expect(firstDrained?.utterance).toBe('Scroll down to the pricing table');
    expect(firstDrained?.applied).toBe(true);
  });

  it('handles instant human yield, halts queued actions, scrubs frames, and transitions cleanly to resumed or stopped', () => {
    const service = new RealtimeCodriveSessionService();
    service.start({ ...SCOPE, goal: 'Draft email', mode: 'operate', speedTier: 'fast' });
    service.ingestFrame(SCOPE, { capturedAtMs: 1000, contentHash: 'f1', ephemeralPayload: 'frame-data' });

    const reversibleAction: RealtimeCodrivePendingAction = {
      actionKey: 'click-compose',
      summary: 'Click Compose button',
      irreversible: false,
      mutatesState: true,
    };
    expect(service.queueAction(SCOPE, reversibleAction).allowed).toBe(true);
    expect(service.getPendingActionCount(SCOPE)).toBe(1);

    // Instant yield via pointer_moved
    const yielded = service.yieldToHuman(SCOPE, 'pointer_moved');
    expect(yielded.haltedActionsCount).toBe(1);
    expect(yielded.scrubbedFramesCount).toBe(1);
    expect(yielded.snapshot.status).toBe('human_control');
    expect(yielded.snapshot.yieldReason).toBe('pointer_moved');
    expect(service.getPendingActionCount(SCOPE)).toBe(0);
    expect(service.getBufferedFrameCount(SCOPE)).toBe(0);

    // Actions are blocked while human has control
    const blocked = service.evaluateAction(SCOPE, reversibleAction);
    expect(blocked.allowed).toBe(false);
    expect(blocked.code).toBe('HUMAN_CONTROL_ACTIVE');

    // Resume returns cleanly to driving
    const resumed = service.resume(SCOPE);
    expect(resumed.status).toBe('driving');
    expect(resumed.yieldReason).toBeUndefined();

    // Yield via double_escape and then stop cleanly
    const yieldedEsc = service.yieldToHuman(SCOPE, 'double_escape');
    expect(yieldedEsc.snapshot.yieldReason).toBe('double_escape');
    const stopped = service.stop(SCOPE);
    expect(stopped.status).toBe('stopped');

    expect(() => service.resume(SCOPE)).toThrow(RealtimeCodriveError);
  });

  it('routes tutor mode strictly to on-screen annotations and preserves irreversible safety pauses in operate mode', () => {
    const annotations: RealtimeCodrivePendingAction[] = [];
    const service = new RealtimeCodriveSessionService({
      onTutorAnnotation: (_scope, action) => annotations.push(action),
    });
    service.start({ ...SCOPE, goal: 'Configure export settings', mode: 'tutor' });
    expect(service.getState(SCOPE)?.status).toBe('tutoring');

    const guidedClick: RealtimeCodrivePendingAction = {
      actionKey: 'click-export',
      summary: 'Click Export CSV',
      irreversible: false,
      mutatesState: true,
      annotationTarget: { x: 120, y: 80, width: 100, height: 32, caption: 'Click Export CSV here' },
    };

    const tutorDecision = service.queueAction(SCOPE, guidedClick);
    expect(tutorDecision.allowed).toBe(false);
    expect(tutorDecision.routedTo).toBe('annotation_only');
    expect(tutorDecision.code).toBe('TUTOR_ANNOTATION_ONLY');
    expect(service.getPendingActionCount(SCOPE)).toBe(0);
    expect(annotations).toHaveLength(1);
    expect(service.getState(SCOPE)?.tutorAnnotationCount).toBe(1);

    // Switch to operate mode; irreversible action triggers safety pause
    const operated = service.updateConfig(SCOPE, { mode: 'operate' });
    expect(operated.status).toBe('driving');

    const irreversibleAction: RealtimeCodrivePendingAction = {
      actionKey: 'send-wire-transfer',
      summary: 'Confirm and send payment',
      irreversible: true,
      mutatesState: true,
    };
    const safetyDecision = service.evaluateAction(SCOPE, irreversibleAction);
    expect(safetyDecision.allowed).toBe(false);
    expect(safetyDecision.routedTo).toBe('safety_pause');
    expect(safetyDecision.code).toBe('IRREVERSIBLE_SAFETY_PAUSE');
    expect(service.getState(SCOPE)?.status).toBe('paused');
    expect(service.getState(SCOPE)?.pendingSafetyConfirmation).toBe(true);
  });

  it('validates and dispatches IPC actions cleanly via realtimeCodrive.ipc', () => {
    const service = new RealtimeCodriveSessionService();
    const getService = () => service;

    const unsupported = handleRealtimeCodriveIpcAction(
      { action: 'unknownAction', payload: SCOPE },
      getService,
    );
    expect(unsupported.success).toBe(false);
    expect(unsupported.error?.code).toBe('INVALID_ARGS');

    const invalidStart = handleRealtimeCodriveIpcAction(
      { action: 'codriveStart', payload: { version: 1, conversationId: '' } },
      getService,
    );
    expect(invalidStart.success).toBe(false);
    expect(invalidStart.error?.code).toBe('INVALID_ARGS');

    const started = handleRealtimeCodriveIpcAction(
      {
        action: 'codriveStart',
        payload: { ...SCOPE, mode: 'operate', speedTier: 'balanced', goal: 'Check invoice' },
      },
      getService,
    );
    expect(started.success).toBe(true);
    expect(started.data?.snapshot?.status).toBe('driving');

    const steered = handleRealtimeCodriveIpcAction(
      {
        action: 'codriveSteer',
        payload: { ...SCOPE, utterance: 'Open the second tab', source: 'voice' },
      },
      getService,
    );
    expect(steered.success).toBe(true);
    expect(steered.data?.snapshot?.activeGoal).toBe('Open the second tab');

    const yielded = handleRealtimeCodriveIpcAction(
      {
        action: 'codriveYieldToHuman',
        payload: { ...SCOPE, reason: 'user_click' },
      },
      getService,
    );
    expect(yielded.success).toBe(true);
    expect(yielded.data?.snapshot?.status).toBe('human_control');

    const stopped = handleRealtimeCodriveIpcAction(
      { action: 'codriveStop', payload: SCOPE },
      getService,
    );
    expect(stopped.success).toBe(true);
    expect(stopped.data?.snapshot?.status).toBe('stopped');
  });
});
