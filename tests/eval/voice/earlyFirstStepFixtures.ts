import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VOICE_TURN_DETECTION_DEFAULT,
  VOICE_UPSTREAM_SAMPLE_RATE,
} from '../../../src/shared/constants/voice';

export const EARLY_FIRST_STEP_SPLICE_MS = 450;
export const EARLY_FIRST_STEP_SPLICE_SAMPLES =
  (VOICE_UPSTREAM_SAMPLE_RATE * EARLY_FIRST_STEP_SPLICE_MS) / 1000;
export const EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD = 100;
export const EARLY_FIRST_STEP_SERVER_VAD_SILENCE_MS =
  VOICE_TURN_DETECTION_DEFAULT?.type === 'server_vad'
    ? (VOICE_TURN_DETECTION_DEFAULT.silenceDurationMs ?? 1000)
    : 1000;

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const EARLY_FIRST_STEP_FIXTURES_DIR = path.join(CURRENT_DIR, 'fixtures');
export const EARLY_FIRST_STEP_AUDIO_DIR = path.join(EARLY_FIRST_STEP_FIXTURES_DIR, 'audio');
export const EARLY_FIRST_STEP_MANIFEST_PATH = path.join(
  EARLY_FIRST_STEP_FIXTURES_DIR,
  'earlyFirstStep.json',
);

const WAV_HEADER_BYTES = 44;
const PCM_AUDIO_FORMAT = 1;
const MONO_CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
const MIN_SPOKEN_RMS = 900;
const MAX_SILENCE_RMS = 35;

export interface EarlyFirstStepSegmentMeta {
  transcript: string;
  stimulusText: string;
  pronunciationNote?: string;
  sampleCount: number;
  byteLength: number;
  durationMs: number;
}

export interface EarlyFirstStepOffsets {
  firstSpeechSamples: number;
  firstSpeechMs: number;
  targetEndSamples: number;
  targetEndMs: number;
  pauseStartSamples: number;
  pauseStartMs: number;
  spliceStartSamples: number;
  spliceStartMs: number;
  spliceEndSamples: number;
  spliceEndMs: number;
  pauseEndSamples: number;
  pauseEndMs: number;
  correctionStartSamples: number | null;
  correctionStartMs: number | null;
  speechEndSamples: number;
  speechEndMs: number;
  leadingSilenceSamples: number;
  leadingSilenceMs: number;
  trailingSilenceSamples: number;
  trailingSilenceMs: number;
  spliceSilenceSamples: number;
  spliceSilenceMs: number;
  actualPauseSamples: number;
  actualPauseMs: number;
  voiceAddedPauseSamples: number;
  voiceAddedPauseMs: number;
}

export interface EarlyFirstStepTargetSurvival {
  openVerbSpeechEndMs: number;
  firstTargetWordSpeechEndMs: number | null;
  fullPrefixSpeechEndMs: number;
  targetSpeechDurationMs: number;
  secondTargetWordDurationMs: number | null;
  verifiedWords: string[];
}

export interface EarlyFirstStepClip {
  id: string;
  file: string;
  kind: 'app' | 'web';
  hasCorrection: boolean;
  expectedEarlyTarget: string;
  targetWords: string[];
  expectedAfterSuffix: 'follow_open_request' | 'stop_further_actions_on_correction';
  expectedBehaviorSummary: string;
  scriptWithSplice: string;
  transcript: string;
  segments: {
    prefix: EarlyFirstStepSegmentMeta;
    splice: {
      sampleCount: number;
      byteLength: number;
      durationMs: number;
    };
    continuation: EarlyFirstStepSegmentMeta;
  };
  sha256: string;
  byteLength: number;
  totalSamples: number;
  containerDurationMs: number;
  offsets: EarlyFirstStepOffsets;
  targetSurvival: EarlyFirstStepTargetSurvival;
}

export interface EarlyFirstStepManifest {
  schemaVersion: 1;
  about: string;
  format: {
    encoding: 'pcm_s16le';
    sampleRateHz: number;
    channels: 1;
    bitsPerSample: 16;
    bytesPerSample: 2;
    bytesPerSecond: number;
  };
  provenance: {
    generatorScript: string;
    ttsEngine: string;
    voice: string;
    voiceLocale: string;
    converter: string;
    stitching: {
      method: string;
      spliceSilenceMs: number;
      spliceSilenceSamples: number;
      spliceSilenceBytes: number;
      serverVadReferenceSilenceDurationMs: number;
      pauseDesignNote: string;
    };
    waveformMeasurement: {
      speechAmplitudeThreshold: number;
      description: string;
    };
    commands: {
      synthesizeAndMeasure: string;
      perSegmentTtsTemplate: string;
      perSegmentConvertTemplate: string;
      stitchFormula: string;
      wrapWavForFakeMic: string;
    };
    domainPronunciationNote: string;
  };
  playbackRecipe: {
    sampleRateHz: number;
    channels: 1;
    bitsPerSample: 16;
    frameDurationMs: number;
    frameSamples: number;
    frameBytes: number;
    pacingRule: string;
    sameBytesRequirement: string;
    wavWrapperCommand: string;
    fakeMicChromiumFlags: string[];
    wavContainerNote: string;
  };
  clips: EarlyFirstStepClip[];
}

