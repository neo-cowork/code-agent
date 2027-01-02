// ============================================================================
// Real-Time Video-Frame + Voice Co-Driving Engine Contract (ADR-092)
// ============================================================================

export type RealtimeCodriveSpeedTier = 'careful' | 'balanced' | 'fast';

export type RealtimeCodriveMode = 'operate' | 'tutor';

export type RealtimeCodriveStatus =
  | 'idle'
  | 'listening'
  | 'driving'
  | 'tutoring'
  | 'human_control'
  | 'paused'
  | 'stopped';

export type RealtimeCodriveSteerSource = 'voice' | 'text';

export type RealtimeCodriveYieldReason = 'pointer_moved' | 'double_escape' | 'user_click';

export const REALTIME_CODRIVE_FPS_BY_TIER: Record<RealtimeCodriveSpeedTier, number> = {
  careful: 1,
  balanced: 2,
  fast: 4,
};

export const REALTIME_CODRIVE_FRAME_INTERVAL_MS: Record<RealtimeCodriveSpeedTier, number> = {
  careful: 1000,
  balanced: 500,
  fast: 250,
};

export const REALTIME_CODRIVE_DEFAULTS = {
  MAX_WINDOW_FRAMES: 6,
  MAX_FRAMES_PER_SESSION: 360,
  MAX_TOKEN_BUDGET: 120_000,
  TOKENS_PER_FRAME_ESTIMATE: 320,
  MIN_DELTA_SCORE: 0.04,
  MAX_QUEUED_STEERS: 12,
  MAX_UTTERANCE_CHARS: 500,
} as const;

export interface RealtimeCodriveFrameInput {
  capturedAtMs: number;
  contentHash: string;
  deltaScore?: number;
  width?: number;
  height?: number;
  byteSize?: number;
  privateFrame?: boolean;
  contextHint?: string;
  ephemeralPayload?: string;
}

export interface RealtimeCodriveSteerEntry {
  seq: number;
  utterance: string;
  source: RealtimeCodriveSteerSource;
  receivedAtMs: number;
  applied: boolean;
}

export interface RealtimeCodrivePendingAction {
  actionKey: string;
  summary: string;
  irreversible: boolean;
  mutatesState: boolean;
  annotationTarget?: {
    x: number;
    y: number;
    width: number;
    height: number;
    caption: string;
  };
}

export interface RealtimeCodriveActionDecision {
  allowed: boolean;
  routedTo: 'execute' | 'annotation_only' | 'safety_pause' | 'blocked';
  code:
    | 'EXECUTED'
    | 'TUTOR_ANNOTATION_ONLY'
    | 'IRREVERSIBLE_SAFETY_PAUSE'
    | 'HUMAN_CONTROL_ACTIVE'
    | 'SESSION_NOT_DRIVING'
    | 'BUDGET_EXHAUSTED';
}

interface RealtimeCodriveBudgetSnapshot {
  framesAccepted: number;
  framesDeduplicated: number;
  framesDroppedPrivacy: number;
  framesDroppedPacing: number;
  maxFramesPerSession: number;
  tokensEstimated: number;
  maxTokenBudget: number;
  windowFramesBuffered: number;
  maxWindowFrames: number;
  zeroRetentionEnforced: true;
}

export interface RealtimeCodriveSessionSnapshot {
  version: 1;
  conversationId: string;
  surfaceSessionId: string;
  status: RealtimeCodriveStatus;
  mode: RealtimeCodriveMode;
  speedTier: RealtimeCodriveSpeedTier;
  targetFps: number;
  activeGoal: string;
  lastSteer?: RealtimeCodriveSteerEntry;
  queuedSteerCount: number;
  yieldReason?: RealtimeCodriveYieldReason;
  pendingSafetyConfirmation: boolean;
  tutorAnnotationCount: number;
  budget: RealtimeCodriveBudgetSnapshot;
  startedAtMs: number;
  updatedAtMs: number;
  endedAtMs?: number;
}

export interface RealtimeCodriveScopeRequestV1 {
  version: 1;
  conversationId: string;
  surfaceSessionId: string;
}

export interface RealtimeCodriveStartRequestV1 extends RealtimeCodriveScopeRequestV1 {
  goal?: string;
  mode?: RealtimeCodriveMode;
  speedTier?: RealtimeCodriveSpeedTier;
}

