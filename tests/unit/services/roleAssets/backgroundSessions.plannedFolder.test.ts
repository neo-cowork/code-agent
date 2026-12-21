import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPlannedSessionWorkDirectory } from '@host/config/sessionWorkDirectory';
import { enqueueMeetingMinutes, drainMeetingMinutesQueue } from '@host/services/desktop/meetingMinutes';
import { wakeRole } from '@host/services/roleAssets/roleProactivity';
import * as assets from '@host/services/roleAssets/roleAssetService';
import * as preflight from '@host/services/roleAssets/roleWakePreflight';

const fixture = vi.hoisted(() => ({
  root: '', current: '', language: 'en',
  reservations: vi.fn<() => Promise<string[]>>(),
  createSession: vi.fn(async (input: { workingDirectory: string }) => ({ id: 'child', ...input })),
  getSession: vi.fn(),
  warn: vi.fn(),
  sendMessage: vi.fn(async () => undefined),
  setWorkingDirectory: vi.fn(),
  saveMinutes: vi.fn(),
  runner: vi.fn(async () => ({ finalOutput: '```meeting_minutes\n{"decisions":[{"text":"Ship","quote":"Ship today"}]}\n```' })),
}));

vi.mock('@host/config/configPaths', () => ({
  getDefaultWorkDirectory: () => fixture.root,
  getUserConfigDir: () => fixture.root,
  getAgentsMdDir: () => ({ user: join(fixture.root, 'agents') }),
}));
vi.mock('@host/config/sessionWorkDirectoryReservations', () => ({
  listSessionWorkDirectoryReservations: fixture.reservations,
}));
vi.mock('@host/services/infra/logger', () => {
  const logger = { info: vi.fn(), warn: fixture.warn, error: vi.fn(), debug: vi.fn() };
  return { createLogger: () => logger, logger };
});
vi.mock('@host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: fixture.language }, roleAssets: { proactivity: { defaultLevel: 'daily' } } }),
    onSettingsUpdated: vi.fn(), getApiKey: () => '',
  }),
}));
vi.mock('@host/services/core/sessionDefaults', () => ({ resolveSessionDefaultModelConfig: () => ({}) }));
vi.mock('@host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => 'chat', getSession: fixture.getSession,
    createSession: fixture.createSession, archiveSession: vi.fn(), updateMessage: vi.fn(),
  }),
}));
vi.mock('@host/services/desktop/meetingRecordsDefault', () => ({
  getMeetingRecordStore: () => ({
    get: (id: string) => ({ id, title: 'Planning' }),
    transcript: () => [{ text: 'Ship today. '.repeat(30) }],
    setMinutesState: vi.fn(), saveMinutes: fixture.saveMinutes,
  }),
}));
vi.mock('@host/services/roleAssets/roleFirstWake', async (importOriginal) => ({
  ...await importOriginal<typeof import('@host/services/roleAssets/roleFirstWake')>(),
  defaultFirstWakeRunner: fixture.runner,
}));
vi.mock('@host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => ({
      sendMessage: fixture.sendMessage, cancel: vi.fn(), setExecutionTopology: vi.fn(),
    }),
    setWorkingDirectory: fixture.setWorkingDirectory, cleanup: vi.fn(), whenAgentEventsSettled: vi.fn(),
  }),
}));
vi.mock('@host/services/core/databaseService', () => ({ getDatabase: () => ({ appendUsageRecord: vi.fn() }) }));
vi.mock('@host/platform', () => ({ Notification: { isSupported: () => false }, broadcastToRenderer: vi.fn() }));
vi.mock('@host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({ recordCreated: vi.fn(), recordEvent: vi.fn() }),
}));
vi.mock('@host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: async () => ({ written: [], skipped: [], historyAppended: true }),
}));
vi.mock('@host/agent/agentRegistry', () => ({ resolveAgent: () => undefined }));
vi.mock('@host/services/capabilities/capabilityCenterService', () => ({
  getCapabilityCenterService: () => ({ listCapabilities: async () => ({ items: [] }) }),
}));
vi.mock('@host/hooks', () => ({ createHookManager: () => ({ initialize: vi.fn(), hasHooksFor: () => false }) }));

