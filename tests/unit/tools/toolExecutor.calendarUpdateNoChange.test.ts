import os from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';

const executeConnector = vi.fn();
vi.mock('../../../src/host/connectors', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors')>(),
  getConnectorRegistry: () => ({
    get: (name: string) => name === 'calendar' ? { execute: executeConnector } : undefined,
  }),
}));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  resetProtocolRegistry();
});
afterAll(() => {
  Object.defineProperty(process, 'platform', platform);
  resetProtocolRegistry();
});

it.each([
  ['unknown field', { start_time: '2026-12-03 16:00' }],
  ['notes only', { notes: 'Bring the agenda' }],
] as const)('calendar update replay (%s): zero cards for the invalid call, one for the corrected call', async (_label, invalidFields) => {
  const event = { uid: 'evt-1', calendar: 'Work', title: 'Team sync', startAtMs: 1_800_000_000_000, endAtMs: 1_800_001_800_000 };
  executeConnector.mockReset();
  executeConnector.mockResolvedValue({ data: event });
  const requestPermission = vi.fn<ToolExecutorConfig['requestPermission']>()
    .mockResolvedValue({ approved: true, approvalSource: 'user' });
  const executor = new ToolExecutor({ workingDirectory: os.tmpdir(), requestPermission, forcePermissionHandler: true });
  executor.setAuditEnabled(false);
  const target = { calendar: event.calendar, event_uid: event.uid };
  const context = { sessionId: 'calendar-update-replay' };

  const invalid = await executor.execute('calendar_update_event', { ...target, ...invalidFields }, context);
  expect(requestPermission).not.toHaveBeenCalled();
  expect(executeConnector).not.toHaveBeenCalled();
  expect(invalid).toMatchObject({
    success: false,
    metadata: { code: 'INVALID_ARGS' },
    error: expect.stringMatching(/title.*start_local.*start_ms.*end_local.*end_ms.*location/),
  });

  const corrected = await executor.execute('calendar_update_event', { ...target, start_local: '2026-12-03 16:00' }, context);
  expect(requestPermission).toHaveBeenCalledTimes(1);
  const startMs = new Date(2026, 11, 3, 16).getTime();
  expect(requestPermission.mock.calls[0]![0].details).toMatchObject({ title: event.title, start_ms: startMs });
  expect(corrected.success).toBe(true);
  expect(executeConnector.mock.calls.filter(([action]) => action === 'update_event')).toEqual([
    ['update_event', { ...target, start_ms: startMs }],
  ]);
});
