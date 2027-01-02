import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  isComputerInputLockEvent,
  type SurfaceEvidenceCardV1,
  type SurfaceExecutionEventV1,
  type SurfaceSessionStateV1,
  type SurfaceTargetRefV1,
} from '../../../shared/contract/surfaceExecution';
import type {
  SurfaceProofKeyframeV1,
  SurfaceProofReplayManifestV1,
  SurfaceProofReplayRedactionStatusV1,
  SurfaceProofReplayVerificationStateV1,
  SurfaceProofVideoExportResultV1,
} from '../../../shared/contract/surfaceProofReplay';
import { classifyBrowserComputerManualTakeover } from '../../../shared/utils/browserComputerRedaction';
import {
  redactSurfaceExecutionCanaryText,
  redactSurfaceExecutionValue,
} from '../../../shared/utils/surfaceExecutionRedaction';

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_KEYFRAMES = 40;
const DEFAULT_MAX_SESSION_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_SESSIONS = 100;
const FFMPEG_PROBE_TIMEOUT_MS = 5_000;
const FFMPEG_EXPORT_TIMEOUT_MS = 60_000;

const CANARY_PATTERN = /surface(?:[_-](?:secret|redaction))?[_-]canary|canary[_-](?:secret|redaction)/i;
const SENSITIVE_TEXT_PATTERN = /(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer\s+\S+|set-cookie|cookie\s*[:=]|private[_-]?key|one[-_ ]?time[-_ ]?code|verification[-_ ]?code|credit[-_ ]?card|\bcvv\b|\bssn\b|\blogin\b|sign[-_ ]?in|\boauth\b|two[-_ ]?factor|\b2fa\b|\bcaptcha\b|qr[-_ ]?code|扫码|二维码)/i;
const SAFE_DATA_IMAGE_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
const OPAQUE_FRAME_REF_RE = /^surface-frame:\/\/[a-zA-Z0-9._:-]+$/;
const EXTRA_ABSOLUTE_PATH_RE = /(?:\/home\/[^\s"'`]+|[A-Za-z]:\\Users\\[^\s"'`]+)/gi;

const RECORDABLE_PHASES: ReadonlySet<SurfaceExecutionEventV1['phase']> = new Set([
  'observe',
  'act',
  'verify',
  'artifact',
]);

const RECORDABLE_STATUSES: ReadonlySet<SurfaceExecutionEventV1['status']> = new Set([
  'succeeded',
  'failed',
  'ambiguous',
]);

export interface RecordProofKeyframeInput {
  conversationId: string;
  surfaceSessionId: string;
  surface: 'browser' | 'computer';
  capturedAtMs?: number;
  actionLabel: string;
  targetSummary?: string;
  targetUrl?: string;
  sessionState?: SurfaceSessionStateV1;
  privatePage?: boolean;
  redactionStatus?: SurfaceProofReplayRedactionStatusV1;
  verificationState?: SurfaceProofReplayVerificationStateV1;
  previewRef?: string;
  width?: number;
  height?: number;
  bytes?: number;
  contentHash?: string;
  sensitiveHints?: unknown;
}

interface RecordProofKeyframeOutcome {
  recorded: boolean;
  reason?: 'skipped_sensitive' | 'duplicate_frame' | 'invalid_scope';
  keyframe?: SurfaceProofKeyframeV1;
}

interface SessionProofBuffer {
  conversationId: string;
  surfaceSessionId: string;
  surface: 'browser' | 'computer';
  startedAtMs: number;
  endedAtMs: number;
  updatedAtMs: number;
  totalCapturedSteps: number;
  skippedSensitiveCount: number;
  dedupedCount: number;
  totalBytes: number;
  keyframes: SurfaceProofKeyframeV1[];
}

interface SurfaceProofRecorderOptions {
  maxKeyframes?: number;
  maxSessionBytes?: number;
  maxSessions?: number;
  now?: () => number;
}

export interface ExportTimelapseVideoOptions {
  conversationId: string;
  surfaceSessionId: string;
  format?: 'mp4' | 'webm';
  fps?: number;
  outputDir?: string;
  ffmpegAvailable?: () => Promise<boolean>;
  compileWithFfmpeg?: (input: {
    manifest: SurfaceProofReplayManifestV1;
    frameFiles: string[];
    outputPath: string;
    format: 'mp4' | 'webm';
    fps: number;
  }) => Promise<void>;
}

function sha256Prefix(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function extensionForMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'png';
}

function sanitizeLabel(value: string, fallback: string, maxLength = 140): { text: string; redacted: boolean } {
  const redactedBase = redactSurfaceExecutionValue(value);
  const raw = typeof redactedBase === 'string' ? redactedBase : fallback;
  const cleaned = redactSurfaceExecutionCanaryText(raw)
    .replace(EXTRA_ABSOLUTE_PATH_RE, '[redacted-path]')
    .replace(/\s+/g, ' ')
    .trim();
  const safe = cleaned || fallback;
  const clipped = safe.length > maxLength ? `${safe.slice(0, maxLength - 1)}…` : safe;
  return { text: clipped, redacted: clipped !== value.trim() && safe.includes('[redacted') };
}

function flattenHintText(value: unknown, depth = 0, visited = new Set<object>()): string[] {
  if (depth > 5 || value === null || value === undefined) return [];
  if (typeof value === 'string') {
    if (SAFE_DATA_IMAGE_RE.test(value)) return [];
    return [value];
  }
  if (typeof value === 'number' || typeof value === 'boolean') return [];
  if (typeof value !== 'object') return [];
  if (visited.has(value)) return [];
  visited.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 60).flatMap((item) => flattenHintText(item, depth + 1, visited));
  }
  const parts: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
    parts.push(key);
    parts.push(...flattenHintText(child, depth + 1, visited));
  }
  return parts;
}

