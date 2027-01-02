import type { RuntimeContext } from './runtimeContext';
import type { SessionCommandTask } from '../../services/commandCenter/sessionCommandCenter';
import { currentMessages } from './documentEvidenceBoundary';
import { delegateTaskSchema } from '../../tools/modules/commandCenter/sessionCommandCenter.schema';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import { getHeldBackgroundShellCopy, mentionsTimeoutRerunRequest } from '../../../shared/i18n/heldBackgroundShell';

/** Its helper, or an earlier click, already runs the stopped command again. Saying so is a true answer. */
function runsAgain(task: SessionCommandTask): boolean {
  return Boolean(task.earlierStop?.again
    || (task.rerunsStoppedCommand && !task.commandLimitMs && (task.status === 'running' || task.status === 'queued')));
}

/**
 * A click on "Re-run" asks for one thing. Models have answered it with "it has been restarted" and started nothing,
 * so this goes by what happened in the turn and never by how the reply is worded.
 */
async function rerunLeftOut(ctx: Pick<RuntimeContext, 'foregroundToolFace' | 'sessionId' | 'messages'>): Promise<boolean> {
  if (!ctx.foregroundToolFace) return false;
  const turn = currentMessages(ctx.messages);
  // The copy in memory can carry host text around the user's words. The stored one decides below.
  if (!mentionsTimeoutRerunRequest(turn[0]?.content)) return false;
  // A refused or failed call was a real attempt, and its own result says so.
  if (turn.some((message) => message.toolCalls?.some((call) => call.name === delegateTaskSchema.name))) return false;
  // Load lazily to avoid the TaskManager -> agent runtime import cycle.
  const { getSessionCommandCenter } = await import('../../services/commandCenter/sessionCommandCenter');
  const tasks = getSessionCommandCenter().list(ctx.sessionId);
  if (!tasks.some((task) => task.commandLimitMs) || tasks.some(runsAgain)) return false;
  const { clickedRerun } = await import('../../tools/modules/commandCenter/sessionCommandCenter');
  const click = await clickedRerun(ctx.sessionId, turn[0]?.id);
  if (!click) return false;
  // The host can hand a step over by itself, without a call from the model.
  return !tasks.some((task) => task.createdAt >= click.timestamp);
}

/** Sends the reply back once. If still nothing was started, the reply opens with that fact. */
export async function applyTimeoutRerunGate(
  ctx: Pick<RuntimeContext, 'foregroundToolFace' | 'sessionId' | 'messages'>,
  content: string,
  canSendBack: boolean,
): Promise<{ content: string; prompt?: string }> {
  if (!content.trim() || !await rerunLeftOut(ctx)) return { content };
  const copy = getHeldBackgroundShellCopy(resolveSessionTaskResultLocale());
  return canSendBack ? { content, prompt: copy.rerunLeftOut(delegateTaskSchema.name) } : { content: `${copy.rerunNotStarted}\n\n${content}` };
}
