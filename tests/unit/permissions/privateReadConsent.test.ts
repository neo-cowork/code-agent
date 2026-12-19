import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { calendarModule } from '../../../src/host/tools/modules/connectors/calendar';
import { remindersModule } from '../../../src/host/tools/modules/connectors/reminders';
import { mailModule } from '../../../src/host/tools/modules/connectors/mail';
import { mailSendModule } from '../../../src/host/tools/modules/connectors/mailSend';
import { meetingRecordsModule } from '../../../src/host/tools/modules/lightMemory/meetingRecords';
import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';

const connector = vi.hoisted(() => ({ execute: vi.fn(async () => ({ data: [] })) }));
vi.mock('../../../src/host/connectors', async (original) => ({
  ...await original<typeof import('../../../src/host/connectors')>(),
  getConnectorRegistry: () => ({ get: () => connector }),
}));

const reads = [calendarModule, remindersModule, mailModule, meetingRecordsModule];
const registered: string[] = [];
beforeAll(() => {
  const registry = getProtocolRegistry();
  for (const mod of [...reads, mailSendModule]) {
    if (registry.has(mod.schema.name)) continue;
    registry.register(mod.schema, async () => mod);
    registered.push(mod.schema.name);
  }
});
afterAll(() => registered.forEach(name => getProtocolRegistry().unregister(name)));

function setup(mode: ToolExecutorConfig['permissionModeOverride'] = 'default') {
  const ask = vi.fn<ToolExecutorConfig['requestPermission']>().mockResolvedValue({ approved: false, denialSource: 'user' });
  const executor = new ToolExecutor({ workingDirectory: tmpdir(), requestPermission: ask, permissionModeOverride: mode });
  executor.setAuditEnabled(false);
  const options = { sessionId: randomUUID(), sourceMessageId: randomUUID() };
  return { executor, ask, options };
}

const matrix = reads.flatMap(({ schema }) =>
  schema.inputSchema.properties!.action.enum!.map(action => [schema.name, String(action)] as const));
it.each(matrix)('first read %s %s', async (tool, action) => {
  const { executor, ask, options } = setup();
  const result = await executor.execute(tool, { action }, options);
  console.log(tool, action, ask.mock.calls.length, ask.mock.calls[0]?.[0].reason, result.success);
  expect(ask).toHaveBeenCalledTimes(tool === 'meeting_records' ? 0 : 1);
});
