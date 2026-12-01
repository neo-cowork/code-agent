import React, { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { ErrorBoundary } from '../../ErrorBoundary';
import { ChatTraceFallback } from './ChatTraceFallback';
import { isSessionTurnActiveNow } from '../../../hooks/useSessionTurnActive';
import { useSessionStore } from '../../../stores/sessionStore';

interface McpAppConversation {
  sessionId: string;
  sendText(serverName: string, text: string): Promise<boolean>;
}

const McpAppConversationContext = createContext<McpAppConversation | null>(null);

export function useMcpAppConversation(): McpAppConversation | null {
  return useContext(McpAppConversationContext);
}

export function McpAppConversationProvider({ children, sessionId, buildEnvelope, send }: {
  children: ReactNode;
  sessionId: string | null;
  buildEnvelope: (text: string) => ConversationEnvelope;
  send: (envelope: ConversationEnvelope) => Promise<boolean>;
}) {
  const sending = useRef(new Set<string>());
  const conversation = useMemo<McpAppConversation | null>(() => {
    if (!sessionId) return null;
    return {
      sessionId,
      async sendText(serverName, text) {
        if (useSessionStore.getState().currentSessionId !== sessionId
          || isSessionTurnActiveNow(sessionId) || sending.current.has(sessionId)) return false;
        sending.current.add(sessionId);
        try {
          return await send({
            ...buildEnvelope(text),
            sessionId,
            context: { mcpAppSource: serverName, memoryTainted: true },
          });
        } finally {
          sending.current.delete(sessionId);
        }
      },
    };
  }, [sessionId, buildEnvelope, send]);
  return (
    <ErrorBoundary key={sessionId ?? 'no-session'} fallback={<ChatTraceFallback />}>
      <McpAppConversationContext.Provider value={conversation}>{children}</McpAppConversationContext.Provider>
    </ErrorBoundary>
  );
}
