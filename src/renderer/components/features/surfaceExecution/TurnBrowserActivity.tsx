import React from 'react';
import type { TraceTurn } from '@shared/contract/trace';
import { useSurfaceExecutionConversation } from '../../../hooks/useSurfaceExecutionConversation';
import { SurfaceExecutionConversationPanel } from './SurfaceExecutionConversationPanel';

export function TurnBrowserActivity({ conversationId, turn, turns }: {
  conversationId: string;
  turn?: TraceTurn;
  turns: TraceTurn[];
}) {
  const { projection, onControl } = useSurfaceExecutionConversation(conversationId);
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
  return <SurfaceExecutionConversationPanel
    conversationId={conversationId}
    sessions={sessions}
    browserGoal={turn?.nodes.find(node => node.type === 'user')?.content ?? ''}
    onControl={onControl}
    className={turn ? 'my-3' : 'chat-col-pad max-h-[42vh] shrink-0 overflow-y-auto'}
  />;
}