export interface RealtimeCodriveSteerRequestV1 extends RealtimeCodriveScopeRequestV1 {
  utterance: string;
  source: RealtimeCodriveSteerSource;
}

export interface RealtimeCodriveYieldRequestV1 extends RealtimeCodriveScopeRequestV1 {
  reason: RealtimeCodriveYieldReason;
}

export interface RealtimeCodriveConfigRequestV1 extends RealtimeCodriveScopeRequestV1 {
  mode?: RealtimeCodriveMode;
  speedTier?: RealtimeCodriveSpeedTier;
}

export interface RealtimeCodriveSnapshotResultV1 {
  version: 1;
  snapshot: RealtimeCodriveSessionSnapshot | null;
}

const VALID_SPEED_TIERS = new Set<string>(['careful', 'balanced', 'fast']);
const VALID_MODES = new Set<string>(['operate', 'tutor']);
const VALID_STATUSES = new Set<string>([
  'idle',
  'listening',
  'driving',
  'tutoring',
  'human_control',
  'paused',
  'stopped',
]);
const VALID_YIELD_REASONS = new Set<string>(['pointer_moved', 'double_escape', 'user_click']);
const VALID_STEER_SOURCES = new Set<string>(['voice', 'text']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isBudgetSnapshot(value: unknown): value is RealtimeCodriveBudgetSnapshot {
  if (!isRecord(value)) return false;
  return isNonNegativeFinite(value.framesAccepted)
    && isNonNegativeFinite(value.framesDeduplicated)
    && isNonNegativeFinite(value.framesDroppedPrivacy)
    && isNonNegativeFinite(value.framesDroppedPacing)
    && isNonNegativeFinite(value.maxFramesPerSession)
    && isNonNegativeFinite(value.tokensEstimated)
    && isNonNegativeFinite(value.maxTokenBudget)
    && isNonNegativeFinite(value.windowFramesBuffered)
    && isNonNegativeFinite(value.maxWindowFrames)
    && value.zeroRetentionEnforced === true;
}

function isSteerEntry(value: unknown): value is RealtimeCodriveSteerEntry {
  if (!isRecord(value)) return false;
  return isNonNegativeFinite(value.seq)
    && typeof value.utterance === 'string'
    && typeof value.source === 'string'
    && VALID_STEER_SOURCES.has(value.source)
    && isNonNegativeFinite(value.receivedAtMs)
    && typeof value.applied === 'boolean';
}

function isRealtimeCodriveSessionSnapshot(
  value: unknown,
): value is RealtimeCodriveSessionSnapshot {
  if (!isRecord(value)) return false;
  if (value.version !== 1) return false;
  if (typeof value.conversationId !== 'string' || !value.conversationId.trim()) return false;
  if (typeof value.surfaceSessionId !== 'string' || !value.surfaceSessionId.trim()) return false;
  if (typeof value.status !== 'string' || !VALID_STATUSES.has(value.status)) return false;
  if (typeof value.mode !== 'string' || !VALID_MODES.has(value.mode)) return false;
  if (typeof value.speedTier !== 'string' || !VALID_SPEED_TIERS.has(value.speedTier)) return false;
  if (!isNonNegativeFinite(value.targetFps)) return false;
  if (typeof value.activeGoal !== 'string') return false;
  if (value.lastSteer !== undefined && !isSteerEntry(value.lastSteer)) return false;
  if (!isNonNegativeFinite(value.queuedSteerCount)) return false;
  if (value.yieldReason !== undefined
    && (typeof value.yieldReason !== 'string' || !VALID_YIELD_REASONS.has(value.yieldReason))) {
    return false;
  }
  if (typeof value.pendingSafetyConfirmation !== 'boolean') return false;
  if (!isNonNegativeFinite(value.tutorAnnotationCount)) return false;
  if (!isBudgetSnapshot(value.budget)) return false;
  if (!isNonNegativeFinite(value.startedAtMs) || !isNonNegativeFinite(value.updatedAtMs)) {
    return false;
  }
  if (value.endedAtMs !== undefined && !isNonNegativeFinite(value.endedAtMs)) return false;
  return true;
}

export function isRealtimeCodriveSnapshotResultV1(
  value: unknown,
): value is RealtimeCodriveSnapshotResultV1 {
  if (!isRecord(value) || value.version !== 1) return false;
  return value.snapshot === null || isRealtimeCodriveSessionSnapshot(value.snapshot);
}
