import React, { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { generateMessageId } from '@shared/utils/id';
import { ErrorBoundary } from '../../ErrorBoundary';
import { ChatTraceFallback } from './ChatTraceFallback';
import { isSessionTurnActiveNow } from '../../../hooks/useSessionTurnActive';
import { useSessionStore } from '../../../stores/sessionStore';
import { enqueueQueuedInput, notifyViewEnqueue } from '../../../services/queuedInputClient';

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
  const pendingEnqueues = useRef(new Map<string, Promise<boolean>>());
  const sending = useRef(new Set<string>());
  const conversation = useMemo<McpAppConversation | null>(() => {
    if (!sessionId) return null;
    return {
      sessionId,
      async sendText(serverName, text) {
        if (useSessionStore.getState().currentSessionId !== sessionId) return false;
        const active = isSessionTurnActiveNow(sessionId);
        const previous = pendingEnqueues.current.get(sessionId);
        if (!active && (previous || sending.current.has(sessionId))) return false;
        const envelope: ConversationEnvelope = {
          ...buildEnvelope(text),
          sessionId,
          context: { mcpAppSource: serverName, memoryTainted: true },
        };
        if (active) {
          // Keep click order across IPC round trips. Each request owns its own RPC result.
          const enqueue = async () => {
            if (useSessionStore.getState().currentSessionId !== sessionId) return false;
            await enqueueQueuedInput(generateMessageId(), sessionId, envelope);
            notifyViewEnqueue(sessionId);
            return true;
          };
          const current = previous ? previous.then(enqueue, enqueue) : enqueue();
          pendingEnqueues.current.set(sessionId, current);
          try {
            return await current;
          } finally {
            if (pendingEnqueues.current.get(sessionId) === current) pendingEnqueues.current.delete(sessionId);
          }
        }
        sending.current.add(sessionId);
        try {
          return await send(envelope);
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
