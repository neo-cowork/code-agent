import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { state, logTime, LIST_OUTPUT, MUST_TODAY_ANSWER } from './cronMailSyncFixtures';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { sanitizeToolResultsForHistoryWithCalls } from '../../../src/host/agent/messageHandling/converter';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { CRON_MAIL_SYNC_STALE_NOTICE, CRON_MAIL_SYNC_UNCONFIRMED_NOTICE } from '../../../src/host/cron/cronAgentPrompt';
import { loadRecentCronExecutions } from '../../../src/host/cron/cronPersistence';
import { getCronService } from '../../../src/host/cron/cronService';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronJobInput } from '../../../src/renderer/components/features/cron/types';
import { MAIL_APP_SYNC } from '../../../src/shared/constants';

const registry = getProtocolRegistry();
const registered = registry.has(mailSchema.name);
beforeAll(() => {
  getConnectorRegistry().register(mailConnector);
  if (!registered) registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
});
afterAll(() => {
  getConnectorRegistry().unregister(mailConnector.id);
  if (!registered) registry.unregister(mailSchema.name);
});

it.each([
  ['unavailable', '', 'no_mail_lines', 'no Mail log lines during the wait', false],
  ['none', 'Mail activity', 'none', "no inbox fetch from the server in Mail's sync log during the wait", false],
  ['unavailable', 'QUARANTINED DUE TO HIGH LOGGING VOLUME', 'quarantined', "Mail's sync log was quarantined by macOS", true],
] as const)('morning triage: %s (%s), without changing the notification gate', async (logState, eventMessage, cause, detail, stale) => {
  const account = 'Work';
  state.runProcess.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes('synchronize with acc')) return { stdout: `${account}|ok` };
    if (args.includes('set inboxRef to mailbox "INBOX" of acc')) {
      return { stdout: `${account}|${stale ? '2026-01-01T00:00:00' : ''}\n#account|${account}` };
    }
    if (args.includes('set msgRefs to messages of targetMailbox')) return { stdout: LIST_OUTPUT };
    throw new Error('unexpected Mail script');
  });
  state.runLog.mockImplementation(async (_file: string, args: string[]) => ({
    stdout: args.at(-1) === 'process == "Mail"' && eventMessage
      ? JSON.stringify({ eventMessage, timestamp: logTime(Date.now()) }) : '',
  }));
  let messages: Message[] = [];
  state.orchestrator = {
    setExecutionTopology: vi.fn(),
    getMessages: () => messages,
    sendMessage: async () => {
      const call: ToolCall = {
        id: 'call-mail', name: mailSchema.name, arguments: { action: 'list_messages', account, mailbox: 'INBOX' },
      };
      const result = await getToolResolver().execute(mailSchema.name, call.arguments, {
        workingDirectory: process.cwd(), currentToolCallId: call.id,
        abortSignal: new AbortController().signal, requestPermission: async () => true,
      } as never);
      expect(result.success).toBe(true);
      messages = [
        { id: 'u1', role: 'user', content: 'morning triage', timestamp: 1 },
        { id: 'a1', role: 'assistant', content: '', toolCalls: [call], timestamp: 2 },
        { id: 't1', role: 'tool', content: result.output ?? '', timestamp: 3, toolResults: sanitizeToolResultsForHistoryWithCalls([{ toolCallId: call.id, ...result }], [call]) },
        { id: 'final', role: 'assistant', content: MUST_TODAY_ANSWER, timestamp: 4 },
      ];
    },
  };
  const template = CRON_TEMPLATES.find(item => item.id === 'morning-triage');
  if (!template) throw new Error('morning-triage template not found');
  const service = getCronService();
  const job = await service.createJob(buildCronJobInput(template.generate({}, 'zh')));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settled = service.triggerJob(job.id);
  try {
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
  } finally {
    vi.useRealTimers();
  }
  const execution = await settled;
  const result = loadRecentCronExecutions(5).find(item => item.id === execution?.id)?.result as
    { digest: { summary: string } } | undefined;
  expect(execution?.status).toBe('completed');
  expect(result).toMatchObject(stale
    ? { urgency: 'can_wait', mailSyncStale: true }
    : { urgency: 'can_wait', mailSyncUnconfirmed: true });
  expect(result?.digest.summary.split('\n').slice(0, 2)).toEqual([
    'urgency: can_wait', stale ? CRON_MAIL_SYNC_STALE_NOTICE : CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
  ]);
  expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  expect(state.log.warn.mock.calls.filter(([message]) => message === 'Mail sync before read')).toEqual([
    ['Mail sync before read', expect.objectContaining({
      failures: [expect.objectContaining({ account, reason: stale ? 'stale' : 'not_fetched' })],
      detail: `${account}: ${detail}`, syncLog: [{ account, state: logState, cause }],
    })],
  ]);
});
