import { describe, expect, it, vi } from 'vitest';
import type { SurfaceExecutionEventV1 } from '../../../../src/shared/contract/surfaceExecution';
import { isSurfaceProofReplayManifestV1 } from '../../../../src/shared/contract/surfaceProofReplay';
import { SurfaceProofRecorderService } from '../../../../src/host/services/surfaceExecution/SurfaceProofRecorderService';

const SAMPLE_PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeEvent(overrides: Partial<SurfaceExecutionEventV1> = {}): SurfaceExecutionEventV1 {
  return {
    version: 1,
    eventId: 'evt-1',
    sequence: 1,
    sessionId: 'surf-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    agentId: 'agent-1',
    surface: 'browser',
    provider: 'managed',
    sessionState: 'running',
    phase: 'observe',
    status: 'succeeded',
    userSummary: 'Observed homepage',
    target: {
      kind: 'browser',
      browserInstanceId: 'browser-1',
      windowRef: 'win-1',
      tabRef: 'tab-1',
      origin: 'https://example.test/dashboard',
      documentRevision: 'doc-1',
      title: 'Dashboard',
    },
    operation: { action: 'navigate', risk: 'low' },
    observation: { verdict: 'pass', findings: [] },
    evidenceRefs: [],
    artifactRefs: [],
    availableControls: [],
    startedAt: 1_000,
    completedAt: 1_500,
    ...overrides,
  };
}

