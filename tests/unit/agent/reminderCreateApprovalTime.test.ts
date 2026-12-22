import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  connectorExecute: vi.fn(),
  getSchemas: vi.fn(),
  has: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock('../../../src/host/tools/protocolRegistry', () => ({
  getProtocolRegistry: () => ({
    getSchemas: mocks.getSchemas,
    has: mocks.has,
    resolve: mocks.resolve,
  }),
  isProtocolToolName: vi.fn(() => false),
  resetProtocolRegistry: vi.fn(),
}));

vi.mock('../../../src/host/tools/protocolToolRegistration', () => ({
  getProtocolToolSchemas: mocks.getSchemas,
  hasProtocolTool: mocks.has,
  resolveProtocolTool: mocks.resolve,
  registerProtocolTool: vi.fn(),
  unregisterProtocolTool: vi.fn(),
  setProtocolToolRegistryPort: vi.fn(),
}));

vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({
    getAllToolMeta: () => ({}),
  }),
}));

vi.mock('../../../src/host/mcp', () => ({
  getMCPClient: () => ({
    getToolDefinitions: () => [],
    parseMCPToolName: () => null,
  }),
}));

vi.mock('../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({
    isCacheable: () => false,
    get: () => null,
    set: vi.fn(),
    invalidateForPath: vi.fn(),
    invalidateForWorkspace: vi.fn(),
  }),
}));

vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));


vi.mock('../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => ({ execute: mocks.connectorExecute }) }),
}));

import { remindersCreateModule } from '../../../src/host/tools/modules/connectors/remindersCreate';
import type { PermissionRequestData } from '../../../src/host/tools/types';
const { ToolExecutor } = await import('../../../src/host/tools/toolExecutor');
const { resetToolResolver } = await import('../../../src/host/tools/dispatch/toolResolver');

let session = 0;
function executor(requestPermission: ConstructorParameters<typeof ToolExecutor>[0]['requestPermission']) {
  const instance = new ToolExecutor({ workingDirectory: process.cwd(), requestPermission, forcePermissionHandler: true });
  instance.setAuditEnabled(false);
  return instance;
}

