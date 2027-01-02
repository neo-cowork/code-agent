// ============================================================================
// Skydive-Style Real-Time Video-Frame + Voice Co-Driving Session Service
// (ADR-092)
// ============================================================================

import {
  REALTIME_CODRIVE_DEFAULTS,
  REALTIME_CODRIVE_FPS_BY_TIER,
  REALTIME_CODRIVE_FRAME_INTERVAL_MS,
  type RealtimeCodriveActionDecision,
  type RealtimeCodriveFrameInput,
  type RealtimeCodriveMode,
  type RealtimeCodrivePendingAction,
  type RealtimeCodriveScopeRequestV1,
  type RealtimeCodriveSessionSnapshot,
  type RealtimeCodriveSpeedTier,
  type RealtimeCodriveStartRequestV1,
  type RealtimeCodriveStatus,
  type RealtimeCodriveSteerEntry,
  type RealtimeCodriveSteerSource,
  type RealtimeCodriveYieldReason,
} from '../../../shared/contract/realtimeCodrive';
import { classifyBrowserComputerManualTakeover } from '../../../shared/utils/browserComputerRedaction';
import { redactSurfaceExecutionValue } from '../../../shared/utils/surfaceExecutionRedaction';

const PRIVATE_CONTEXT_PATTERN =
  /\b(?:login|log[-_ ]?in|sign[-_ ]?in|password|passwd|otp|mfa|2fa|two[-_ ]?factor|captcha|oauth|credit[-_ ]?card|cvv|payment|checkout|bank|vault|keychain|incognito|private[-_ ]?browsing|secret|token|cookie|canary)\b|扫码|二维码|验证码|支付/i;

export class RealtimeCodriveError extends Error {
  constructor(
    public readonly code:
      | 'CODRIVE_SESSION_NOT_FOUND'
      | 'CODRIVE_SESSION_STOPPED'
      | 'CODRIVE_INVALID_STATE'
      | 'CODRIVE_EMPTY_UTTERANCE',
    message: string,
  ) {
    super(message);
    this.name = 'RealtimeCodriveError';
  }
}

interface EphemeralFrameEntry {
  capturedAtMs: number;
  contentHash: string;
  deltaScore: number;
  width?: number;
  height?: number;
  byteSize?: number;
  ephemeralPayload?: string;
}

interface CodriveSessionRecord {
  conversationId: string;
  surfaceSessionId: string;
  status: RealtimeCodriveStatus;
  mode: RealtimeCodriveMode;
  speedTier: RealtimeCodriveSpeedTier;
  activeGoal: string;
  steerSeq: number;
  steerQueue: RealtimeCodriveSteerEntry[];
  lastSteer?: RealtimeCodriveSteerEntry;
  yieldReason?: RealtimeCodriveYieldReason;
  pendingSafetyConfirmation: boolean;
  pendingActions: RealtimeCodrivePendingAction[];
  tutorAnnotationCount: number;
  windowFrames: EphemeralFrameEntry[];
  lastAcceptedAtMs: number;
  lastAcceptedHash: string | null;
  framesAccepted: number;
  framesDeduplicated: number;
  framesDroppedPrivacy: number;
  framesDroppedPacing: number;
  tokensEstimated: number;
  startedAtMs: number;
  updatedAtMs: number;
  endedAtMs?: number;
}

interface RealtimeCodriveServiceOptions {
  now?: () => number;
  maxWindowFrames?: number;
  maxFramesPerSession?: number;
  maxTokenBudget?: number;
  tokensPerFrameEstimate?: number;
  minDeltaScore?: number;
  maxQueuedSteers?: number;
  onTutorAnnotation?: (
    scope: RealtimeCodriveScopeRequestV1,
    action: RealtimeCodrivePendingAction,
  ) => void;
}

interface FrameIngestResult {
  accepted: boolean;
  reason:
    | 'accepted'
    | 'inactive_state'
    | 'privacy_dropped'
    | 'paced_skip'
    | 'duplicate_hash'
    | 'below_delta_threshold'
    | 'budget_exhausted';
  snapshot: RealtimeCodriveSessionSnapshot;
}

interface YieldResult {
  haltedActionsCount: number;
  scrubbedFramesCount: number;
  snapshot: RealtimeCodriveSessionSnapshot;
}

function scopeKey(scope: Pick<RealtimeCodriveScopeRequestV1, 'conversationId' | 'surfaceSessionId'>): string {
  return `${scope.conversationId}::${scope.surfaceSessionId}`;
}