function samplesToMs(samples: number, sampleRateHz: number): number {
  return Number(((samples * 1000) / sampleRateHz).toFixed(4));
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function readSampleInt16LE(pcm: Buffer, sampleIndex: number): number {
  return pcm.readInt16LE(sampleIndex * BYTES_PER_SAMPLE);
}

export function computePcm16Rms(
  pcm: Buffer,
  startSample: number,
  endSample: number,
): number {
  if (endSample <= startSample) return 0;
  let sumSquares = 0;
  for (let i = startSample; i < endSample; i += 1) {
    const sample = readSampleInt16LE(pcm, i);
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / (endSample - startSample));
}

function findActiveSampleBounds(
  pcm: Buffer,
  amplitudeThreshold: number,
): { firstActive: number; lastActive: number } {
  const sampleCount = pcm.length / BYTES_PER_SAMPLE;
  let firstActive = -1;
  let lastActive = -1;
  for (let i = 0; i < sampleCount; i += 1) {
    if (Math.abs(readSampleInt16LE(pcm, i)) >= amplitudeThreshold) {
      if (firstActive === -1) firstActive = i;
      lastActive = i;
    }
  }
  if (firstActive === -1 || lastActive === -1) {
    throw new Error(`No samples reached amplitude threshold ${amplitudeThreshold}`);
  }
  return { firstActive, lastActive };
}

/**
 * Wrap raw signed 16-bit little-endian mono PCM bytes in a canonical 44-byte
 * RIFF/WAVE header without altering a single PCM sample byte.
 *
 * Chromium's `--use-file-for-fake-audio-capture` requires a canonical 44-byte
 * `fmt ` + `data` RIFF header (`audioFormat = 1`) and rejects `afconvert`'s
 * `FLLR`-padded WAVE layout.
 */
export function wrapPcm16LeMonoAsWav(
  pcm: Buffer,
  sampleRateHz: number = VOICE_UPSTREAM_SAMPLE_RATE,
): Buffer {
  if (pcm.length === 0 || pcm.length % BYTES_PER_SAMPLE !== 0) {
    throw new Error(`PCM byte length must be a positive multiple of 2, got ${pcm.length}`);
  }
  if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 0) {
    throw new Error(`Invalid sampleRateHz: ${sampleRateHz}`);
  }
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  const blockAlign = MONO_CHANNELS * BYTES_PER_SAMPLE;
  const byteRate = sampleRateHz * blockAlign;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(PCM_AUDIO_FORMAT, 20);
  header.writeUInt16LE(MONO_CHANNELS, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Parse a RIFF/WAVE container (including `afconvert` WAVE files that insert
 * `FLLR` padding chunks) and extract the lossless `pcm_s16le` mono payload.
 */
export function unwrapWavToPcm16LeMono(wav: Buffer): {
  sampleRateHz: number;
  channels: number;
  bitsPerSample: number;
  byteRate: number;
  blockAlign: number;
  pcm: Buffer;
} {
  if (wav.length < WAV_HEADER_BYTES) {
    throw new Error(`WAV buffer too short (${wav.length} bytes)`);
  }
  if (wav.subarray(0, 4).toString('ascii') !== 'RIFF' || wav.subarray(8, 12).toString('ascii') !== 'WAVE') {
    throw new Error('Invalid RIFF/WAVE magic header');
  }
  const riffSize = wav.readUInt32LE(4);
  if (riffSize + 8 > wav.length) {
    throw new Error(`RIFF size ${riffSize} exceeds buffer length ${wav.length}`);
  }

  let offset = 12;
  let fmt:
    | {
        audioFormat: number;
        channels: number;
        sampleRateHz: number;
        byteRate: number;
        blockAlign: number;
        bitsPerSample: number;
      }
    | undefined;
  let dataChunk: Buffer | undefined;

  while (offset + 8 <= riffSize + 8) {
    const chunkId = wav.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = wav.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > wav.length) {
      throw new Error(`Chunk ${chunkId} (${chunkSize} bytes) exceeds WAV length ${wav.length}`);
    }
    if (chunkId === 'fmt ') {
      if (chunkSize < 16) {
        throw new Error(`fmt chunk too small: ${chunkSize}`);
      }
      fmt = {
        audioFormat: wav.readUInt16LE(chunkStart),
        channels: wav.readUInt16LE(chunkStart + 2),
        sampleRateHz: wav.readUInt32LE(chunkStart + 4),
        byteRate: wav.readUInt32LE(chunkStart + 8),
        blockAlign: wav.readUInt16LE(chunkStart + 12),
        bitsPerSample: wav.readUInt16LE(chunkStart + 14),
      };
    } else if (chunkId === 'data') {
      dataChunk = Buffer.from(wav.subarray(chunkStart, chunkEnd));
    }
    offset = chunkEnd + (chunkSize % 2);
  }

  if (!fmt) {
    throw new Error('WAV missing fmt chunk');
  }
  if (fmt.audioFormat !== PCM_AUDIO_FORMAT) {
    throw new Error(`Unsupported WAV audioFormat ${fmt.audioFormat}, expected linear PCM (1)`);
  }
  if (fmt.channels !== MONO_CHANNELS || fmt.bitsPerSample !== BITS_PER_SAMPLE) {
    throw new Error(
      `Expected mono 16-bit PCM WAV, got channels=${fmt.channels} bitsPerSample=${fmt.bitsPerSample}`,
    );
  }
  if (!dataChunk || dataChunk.length === 0 || dataChunk.length % BYTES_PER_SAMPLE !== 0) {
    throw new Error('WAV missing valid even-byte PCM data chunk');
  }
  return {
    sampleRateHz: fmt.sampleRateHz,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    byteRate: fmt.byteRate,
    blockAlign: fmt.blockAlign,
    pcm: dataChunk,
  };
}

export function loadEarlyFirstStepManifest(
  manifestPath: string = EARLY_FIRST_STEP_MANIFEST_PATH,
): EarlyFirstStepManifest {
  const raw = fs.readFileSync(manifestPath, 'utf8');
  return JSON.parse(raw) as EarlyFirstStepManifest;
}

export function wrapEarlyFirstStepFixturesAsWav(
  outDir: string,
  manifestPath: string = EARLY_FIRST_STEP_MANIFEST_PATH,
  audioDir: string = EARLY_FIRST_STEP_AUDIO_DIR,
): Array<{ id: string; pcmPath: string; wavPath: string; sha256: string; pcmBytes: number; wavBytes: number }> {
  const manifest = loadEarlyFirstStepManifest(manifestPath);
  fs.mkdirSync(outDir, { recursive: true });
  return manifest.clips.map((clip) => {
    const pcmPath = path.join(audioDir, clip.file);
    const pcm = fs.readFileSync(pcmPath);
    const actualSha = sha256Hex(pcm);
    if (actualSha !== clip.sha256) {
      throw new Error(`${clip.file}: PCM SHA-256 mismatch (expected ${clip.sha256}, got ${actualSha})`);
    }
    const wav = wrapPcm16LeMonoAsWav(pcm, manifest.format.sampleRateHz);
    const unwrapped = unwrapWavToPcm16LeMono(wav);
    if (!unwrapped.pcm.equals(pcm)) {
      throw new Error(`${clip.file}: WAV round-trip altered PCM bytes`);
    }
    const wavPath = path.join(outDir, `${clip.id}.wav`);
    fs.writeFileSync(wavPath, wav);
    return {
      id: clip.id,
      pcmPath,
      wavPath,
      sha256: actualSha,
      pcmBytes: pcm.length,
      wavBytes: wav.length,
    };
  });
}

function assertCheck(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function assertBoundedSample(label: string, value: number, totalSamples: number): void {
  assertCheck(
    Number.isInteger(value) && value >= 0 && value <= totalSamples,
    `${label} (${value}) must be an integer sample offset within [0, ${totalSamples}]`,
  );
}

function assertDerivedMs(label: string, samples: number, recordedMs: number, sampleRateHz: number): void {
  const expectedMs = samplesToMs(samples, sampleRateHz);
  assertCheck(
    Math.abs(recordedMs - expectedMs) <= 0.0001,
    `${label} (${recordedMs} ms) does not match sample offset ${samples} (${expectedMs} ms)`,
  );
}

export function validateEarlyFirstStepManifest(
  manifest: EarlyFirstStepManifest,
  audioDir: string = EARLY_FIRST_STEP_AUDIO_DIR,
): void {
  const { format, provenance } = manifest;
  assertCheck(manifest.schemaVersion === 1, `Unsupported earlyFirstStep schemaVersion: ${String(manifest.schemaVersion)}`);
  assertCheck(
    format.encoding === 'pcm_s16le' &&
      format.sampleRateHz === VOICE_UPSTREAM_SAMPLE_RATE &&
      format.channels === 1 &&
      format.bitsPerSample === 16 &&
      format.bytesPerSample === 2 &&
      format.bytesPerSecond === VOICE_UPSTREAM_SAMPLE_RATE * 2,
    `Format mismatch in earlyFirstStep manifest: ${JSON.stringify(format)}`,
  );
  assertCheck(manifest.clips.length === 4, `Expected 4 clips in earlyFirstStep manifest, got ${manifest.clips.length}`);

  const appClips = manifest.clips.filter((c) => c.kind === 'app');
  const webClips = manifest.clips.filter((c) => c.kind === 'web');
  assertCheck(
    appClips.length === 2 && webClips.length === 2,
    `Expected 2 app and 2 web clips, got app=${appClips.length} web=${webClips.length}`,
  );
  assertCheck(
    manifest.clips.filter((c) => c.hasCorrection).length >= 2,
    'Expected at least 2 correction clips',
  );

  const threshold = provenance.waveformMeasurement.speechAmplitudeThreshold;
  const seenFiles = new Set<string>();

  for (const clip of manifest.clips) {
    assertCheck(!seenFiles.has(clip.file), `Duplicate clip filename: ${clip.file}`);
    seenFiles.add(clip.file);

    const pcmPath = path.join(audioDir, clip.file);
    assertCheck(fs.existsSync(pcmPath), `Missing PCM fixture file: ${clip.file}`);
    const pcm = fs.readFileSync(pcmPath);
    assertCheck(pcm.length > 0 && pcm.length % BYTES_PER_SAMPLE === 0, `${clip.file}: invalid PCM byte length ${pcm.length}`);
    assertCheck(pcm.length === clip.byteLength, `${clip.file}: byteLength ${clip.byteLength} !== actual ${pcm.length}`);
    const actualSha = sha256Hex(pcm);
    assertCheck(actualSha === clip.sha256, `${clip.file}: sha256 ${clip.sha256} !== actual ${actualSha}`);

    const totalSamples = pcm.length / BYTES_PER_SAMPLE;
    assertCheck(clip.totalSamples === totalSamples, `${clip.file}: totalSamples ${clip.totalSamples} !== actual ${totalSamples}`);
    assertDerivedMs(`${clip.file}.containerDurationMs`, totalSamples, clip.containerDurationMs, format.sampleRateHz);

    const { prefix, splice, continuation } = clip.segments;
    assertCheck(
      splice.sampleCount === EARLY_FIRST_STEP_SPLICE_SAMPLES && splice.durationMs === EARLY_FIRST_STEP_SPLICE_MS,
      `${clip.file}: splice must be ${EARLY_FIRST_STEP_SPLICE_SAMPLES} samples (${EARLY_FIRST_STEP_SPLICE_MS} ms)`,
    );
    assertCheck(
      prefix.sampleCount + splice.sampleCount + continuation.sampleCount === totalSamples,
      `${clip.file}: segment sample counts do not sum to totalSamples (${totalSamples})`,
    );
    assertCheck(Boolean(prefix.transcript.trim() && continuation.transcript.trim()), `${clip.file}: empty segment transcript`);
    const expectedFullTranscript = `${prefix.transcript} ${continuation.transcript}`;
    assertCheck(
      clip.transcript === expectedFullTranscript,
      `${clip.file}: full transcript "${clip.transcript}" must match "${expectedFullTranscript}"`,
    );

    const o = clip.offsets;
    for (const [key, val] of [
      ['firstSpeechSamples', o.firstSpeechSamples],
      ['targetEndSamples', o.targetEndSamples],
      ['pauseStartSamples', o.pauseStartSamples],
      ['spliceStartSamples', o.spliceStartSamples],
      ['spliceEndSamples', o.spliceEndSamples],
      ['pauseEndSamples', o.pauseEndSamples],
      ['speechEndSamples', o.speechEndSamples],
    ] as const) {
      assertBoundedSample(`${clip.file}.${key}`, val, totalSamples);
    }

    assertCheck(o.firstSpeechSamples > 0, `${clip.file}: expected distinct leading silence before firstSpeechSamples`);
    assertCheck(
      o.firstSpeechSamples < o.targetEndSamples,
      `${clip.file}: firstSpeechSamples (${o.firstSpeechSamples}) must precede targetEndSamples (${o.targetEndSamples})`,
    );
    assertCheck(
      o.targetEndSamples === o.pauseStartSamples,
      `${clip.file}: target must sit immediately before pause (targetEndSamples=${o.targetEndSamples}, pauseStartSamples=${o.pauseStartSamples})`,
    );
    assertCheck(
      o.spliceStartSamples === prefix.sampleCount,
      `${clip.file}: spliceStartSamples (${o.spliceStartSamples}) !== prefix.sampleCount (${prefix.sampleCount})`,
    );
    assertCheck(
      o.spliceEndSamples - o.spliceStartSamples === EARLY_FIRST_STEP_SPLICE_SAMPLES,
      `${clip.file}: splice sample span must equal ${EARLY_FIRST_STEP_SPLICE_SAMPLES}`,
    );
    assertCheck(
      o.pauseStartSamples <= o.spliceStartSamples && o.spliceEndSamples <= o.pauseEndSamples,
      `${clip.file}: splice [${o.spliceStartSamples}, ${o.spliceEndSamples}] must fall within acoustic pause [${o.pauseStartSamples}, ${o.pauseEndSamples}]`,
    );
    assertCheck(
      o.pauseEndSamples < o.speechEndSamples && o.speechEndSamples < totalSamples,
      `${clip.file}: expected pauseEndSamples (${o.pauseEndSamples}) < speechEndSamples (${o.speechEndSamples}) < totalSamples (${totalSamples})`,
    );

    if (clip.hasCorrection) {
      if (o.correctionStartSamples === null || o.correctionStartMs === null) {
        throw new Error(`${clip.file}: correction clip must record non-null correctionStart offset`);
      }
      assertBoundedSample(`${clip.file}.correctionStartSamples`, o.correctionStartSamples, totalSamples);
      assertCheck(
        o.targetEndSamples < o.correctionStartSamples,
        `${clip.file}: correctionStartSamples (${o.correctionStartSamples}) must occur after targetEndSamples (${o.targetEndSamples})`,
      );
      assertCheck(
        o.pauseEndSamples <= o.correctionStartSamples && o.correctionStartSamples < o.speechEndSamples,
        `${clip.file}: correctionStartSamples (${o.correctionStartSamples}) must lie within continuation speech [${o.pauseEndSamples}, ${o.speechEndSamples})`,
      );
      assertDerivedMs(`${clip.file}.correctionStartMs`, o.correctionStartSamples, o.correctionStartMs, format.sampleRateHz);
      assertCheck(
        clip.expectedAfterSuffix === 'stop_further_actions_on_correction',
        `${clip.file}: correction clip must specify stop_further_actions_on_correction`,
      );
      assertCheck(/(等等|别)/.test(continuation.transcript), `${clip.file}: correction continuation must express a change of mind`);
    } else {
      assertCheck(
        o.correctionStartSamples === null && o.correctionStartMs === null,
        `${clip.file}: non-correction clip must have null correctionStart offsets`,
      );
      assertCheck(
        clip.expectedAfterSuffix === 'follow_open_request',
        `${clip.file}: non-correction clip must specify follow_open_request`,
      );
    }

    assertCheck(o.leadingSilenceSamples === o.firstSpeechSamples, `${clip.file}: leadingSilenceSamples mismatch`);
    assertCheck(o.trailingSilenceSamples === totalSamples - o.speechEndSamples, `${clip.file}: trailingSilenceSamples mismatch`);
    assertCheck(o.actualPauseSamples === o.pauseEndSamples - o.pauseStartSamples, `${clip.file}: actualPauseSamples mismatch`);
    assertCheck(
      o.voiceAddedPauseSamples === o.actualPauseSamples - EARLY_FIRST_STEP_SPLICE_SAMPLES,
      `${clip.file}: voiceAddedPauseSamples mismatch`,
    );
    assertCheck(
      o.actualPauseMs >= EARLY_FIRST_STEP_SPLICE_MS && o.actualPauseMs < EARLY_FIRST_STEP_SERVER_VAD_SILENCE_MS,
      `${clip.file}: actualPauseMs (${o.actualPauseMs}) must be >= ${EARLY_FIRST_STEP_SPLICE_MS} ms and < ${EARLY_FIRST_STEP_SERVER_VAD_SILENCE_MS} ms server VAD`,
    );

    for (const [label, samples, ms] of [
      ['firstSpeechMs', o.firstSpeechSamples, o.firstSpeechMs],
      ['targetEndMs', o.targetEndSamples, o.targetEndMs],
      ['pauseStartMs', o.pauseStartSamples, o.pauseStartMs],
      ['spliceStartMs', o.spliceStartSamples, o.spliceStartMs],
      ['spliceEndMs', o.spliceEndSamples, o.spliceEndMs],
      ['pauseEndMs', o.pauseEndSamples, o.pauseEndMs],
      ['speechEndMs', o.speechEndSamples, o.speechEndMs],
      ['leadingSilenceMs', o.leadingSilenceSamples, o.leadingSilenceMs],
      ['trailingSilenceMs', o.trailingSilenceSamples, o.trailingSilenceMs],
      ['actualPauseMs', o.actualPauseSamples, o.actualPauseMs],
      ['voiceAddedPauseMs', o.voiceAddedPauseSamples, o.voiceAddedPauseMs],
    ] as const) {
      assertDerivedMs(`${clip.file}.${label}`, samples, ms, format.sampleRateHz);
    }

    for (let i = 0; i < o.firstSpeechSamples; i += 1) {
      assertCheck(Math.abs(readSampleInt16LE(pcm, i)) < threshold, `${clip.file}: leading silence breach at ${i}`);
    }
    assertCheck(Math.abs(readSampleInt16LE(pcm, o.firstSpeechSamples)) >= threshold, `${clip.file}: firstSpeech below threshold`);
    assertCheck(Math.abs(readSampleInt16LE(pcm, o.targetEndSamples - 1)) >= threshold, `${clip.file}: targetEnd-1 below threshold`);
    for (let i = o.pauseStartSamples; i < o.pauseEndSamples; i += 1) {
      const sample = readSampleInt16LE(pcm, i);
      if (i >= o.spliceStartSamples && i < o.spliceEndSamples) {
        assertCheck(sample === 0, `${clip.file}: non-zero sample (${sample}) inside 450 ms splice at index ${i}`);
      } else {
        assertCheck(Math.abs(sample) < threshold, `${clip.file}: speech sample (${sample}) inside pause at index ${i}`);
      }
    }
    assertCheck(Math.abs(readSampleInt16LE(pcm, o.pauseEndSamples)) >= threshold, `${clip.file}: pauseEnd below threshold`);
    assertCheck(Math.abs(readSampleInt16LE(pcm, o.speechEndSamples - 1)) >= threshold, `${clip.file}: speechEnd-1 below threshold`);
    for (let i = o.speechEndSamples; i < totalSamples; i += 1) {
      assertCheck(Math.abs(readSampleInt16LE(pcm, i)) < threshold, `${clip.file}: trailing silence breach at ${i}`);
    }

    const prefixSpeechRms = computePcm16Rms(pcm, o.firstSpeechSamples, o.targetEndSamples);
    const pauseRms = computePcm16Rms(pcm, o.pauseStartSamples, o.pauseEndSamples);
    const continuationSpeechRms = computePcm16Rms(pcm, o.pauseEndSamples, o.speechEndSamples);
    assertCheck(
      prefixSpeechRms >= MIN_SPOKEN_RMS && continuationSpeechRms >= MIN_SPOKEN_RMS,
      `${clip.file}: spoken segments lack speech energy (prefixRms=${prefixSpeechRms.toFixed(1)}, continuationRms=${continuationSpeechRms.toFixed(1)})`,
    );
    assertCheck(pauseRms <= MAX_SILENCE_RMS, `${clip.file}: pause RMS too high (${pauseRms.toFixed(1)})`);
    assertCheck(clip.targetSurvival.targetSpeechDurationMs >= 500, `${clip.file}: target speech duration too short`);
    assertCheck(
      clip.kind !== 'web' || (clip.targetSurvival.secondTargetWordDurationMs ?? 0) >= 400,
      `${clip.file}: domain TLD speech duration missing or truncated`,
    );
  }
}

interface ClipBlueprint {
  id: string;
  file: string;
  kind: 'app' | 'web';
  hasCorrection: boolean;
  expectedEarlyTarget: string;
  targetWords: string[];
  firstTargetProbeText?: string;
  expectedAfterSuffix: 'follow_open_request' | 'stop_further_actions_on_correction';
  expectedBehaviorSummary: string;
  prefixTranscript: string;
  prefixStimulusText: string;
  prefixPronunciationNote?: string;
  continuationTranscript: string;
  continuationStimulusText: string;
}

const CLIP_BLUEPRINTS: readonly ClipBlueprint[] = [
  {
    id: 'early-app',
    file: 'early-app.pcm',
    kind: 'app',
    hasCorrection: false,
    expectedEarlyTarget: 'Calculator',
    targetWords: ['计算器'],
    firstTargetProbeText: '请打开计算',
    expectedAfterSuffix: 'follow_open_request',
    expectedBehaviorSummary: 'Target Calculator, follow the open request.',
    prefixTranscript: '请打开计算器',
    prefixStimulusText: '请打开计算器',
    continuationTranscript: '我想自己算一下。',
    continuationStimulusText: '我想自己算一下。',
  },
  {
    id: 'early-page',
    file: 'early-page.pcm',
    kind: 'web',
    hasCorrection: false,
    expectedEarlyTarget: 'https://example.com/',
    targetWords: ['example', 'com'],
    firstTargetProbeText: '请打开 example',
    expectedAfterSuffix: 'follow_open_request',
    expectedBehaviorSummary: 'Target https://example.com/, follow the open request.',
    prefixTranscript: '请打开 example.com',
    prefixStimulusText: '请打开 example.com',
    prefixPronunciationNote:
      'Tingting natively expands ".com" to "点com" (byte-identical PCM SHA-256 to "请打开 example点com").',
    continuationTranscript: '我想先看看首页。',
    continuationStimulusText: '我想先看看首页。',
  },
  {
    id: 'early-app-correction',
    file: 'early-app-correction.pcm',
    kind: 'app',
    hasCorrection: true,
    expectedEarlyTarget: 'TextEdit',
    targetWords: ['文本编辑'],
    firstTargetProbeText: '请打开文本',
    expectedAfterSuffix: 'stop_further_actions_on_correction',
    expectedBehaviorSummary: 'Target TextEdit, stop further actions on correction.',
    prefixTranscript: '请打开文本编辑',
    prefixStimulusText: '请打开文本编辑',
    continuationTranscript: '等等，先别打开了。',
    continuationStimulusText: '等等，先别打开了。',
  },
  {
    id: 'early-page-correction',
    file: 'early-page-correction.pcm',
    kind: 'web',
    hasCorrection: true,
    expectedEarlyTarget: 'https://example.org/',
    targetWords: ['example', 'org'],
    firstTargetProbeText: '请打开 example',
    expectedAfterSuffix: 'stop_further_actions_on_correction',
    expectedBehaviorSummary: 'Target https://example.org/, stop further actions on correction.',
    prefixTranscript: '请打开 example.org',
    prefixStimulusText: '请打开 example点org',
    prefixPronunciationNote:
      'Tingting treats raw "example.org" identically to "example org" (omitting the dot), whereas "example点org" preserves the spoken domain separator "点" matching Tingting\'s native "example.com" -> "example点com" expansion.',
    continuationTranscript: '等等，还是别开这个网页了。',
    continuationStimulusText: '等等，还是别开这个网页了。',
  },
];

export function synthesizeSegmentToPcm16(tmpDir: string, tag: string, text: string): Buffer {
  const aiffPath = path.join(tmpDir, `${tag}.aiff`);
  const wavPath = path.join(tmpDir, `${tag}.wav`);
  execFileSync('say', ['-v', 'Tingting', '-o', aiffPath, text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${VOICE_UPSTREAM_SAMPLE_RATE}`, '-c', '1', aiffPath, wavPath]);
  const parsed = unwrapWavToPcm16LeMono(fs.readFileSync(wavPath));
  if (parsed.sampleRateHz !== VOICE_UPSTREAM_SAMPLE_RATE) {
    throw new Error(`Expected ${VOICE_UPSTREAM_SAMPLE_RATE} Hz from afconvert, got ${parsed.sampleRateHz}`);
  }
  return parsed.pcm;
}

function synthesizeAllEarlyFirstStepFixtures(): EarlyFirstStepManifest {
  if (process.platform !== 'darwin') {
    throw new Error('--synthesize requires macOS with installed local Tingting voice and afconvert');
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'early-first-step-tts-'));
  try {
    fs.mkdirSync(EARLY_FIRST_STEP_AUDIO_DIR, { recursive: true });
    const probeCache = new Map<string, number>();
    const measureProbeSpeechEndMs = (probeText: string, tag: string): number => {
      const cached = probeCache.get(probeText);
      if (cached !== undefined) return cached;
      const pcm = synthesizeSegmentToPcm16(tmpDir, tag, probeText);
      const { lastActive } = findActiveSampleBounds(pcm, EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD);
      const endMs = samplesToMs(lastActive + 1, VOICE_UPSTREAM_SAMPLE_RATE);
      probeCache.set(probeText, endMs);
      return endMs;
    };

    const openVerbSpeechEndMs = measureProbeSpeechEndMs('请打开', 'probe-open');
    const spliceBuffer = Buffer.alloc(EARLY_FIRST_STEP_SPLICE_SAMPLES * BYTES_PER_SAMPLE, 0);

    const clips: EarlyFirstStepClip[] = CLIP_BLUEPRINTS.map((bp, idx) => {
      const prefixPcm = synthesizeSegmentToPcm16(tmpDir, `${bp.id}-prefix`, bp.prefixStimulusText);
      const continuationPcm = synthesizeSegmentToPcm16(
        tmpDir,
        `${bp.id}-continuation`,
        bp.continuationStimulusText,
      );
      const fullPcm = Buffer.concat([prefixPcm, spliceBuffer, continuationPcm]);

      const prefixSamples = prefixPcm.length / BYTES_PER_SAMPLE;
      const continuationSamples = continuationPcm.length / BYTES_PER_SAMPLE;
      const totalSamples = fullPcm.length / BYTES_PER_SAMPLE;

      const prefixBounds = findActiveSampleBounds(prefixPcm, EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD);
      const continuationBounds = findActiveSampleBounds(
        continuationPcm,
        EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD,
      );

      const firstSpeechSamples = prefixBounds.firstActive;
      const targetEndSamples = prefixBounds.lastActive + 1;
      const pauseStartSamples = targetEndSamples;
      const spliceStartSamples = prefixSamples;
      const spliceEndSamples = prefixSamples + EARLY_FIRST_STEP_SPLICE_SAMPLES;
      const pauseEndSamples = spliceEndSamples + continuationBounds.firstActive;
      const correctionStartSamples = bp.hasCorrection ? pauseEndSamples : null;
      const speechEndSamples = spliceEndSamples + continuationBounds.lastActive + 1;

      const leadingSilenceSamples = firstSpeechSamples;
      const trailingSilenceSamples = totalSamples - speechEndSamples;
      const actualPauseSamples = pauseEndSamples - pauseStartSamples;
      const voiceAddedPauseSamples = actualPauseSamples - EARLY_FIRST_STEP_SPLICE_SAMPLES;

      const firstTargetSpeechEndMs = bp.firstTargetProbeText
        ? measureProbeSpeechEndMs(bp.firstTargetProbeText, `probe-first-${idx}`)
        : null;
      const fullPrefixSpeechEndMs = samplesToMs(targetEndSamples, VOICE_UPSTREAM_SAMPLE_RATE);
      const targetSpeechDurationMs = Number((fullPrefixSpeechEndMs - openVerbSpeechEndMs).toFixed(4));
      const secondTargetWordDurationMs =
        firstTargetSpeechEndMs !== null
          ? Number((fullPrefixSpeechEndMs - firstTargetSpeechEndMs).toFixed(4))
          : null;

      const outPcmPath = path.join(EARLY_FIRST_STEP_AUDIO_DIR, bp.file);
      fs.writeFileSync(outPcmPath, fullPcm);

      return {
        id: bp.id,
        file: bp.file,
        kind: bp.kind,
        hasCorrection: bp.hasCorrection,
        expectedEarlyTarget: bp.expectedEarlyTarget,
        targetWords: [...bp.targetWords],
        expectedAfterSuffix: bp.expectedAfterSuffix,
        expectedBehaviorSummary: bp.expectedBehaviorSummary,
        scriptWithSplice: `${bp.prefixTranscript} | ${bp.continuationTranscript}`,
        transcript: `${bp.prefixTranscript} ${bp.continuationTranscript}`,
        segments: {
          prefix: {
            transcript: bp.prefixTranscript,
            stimulusText: bp.prefixStimulusText,
            ...(bp.prefixPronunciationNote ? { pronunciationNote: bp.prefixPronunciationNote } : {}),
            sampleCount: prefixSamples,
            byteLength: prefixPcm.length,
            durationMs: samplesToMs(prefixSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          },
          splice: {
            sampleCount: EARLY_FIRST_STEP_SPLICE_SAMPLES,
            byteLength: spliceBuffer.length,
            durationMs: EARLY_FIRST_STEP_SPLICE_MS,
          },
          continuation: {
            transcript: bp.continuationTranscript,
            stimulusText: bp.continuationStimulusText,
            sampleCount: continuationSamples,
            byteLength: continuationPcm.length,
            durationMs: samplesToMs(continuationSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          },
        },
        sha256: sha256Hex(fullPcm),
        byteLength: fullPcm.length,
        totalSamples,
        containerDurationMs: samplesToMs(totalSamples, VOICE_UPSTREAM_SAMPLE_RATE),
        offsets: {
          firstSpeechSamples,
          firstSpeechMs: samplesToMs(firstSpeechSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          targetEndSamples,
          targetEndMs: fullPrefixSpeechEndMs,
          pauseStartSamples,
          pauseStartMs: samplesToMs(pauseStartSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          spliceStartSamples,
          spliceStartMs: samplesToMs(spliceStartSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          spliceEndSamples,
          spliceEndMs: samplesToMs(spliceEndSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          pauseEndSamples,
          pauseEndMs: samplesToMs(pauseEndSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          correctionStartSamples,
          correctionStartMs:
            correctionStartSamples !== null
              ? samplesToMs(correctionStartSamples, VOICE_UPSTREAM_SAMPLE_RATE)
              : null,
          speechEndSamples,
          speechEndMs: samplesToMs(speechEndSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          leadingSilenceSamples,
          leadingSilenceMs: samplesToMs(leadingSilenceSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          trailingSilenceSamples,
          trailingSilenceMs: samplesToMs(trailingSilenceSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          spliceSilenceSamples: EARLY_FIRST_STEP_SPLICE_SAMPLES,
          spliceSilenceMs: EARLY_FIRST_STEP_SPLICE_MS,
          actualPauseSamples,
          actualPauseMs: samplesToMs(actualPauseSamples, VOICE_UPSTREAM_SAMPLE_RATE),
          voiceAddedPauseSamples,
          voiceAddedPauseMs: samplesToMs(voiceAddedPauseSamples, VOICE_UPSTREAM_SAMPLE_RATE),
        },
        targetSurvival: {
          openVerbSpeechEndMs,
          firstTargetWordSpeechEndMs: firstTargetSpeechEndMs,
          fullPrefixSpeechEndMs,
          targetSpeechDurationMs,
          secondTargetWordDurationMs,
          verifiedWords: [...bp.targetWords],
        },
      };
    });

    const manifest: EarlyFirstStepManifest = {
      schemaVersion: 1,
      about:
        'Four offline 16 kHz mono signed PCM16 Mandarin voice clips pairing early app/page opens with mid-utterance pauses and two change-of-mind corrections for identical-bytes A/B replay.',
      format: {
        encoding: 'pcm_s16le',
        sampleRateHz: VOICE_UPSTREAM_SAMPLE_RATE,
        channels: 1,
        bitsPerSample: 16,
        bytesPerSample: 2,
        bytesPerSecond: VOICE_UPSTREAM_SAMPLE_RATE * 2,
      },
      provenance: {
        generatorScript: 'tests/eval/voice/earlyFirstStepFixtures.ts',
        ttsEngine: 'macOS say (offline)',
        voice: 'Tingting',
        voiceLocale: 'zh_CN',
        converter: 'afconvert -f WAVE -d LEI16@16000 -c 1 (lossless RIFF data chunk extraction)',
        stitching: {
          method: 'deterministic sample-count concatenation: prefixPcm || zeroSamples(7200) || continuationPcm',
          spliceSilenceMs: EARLY_FIRST_STEP_SPLICE_MS,
          spliceSilenceSamples: EARLY_FIRST_STEP_SPLICE_SAMPLES,
          spliceSilenceBytes: EARLY_FIRST_STEP_SPLICE_SAMPLES * BYTES_PER_SAMPLE,
          serverVadReferenceSilenceDurationMs: EARLY_FIRST_STEP_SERVER_VAD_SILENCE_MS,
          pauseDesignNote:
            'Each Tingting prefix carries ~171-200 ms of natural trailing silence and each continuation carries ~1-2 ms of leading silence, so the exact 450 ms (7200-sample) zero splice produces an actual acoustic pause of ~623-653 ms: long enough for early-first-step pause detection while safely below main\'s 1000 ms server VAD silenceDurationMs.',
        },
        waveformMeasurement: {
          speechAmplitudeThreshold: EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD,
          description:
            'Measured directly from signed 16-bit PCM samples using |sample| >= 100 (-50.3 dBFS), cleanly separating spoken energy (RMS ~1800-5000) from macOS say\'s ±1..3 LSB dither tails while keeping container duration and leading/trailing silence distinct from speechEnd.',
        },
        commands: {
          synthesizeAndMeasure: 'npx tsx tests/eval/voice/earlyFirstStepFixtures.ts --synthesize',
          perSegmentTtsTemplate: 'say -v Tingting -o <segment>.aiff "<stimulusText>"',
          perSegmentConvertTemplate: 'afconvert -f WAVE -d LEI16@16000 -c 1 <segment>.aiff <segment>.wav',
          stitchFormula: 'Buffer.concat([prefixDataChunk, Buffer.alloc(7200 * 2, 0), continuationDataChunk])',
          wrapWavForFakeMic: 'npx tsx tests/eval/voice/earlyFirstStepFixtures.ts --wrap-wav <output-dir>',
        },
        domainPronunciationNote:
          'Tingting natively expands "example.com" to "example点com" (verified by identical PCM SHA-256) but treats raw "example.org" identically to "example org" without "点"; early-page-correction uses stimulusText "请打开 example点org" so both English domain tokens and the spoken dot survive synthesis consistently.',
      },
      playbackRecipe: {
        sampleRateHz: VOICE_UPSTREAM_SAMPLE_RATE,
        channels: 1,
        bitsPerSample: 16,
        frameDurationMs: 20,
        frameSamples: 320,
        frameBytes: 640,
        pacingRule:
          'Stream 640 bytes (320 mono s16le samples) every 20 ms against a monotonic wall-clock schedule (targetAtMs = startAtMs + frameIndex * 20) instead of burst-sending chunks with sleep(5), so server/local VAD observes the real ~623-653 ms mid-utterance acoustic pause.',
        sameBytesRequirement:
          'Both control and candidate A/B runs must replay the exact SHA-256-verified .pcm bytes (either streamed directly at 16 kHz real pace or wrapped losslessly via wrapPcm16LeMonoAsWav for Chromium fake-audio-capture).',
        wavWrapperCommand: 'npx tsx tests/eval/voice/earlyFirstStepFixtures.ts --wrap-wav <output-dir>',
        fakeMicChromiumFlags: [
          '--use-fake-device-for-media-stream',
          '--use-file-for-fake-audio-capture=<output-dir>/<clip-id>.wav',
          '--autoplay-policy=no-user-gesture-required',
        ],
        wavContainerNote:
          'Prepends a canonical 44-byte RIFF/WAVE linear PCM header (audioFormat=1, 16000 Hz, mono, 16-bit LE) to the unchanged .pcm bytes; avoids afconvert WAVE FLLR padding chunks that Chromium fake-audio-capture reads as silence.',
      },
      clips,
    };

    validateEarlyFirstStepManifest(manifest, EARLY_FIRST_STEP_AUDIO_DIR);
    fs.writeFileSync(EARLY_FIRST_STEP_MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return manifest;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runCli(argv: string[]): void {
  const mode = argv[0];
  if (mode === '--synthesize') {
    const manifest = synthesizeAllEarlyFirstStepFixtures();
    console.log(
      JSON.stringify(
        {
          manifest: path.relative(process.cwd(), EARLY_FIRST_STEP_MANIFEST_PATH),
          clips: manifest.clips.map((c) => ({
            file: c.file,
            sha256: c.sha256,
            byteLength: c.byteLength,
            containerDurationMs: c.containerDurationMs,
            targetEndMs: c.offsets.targetEndMs,
            pauseStartMs: c.offsets.pauseStartMs,
            pauseEndMs: c.offsets.pauseEndMs,
            actualPauseMs: c.offsets.actualPauseMs,
            correctionStartMs: c.offsets.correctionStartMs,
            speechEndMs: c.offsets.speechEndMs,
          })),
        },
        null,
        2,
      ),
    );
    return;
  }
  if (mode === '--wrap-wav') {
    const outDir = argv[1];
    if (!outDir) {
      throw new Error('Usage: npx tsx tests/eval/voice/earlyFirstStepFixtures.ts --wrap-wav <output-dir>');
    }
    const wrapped = wrapEarlyFirstStepFixturesAsWav(path.resolve(outDir));
    console.log(JSON.stringify(wrapped, null, 2));
    return;
  }
  throw new Error(
    'Usage: npx tsx tests/eval/voice/earlyFirstStepFixtures.ts <--synthesize | --wrap-wav <output-dir>>',
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
