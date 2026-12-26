import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { VOICE_UPSTREAM_SAMPLE_RATE } from '../../../src/shared/constants/voice';
import {
  computePcm16Rms,
  EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD,
  EARLY_FIRST_STEP_AUDIO_DIR,
  EARLY_FIRST_STEP_MANIFEST_PATH,
  EARLY_FIRST_STEP_SERVER_VAD_SILENCE_MS,
  EARLY_FIRST_STEP_SPLICE_MS,
  EARLY_FIRST_STEP_SPLICE_SAMPLES,
  type EarlyFirstStepClip,
  type EarlyFirstStepManifest,
  type EarlyFirstStepOffsets,
  type EarlyFirstStepSegmentMeta,
  type EarlyFirstStepTargetSurvival,
  loadEarlyFirstStepManifest,
  unwrapWavToPcm16LeMono,
  validateEarlyFirstStepManifest,
  wrapEarlyFirstStepFixturesAsWav,
  wrapPcm16LeMonoAsWav,
} from './earlyFirstStepFixtures';

function assertSegmentMeta(segment: EarlyFirstStepSegmentMeta): void {
  expect(segment.transcript.length).toBeGreaterThan(0);
  expect(segment.stimulusText.length).toBeGreaterThan(0);
  expect(segment.sampleCount).toBeGreaterThan(0);
  expect(segment.byteLength).toBe(segment.sampleCount * 2);
  expect(segment.durationMs).toBe((segment.sampleCount * 1000) / VOICE_UPSTREAM_SAMPLE_RATE);
}

function assertOffsetsOrdered(clip: EarlyFirstStepClip, offsets: EarlyFirstStepOffsets): void {
  expect(offsets.firstSpeechSamples).toBeGreaterThan(0);
  expect(offsets.firstSpeechSamples).toBeLessThan(offsets.targetEndSamples);
  expect(offsets.targetEndSamples).toBe(offsets.pauseStartSamples);
  expect(offsets.pauseStartSamples).toBeLessThanOrEqual(offsets.spliceStartSamples);
  expect(offsets.spliceEndSamples - offsets.spliceStartSamples).toBe(EARLY_FIRST_STEP_SPLICE_SAMPLES);
  expect(offsets.spliceSilenceMs).toBe(EARLY_FIRST_STEP_SPLICE_MS);
  expect(offsets.spliceEndSamples).toBeLessThanOrEqual(offsets.pauseEndSamples);
  expect(offsets.pauseEndSamples).toBeLessThan(offsets.speechEndSamples);
  expect(offsets.speechEndSamples).toBeLessThan(clip.totalSamples);
  expect(offsets.leadingSilenceSamples).toBe(offsets.firstSpeechSamples);
  expect(offsets.trailingSilenceSamples).toBe(clip.totalSamples - offsets.speechEndSamples);
  expect(offsets.trailingSilenceSamples).toBeGreaterThan(0);
  expect(offsets.actualPauseSamples).toBe(offsets.pauseEndSamples - offsets.pauseStartSamples);
  expect(offsets.actualPauseMs).toBeGreaterThanOrEqual(EARLY_FIRST_STEP_SPLICE_MS);
  expect(offsets.actualPauseMs).toBeLessThan(EARLY_FIRST_STEP_SERVER_VAD_SILENCE_MS);

  if (clip.hasCorrection) {
    expect(offsets.correctionStartSamples).not.toBeNull();
    expect(offsets.correctionStartMs).not.toBeNull();
    expect(offsets.correctionStartSamples!).toBeGreaterThan(offsets.targetEndSamples);
    expect(offsets.correctionStartSamples!).toBeGreaterThanOrEqual(offsets.pauseEndSamples);
    expect(offsets.correctionStartSamples!).toBeLessThan(offsets.speechEndSamples);
  } else {
    expect(offsets.correctionStartSamples).toBeNull();
    expect(offsets.correctionStartMs).toBeNull();
  }
}

function assertTargetSurvival(clip: EarlyFirstStepClip, survival: EarlyFirstStepTargetSurvival): void {
  expect(survival.verifiedWords).toEqual(clip.targetWords);
  expect(survival.targetSpeechDurationMs).toBeGreaterThan(500);
  if (clip.kind === 'web') {
    expect(survival.verifiedWords.length).toBe(2);
    expect(survival.secondTargetWordDurationMs).not.toBeNull();
    expect(survival.secondTargetWordDurationMs!).toBeGreaterThan(400);
  }
}