function activeStatusForMode(mode: RealtimeCodriveMode): RealtimeCodriveStatus {
  return mode === 'tutor' ? 'tutoring' : 'driving';
}

function isObservingStatus(status: RealtimeCodriveStatus): boolean {
  return status === 'listening' || status === 'driving' || status === 'tutoring';
}

function isSensitiveFrame(frame: RealtimeCodriveFrameInput): boolean {
  if (frame.privateFrame === true) return true;
  const hint = frame.contextHint?.trim();
  if (!hint) return false;
  if (classifyBrowserComputerManualTakeover(hint)) return true;
  if (PRIVATE_CONTEXT_PATTERN.test(hint)) return true;
  const redacted = redactSurfaceExecutionValue(hint);
  return typeof redacted === 'string' && redacted !== hint;
}

function sanitizeGoalText(raw: string): string {
  const trimmed = raw.trim().slice(0, REALTIME_CODRIVE_DEFAULTS.MAX_UTTERANCE_CHARS);
  const redacted = redactSurfaceExecutionValue(trimmed);
  return typeof redacted === 'string' ? redacted : '';
}

function scrubFrameWindow(record: CodriveSessionRecord): number {
  const count = record.windowFrames.length;
  for (const frame of record.windowFrames) {
    frame.ephemeralPayload = undefined;
  }
  record.windowFrames.length = 0;
  return count;
}

export class RealtimeCodriveSessionService {
  private readonly sessions = new Map<string, CodriveSessionRecord>();
  private readonly now: () => number;
  private readonly maxWindowFrames: number;
  private readonly maxFramesPerSession: number;
  private readonly maxTokenBudget: number;
  private readonly tokensPerFrameEstimate: number;
  private readonly minDeltaScore: number;
  private readonly maxQueuedSteers: number;
  private readonly onTutorAnnotation?: RealtimeCodriveServiceOptions['onTutorAnnotation'];

  constructor(options: RealtimeCodriveServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxWindowFrames = options.maxWindowFrames ?? REALTIME_CODRIVE_DEFAULTS.MAX_WINDOW_FRAMES;
    this.maxFramesPerSession =
      options.maxFramesPerSession ?? REALTIME_CODRIVE_DEFAULTS.MAX_FRAMES_PER_SESSION;
    this.maxTokenBudget = options.maxTokenBudget ?? REALTIME_CODRIVE_DEFAULTS.MAX_TOKEN_BUDGET;
    this.tokensPerFrameEstimate =
      options.tokensPerFrameEstimate ?? REALTIME_CODRIVE_DEFAULTS.TOKENS_PER_FRAME_ESTIMATE;
    this.minDeltaScore = options.minDeltaScore ?? REALTIME_CODRIVE_DEFAULTS.MIN_DELTA_SCORE;
    this.maxQueuedSteers = options.maxQueuedSteers ?? REALTIME_CODRIVE_DEFAULTS.MAX_QUEUED_STEERS;
    this.onTutorAnnotation = options.onTutorAnnotation;
  }

  start(request: RealtimeCodriveStartRequestV1): RealtimeCodriveSessionSnapshot {
    const key = scopeKey(request);
    const existing = this.sessions.get(key);
    if (existing) {
      scrubFrameWindow(existing);
    }

    const mode: RealtimeCodriveMode = request.mode ?? 'operate';
    const speedTier: RealtimeCodriveSpeedTier = request.speedTier ?? 'balanced';
    const goal = request.goal ? sanitizeGoalText(request.goal) : '';
    const timestamp = this.now();

    const record: CodriveSessionRecord = {
      conversationId: request.conversationId,
      surfaceSessionId: request.surfaceSessionId,
      status: goal ? activeStatusForMode(mode) : 'listening',
      mode,
      speedTier,
      activeGoal: goal,
      steerSeq: 0,
      steerQueue: [],
      pendingSafetyConfirmation: false,
      pendingActions: [],
      tutorAnnotationCount: 0,
      windowFrames: [],
      lastAcceptedAtMs: 0,
      lastAcceptedHash: null,
      framesAccepted: 0,
      framesDeduplicated: 0,
      framesDroppedPrivacy: 0,
      framesDroppedPacing: 0,
      tokensEstimated: 0,
      startedAtMs: timestamp,
      updatedAtMs: timestamp,
    };

    this.sessions.set(key, record);
    return this.toSnapshot(record);
  }

