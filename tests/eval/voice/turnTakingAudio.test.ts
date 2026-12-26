import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import fixture from './fixtures/turnTaking.json';
import manifest from './fixtures/turnTakingAudio.json';

describe('fixed barge-in audio', () => {
  it('covers each interrupt once at the pinned revision', () => {
    expect(manifest.dataset).toBe(fixture.sources.interrupts.dataset);
    expect(manifest.revision).toBe(fixture.sources.interrupts.revision);
    expect(manifest.format).toEqual({ sampleRate: 16_000, channels: 1, encoding: 's16le' });
    expect(manifest.interrupts).toHaveLength(60);
    const ids = new Set(manifest.interrupts.map(row => row.sessionId));
    expect(ids.size).toBe(60);
    expect(ids).toEqual(new Set(fixture.interrupts.map(row => row.sessionId)));
  });

  it.each(manifest.interrupts)('checks bytes and timing for $sessionId', row => {
    const original = fixture.interrupts.find(item => item.sessionId === row.sessionId);
    expect(row.text).toBe(original?.text);
    expect(row.pcm).toBe(`interrupts/${row.sessionId}.pcm`);
    const pcm = readFileSync(join(__dirname, 'fixtures/audio', row.pcm));
    expect(createHash('sha256').update(pcm).digest('hex')).toBe(row.sha256);
    expect(pcm.byteLength).toBe(row.byteLength);
    expect(row.byteLength).toBeGreaterThan(0);
    expect(row.byteLength % 2).toBe(0);
    const samples = row.userEndSample - row.userStartSample;
    expect(row.byteLength).toBe(samples * 2);
    expect(row.durationMs).toBe(samples / 16);
    expect(row.playedMs).toBeGreaterThanOrEqual(0);
    expect(row.playedMs).toBe((row.userStartSample - row.assistantStartSample) / 16);
  });
});
