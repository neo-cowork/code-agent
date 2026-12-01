import { afterEach, describe, expect, it } from 'vitest';
import { classifyToolCalls } from '../../../src/host/agent/toolExecution/parallelStrategy';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { calendarCreateEventSchema } from '../../../src/host/tools/modules/connectors/calendarCreateEvent.schema';
import { mailDraftSchema } from '../../../src/host/tools/modules/connectors/mailDraft.schema';
import { remindersCreateSchema } from '../../../src/host/tools/modules/connectors/remindersCreate.schema';
import type { ToolCall } from '../../../src/shared/contract';
import type { ToolSchema } from '../../../src/host/protocol/tools';

const options = { workspace: '/tmp/connector-segments', cwd: '/tmp/connector-segments' };

function call(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, name, arguments: args };
}

/** darwin 启动已注册这三件；其他平台补登记，测完卸掉，不换掉已有 loader。 */
function ensureSchemas(schemas: readonly ToolSchema[]): () => void {
  const registry = getProtocolRegistry();
  const added: string[] = [];
  for (const schema of schemas) {
    if (registry.has(schema.name)) continue;
    registry.register(schema, async () => ({ schema, execute: async () => ({ success: true, output: '' }) }) as never);
    added.push(schema.name);
  }
  return () => {
    for (const name of added) registry.unregister(name);
  };
}

describe('connector writes share a segment across apps', () => {
  let restore = (): void => {};
  afterEach(() => restore());

  it('reminders + calendar + mail_draft are one segment; two calendar creates stay two segments', () => {
    restore = ensureSchemas([remindersCreateSchema, calendarCreateEventSchema, mailDraftSchema]);
    const mixed = classifyToolCalls([
      call('1', 'reminders_create', { title: 'submit weekly report' }),
      call('2', 'calendar_create_event', { title: 'product review' }),
      call('3', 'mail_draft', { subject: 'weekly progress', to: ['colleague@example.com'] }),
    ], undefined, options);
    expect(mixed.segments).toHaveLength(1);
    expect(mixed.segments[0]?.map((entry) => entry.toolCall.name)).toEqual([
      'reminders_create',
      'calendar_create_event',
      'mail_draft',
    ]);
    expect(mixed.deferred).toEqual([]);

    const sameApp = classifyToolCalls([
      call('1', 'calendar_create_event', { title: 'product review' }),
      call('2', 'calendar_create_event', { title: 'staff meeting' }),
    ], undefined, options);
    expect(sameApp.segments).toHaveLength(2);
    expect(sameApp.segments.map((segment) => segment.map((entry) => entry.toolCall.name))).toEqual([
      ['calendar_create_event'],
      ['calendar_create_event'],
    ]);
  });
});
