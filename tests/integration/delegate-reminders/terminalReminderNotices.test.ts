import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import type { SessionCommandTask } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { readOutcomeFields } from '../../../src/host/services/commandCenter/sessionTaskOutcomeFields';
import { projectTerminalResult } from '../../../src/host/services/commandCenter/terminalResultProjection';
import { getHostConnectorCopy } from '../../../src/shared/i18n/hostConnectorCopy';

const harness = vi.hoisted(() => ({
  messages: [] as Message[],
  send: vi.fn(async (_sessionId: string, message: Message) => { harness.messages.push(message); }),
  broadcast: vi.fn(),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: harness.send }),
}));
vi.mock('../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/task/TaskManager')>(),
  getTaskManager: () => ({
    broadcastPersistedMessage: harness.broadcast,
    deliverForegroundReply: harness.send,
    emitAgentEventForSession: harness.broadcast,
  }),
}));

const warning = getHostConnectorCopy('en').reminders.uncertainCreated;
const base = {
  id: 'reminder-task', sessionId: 'budget', title: 'Budget review', shortName: 'Review',
  status: 'failed', createdAt: 1, detail: warning, resultText: warning,
  ...readOutcomeFields({ error: warning, unconfirmedWriteOutcome: 'uncertain', outcome: { status: 'partial' } }),
} as SessionCommandTask;

describe('other terminal notices in a delegated reminder task', () => {
  beforeEach(() => {
    harness.messages.length = 0;
    vi.clearAllMocks();
  });

  it('delivers the delete-incomplete reply and does not mark confirmed leftovers as unverified', async () => {
    const detail = 'The file was not deleted.';
    await projectTerminalResult({
      ...base, leftoverPaths: ['budget.txt'], detail, resultText: detail,
      stopped: { kind: 'error', content: detail },
    }, 'failed');
    const [result, reply] = harness.messages;
    expect(reply?.id).toBe('session-delete-incomplete-reminder-task');
    expect(reply.content).toContain(detail);
    expect(reply.content).toContain(warning);
    expect(result.metadata?.backgroundTaskResult?.status).toBe('failed');
    expect(result.metadata?.backgroundTaskResult?.unconfirmedWrite).toBeUndefined();
  });

  it('retains the step limit notice alongside the uncertain write', async () => {
    const content = 'Stopped at the step limit.';
    await projectTerminalResult({ ...base, stopped: { kind: 'step_cap', content } }, 'failed');
    const [result, note] = harness.messages;
    expect(note?.metadata?.backgroundTaskStopped?.kind).toBe('step_cap');
    expect(note.content).toContain(content);
    expect(note.content).toContain(warning);
    expect(result.metadata?.backgroundTaskResult?.unconfirmedWrite).toBe(true);
  });

  it('keeps the ordinary warning on the fixed foreground reply path without a second stop note', async () => {
    await projectTerminalResult({ ...base, stopped: { kind: 'error', content: warning } }, 'failed');
    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0].metadata?.backgroundTaskResult?.unconfirmedWrite).toBe(true);
    expect(harness.broadcast).toHaveBeenCalledWith('budget', harness.messages[0]);
  });
});
