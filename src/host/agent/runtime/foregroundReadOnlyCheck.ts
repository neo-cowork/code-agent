import type { ToolCall } from '../../../shared/contract';
import { isKnownSafeCommand } from '../../security/commandSafety';
import { isBashToolName } from '../../tools/toolNames';
import type { RuntimeContext } from './runtimeContext';

function hasEarlierToolResult(ctx: RuntimeContext): boolean {
  const turnId = ctx.turn.currentTurnId;
  if (!turnId) return false;
  // setupIteration rotates turnId between tool rounds of one user submission.
  // Its trace spans those rounds, but never look past the current user message.
  const traceId = ctx.stats.traceId;
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const message = ctx.messages[i];
    if (message.visibility === 'rewound') continue;
    if (message.role === 'user' && !message.isMeta) break;
    if (message.role !== 'tool' || !message.toolResults?.length) continue;
    const correlation = message.metadata?.correlation;
    if (correlation?.turnId === turnId || (traceId && correlation?.traceId === traceId)) return true;
  }
  return false;
}

// Answering a question about an existing result is not a new action request.
export async function isReadOnlyShellCheck(ctx: RuntimeContext, denied: readonly ToolCall[]): Promise<boolean> {
  if (!denied.length || !denied.every((call) => {
    const command = call.arguments?.command;
    return isBashToolName(call.name) && typeof command === 'string' && isKnownSafeCommand(command);
  })) return false;
  if (!hasEarlierToolResult(ctx)) return false;

  // Load lazily to avoid the TaskManager -> agent runtime import cycle.
  const { getSessionCommandCenter } = await import('../../services/commandCenter/sessionCommandCenter');
  return getSessionCommandCenter().list(ctx.sessionId).some(
    (task) => task.status === 'cancelled' || task.status === 'failed',
  );
}