function safeTargetSummary(target: SurfaceTargetRefV1 | undefined): string {
  if (!target) return '';
  if (target.kind === 'browser') {
    let host = '';
    if (target.origin) {
      try {
        const parsed = new URL(target.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          host = parsed.hostname;
        }
      } catch {
        host = '';
      }
    }
    return [target.title || '', host].filter(Boolean).join(' · ');
  }
  return [target.appName || '', target.title || '']
    .filter((part, index, list) => part && list.indexOf(part) === index)
    .join(' · ');
}

function pickCleanScreenshot(evidence: readonly SurfaceEvidenceCardV1[] | undefined): SurfaceEvidenceCardV1 | undefined {
  if (!evidence) return undefined;
  for (let index = evidence.length - 1; index >= 0; index -= 1) {
    const card = evidence[index];
    if (
      card.kind === 'screenshot'
      && card.redactionStatus === 'clean'
      && card.inspection.captureState === 'captured'
      && card.assetRef
      && (OPAQUE_FRAME_REF_RE.test(card.assetRef) || SAFE_DATA_IMAGE_RE.test(card.assetRef))
    ) {
      return card;
    }
  }
  return undefined;
}

function eventVerificationState(
  event: SurfaceExecutionEventV1,
  evidence: readonly SurfaceEvidenceCardV1[] | undefined,
): SurfaceProofReplayVerificationStateV1 {
  if (
    event.status === 'failed'
    || event.observation?.verdict === 'fail'
    || evidence?.some((card) => card.inspection.verificationState === 'rejected')
  ) {
    return 'failed';
  }
  if (
    event.observation?.verdict === 'pass'
    || evidence?.some((card) => card.inspection.verificationState === 'verified')
  ) {
    return 'verified';
  }
  return 'captured';
}

function isSensitiveInput(input: RecordProofKeyframeInput): boolean {
  if (
    input.privatePage === true
    || input.sessionState === 'waiting_human'
    || input.redactionStatus === 'blocked'
  ) {
    return true;
  }
  const combined = [
    input.actionLabel,
    input.targetSummary || '',
    input.targetUrl || '',
    ...flattenHintText(input.sensitiveHints),
  ].join(' ');
  if (!combined.trim()) return false;
  if (CANARY_PATTERN.test(combined)) return true;
  if (SENSITIVE_TEXT_PATTERN.test(combined)) return true;
  return Boolean(classifyBrowserComputerManualTakeover(input.targetUrl || input.targetSummary || ''));
}