  getState(scope: RealtimeCodriveScopeRequestV1): RealtimeCodriveSessionSnapshot | null {
    const record = this.sessions.get(scopeKey(scope));
    return record ? this.toSnapshot(record) : null;
  }

  ingestFrame(
    scope: RealtimeCodriveScopeRequestV1,
    frame: RealtimeCodriveFrameInput,
  ): FrameIngestResult {
    const record = this.requireSession(scope);

    if (!isObservingStatus(record.status)) {
      return {
        accepted: false,
        reason: 'inactive_state',
        snapshot: this.toSnapshot(record),
      };
    }

    if (isSensitiveFrame(frame)) {
      record.framesDroppedPrivacy += 1;
      record.updatedAtMs = this.now();
      return {
        accepted: false,
        reason: 'privacy_dropped',
        snapshot: this.toSnapshot(record),
      };
    }

    const minIntervalMs = REALTIME_CODRIVE_FRAME_INTERVAL_MS[record.speedTier];
    if (record.lastAcceptedAtMs > 0 && frame.capturedAtMs - record.lastAcceptedAtMs < minIntervalMs) {
      record.framesDroppedPacing += 1;
      record.updatedAtMs = this.now();
      return {
        accepted: false,
        reason: 'paced_skip',
        snapshot: this.toSnapshot(record),
      };
    }

    if (record.lastAcceptedHash !== null && frame.contentHash === record.lastAcceptedHash) {
      record.framesDeduplicated += 1;
      record.updatedAtMs = this.now();
      return {
        accepted: false,
        reason: 'duplicate_hash',
        snapshot: this.toSnapshot(record),
      };
    }

    const deltaScore = frame.deltaScore ?? 1;
    if (record.lastAcceptedHash !== null && deltaScore < this.minDeltaScore) {
      record.framesDeduplicated += 1;
      record.updatedAtMs = this.now();
      return {
        accepted: false,
        reason: 'below_delta_threshold',
        snapshot: this.toSnapshot(record),
      };
    }

    if (
      record.framesAccepted >= this.maxFramesPerSession
      || record.tokensEstimated + this.tokensPerFrameEstimate > this.maxTokenBudget
    ) {
      record.status = 'paused';
      record.pendingActions.length = 0;
      record.updatedAtMs = this.now();
      return {
        accepted: false,
        reason: 'budget_exhausted',
        snapshot: this.toSnapshot(record),
      };
    }

    const entry: EphemeralFrameEntry = {
      capturedAtMs: frame.capturedAtMs,
      contentHash: frame.contentHash,
      deltaScore,
      width: frame.width,
      height: frame.height,
      byteSize: frame.byteSize,
      ephemeralPayload: frame.ephemeralPayload,
    };

    record.windowFrames.push(entry);
    while (record.windowFrames.length > this.maxWindowFrames) {
      const evicted = record.windowFrames.shift();
      if (evicted) {
        evicted.ephemeralPayload = undefined;
      }
    }

    record.lastAcceptedAtMs = frame.capturedAtMs;
    record.lastAcceptedHash = frame.contentHash;
    record.framesAccepted += 1;
    record.tokensEstimated += this.tokensPerFrameEstimate;
    record.updatedAtMs = this.now();

    return {
      accepted: true,
      reason: 'accepted',
      snapshot: this.toSnapshot(record),
    };
  }

  steer(
    scope: RealtimeCodriveScopeRequestV1,
    utterance: string,
    source: RealtimeCodriveSteerSource,
  ): RealtimeCodriveSessionSnapshot {
    const record = this.requireSession(scope);
    if (record.status === 'stopped') {
      throw new RealtimeCodriveError(
        'CODRIVE_SESSION_STOPPED',
        'Cannot steer a stopped co-drive session.',
      );
    }

    const cleanUtterance = sanitizeGoalText(utterance);
    if (!cleanUtterance) {
      throw new RealtimeCodriveError(
        'CODRIVE_EMPTY_UTTERANCE',
        'Steering utterance must be a non-empty string.',
      );
    }

    const timestamp = this.now();
    record.steerSeq += 1;
    const entry: RealtimeCodriveSteerEntry = {
      seq: record.steerSeq,
      utterance: cleanUtterance,
      source,
      receivedAtMs: timestamp,
      applied: record.status !== 'human_control' && record.status !== 'paused',
    };

    record.steerQueue.push(entry);
    if (record.steerQueue.length > this.maxQueuedSteers) {
      record.steerQueue.shift();
    }

    record.lastSteer = entry;
    record.activeGoal = cleanUtterance;
    // Allow the very next frame after steering to be processed immediately.
    record.lastAcceptedAtMs = 0;
    // Drop stale pre-steer queued mutating actions so redirection takes effect immediately.
    record.pendingActions.length = 0;

    if (record.status === 'listening') {
      record.status = activeStatusForMode(record.mode);
    }
    record.updatedAtMs = timestamp;

    return this.toSnapshot(record);
  }