const roleId = 'Analyst';
beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 12, 12));
  fixture.root = await fs.mkdtemp(join(tmpdir(), 'background-session-'));
  fixture.getSession.mockImplementation(async (id: string) => id === 'chat'
    ? { id, workingDirectory: fixture.current, modelConfig: {} }
    : { id, messages: [{ id: 'reply', role: 'assistant', content: 'Done <decision>report</decision>' }] });
  fixture.reservations.mockResolvedValue([]);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(fixture.root, { recursive: true, force: true });
});

async function runCadence(explicit?: string) {
  await assets.ensureRoleAssetDirs(roleId);
  await assets.appendRoleHistory(roleId, {
    date: '2026-06-11', artifactLabel: 'Report', artifactRef: join(fixture.root, 'report.md'), summary: 'Draft',
  });
  const check = vi.spyOn(preflight, 'preflightCadence');
  const instantiate = vi.spyOn(assets, 'instantiateRole');
  const result = explicit
    ? await wakeRole(roleId, 'cadence', { workspacePath: explicit })
    : await wakeRole(roleId, 'cadence');
  expect(result).toMatchObject({ status: 'completed', sessionId: 'child', decision: 'report' });
  expect(fixture.sendMessage).toHaveBeenCalledTimes(1);
  const dir = fixture.createSession.mock.calls[0][0].workingDirectory;
  expect(check.mock.calls[0][1]).toBe(dir);
  expect(instantiate.mock.calls[0][2]).toMatchObject({ workspacePath: dir });
  expect(fixture.setWorkingDirectory).toHaveBeenCalledWith('child', dir);
  return dir;
}

async function runMinutes() {
  enqueueMeetingMinutes('meeting');
  await drainMeetingMinutesQueue();
  expect(fixture.runner).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'child' }));
  expect(fixture.saveMinutes).toHaveBeenCalledWith('meeting', expect.objectContaining({
    decisions: [{ text: 'Ship', quote: 'Ship today' }],
  }));
  return fixture.createSession.mock.calls[0][0].workingDirectory;
}

describe.each([
  { source: 'role-wake', name: 'Task_0612_Analyst', language: 'en', run: runCadence },
  { source: 'meeting-minutes', name: '任务_0612_Planning', language: 'zh', run: runMinutes },
])('$source', ({ source, name, language, run }) => {
  beforeEach(() => {
    fixture.language = language;
    fixture.current = join(fixture.root, name);
  });

  it.each(['recycled', 'never created'])('isolates a planned chat folder (%s)', async (state) => {
    if (state === 'recycled') {
      await fs.mkdir(fixture.current);
      fixture.getSession.mockImplementationOnce(async () => {
        const chat = { id: 'chat', workingDirectory: fixture.current, modelConfig: {} };
        await fs.rmdir(chat.workingDirectory);
        return chat;
      });
    }
    fixture.reservations.mockResolvedValue([fixture.current + '-2']);
    const dir = await run();
    expect(existsSync(fixture.current)).toBe(false);
    expect(dir).not.toBe(fixture.current);
    expect(isPlannedSessionWorkDirectory(dir)).toBe(true);
    expect(dir).toBe(fixture.current + '-3');
    expect(existsSync(dir)).toBe(false);
  });

  it('warns and excludes the chat even if reservations fail', async () => {
    fixture.reservations.mockRejectedValueOnce(new Error('offline'));
    expect(await run()).toBe(fixture.current + '-2');
    expect(fixture.warn).toHaveBeenCalledWith('Background session workspace reservations unavailable', {
      source, error: 'Error: offline',
    });
  });

  it('keeps the user project', async () => {
    fixture.current = join(fixture.root, 'Project');
    await fs.mkdir(fixture.current);
    expect(await run()).toBe(fixture.current);
    expect(fixture.reservations).not.toHaveBeenCalled();
  });
});

it('cadence honors an explicit workspace even with a planned name', async () => {
  fixture.current = join(fixture.root, 'Task_0612_Chat');
  const explicit = join(fixture.root, 'Task_0612_Chosen');
  await fs.mkdir(explicit);
  expect(await runCadence(explicit)).toBe(explicit);
  expect(fixture.reservations).not.toHaveBeenCalled();
});
