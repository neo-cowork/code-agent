export type SurfaceProofReplayRedactionStatusV1 = 'clean' | 'redacted' | 'blocked';

export type SurfaceProofReplayVerificationStateV1 = 'captured' | 'verified' | 'failed';

export interface SurfaceProofKeyframeV1 {
  stepIndex: number;
  frameId: string;
  capturedAtMs: number;
  elapsedMs: number;
  actionLabel: string;
  targetSummary: string;
  verificationState: SurfaceProofReplayVerificationStateV1;
  redactionStatus: SurfaceProofReplayRedactionStatusV1;
  /** Safe image data URL or opaque surface-frame:// ref; omitted when redacted or unavailable. */
  previewRef?: string;
  width?: number;
  height?: number;
  /** Approximate encoded byte size accounted against the session byte budget. */
  bytes: number;
  /** SHA-256 hex prefix used for consecutive duplicate frame thinning. */
  contentHash?: string;
}

export interface SurfaceProofReplayManifestV1 {
  version: 1;
  conversationId: string;
  surfaceSessionId: string;
  surface: 'browser' | 'computer';
  startedAtMs: number;
  endedAtMs: number;
  totalDurationMs: number;
  totalCapturedSteps: number;
  skippedSensitiveCount: number;
  dedupedCount: number;
  keyframes: SurfaceProofKeyframeV1[];
}

export interface SurfaceProofReplayRequestV1 {
  version: 1;
  conversationId: string;
  surfaceSessionId: string;
}

export type SurfaceProofVideoExportResultV1 =
  | {
      ok: true;
      format: 'mp4' | 'webm';
      outputRef: string;
      frameCount: number;
      durationMs: number;
    }
  | {
      ok: false;
      code: 'FFMPEG_UNAVAILABLE' | 'NO_FRAMES' | 'EXPORT_FAILED';
    };

const VALID_REDACTION_STATUSES: ReadonlySet<string> = new Set(['clean', 'redacted', 'blocked']);
const VALID_VERIFICATION_STATES: ReadonlySet<string> = new Set(['captured', 'verified', 'failed']);
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const OPAQUE_FRAME_REF_RE = /^surface-frame:\/\/[a-zA-Z0-9._:-]+$/;

function isSafePreviewRef(value: unknown): value is string {
  return typeof value === 'string' && (SAFE_DATA_IMAGE_RE.test(value) || OPAQUE_FRAME_REF_RE.test(value));
}

function isSurfaceProofKeyframeV1(value: unknown): value is SurfaceProofKeyframeV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const frame = value as Partial<SurfaceProofKeyframeV1>;
  return Number.isSafeInteger(frame.stepIndex) && (frame.stepIndex as number) >= 0
    && typeof frame.frameId === 'string' && frame.frameId.length > 0
    && typeof frame.capturedAtMs === 'number' && Number.isFinite(frame.capturedAtMs)
    && typeof frame.elapsedMs === 'number' && Number.isFinite(frame.elapsedMs) && frame.elapsedMs >= 0
    && typeof frame.actionLabel === 'string'
    && typeof frame.targetSummary === 'string'
    && typeof frame.verificationState === 'string' && VALID_VERIFICATION_STATES.has(frame.verificationState)
    && typeof frame.redactionStatus === 'string' && VALID_REDACTION_STATUSES.has(frame.redactionStatus)
    && (frame.previewRef === undefined || isSafePreviewRef(frame.previewRef))
    && (frame.width === undefined || (Number.isSafeInteger(frame.width) && (frame.width as number) > 0))
    && (frame.height === undefined || (Number.isSafeInteger(frame.height) && (frame.height as number) > 0))
    && typeof frame.bytes === 'number' && Number.isFinite(frame.bytes) && frame.bytes >= 0
    && (frame.contentHash === undefined || typeof frame.contentHash === 'string');
}

export function isSurfaceProofReplayManifestV1(value: unknown): value is SurfaceProofReplayManifestV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const manifest = value as Partial<SurfaceProofReplayManifestV1>;
  return manifest.version === 1
    && typeof manifest.conversationId === 'string' && manifest.conversationId.length > 0
    && typeof manifest.surfaceSessionId === 'string' && manifest.surfaceSessionId.length > 0
    && (manifest.surface === 'browser' || manifest.surface === 'computer')
    && typeof manifest.startedAtMs === 'number' && Number.isFinite(manifest.startedAtMs)
    && typeof manifest.endedAtMs === 'number' && Number.isFinite(manifest.endedAtMs)
    && typeof manifest.totalDurationMs === 'number' && Number.isFinite(manifest.totalDurationMs) && manifest.totalDurationMs >= 0
    && Number.isSafeInteger(manifest.totalCapturedSteps) && (manifest.totalCapturedSteps as number) >= 0
    && Number.isSafeInteger(manifest.skippedSensitiveCount) && (manifest.skippedSensitiveCount as number) >= 0
    && Number.isSafeInteger(manifest.dedupedCount) && (manifest.dedupedCount as number) >= 0
    && Array.isArray(manifest.keyframes)
    && manifest.keyframes.every(isSurfaceProofKeyframeV1);
}