  drainNextSteer(scope: RealtimeCodriveScopeRequestV1): RealtimeCodriveSteerEntry | null {
    const record = this.requireSession(scope);
    const next = record.steerQueue.shift();
    if (!next) return null;
    next.applied = true;
    record.updatedAtMs = this.now();
    return { ...next };
  }

  yieldToHuman(
    scope: RealtimeCodriveScopeRequestV1,
    reason: RealtimeCodriveYieldReason,
  ): YieldResult {
    const record = this.requireSession(scope);
    if (record.status === 'stopped') {
      throw new RealtimeCodriveError(
        'CODRIVE_SESSION_STOPPED',
        'Cannot yield a stopped co-drive session.',
      );
    }

    const haltedActionsCount = record.pendingActions.length;
    record.pendingActions.length = 0;
    record.pendingSafetyConfirmation = false;
    const scrubbedFramesCount = scrubFrameWindow(record);
    record.yieldReason = reason;
    record.status = 'human_control';
    record.updatedAtMs = this.now();

    return {
      haltedActionsCount,
      scrubbedFramesCount,
      snapshot: this.toSnapshot(record),
    };
  }

  pause(scope: RealtimeCodriveScopeRequestV1): RealtimeCodriveSessionSnapshot {
    const record = this.requireSession(scope);
    if (record.status === 'stopped') {
      throw new RealtimeCodriveError(
        'CODRIVE_SESSION_STOPPED',
        'Cannot pause a stopped co-drive session.',
      );
    }
    record.pendingActions.length = 0;
    record.status = 'paused';
    record.updatedAtMs = this.now();
    return this.toSnapshot(record);
  }

  resume(scope: RealtimeCodriveScopeRequestV1): RealtimeCodriveSessionSnapshot {
    const record = this.requireSession(scope);
    if (record.status === 'stopped') {
      throw new RealtimeCodriveError(
        'CODRIVE_SESSION_STOPPED',
        'Cannot resume a stopped co-drive session.',
      );
    }
    record.yieldReason = undefined;
    record.pendingSafetyConfirmation = false;
    record.lastAcceptedAtMs = 0;
    record.lastAcceptedHash = null;
    record.status = record.activeGoal ? activeStatusForMode(record.mode) : 'listening';
    for (const queued of record.steerQueue) {
      queued.applied = true;
    }
    record.updatedAtMs = this.now();
    return this.toSnapshot(record);
  }

  stop(scope: RealtimeCodriveScopeRequestV1): RealtimeCodriveSessionSnapshot {
    const record = this.requireSession(scope);
    record.pendingActions.length = 0;
    record.steerQueue.length = 0;
    record.pendingSafetyConfirmation = false;
    scrubFrameWindow(record);
    const timestamp = this.now();
    record.status = 'stopped';
    record.endedAtMs = timestamp;
    record.updatedAtMs = timestamp;
    return this.toSnapshot(record);
  }

  updateConfig(
    scope: RealtimeCodriveScopeRequestV1,
    patch: { mode?: RealtimeCodriveMode; speedTier?: RealtimeCodriveSpeedTier },
  ): RealtimeCodriveSessionSnapshot {
    const record = this.requireSession(scope);
    if (record.status === 'stopped') {
      throw new RealtimeCodriveError(
        'CODRIVE_SESSION_STOPPED',
        'Cannot reconfigure a stopped co-drive session.',
      );
    }

    if (patch.speedTier) {
      record.speedTier = patch.speedTier;
    }

    if (patch.mode && patch.mode !== record.mode) {
      record.mode = patch.mode;
      if (patch.mode === 'tutor') {
        record.pendingActions.length = 0;
        record.pendingSafetyConfirmation = false;
        if (record.status === 'driving') {
          record.status = 'tutoring';
        }
      } else if (record.status === 'tutoring') {
        record.status = 'driving';
      }
    }

    record.updatedAtMs = this.now();
    return this.toSnapshot(record);
  }