describe('reminder wall-clock normalization before executor approval', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-08T15:30:00Z'));
    resetToolResolver();
    vi.stubEnv('TZ', 'Asia/Shanghai');
    mocks.getSchemas.mockReturnValue([remindersCreateModule.schema]);
    mocks.has.mockImplementation((name: string) => name === 'reminders_create');
    mocks.resolve.mockImplementation(() => remindersCreateModule.createHandler());
    mocks.connectorExecute.mockReset();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('shows the normalized instant on the real card before dispatching public execute', async () => {
    const ms = Date.parse('2026-11-09T01:00:00Z');
    const requestPermission = vi.fn(async (request: PermissionRequestData) => {
      expect(mocks.connectorExecute).not.toHaveBeenCalled();
      expect(request.details).toMatchObject({ remind_at_ms: ms, preview: { summary: '创建提醒', diff: expect.stringContaining('2026/11/9 09:00:00') } });
      expect(request.details).not.toHaveProperty('remind_at_local');
      return true;
    });
    mocks.connectorExecute.mockResolvedValue({ data: { id: 'actual', list: '提醒事项', title: 'Report', completed: false, remindAtMs: ms } });
    const args = { title: 'Report', remind_at_local: '2026-11-09 09:00' };
    const result = await executor(requestPermission).execute('reminders_create', args, { sessionId: `local-${++session}` });
    expect(result).toMatchObject({ success: true, output: expect.stringContaining('提醒时间：2026-11-09 周一 09:00 (UTC+8)（明天，Asia/Shanghai）') });
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(mocks.connectorExecute).toHaveBeenCalledWith('create_reminder', { title: 'Report', remind_at_ms: ms });
    expect(args).not.toHaveProperty('remind_at_ms');
  });

  it('preserves an approval-card time edit instead of restoring stale local input', async () => {
    const editedMs = Date.parse('2026-11-09T02:15:00Z');
    mocks.connectorExecute.mockResolvedValue({ data: { id: 'edited', list: 'Work', title: 'Report', completed: false, remindAtMs: editedMs } });
    const requestPermission = vi.fn(async (request: PermissionRequestData) => {
      expect(request.details).toHaveProperty('remind_at_ms', Date.parse('2026-11-09T01:00:00Z'));
      return { approved: true, updatedArgs: { remind_at_ms: editedMs } };
    });
    const result = await executor(requestPermission).execute('reminders_create', { list: 'Work', title: 'Report', remind_at_local: '2026-11-09 09:00' }, { sessionId: `edit-${++session}` });
    expect(result).toMatchObject({ success: true, output: expect.stringContaining('2026-11-09 周一 10:15') });
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(mocks.connectorExecute).toHaveBeenCalledWith('create_reminder', { list: 'Work', title: 'Report', remind_at_ms: editedMs });
  });

  it.each(['bad', '2026-02-30 09:00'])('returns INVALID_ARGS for %s before the approval card', async (local) => {
    const requestPermission = vi.fn(async () => true);
    expect(await executor(requestPermission).execute('reminders_create', { title: 'Bad', remind_at_local: local }, { sessionId: `invalid-${++session}` })).toMatchObject({ success: false, metadata: { code: 'INVALID_ARGS' } });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(mocks.connectorExecute).not.toHaveBeenCalled();
  });

  it('keeps epoch-only input unchanged before approval and dispatch', async () => {
    const ms = Date.parse('2026-11-09T01:00:00Z');
    const args = { title: 'Epoch', remind_at_ms: ms };
    const requestPermission = vi.fn(async (request: PermissionRequestData) => {
      expect(request.details).toHaveProperty('remind_at_ms', ms);
      return true;
    });
    mocks.connectorExecute.mockResolvedValue({ data: { id: 'epoch', list: 'Work', title: 'Epoch', completed: false, remindAtMs: ms } });
    expect(await executor(requestPermission).execute('reminders_create', args, { sessionId: `epoch-${++session}` })).toMatchObject({ success: true, output: expect.stringContaining('2026-11-09 周一 09:00') });
    expect(mocks.connectorExecute).toHaveBeenCalledWith('create_reminder', args);
  });

  it('still denies a normalized create when approval is refused', async () => {
    const requestPermission = vi.fn(async () => false);
    expect(await executor(requestPermission).execute('reminders_create', { title: 'Denied', remind_at_local: '2026-11-09 09:00' }, { sessionId: `deny-${++session}` })).toMatchObject({ success: false });
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(mocks.connectorExecute).not.toHaveBeenCalled();
  });

  it('rejects a past local time before any approval card is requested', async () => {
    vi.setSystemTime(new Date('2026-11-09T15:17:00Z'));
    const requestPermission = vi.fn(async () => true);
    const result = await executor(requestPermission).execute('reminders_create', { title: 'groceries', remind_at_local: '2026-11-09 20:30' }, { sessionId: `past-${++session}` });
    expect(result).toMatchObject({ success: false, metadata: { code: 'REMINDER_TIME_IN_PAST' }, error: expect.stringContaining('Do not create this reminder') });
    expect(result.error).toContain('Asia/Shanghai');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(mocks.connectorExecute).not.toHaveBeenCalled();
  });

  it('rejects the exact 2026-11-14 20:30 bug case at 23:17 PST with no success text, approval or connector call', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.setSystemTime(new Date('2026-11-14T23:17:00-08:00'));
    const requestPermission = vi.fn(async () => true);
    const result = await executor(requestPermission).execute('reminders_create', { title: '买菜', remind_at_local: '2026-11-14 20:30' }, { sessionId: `bugclock-${++session}` });
    expect(result).toMatchObject({ success: false, metadata: { code: 'REMINDER_TIME_IN_PAST' } });
    expect(result.error).toContain('2026-11-14 20:30');
    expect(result.error).toContain('2026-11-14 23:17');
    expect(result.error).toContain('2026-11-15 20:30');
    expect(result.error).not.toContain('已创建提醒');
    expect(result.error).not.toContain('提醒时间：');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(mocks.connectorExecute).not.toHaveBeenCalled();
    // Control: the same args at 18:00 PST the same evening are in the future
    // and must still reach the approval card, so the rejection above is the
    // past-time guard and not argument parsing.
    vi.setSystemTime(new Date('2026-11-14T18:00:00-08:00'));
    const controlPermission = vi.fn(async () => false);
    await executor(controlPermission).execute('reminders_create', { title: '买菜', remind_at_local: '2026-11-14 20:30' }, { sessionId: `bugclock-ctrl-${++session}` });
    expect(controlPermission).toHaveBeenCalledOnce();
    expect(mocks.connectorExecute).not.toHaveBeenCalled();
  });

  it('rejects a past remind_at_ms passed directly', async () => {
    vi.setSystemTime(new Date('2026-11-09T15:17:00Z'));
    const requestPermission = vi.fn(async () => true);
    const result = await executor(requestPermission).execute('reminders_create', { title: 'x', remind_at_ms: Date.parse('2026-11-09T01:00:00Z') }, { sessionId: `pastms-${++session}` });
    expect(result).toMatchObject({ success: false, metadata: { code: 'REMINDER_TIME_IN_PAST' } });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('time within the 60s grace proceeds to approval', async () => {
    vi.setSystemTime(new Date('2026-11-09T01:00:30Z'));
    const requestPermission = vi.fn(async () => false);
    await executor(requestPermission).execute('reminders_create', { title: 'x', remind_at_local: '2026-11-09 09:00' }, { sessionId: `grace-${++session}` });
    expect(requestPermission).toHaveBeenCalledOnce();
  });

  it.each([
    { title: '给牙医打电话', notes: '提醒：给牙医打电话' },
    { title: '买菜', notes: '提醒：买菜' },
    { title: '发周报', notes: '发周报' },
  ])('approval card omits a note that restates the title: %j', async (input) => {
    const ms = Date.parse('2026-11-09T01:00:00Z');
    const requestPermission = vi.fn(async (request: PermissionRequestData) => {
      expect(request.details).not.toHaveProperty('notes');
      expect(request.details).toMatchObject({ title: input.title, remind_at_ms: ms });
      return true;
    });
    mocks.connectorExecute.mockResolvedValue({
      data: { id: 'dropped-note', list: '提醒事项', title: input.title, completed: false, remindAtMs: ms },
    });
    const result = await executor(requestPermission).execute(
      'reminders_create',
      { ...input, remind_at_local: '2026-11-09 09:00' },
      { sessionId: `notes-${++session}` },
    );
    expect(result.success).toBe(true);
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(mocks.connectorExecute).toHaveBeenCalledWith('create_reminder', { title: input.title, remind_at_ms: ms });
    expect(JSON.stringify(result)).not.toContain('备注');
  });

  it('approval card keeps a note the user wrote', async () => {
    const ms = Date.parse('2026-11-09T01:00:00Z');
    const requestPermission = vi.fn(async (request: PermissionRequestData) => {
      expect(request.details).toMatchObject({ title: '发周报', notes: '带上Q3数据', remind_at_ms: ms });
      return true;
    });
    mocks.connectorExecute.mockResolvedValue({
      data: { id: 'kept-note', list: '提醒事项', title: '发周报', completed: false, remindAtMs: ms },
    });
    const result = await executor(requestPermission).execute(
      'reminders_create',
      { title: '发周报', notes: '带上Q3数据', remind_at_local: '2026-11-09 09:00' },
      { sessionId: `kept-note-${++session}` },
    );
    expect(result.success).toBe(true);
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(mocks.connectorExecute).toHaveBeenCalledWith(
      'create_reminder',
      { title: '发周报', notes: '带上Q3数据', remind_at_ms: ms },
    );
  });

  it('rejects an approval-card edit to a past instant at dispatch', async () => {
    const requestPermission = vi.fn(async () => ({ approved: true, updatedArgs: { remind_at_ms: Date.parse('2026-10-01T00:00:00Z') } }));
    const result = await executor(requestPermission).execute('reminders_create', { list: 'Work', title: 'x', remind_at_local: '2026-11-09 09:00' }, { sessionId: `editpast-${++session}` });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toContain('REMINDER_TIME_IN_PAST');
    expect(mocks.connectorExecute).not.toHaveBeenCalled();
  });
});