describe('earlyFirstStep offline voice fixtures', () => {
  it('validates four format-consistent clips, app/web coverage, corrections, and waveform boundaries', () => {
    const manifest: EarlyFirstStepManifest = loadEarlyFirstStepManifest(EARLY_FIRST_STEP_MANIFEST_PATH);
    validateEarlyFirstStepManifest(manifest, EARLY_FIRST_STEP_AUDIO_DIR);

    expect(manifest.format.sampleRateHz).toBe(VOICE_UPSTREAM_SAMPLE_RATE);
    expect(manifest.format.encoding).toBe('pcm_s16le');
    expect(manifest.format.channels).toBe(1);
    expect(manifest.format.bitsPerSample).toBe(16);
    expect(manifest.provenance.voice).toBe('Tingting');
    expect(manifest.provenance.waveformMeasurement.speechAmplitudeThreshold).toBe(
      EARLY_FIRST_STEP_AMPLITUDE_THRESHOLD,
    );
    expect(manifest.playbackRecipe.sampleRateHz).toBe(VOICE_UPSTREAM_SAMPLE_RATE);
    expect(manifest.playbackRecipe.frameBytes).toBe(
      manifest.playbackRecipe.frameSamples * manifest.format.bytesPerSample,
    );

    expect(manifest.clips).toHaveLength(4);
    expect(manifest.clips.map((c) => c.file)).toEqual([
      'early-app.pcm',
      'early-page.pcm',
      'early-app-correction.pcm',
      'early-page-correction.pcm',
    ]);

    const appClips = manifest.clips.filter((c) => c.kind === 'app');
    const webClips = manifest.clips.filter((c) => c.kind === 'web');
    const correctionClips = manifest.clips.filter((c) => c.hasCorrection);
    expect(appClips).toHaveLength(2);
    expect(webClips).toHaveLength(2);
    expect(correctionClips).toHaveLength(2);
    expect(appClips.map((c) => c.expectedEarlyTarget)).toEqual(['Calculator', 'TextEdit']);
    expect(webClips.map((c) => c.expectedEarlyTarget)).toEqual([
      'https://example.com/',
      'https://example.org/',
    ]);

    for (const clip of manifest.clips) {
      assertSegmentMeta(clip.segments.prefix);
      assertSegmentMeta(clip.segments.continuation);
      assertOffsetsOrdered(clip, clip.offsets);
      assertTargetSurvival(clip, clip.targetSurvival);

      const pcm = fs.readFileSync(path.join(EARLY_FIRST_STEP_AUDIO_DIR, clip.file));
      const prefixRms = computePcm16Rms(pcm, clip.offsets.firstSpeechSamples, clip.offsets.targetEndSamples);
      const pauseRms = computePcm16Rms(pcm, clip.offsets.pauseStartSamples, clip.offsets.pauseEndSamples);
      const suffixRms = computePcm16Rms(pcm, clip.offsets.pauseEndSamples, clip.offsets.speechEndSamples);
      expect(prefixRms).toBeGreaterThan(1000);
      expect(suffixRms).toBeGreaterThan(1000);
      expect(pauseRms).toBeLessThan(25);
    }
  });

  it('wraps unchanged PCM16 bytes in a canonical 44-byte RIFF/WAVE container for fake-mic replay', () => {
    const manifest = loadEarlyFirstStepManifest();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'early-first-step-wav-test-'));
    try {
      const wrapped = wrapEarlyFirstStepFixturesAsWav(tmpDir);
      expect(wrapped).toHaveLength(4);

      for (const item of wrapped) {
        const rawPcm = fs.readFileSync(item.pcmPath);
        const wavBytes = fs.readFileSync(item.wavPath);
        expect(wavBytes.length).toBe(rawPcm.length + 44);
        expect(wavBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(wavBytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
        expect(wavBytes.subarray(12, 16).toString('ascii')).toBe('fmt ');
        expect(wavBytes.subarray(36, 40).toString('ascii')).toBe('data');
        expect(wavBytes.readUInt32LE(40)).toBe(rawPcm.length);
        expect(wavBytes.subarray(44).equals(rawPcm)).toBe(true);

        const directWav = wrapPcm16LeMonoAsWav(rawPcm, manifest.format.sampleRateHz);
        expect(directWav.equals(wavBytes)).toBe(true);

        const parsed = unwrapWavToPcm16LeMono(wavBytes);
        expect(parsed.sampleRateHz).toBe(VOICE_UPSTREAM_SAMPLE_RATE);
        expect(parsed.channels).toBe(1);
        expect(parsed.bitsPerSample).toBe(16);
        expect(parsed.byteRate).toBe(VOICE_UPSTREAM_SAMPLE_RATE * 2);
        expect(parsed.blockAlign).toBe(2);
        expect(parsed.pcm.equals(rawPcm)).toBe(true);
        expect(createHash('sha256').update(parsed.pcm).digest('hex')).toBe(item.sha256);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects manifest mutations that place a correction before its target or outside the audio', () => {
    const base = loadEarlyFirstStepManifest();

    const beforeTarget = structuredClone(base);
    const corrClipA = beforeTarget.clips.find((c) => c.hasCorrection)!;
    corrClipA.offsets.correctionStartSamples = corrClipA.offsets.targetEndSamples - 160;
    corrClipA.offsets.correctionStartMs =
      (corrClipA.offsets.correctionStartSamples * 1000) / VOICE_UPSTREAM_SAMPLE_RATE;
    expect(() => validateEarlyFirstStepManifest(beforeTarget)).toThrow(/must occur after targetEndSamples/);

    const outsideAudio = structuredClone(base);
    const corrClipB = outsideAudio.clips.find((c) => c.hasCorrection)!;
    corrClipB.offsets.correctionStartSamples = corrClipB.totalSamples + 100;
    expect(() => validateEarlyFirstStepManifest(outsideAudio)).toThrow(/within \[0,/);
  });
});