  queueAction(
    scope: RealtimeCodriveScopeRequestV1,
    action: RealtimeCodrivePendingAction,
  ): RealtimeCodriveActionDecision {
    const record = this.requireSession(scope);
    const decision = this.evaluateAction(scope, action);
    if (decision.allowed) {
      record.pendingActions.push(action);
      record.updatedAtMs = this.now();
    }
    return decision;
  }

  evaluateAction(
    scope: RealtimeCodriveScopeRequestV1,
    action: RealtimeCodrivePendingAction,
  ): RealtimeCodriveActionDecision {
    const record = this.requireSession(scope);

    if (record.status === 'human_control') {
      return {
        allowed: false,
        routedTo: 'blocked',
        code: 'HUMAN_CONTROL_ACTIVE',
      };
    }

    if (record.status !== 'driving' && record.status !== 'tutoring') {
      return {
        allowed: false,
        routedTo: 'blocked',
        code: 'SESSION_NOT_DRIVING',
      };
    }

    if (record.framesAccepted >= this.maxFramesPerSession
      || record.tokensEstimated > this.maxTokenBudget) {
      return {
        allowed: false,
        routedTo: 'blocked',
        code: 'BUDGET_EXHAUSTED',
      };
    }

    if (record.mode === 'tutor') {
      record.tutorAnnotationCount += 1;
      record.updatedAtMs = this.now();
      this.onTutorAnnotation?.(scope, action);
      return {
        allowed: false,
        routedTo: 'annotation_only',
        code: 'TUTOR_ANNOTATION_ONLY',
      };
    }

    if (action.irreversible) {
      record.pendingSafetyConfirmation = true;
      record.pendingActions.length = 0;
      record.status = 'paused';
      record.updatedAtMs = this.now();
      return {
        allowed: false,
        routedTo: 'safety_pause',
        code: 'IRREVERSIBLE_SAFETY_PAUSE',
      };
    }

    return {
      allowed: true,
      routedTo: 'execute',
      code: 'EXECUTED',
    };
  }

  getBufferedFrameCount(scope: RealtimeCodriveScopeRequestV1): number {
    return this.sessions.get(scopeKey(scope))?.windowFrames.length ?? 0;
  }

  getPendingActionCount(scope: RealtimeCodriveScopeRequestV1): number {
    return this.sessions.get(scopeKey(scope))?.pendingActions.length ?? 0;
  }

  private requireSession(scope: RealtimeCodriveScopeRequestV1): CodriveSessionRecord {
    const record = this.sessions.get(scopeKey(scope));
    if (!record) {
      throw new RealtimeCodriveError(
        'CODRIVE_SESSION_NOT_FOUND',
        'Co-drive session was not found for this surface scope.',
      );
    }
    return record;
  }

  private toSnapshot(record: CodriveSessionRecord): RealtimeCodriveSessionSnapshot {
    return {
      version: 1,
      conversationId: record.conversationId,
      surfaceSessionId: record.surfaceSessionId,
      status: record.status,
      mode: record.mode,
      speedTier: record.speedTier,
      targetFps: REALTIME_CODRIVE_FPS_BY_TIER[record.speedTier],
      activeGoal: record.activeGoal,
      ...(record.lastSteer ? { lastSteer: { ...record.lastSteer } } : {}),
      queuedSteerCount: record.steerQueue.length,
      ...(record.yieldReason ? { yieldReason: record.yieldReason } : {}),
      pendingSafetyConfirmation: record.pendingSafetyConfirmation,
      tutorAnnotationCount: record.tutorAnnotationCount,
      budget: {
        framesAccepted: record.framesAccepted,
        framesDeduplicated: record.framesDeduplicated,
        framesDroppedPrivacy: record.framesDroppedPrivacy,
        framesDroppedPacing: record.framesDroppedPacing,
        maxFramesPerSession: this.maxFramesPerSession,
        tokensEstimated: record.tokensEstimated,
        maxTokenBudget: this.maxTokenBudget,
        windowFramesBuffered: record.windowFrames.length,
        maxWindowFrames: this.maxWindowFrames,
        zeroRetentionEnforced: true,
      },
      startedAtMs: record.startedAtMs,
      updatedAtMs: record.updatedAtMs,
      ...(record.endedAtMs !== undefined ? { endedAtMs: record.endedAtMs } : {}),
    };
  }
}

let singleton: RealtimeCodriveSessionService | null = null;

export function getRealtimeCodriveSessionService(): RealtimeCodriveSessionService {
  if (!singleton) {
    singleton = new RealtimeCodriveSessionService();
  }
  return singleton;
}
