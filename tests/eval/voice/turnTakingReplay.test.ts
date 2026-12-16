import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { VOICE_UPSTREAM_SAMPLE_RATE } from '../../../src/shared/constants/voice';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(CURRENT_DIR, 'fixtures');
const AUDIO_DIR = path.join(FIXTURES_DIR, 'audio');

interface TurnTakingFixture {
  floors: Record<string, number>;
  backchannels: string[];
  bystanders: Array<{ text: string; durationMs: number }>;
  interrupts: Array<{ sessionId: string; text: string }>;
}

interface TurnTakingAudioInterruptRow {
  sessionId: string;
  text: string;
  pcm: string;
  sha256: string;
  byteLength: number;
  durationMs: number;
  playedMs: number;
}

interface TurnTakingAudioManifest {
  dataset: string;
  revision: string;
  format: {
    sampleRate: number;
    channels: number;
    encoding: string;
  };
  interrupts: TurnTakingAudioInterruptRow[];
}

interface TurnTakingReplayRow {
  sessionId: string;
  set: 'interrupt' | 'backchannel' | 'bystander';
  provenance: 'emilia-duplex-sim' | 'say-tingting';
  text: string;
  pcm: string;
  sha256: string;
  byteLength: number;
  durationMs: number;
  playedMs: number;
}

interface TurnTakingReplayManifest {
  format: {
    sampleRate: number;
    channels: number;
    encoding: string;
  };
  provenance: {
    generatorScript: string;
    ttsEngine: string;
    voice: string;
    voiceLocale: string;
    afconvertCommand: string;
    interruptsDataset: string;
    interruptsRevision: string;
  };
  sets: {
    interrupt: { count: number; floor: string };
    backchannel: { count: number; floor: string };
    bystander: { count: number; floor: string };
  };
  rows: TurnTakingReplayRow[];
}

const fixture = JSON.parse(
  readFileSync(path.join(FIXTURES_DIR, 'turnTaking.json'), 'utf8'),
) as TurnTakingFixture;
const audioManifest = JSON.parse(
  readFileSync(path.join(FIXTURES_DIR, 'turnTakingAudio.json'), 'utf8'),
) as TurnTakingAudioManifest;
const replay = JSON.parse(
  readFileSync(path.join(AUDIO_DIR, 'turnTakingReplay.json'), 'utf8'),
) as TurnTakingReplayManifest;

describe('turn-taking 92-row replay manifest', () => {
  it('matches harness format, provenance metadata, unique sessionIds, and per-set counts/floors', () => {
    expect(replay.format).toEqual({
      sampleRate: VOICE_UPSTREAM_SAMPLE_RATE,
      channels: 1,
      encoding: 's16le',
    });
    expect(replay.format.sampleRate).toBe(16_000);

    expect(replay.provenance.generatorScript).toBe('tests/eval/voice/turnTakingReplay.ts');
    expect(replay.provenance.ttsEngine).toBe('macOS say (offline)');
    expect(replay.provenance.voice).toBe('Tingting');
    expect(replay.provenance.voiceLocale).toBe('zh_CN');
    expect(replay.provenance.afconvertCommand).toContain('afconvert');
    expect(replay.provenance.afconvertCommand).toContain('LEI16@16000');
    expect(replay.provenance.interruptsDataset).toBe(audioManifest.dataset);
    expect(replay.provenance.interruptsRevision).toBe(audioManifest.revision);

    expect(replay.rows).toHaveLength(92);
    const sessionIds = replay.rows.map((row) => row.sessionId);
    expect(sessionIds.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(sessionIds).size).toBe(92);

    const interruptRows = replay.rows.filter((row) => row.set === 'interrupt');
    const backchannelRows = replay.rows.filter((row) => row.set === 'backchannel');
    const bystanderRows = replay.rows.filter((row) => row.set === 'bystander');

    expect(interruptRows).toHaveLength(fixture.interrupts.length);
    expect(backchannelRows).toHaveLength(fixture.backchannels.length);
    expect(bystanderRows).toHaveLength(fixture.bystanders.length);

    expect(replay.sets).toEqual({
      interrupt: { count: fixture.interrupts.length, floor: 'interruptAcceptRate' },
      backchannel: { count: fixture.backchannels.length, floor: 'backchannelResumeRate' },
      bystander: { count: fixture.bystanders.length, floor: 'bystanderHoldRate' },
    });

    for (const setMeta of Object.values(replay.sets)) {
      expect(Object.prototype.hasOwnProperty.call(fixture.floors, setMeta.floor)).toBe(true);
    }

    expect(replay.rows.slice(0, 60).every((row) => row.set === 'interrupt')).toBe(true);
    expect(replay.rows.slice(60, 86).every((row) => row.set === 'backchannel')).toBe(true);
    expect(replay.rows.slice(86, 92).every((row) => row.set === 'bystander')).toBe(true);
  });

  it('preserves interrupt fields from turnTakingAudio.json and synthesized texts in fixture order', () => {
    const interruptRows = replay.rows.slice(0, 60);
    expect(interruptRows).toHaveLength(audioManifest.interrupts.length);
    interruptRows.forEach((row, index) => {
      const source = audioManifest.interrupts[index];
      expect(row).toEqual({
        sessionId: source.sessionId,
        set: 'interrupt',
        provenance: 'emilia-duplex-sim',
        text: source.text,
        pcm: source.pcm,
        sha256: source.sha256,
        byteLength: source.byteLength,
        durationMs: source.durationMs,
        playedMs: source.playedMs,
      });
    });

    const backchannelRows = replay.rows.slice(60, 86);
    expect(backchannelRows.map((row) => row.text)).toEqual(fixture.backchannels);
    backchannelRows.forEach((row, index) => {
      const stem = `backchannel-${String(index + 1).padStart(2, '0')}`;
      expect(row.sessionId).toBe(stem);
      expect(row.provenance).toBe('say-tingting');
      expect(row.pcm).toBe(`backchannels/${stem}.pcm`);
      expect(row.durationMs).toBe(row.byteLength / 32);
      expect(row.playedMs).toBe(5000);
    });

    const bystanderRows = replay.rows.slice(86, 92);
    expect(bystanderRows.map((row) => row.text)).toEqual(
      fixture.bystanders.map((item) => item.text),
    );
    bystanderRows.forEach((row, index) => {
      const stem = `bystander-${String(index + 1).padStart(2, '0')}`;
      expect(row.sessionId).toBe(stem);
      expect(row.provenance).toBe('say-tingting');
      expect(row.pcm).toBe(`bystanders/${stem}.pcm`);
      expect(row.durationMs).toBe(row.byteLength / 32);
      expect(row.playedMs).toBe(5000);
    });
  });

  it.each(replay.rows)('verifies PCM bytes, sha256, and timing rules for $sessionId', (row) => {
    expect(typeof row.sessionId).toBe('string');
    expect(row.sessionId.length).toBeGreaterThan(0);
    expect(typeof row.text).toBe('string');

    const pcmBytes = readFileSync(path.join(AUDIO_DIR, row.pcm));
    expect(pcmBytes.byteLength).toBe(row.byteLength);
    expect(row.byteLength).toBeGreaterThan(0);
    expect(row.byteLength % 2).toBe(0);
    expect(createHash('sha256').update(pcmBytes).digest('hex')).toBe(row.sha256);

    expect(Number.isFinite(row.playedMs)).toBe(true);
    expect(row.playedMs).toBeGreaterThanOrEqual(0);
    expect(Math.abs(row.durationMs - row.byteLength / 32)).toBeLessThanOrEqual(1);
  });
});
