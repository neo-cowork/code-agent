// ============================================================================
// Video Deterministic Quality Inspector
// ============================================================================
// Beyond ffprobe-only checks (NEO-013 / NEO-060):
//   1. ffprobe stream/container check: decodable video stream, width/height,
//      codec, fps, duration, audio stream metadata.
//   2. ffmpeg keyframe RGB24 sampling (in-memory stdout pipe — zero temp files
//      left on disk!): detects all-black / solid-color output and completely
//      frozen / static frames across multi-second clips.
//   3. Clean degradation when ffprobe/ffmpeg is unavailable, and clean
//      separation of deterministic pass vs optional VLM OCR (NEO-060).
// ============================================================================

import * as fs from 'fs';
import { execFile, execFileSync } from 'child_process';
import { CONVERT_TIMEOUTS } from './ppt/constants';

type VideoQualityIssueKind =
  | 'overflow'
  | 'overlap'
  | 'cramped'
  | 'low_contrast'
  | 'template_residue'
  | 'other';

interface VideoQualityIssue {
  file: string;
  page: number;
  kind: VideoQualityIssueKind;
  description: string;
  severity: 'high' | 'medium' | 'low';
}

interface VideoProbeMetadata {
  width: number;
  height: number;
  codec: string;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
}

export interface VideoQualityCheckResult {
  issues: VideoQualityIssue[];
  metadata?: VideoProbeMetadata;
  framesSampled: number;
  skippedReason?: string;
}

const SAMPLE_WIDTH = 96;
const SAMPLE_HEIGHT = 54;
const SAMPLE_FRAME_BYTES = SAMPLE_WIDTH * SAMPLE_HEIGHT * 3;

function whichBinary(name: string): string | null {
  try {
    const out = execFileSync('which', [name], { encoding: 'utf8' }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function execFileBuffer(
  bin: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, signal },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
  });
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw) return 0;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return Number.isFinite(num) && Number.isFinite(den) && den > 0 ? num / den : 0;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

function isFrameUniform(frame: Buffer): { uniform: boolean; minLuma: number; maxLuma: number } {
  let minLuma = 255;
  let maxLuma = 0;
  for (let i = 0; i + 2 < frame.length; i += 3) {
    const luma = (frame[i] * 77 + frame[i + 1] * 150 + frame[i + 2] * 29) >> 8;
    if (luma < minLuma) minLuma = luma;
    if (luma > maxLuma) maxLuma = luma;
  }
  return { uniform: maxLuma - minLuma < 12, minLuma, maxLuma };
}

function meanAbsDiff(a: Buffer, b: Buffer): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / len;
}

