import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { buildActivityContext } from '../../../../../src/host/services/activity/activityContextProvider';
import { NativeDesktopService } from '../../../../../src/host/services/desktop/nativeDesktopService';

vi.unmock('better-sqlite3');

const { execFileSync, warn } = vi.hoisted(() => ({ execFileSync: vi.fn(), warn: vi.fn() }));

vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger(name: string) {
      const logger = actual.createLogger(name);
      if (name === 'NativeDesktopService') logger.warn = warn;
      return logger;
    },
  };
});

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  execFileSync.mockImplementation(actual.execFileSync);
  return { ...actual, execFileSync };
});

let tempDir: string | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

async function createDesktopDatabase() {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-desktop-sqlite-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', tempDir);
  const desktopDir = path.join(tempDir, 'native-desktop');
  await fs.mkdir(desktopDir);
  return new BetterSqlite3(path.join(desktopDir, 'desktop-activity.sqlite3'));
}

it('reads desktop activity and audio from SQLite without launching the CLI', async () => {
  vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
  const db = await createDesktopDatabase();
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

it('reads activity quietly in CLI mode before and after the collector creates its table', async () => {
  vi.stubEnv('CODE_AGENT_CLI_MODE', '1');
  vi.stubEnv('CODE_AGENT_WEB_MODE', undefined);
  const db = await createDesktopDatabase();
  const service = new NativeDesktopService();
  try {
    db.exec(`
      CREATE TABLE meetings (id TEXT, title TEXT, started_at_ms INTEGER, ended_at_ms INTEGER);
      CREATE TABLE audio_segments (id TEXT, start_at_ms INTEGER, end_at_ms INTEGER,
        duration_ms INTEGER, wav_path TEXT, transcript TEXT, speaker_id TEXT, asr_engine TEXT);
    `);
    const context = await buildActivityContext({
      nativeDesktopService: service,
      openchronicleContextFetcher: async () => null,
    });
    expect(context.sources.find((source) => source.source === 'tauri-native-desktop')).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'No native desktop activity events available',
      items: [],
    });
    expect(warn).not.toHaveBeenCalled();
    const eventCalls = () => execFileSync.mock.calls.filter(([command, args]) =>
      command === 'sqlite3' && args.at(-1).includes('desktop_activity_events'));
    expect(eventCalls()).toHaveLength(2);
    for (const [, args] of eventCalls()) expect(args.at(-1)).toContain('sqlite_master');

    db.exec('CREATE TABLE desktop_activity_events (captured_at_ms INTEGER, raw_json TEXT)');
    expect(service.listRecent()).toEqual([]);
    expect(eventCalls().some(([, args]) => args.at(-1).includes('FROM desktop_activity_events'))).toBe(true);
    for (const [, , options] of eventCalls()) expect(options.stdio?.[2]).toBe('pipe');
    expect(warn).not.toHaveBeenCalled();

    db.exec('ALTER TABLE desktop_activity_events RENAME COLUMN raw_json TO broken_json');
    expect(service.listRecent()).toEqual([]);
    expect(warn).toHaveBeenCalledWith('Failed to load desktop activity from sqlite', {
      error: expect.stringContaining('no such column: raw_json'),
    });

    db.exec('DROP TABLE audio_segments');
    expect(service.listAudioSegments(0, 1000)).toEqual([]);
    expect(execFileSync.mock.lastCall?.[2].stdio?.[2]).toBe('pipe');
  } finally {
    db.close();
  }
});