async function probeFfmpeg(): Promise<boolean> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: FFMPEG_PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

export class SurfaceProofRecorderService {
  private readonly sessions = new Map<string, SessionProofBuffer>();
  private readonly maxKeyframes: number;
  private readonly maxSessionBytes: number;
  private readonly maxSessions: number;
  private readonly now: () => number;

  constructor(options: SurfaceProofRecorderOptions = {}) {
    this.maxKeyframes = Math.max(1, options.maxKeyframes ?? DEFAULT_MAX_KEYFRAMES);
    this.maxSessionBytes = Math.max(1, options.maxSessionBytes ?? DEFAULT_MAX_SESSION_BYTES);
    this.maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_SESSIONS);
    this.now = options.now ?? Date.now;
  }

  recordKeyframe(input: RecordProofKeyframeInput): RecordProofKeyframeOutcome {
    const conversationId = input.conversationId.trim();
    const surfaceSessionId = input.surfaceSessionId.trim();
    if (!conversationId || !surfaceSessionId) {
      return { recorded: false, reason: 'invalid_scope' };
    }
    const timestamp = Number.isFinite(input.capturedAtMs) ? (input.capturedAtMs as number) : this.now();
    const buffer = this.ensureBuffer(conversationId, surfaceSessionId, input.surface, timestamp);
    buffer.endedAtMs = Math.max(buffer.endedAtMs, timestamp);
    buffer.updatedAtMs = this.now();

    if (isSensitiveInput(input)) {
      buffer.skippedSensitiveCount += 1;
      return { recorded: false, reason: 'skipped_sensitive' };
    }

    const actionClean = sanitizeLabel(input.actionLabel, input.surface === 'browser' ? 'Browser step' : 'Computer step', 120);
    const targetClean = sanitizeLabel(input.targetSummary || '', '', 140);
    const verificationState: SurfaceProofReplayVerificationStateV1 = input.verificationState ?? 'captured';

    let previewRef: string | undefined;
    let bytes = 0;
    let redactionStatus: SurfaceProofReplayRedactionStatusV1 = input.redactionStatus === 'redacted'
      || actionClean.redacted
      || targetClean.redacted
      ? 'redacted'
      : 'clean';

    if (typeof input.previewRef === 'string') {
      const dataMatch = SAFE_DATA_IMAGE_RE.exec(input.previewRef);
      if (dataMatch) {
        const estimated = estimateBase64Bytes(dataMatch[2]);
        if (estimated <= this.maxSessionBytes) {
          previewRef = input.previewRef;
          bytes = estimated;
        } else {
          redactionStatus = 'redacted';
        }
      } else if (OPAQUE_FRAME_REF_RE.test(input.previewRef)) {
        const hintedBytes = Number.isFinite(input.bytes) && (input.bytes as number) >= 0
          ? Math.floor(input.bytes as number)
          : 0;
        if (hintedBytes <= this.maxSessionBytes) {
          previewRef = input.previewRef;
          bytes = hintedBytes;
        } else {
          redactionStatus = 'redacted';
        }
      } else if (input.previewRef.trim().length > 0) {
        redactionStatus = 'redacted';
      }
    }

    const contentHash = input.contentHash?.trim()
      || sha256Prefix(previewRef ?? `${actionClean.text}|${targetClean.text}|${verificationState}`);

    const previous = buffer.keyframes[buffer.keyframes.length - 1];
    if (previous?.contentHash === contentHash && previous.verificationState === verificationState) {
      buffer.dedupedCount += 1;
      return { recorded: false, reason: 'duplicate_frame' };
    }

    const stepIndex = buffer.totalCapturedSteps;
    buffer.totalCapturedSteps += 1;
    const keyframe: SurfaceProofKeyframeV1 = {
      stepIndex,
      frameId: `proof-frame-${stepIndex + 1}`,
      capturedAtMs: timestamp,
      elapsedMs: Math.max(0, timestamp - buffer.startedAtMs),
      actionLabel: actionClean.text,
      targetSummary: targetClean.text,
      verificationState,
      redactionStatus,
      ...(previewRef ? { previewRef } : {}),
      ...(Number.isSafeInteger(input.width) && (input.width as number) > 0 ? { width: input.width } : {}),
      ...(Number.isSafeInteger(input.height) && (input.height as number) > 0 ? { height: input.height } : {}),
      bytes,
      contentHash,
    };

    buffer.keyframes.push(keyframe);
    buffer.totalBytes += bytes;
    this.enforceBufferBudget(buffer);

    return { recorded: true, keyframe: { ...keyframe } };
  }

  recordEvent(event: SurfaceExecutionEventV1): RecordProofKeyframeOutcome | null {
    if (!event.conversationId || isComputerInputLockEvent(event)) return null;

    if (event.sessionState === 'waiting_human' || event.phase === 'human') {
      return this.recordKeyframe({
        conversationId: event.conversationId,
        surfaceSessionId: event.sessionId,
        surface: event.surface,
        capturedAtMs: event.completedAt ?? event.startedAt,
        actionLabel: event.operation?.action || event.phase,
        targetSummary: safeTargetSummary(event.target),
        sessionState: 'waiting_human',
      });
    }

    if (!RECORDABLE_PHASES.has(event.phase) || !RECORDABLE_STATUSES.has(event.status)) {
      return null;
    }

    const evidence = event.evidence;
    const blocked = evidence?.some((card) => card.redactionStatus === 'blocked') ?? false;
    const screenshot = blocked ? undefined : pickCleanScreenshot(evidence);
    const targetUrl = event.target?.kind === 'browser' ? event.target.origin : undefined;

    return this.recordKeyframe({
      conversationId: event.conversationId,
      surfaceSessionId: event.sessionId,
      surface: event.surface,
      capturedAtMs: event.completedAt ?? event.startedAt,
      actionLabel: event.operation?.action || event.userSummary || event.phase,
      targetSummary: safeTargetSummary(event.target),
      targetUrl,
      sessionState: event.sessionState,
      redactionStatus: blocked ? 'blocked' : screenshot?.redactionStatus ?? 'clean',
      verificationState: eventVerificationState(event, evidence),
      ...(screenshot?.assetRef ? { previewRef: screenshot.assetRef } : {}),
      ...(screenshot?.captureContext?.viewport
        ? {
            width: screenshot.captureContext.viewport.width,
            height: screenshot.captureContext.viewport.height,
          }
        : {}),
      sensitiveHints: {
        userSummary: event.userSummary,
        findings: event.observation?.findings,
      },
    });
  }

  getManifest(conversationId: string, surfaceSessionId: string): SurfaceProofReplayManifestV1 | null {
    const buffer = this.sessions.get(surfaceSessionId);
    if (buffer?.conversationId !== conversationId) return null;
    return {
      version: 1,
      conversationId: buffer.conversationId,
      surfaceSessionId: buffer.surfaceSessionId,
      surface: buffer.surface,
      startedAtMs: buffer.startedAtMs,
      endedAtMs: buffer.endedAtMs,
      totalDurationMs: Math.max(0, buffer.endedAtMs - buffer.startedAtMs),
      totalCapturedSteps: buffer.totalCapturedSteps,
      skippedSensitiveCount: buffer.skippedSensitiveCount,
      dedupedCount: buffer.dedupedCount,
      keyframes: buffer.keyframes.map((frame) => ({ ...frame })),
    };
  }

  clearSession(surfaceSessionId: string): void {
    this.sessions.delete(surfaceSessionId);
  }

  async exportTimelapseVideo(options: ExportTimelapseVideoOptions): Promise<SurfaceProofVideoExportResultV1> {
    const manifest = this.getManifest(options.conversationId, options.surfaceSessionId);
    const dataFrames = manifest?.keyframes.filter(
      (frame) => frame.redactionStatus === 'clean' && typeof frame.previewRef === 'string' && SAFE_DATA_IMAGE_RE.test(frame.previewRef),
    ) ?? [];
    if (!manifest || dataFrames.length === 0) {
      return { ok: false, code: 'NO_FRAMES' };
    }

    const available = await (options.ffmpegAvailable ?? probeFfmpeg)();
    if (!available) {
      return { ok: false, code: 'FFMPEG_UNAVAILABLE' };
    }

    const format = options.format ?? 'mp4';
    const fps = Math.max(1, Math.min(30, Math.floor(options.fps ?? 2)));
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-proof-replay-'));
    const targetDir = options.outputDir ?? os.tmpdir();
    const outputPath = path.join(targetDir, `proof-${Date.now()}.${format}`);

    try {
      const frameFiles: string[] = [];
      for (let index = 0; index < dataFrames.length; index += 1) {
        const frame = dataFrames[index];
        const match = SAFE_DATA_IMAGE_RE.exec(frame.previewRef || '');
        if (!match) continue;
        const ext = extensionForMime(match[1]);
        const filePath = path.join(tempDir, `frame-${String(index).padStart(4, '0')}.${ext}`);
        await fs.writeFile(filePath, Buffer.from(match[2], 'base64'));
        frameFiles.push(filePath);
      }

      if (frameFiles.length === 0) {
        return { ok: false, code: 'NO_FRAMES' };
      }

      if (options.compileWithFfmpeg) {
        await options.compileWithFfmpeg({ manifest, frameFiles, outputPath, format, fps });
      } else {
        const listPath = path.join(tempDir, 'frames.txt');
        const perFrameSec = (1 / fps).toFixed(3);
        const listLines = frameFiles.flatMap((filePath) => [
          `file '${filePath.replace(/'/g, "'\\''")}'`,
          `duration ${perFrameSec}`,
        ]);
        listLines.push(`file '${frameFiles[frameFiles.length - 1].replace(/'/g, "'\\''")}'`);
        await fs.writeFile(listPath, `${listLines.join('\n')}\n`, 'utf8');
        const codecArgs = format === 'webm'
          ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p']
          : ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
        await execFileAsync(
          'ffmpeg',
          ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, ...codecArgs, outputPath],
          { timeout: FFMPEG_EXPORT_TIMEOUT_MS },
        );
      }

      return {
        ok: true,
        format,
        outputRef: path.basename(outputPath),
        frameCount: frameFiles.length,
        durationMs: manifest.totalDurationMs,
      };
    } catch {
      return { ok: false, code: 'EXPORT_FAILED' };
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private ensureBuffer(
    conversationId: string,
    surfaceSessionId: string,
    surface: 'browser' | 'computer',
    timestamp: number,
  ): SessionProofBuffer {
    const existing = this.sessions.get(surfaceSessionId);
    if (existing?.conversationId === conversationId) {
      return existing;
    }
    this.evictSessionsIfNeeded();
    const created: SessionProofBuffer = {
      conversationId,
      surfaceSessionId,
      surface,
      startedAtMs: timestamp,
      endedAtMs: timestamp,
      updatedAtMs: this.now(),
      totalCapturedSteps: 0,
      skippedSensitiveCount: 0,
      dedupedCount: 0,
      totalBytes: 0,
      keyframes: [],
    };
    this.sessions.set(surfaceSessionId, created);
    return created;
  }

  private enforceBufferBudget(buffer: SessionProofBuffer): void {
    while (
      buffer.keyframes.length > this.maxKeyframes
      || (buffer.keyframes.length > 1 && buffer.totalBytes > this.maxSessionBytes)
    ) {
      const evicted = buffer.keyframes.shift();
      if (!evicted) break;
      buffer.totalBytes = Math.max(0, buffer.totalBytes - evicted.bytes);
    }
  }

  private evictSessionsIfNeeded(): void {
    while (this.sessions.size >= this.maxSessions) {
      let oldestId: string | undefined;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [id, buffer] of this.sessions.entries()) {
        if (buffer.updatedAtMs < oldestAt) {
          oldestAt = buffer.updatedAtMs;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.sessions.delete(oldestId);
    }
  }
}
