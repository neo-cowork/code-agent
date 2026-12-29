import { createLogger } from '../../services/infra/logger';
import type { RuntimeContext } from './runtimeContext';

const logger = createLogger('SettledDelegateCloseGate');

// The result can arrive while the foreground model is composing its reply.
// The separate receipt waits for this run to yield, so refresh the draft once.
export async function settledDelegateReminder(ctx: RuntimeContext): Promise<string | undefined> {
  if (!ctx.foregroundToolFace || ctx.auxiliaryRun || ctx.historyVisibility === 'meta') return;

  const ids = new Set<string>();
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const message = ctx.messages[i];
    if (message.role === 'user') break;
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      if (call.name === 'delegate_task') ids.add(call.id);
    }
  }
  if (!ids.size) return;

  const { getSessionCommandCenter } = await import('../../services/commandCenter/sessionCommandCenter');
  const tasks = getSessionCommandCenter().list(ctx.sessionId)
    .filter(task => task.toolCallId && ids.has(task.toolCallId));
  if (ctx.control.isCancelled || !tasks.some(({ status }) =>
    status === 'completed' || status === 'failed' || status === 'cancelled')) return;

  logger.info('Refreshing foreground reply after delegation ended', {
    sessionId: ctx.sessionId, tasks: tasks.map(({ id, status }) => ({ id, status })),
  });
  return [
    'Current background tasks:',
    ...tasks.map(task => `${JSON.stringify(task.shortName)}: ${task.status}`),
    'Do not describe ended tasks as running, queued or pending. Their results will be posted separately right after this reply.',
    "Still answer the rest of the user's request.",
  ].join('\n');
}