describe('SurfaceProofRecorderService', () => {
  it('records clean browser and computer keyframes with accurate elapsed duration and validates manifest', () => {
    let clock = 1_000;
    const recorder = new SurfaceProofRecorderService({ now: () => clock });

    const first = recorder.recordEvent(makeEvent({
      eventId: 'evt-1',
      sequence: 1,
      startedAt: 1_000,
      completedAt: 1_200,
      evidence: [{
        version: 1,
        evidenceId: 'ev-1',
        kind: 'screenshot',
        source: 'browser',
        title: 'Home screenshot',
        capturedAt: 1_200,
        assetRef: SAMPLE_PNG_A,
        redactionStatus: 'clean',
        inspection: {
          captureState: 'captured',
          analysisState: 'analyzed',
          verificationState: 'verified',
          supportsStepIds: ['op-1'],
          checklist: [],
        },
      }],
    }));

    clock = 3_500;
    const second = recorder.recordEvent(makeEvent({
      eventId: 'evt-2',
      sequence: 2,
      surface: 'computer',
      phase: 'act',
      status: 'failed',
      startedAt: 3_000,
      completedAt: 3_500,
      target: {
        kind: 'computer',
        deviceId: 'dev-1',
        appName: 'Preview',
        pid: 100,
        windowRef: 'win-c',
        windowRevision: 'rev-1',
        title: 'Report.pdf',
      },
      operation: { action: 'click', risk: 'medium' },
      observation: { verdict: 'fail', findings: [] },
      evidence: [{
        version: 1,
        evidenceId: 'ev-2',
        kind: 'screenshot',
        source: 'computer',
        title: 'After click',
        capturedAt: 3_500,
        assetRef: 'surface-frame://frame-2',
        redactionStatus: 'clean',
        inspection: {
          captureState: 'captured',
          analysisState: 'not_requested',
          verificationState: 'rejected',
          supportsStepIds: ['op-2'],
          checklist: [],
        },
      }],
    }));

    expect(first?.recorded).toBe(true);
    expect(second?.recorded).toBe(true);

    const manifest = recorder.getManifest('conv-1', 'surf-1');
    expect(manifest).not.toBeNull();
    expect(isSurfaceProofReplayManifestV1(manifest)).toBe(true);
    expect(manifest?.totalCapturedSteps).toBe(2);
    expect(manifest?.totalDurationMs).toBe(2_300);
    expect(manifest?.keyframes[0]).toMatchObject({
      stepIndex: 0,
      elapsedMs: 0,
      actionLabel: 'navigate',
      targetSummary: 'Dashboard · example.test',
      verificationState: 'verified',
      redactionStatus: 'clean',
      previewRef: SAMPLE_PNG_A,
    });
    expect(manifest?.keyframes[1]).toMatchObject({
      stepIndex: 1,
      elapsedMs: 2_300,
      actionLabel: 'click',
      targetSummary: 'Preview · Report.pdf',
      verificationState: 'failed',
      redactionStatus: 'clean',
      previewRef: 'surface-frame://frame-2',
    });

    // Cross-conversation reads must be denied.
    expect(recorder.getManifest('conv-other', 'surf-1')).toBeNull();
  });

  it('skips private pages, waiting_human steps, canary patterns, and credential patterns', () => {
    const recorder = new SurfaceProofRecorderService();

    const privateRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'browser',
      actionLabel: 'observe',
      targetSummary: 'Account settings',
      privatePage: true,
      previewRef: SAMPLE_PNG_A,
    });
    const waitingHumanRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'browser',
      actionLabel: 'fill',
      sessionState: 'waiting_human',
      previewRef: SAMPLE_PNG_A,
    });
    const canaryRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'browser',
      actionLabel: 'click',
      targetSummary: 'surface_secret_canary_999',
      previewRef: SAMPLE_PNG_A,
    });
    const passwordRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'browser',
      actionLabel: 'type password=supersecret',
      targetUrl: 'https://bank.example.test/login',
      previewRef: SAMPLE_PNG_A,
    });
    const cookieRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'browser',
      actionLabel: 'inspect',
      sensitiveHints: { header: 'cookie=sid_abcdef' },
      previewRef: SAMPLE_PNG_A,
    });
    const tokenRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'browser',
      actionLabel: 'request',
      targetSummary: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      previewRef: SAMPLE_PNG_A,
    });

    // Clean step with raw personal path is sanitized and strips raw filesystem previewRef.
    const cleanPathRes = recorder.recordKeyframe({
      conversationId: 'conv-sec',
      surfaceSessionId: 'surf-sec',
      surface: 'computer',
      actionLabel: 'open',
      targetSummary: 'Opened /Users/alice/Documents/report.pdf and /home/alice/notes.md',
      previewRef: '/Users/alice/Desktop/shot.png',
    });

    for (const outcome of [privateRes, waitingHumanRes, canaryRes, passwordRes, cookieRes, tokenRes]) {
      expect(outcome.recorded).toBe(false);
      expect(outcome.reason).toBe('skipped_sensitive');
    }
    expect(cleanPathRes.recorded).toBe(true);

    const manifest = recorder.getManifest('conv-sec', 'surf-sec');
    expect(manifest?.skippedSensitiveCount).toBe(6);
    expect(manifest?.keyframes).toHaveLength(1);
    const serialized = JSON.stringify(manifest);
    expect(serialized).not.toContain('surface_secret_canary_999');
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('sid_abcdef');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(serialized).not.toContain('/Users/alice');
    expect(serialized).not.toContain('/home/alice');
    expect(manifest?.keyframes[0].previewRef).toBeUndefined();
    expect(manifest?.keyframes[0].redactionStatus).toBe('redacted');
  });

  it('deduplicates consecutive identical frames and enforces ring-buffer count and byte limits', () => {
    const recorder = new SurfaceProofRecorderService({
      maxKeyframes: 3,
      maxSessionBytes: 250,
    });

    const a1 = recorder.recordKeyframe({
      conversationId: 'conv-buf',
      surfaceSessionId: 'surf-buf',
      surface: 'browser',
      capturedAtMs: 1_000,
      actionLabel: 'observe-1',
      previewRef: SAMPLE_PNG_A,
      verificationState: 'captured',
    });
    const a2 = recorder.recordKeyframe({
      conversationId: 'conv-buf',
      surfaceSessionId: 'surf-buf',
      surface: 'browser',
      capturedAtMs: 1_200,
      actionLabel: 'observe-2',
      previewRef: SAMPLE_PNG_A,
      verificationState: 'captured',
    });
    const b1 = recorder.recordKeyframe({
      conversationId: 'conv-buf',
      surfaceSessionId: 'surf-buf',
      surface: 'browser',
      capturedAtMs: 1_400,
      actionLabel: 'click',
      previewRef: SAMPLE_PNG_B,
      verificationState: 'verified',
    });
    const a3 = recorder.recordKeyframe({
      conversationId: 'conv-buf',
      surfaceSessionId: 'surf-buf',
      surface: 'browser',
      capturedAtMs: 1_600,
      actionLabel: 'scroll',
      previewRef: SAMPLE_PNG_A,
      verificationState: 'captured',
    });
    const b2 = recorder.recordKeyframe({
      conversationId: 'conv-buf',
      surfaceSessionId: 'surf-buf',
      surface: 'browser',
      capturedAtMs: 1_800,
      actionLabel: 'verify',
      previewRef: SAMPLE_PNG_B,
      verificationState: 'verified',
    });
    const a4 = recorder.recordKeyframe({
      conversationId: 'conv-buf',
      surfaceSessionId: 'surf-buf',
      surface: 'browser',
      capturedAtMs: 2_000,
      actionLabel: 'done',
      previewRef: SAMPLE_PNG_A,
      verificationState: 'verified',
    });

    expect(a1.recorded).toBe(true);
    expect(a2).toEqual({ recorded: false, reason: 'duplicate_frame' });
    expect(b1.recorded).toBe(true);
    expect(a3.recorded).toBe(true);
    expect(b2.recorded).toBe(true);
    expect(a4.recorded).toBe(true);

    const manifest = recorder.getManifest('conv-buf', 'surf-buf');
    expect(manifest?.dedupedCount).toBe(1);
    expect(manifest?.totalCapturedSteps).toBe(5);
    expect(manifest?.keyframes.length).toBeLessThanOrEqual(3);
    const totalBytes = manifest?.keyframes.reduce((sum, frame) => sum + frame.bytes, 0) ?? 0;
    expect(totalBytes).toBeLessThanOrEqual(250);
  });

  it('returns FFMPEG_UNAVAILABLE gracefully when ffmpeg is missing and compiles via injected seam when available', async () => {
    const recorder = new SurfaceProofRecorderService();

    const emptyExport = await recorder.exportTimelapseVideo({
      conversationId: 'conv-vid',
      surfaceSessionId: 'surf-vid',
    });
    expect(emptyExport).toEqual({ ok: false, code: 'NO_FRAMES' });

    recorder.recordKeyframe({
      conversationId: 'conv-vid',
      surfaceSessionId: 'surf-vid',
      surface: 'browser',
      capturedAtMs: 1_000,
      actionLabel: 'open',
      previewRef: SAMPLE_PNG_A,
    });
    recorder.recordKeyframe({
      conversationId: 'conv-vid',
      surfaceSessionId: 'surf-vid',
      surface: 'browser',
      capturedAtMs: 2_500,
      actionLabel: 'verify',
      previewRef: SAMPLE_PNG_B,
      verificationState: 'verified',
    });

    const missingFfmpeg = await recorder.exportTimelapseVideo({
      conversationId: 'conv-vid',
      surfaceSessionId: 'surf-vid',
      ffmpegAvailable: async () => false,
    });
    expect(missingFfmpeg).toEqual({ ok: false, code: 'FFMPEG_UNAVAILABLE' });

    const compileWithFfmpeg = vi.fn(async () => undefined);
    const compiled = await recorder.exportTimelapseVideo({
      conversationId: 'conv-vid',
      surfaceSessionId: 'surf-vid',
      format: 'webm',
      fps: 4,
      ffmpegAvailable: async () => true,
      compileWithFfmpeg,
    });

    expect(compileWithFfmpeg).toHaveBeenCalledTimes(1);
    expect(compiled).toMatchObject({
      ok: true,
      format: 'webm',
      frameCount: 2,
      durationMs: 1_500,
    });

    const failed = await recorder.exportTimelapseVideo({
      conversationId: 'conv-vid',
      surfaceSessionId: 'surf-vid',
      ffmpegAvailable: async () => true,
      compileWithFfmpeg: async () => {
        throw new Error('encoder exploded');
      },
    });
    expect(failed).toEqual({ ok: false, code: 'EXPORT_FAILED' });
  });

  it('ignores computer input lock lifecycle events and clears sessions cleanly', () => {
    const recorder = new SurfaceProofRecorderService();
    const lockResult = recorder.recordEvent(makeEvent({
      surface: 'computer',
      operation: { action: 'computer_input_lock_acquired', risk: 'low' },
    }));
    expect(lockResult).toBeNull();
    expect(recorder.getManifest('conv-1', 'surf-1')).toBeNull();

    recorder.recordEvent(makeEvent());
    expect(recorder.getManifest('conv-1', 'surf-1')).not.toBeNull();
    recorder.clearSession('surf-1');
    expect(recorder.getManifest('conv-1', 'surf-1')).toBeNull();
  });
});