export async function inspectVideoQuality(
  filePath: string,
  options: { signal?: AbortSignal } = {},
): Promise<VideoQualityCheckResult> {
  if (!fs.existsSync(filePath)) {
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: 'Video file does not exist.',
      }],
      framesSampled: 0,
    };
  }

  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: 'Video file is empty (0 bytes); encoding did not complete.',
      }],
      framesSampled: 0,
    };
  }

  const ffprobe = whichBinary('ffprobe');
  if (!ffprobe) {
    return {
      issues: [],
      framesSampled: 0,
      skippedReason: 'ffprobe_unavailable',
    };
  }

  const issues: VideoQualityIssue[] = [];
  let probe: FfprobeOutput;
  try {
    const raw = await execFileBuffer(
      ffprobe,
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
      CONVERT_TIMEOUTS.QLMANAGE,
      options.signal,
    );
    probe = JSON.parse(raw.toString('utf8')) as FfprobeOutput;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: `Video cannot be decoded by ffprobe (corrupt container or invalid encoding): ${msg.slice(0, 140)}`,
      }],
      framesSampled: 0,
    };
  }

  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    return {
      issues: [{
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: 'Video file contains no valid video stream.',
      }],
      framesSampled: 0,
    };
  }

  const width = Number(videoStream.width ?? 0);
  const height = Number(videoStream.height ?? 0);
  const fps = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate);
  const durationSec = Number(videoStream.duration ?? probe.format?.duration ?? 0);
  const codec = String(videoStream.codec_name ?? '');

  const metadata: VideoProbeMetadata = {
    width,
    height,
    codec,
    fps,
    durationSec,
    hasAudio: Boolean(audioStream),
  };

  if (width <= 0 || height <= 0) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `Invalid video resolution (${width}x${height}).`,
    });
  }
  if (!Number.isFinite(durationSec) || durationSec < 0.1) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: `Invalid video duration (${durationSec}s); encoding may have been interrupted.`,
    });
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: 'Invalid video frame rate (0 fps).',
    });
  }

  if (issues.length > 0) {
    return { issues, metadata, framesSampled: 0 };
  }

  const ffmpeg = whichBinary('ffmpeg');
  if (!ffmpeg) {
    return { issues, metadata, framesSampled: 0, skippedReason: 'ffmpeg_unavailable' };
  }

  // Extract 4 keyframes as tiny raw RGB24 frames directly to stdout (no temp files on disk)
  const ratios = durationSec >= 1.5 ? [0.1, 0.35, 0.65, 0.88] : [0.2, 0.8];
  const frames: Buffer[] = [];
  for (const r of ratios) {
    if (options.signal?.aborted) break;
    const ts = Math.max(0, Math.min(durationSec - 0.04, durationSec * r));
    try {
      const buf = await execFileBuffer(
        ffmpeg,
        [
          '-v', 'error',
          '-ss', ts.toFixed(3),
          '-i', filePath,
          '-frames:v', '1',
          '-vf', `scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT}`,
          '-f', 'rawvideo',
          '-pix_fmt', 'rgb24',
          'pipe:1',
        ],
        CONVERT_TIMEOUTS.QLMANAGE,
        options.signal,
      );
      if (buf.length >= SAMPLE_FRAME_BYTES) {
        frames.push(buf.subarray(0, SAMPLE_FRAME_BYTES));
      }
    } catch {
      // Skip individual timestamp seek failure; check collected frames below
    }
  }

  if (frames.length === 0) {
    issues.push({
      file: filePath,
      page: 1,
      kind: 'other',
      severity: 'high',
      description: 'Could not decode any valid keyframes from video; stream may be corrupted.',
    });
    return { issues, metadata, framesSampled: 0 };
  }

  const uniformFlags = frames.map(isFrameUniform);
  if (uniformFlags.every((f) => f.uniform)) {
    const sampleLuma = uniformFlags[0].maxLuma;
    issues.push({
      file: filePath,
      page: 1,
      kind: 'low_contrast',
      severity: 'high',
      description: `All ${frames.length} sampled keyframes are uniform ${sampleLuma < 20 ? 'black' : 'blank'} frames (luma spread < 12) with no rendered content.`,
    });
    return { issues, metadata, framesSampled: frames.length };
  }

  // Multi-second clips must show real frame-to-frame visual change (anti-frozen check)
  if (durationSec >= 1.5 && frames.length >= 2) {
    let maxDiff = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const diff = meanAbsDiff(frames[i - 1], frames[i]);
      if (diff > maxDiff) maxDiff = diff;
    }
    if (maxDiff < 0.4) {
      issues.push({
        file: filePath,
        page: 1,
        kind: 'other',
        severity: 'high',
        description: `Video duration is ${durationSec.toFixed(1)}s, but all ${frames.length} sampled keyframes are static (max frame diff ${maxDiff.toFixed(2)}), indicating a frozen export.`,
      });
    }
  }

  return { issues, metadata, framesSampled: frames.length };
}

/**
 * Extract 1-2 representative PNG keyframes into a caller-managed temp directory
 * (caller must clean up outDir in finally) for optional VLM visual inspection.
 */
export async function extractVideoReviewFrames(
  filePath: string,
  outDir: string,
  durationSec: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const ffmpeg = whichBinary('ffmpeg');
  if (!ffmpeg || !Number.isFinite(durationSec) || durationSec <= 0) return [];
  const timestamps = durationSec >= 2
    ? [durationSec * 0.35, durationSec * 0.85]
    : [durationSec * 0.5];
  const paths: string[] = [];

  for (let i = 0; i < timestamps.length; i += 1) {
    if (signal?.aborted) break;
    const outFile = `${outDir}/video-frame-${i + 1}.png`;
    try {
      await execFileBuffer(
        ffmpeg,
        [
          '-v', 'error',
          '-y',
          '-ss', Math.max(0, timestamps[i]).toFixed(3),
          '-i', filePath,
          '-frames:v', '1',
          outFile,
        ],
        CONVERT_TIMEOUTS.QLMANAGE,
        signal,
      );
      if (fs.existsSync(outFile) && fs.statSync(outFile).size > 0) {
        paths.push(outFile);
      }
    } catch {
      // Ignore single-frame extraction failure
    }
  }
  return paths;
}
