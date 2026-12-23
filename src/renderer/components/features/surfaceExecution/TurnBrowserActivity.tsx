import React from 'react';
import type { TraceTurn } from '@shared/contract/trace';
import { useI18n } from '../../../hooks/useI18n';
import { useSurfaceExecutionConversation } from '../../../hooks/useSurfaceExecutionConversation';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { backgroundTaskLabel } from '../../../utils/agentRoleLabel';
import { traceTerminalToolCall } from '../../../utils/toolCallTerminalState';
import { delegatedBackgroundTaskId } from '../chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { SurfaceExecutionConversationPanel } from './SurfaceExecutionConversationPanel';

/** The title given when this task was delegated. Undefined when no call in the conversation started it. */
function delegatedTitle(turns: TraceTurn[], taskId: string): string | undefined {
  const call = turns.flatMap(item => item.nodes).find(({ toolCall }) => toolCall?.name === 'delegate_task'
    && delegatedBackgroundTaskId(traceTerminalToolCall(toolCall)) === taskId);
  return typeof call?.toolCall?.args.title === 'string' ? call.toolCall.args.title : undefined;
}

export function TurnBrowserActivity({ conversationId, turn, turns }: {
  conversationId: string;
  turn?: TraceTurn;
  turns: TraceTurn[];
}) {
  const { projection, onControl } = useSurfaceExecutionConversation(conversationId);
  const tasks = useBackgroundTaskStore(state => state.tasks);
  const { t } = useI18n();
  if (!projection) return null;
  const sessions = projection.sessions.filter(({ session, source }) => {
    if (session.surface !== 'browser' || source === 'compat') return false;
    // Trace IDs may be local sequence numbers. Prefer a matching user message, then the start interval.
    const owner = (session.turnId && turns.find(item => !item.standalone && item.nodes.some(node =>
      node.type === 'user' && (node.messageId === session.turnId || node.metadata?.neoTag?.sourceTurnId === session.turnId))))
      || turns.findLast(item => !item.standalone && item.startTime <= session.startedAt);
    // The member view and a partially loaded conversation may have no row for this live task.
    if (!turn) return !owner && session.state !== 'completed' && session.state !== 'failed';
    return owner?.turnId === turn.turnId;
  });
  if (!sessions.length) return null;
  // One request may delegate several tasks. Each runs under its own task id, so name that task, not the whole request.
  const goalOf = (runId: string) => {
    const task = tasks.find(item => item.id === runId);
    const title = task?.title ?? delegatedTitle(turns, runId);
    if (!title) return turn?.nodes.find(node => node.type === 'user')?.content ?? '';
    const label = backgroundTaskLabel(task ?? { source: 'delegate_task', title }, t);
    return label === t.agentRoleLabels.roles.background ? '' : label;
  };
  return <SurfaceExecutionConversationPanel
    conversationId={conversationId}
    sessions={sessions}
    browserGoal={({ session }) => goalOf(session.runId)}
    onControl={onControl}
    className={turn ? 'my-3' : 'chat-col-pad max-h-[42vh] shrink-0 overflow-y-auto'}
  />;
}
