import React from 'react';
import { useSurfaceExecutionConversation } from '../../../hooks/useSurfaceExecutionConversation';
import { RealtimeCodriveBar } from './index';
import { SurfaceExecutionConversationPanel } from './SurfaceExecutionConversationPanel';

interface SurfaceExecutionChatPanelProps {
  conversationId: string | null;
}

const ACTIVE_CODRIVE_STATES = new Set(['preparing', 'running', 'paused', 'waiting_human']);

export function SurfaceExecutionChatPanel({ conversationId }: SurfaceExecutionChatPanelProps) {
  const surfaceExecution = useSurfaceExecutionConversation(conversationId);
  if (!conversationId || !surfaceExecution.projection) return null;

  const activeCodriveSession = surfaceExecution.projection.sessions.find((item) => (
    item.source !== 'compat' && ACTIVE_CODRIVE_STATES.has(item.session.state)
  ));

  return (
    <div className="chat-col-pad mt-2 shrink-0">
      <div className="mx-auto max-h-[42vh] w-full max-w-3xl space-y-2 overflow-y-auto">
        {activeCodriveSession && (
          <RealtimeCodriveBar
            conversationId={conversationId}
            surfaceSessionId={activeCodriveSession.scope.surfaceSessionId}
            hideWhenIdle
          />
        )}
        <SurfaceExecutionConversationPanel
          conversationId={conversationId}
          sessions={surfaceExecution.projection.sessions.filter(item =>
            item.session.surface !== 'browser' || item.source === 'compat')}
          onControl={surfaceExecution.onControl}
        />
      </div>
    </div>
  );
}
