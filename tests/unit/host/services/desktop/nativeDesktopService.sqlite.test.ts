import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { buildActivityContext } from '../../../../../src/host/services/activity/activityContextProvider';
import { NativeDesktopService } from '../../../../../src/host/services/desktop/nativeDesktopService';

vi.unmock('better-sqlite3');

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  execFileSync.mockImplementation(actual.execFileSync);
  return { ...actual, execFileSync };
});

let tempDir: string | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

it('reads desktop activity and audio from SQLite without launching the CLI', async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-desktop-sqlite-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', tempDir);
  vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
  const desktopDir = path.join(tempDir, 'native-desktop');
  await fs.mkdir(desktopDir);
  const db = new BetterSqlite3(path.join(desktopDir, 'desktop-activity.sqlite3'));
  try {
    db.exec(`
      CREATE TABLE desktop_activity_events (captured_at_ms INTEGER, raw_json TEXT);
      CREATE TABLE audio_segments (id TEXT, start_at_ms INTEGER, end_at_ms INTEGER,
        duration_ms INTEGER, wav_path TEXT, transcript TEXT, speaker_id TEXT, asr_engine TEXT);
      CREATE TABLE meetings (id TEXT, title TEXT, started_at_ms INTEGER, ended_at_ms INTEGER);
      INSERT INTO audio_segments VALUES ('audio1', 200, 300, 100, '/tmp/test.wav', 'Read-only audio', NULL, 'test');
      INSERT INTO meetings VALUES ('meeting1', 'Test meeting', 25, 150);
    `);
    db.prepare('INSERT INTO desktop_activity_events VALUES (?, ?)').run(500, JSON.stringify({
      id: 'event1', capturedAtMs: 500, appName: 'Example', windowTitle: 'Activity window', fingerprint: 'activity-test',
    }));
  } finally {
    db.close();
  }

  const service = new NativeDesktopService();
  for (let repetition = 0; repetition < 2; repetition++) {
    const context = await buildActivityContext({
      nativeDesktopService: service,
      nowMs: () => 1000,
      openchronicleContextFetcher: async () => null,
    });
    expect(context.sources.find((source) => source.source === 'tauri-native-desktop')?.text)
      .toContain('Activity window');
    expect(context.sources.find((source) => source.source === 'audio')?.items?.[0]?.text)
      .toBe('Read-only audio');
  }
  expect(service.getLatestMeeting()).toMatchObject({ id: 'meeting1' });
  expect(service.listAudioSegments(150, 400)).toMatchObject([{ id: 'audio1', transcript: 'Read-only audio' }]);
  expect(service.listRecentAudioSegments(150, 400, 1)).toMatchObject([{ id: 'audio1' }]);
  expect(execFileSync.mock.calls.filter(([command]) => command === 'sqlite3')).toHaveLength(0);
});
