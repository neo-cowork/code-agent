import { generateMessageId } from '../../shared/utils/id';

/** Correlate a composer handoff with the pending HTTP attempt, even before run registration. */
export function createBackgroundRunAdmissions() {
  const pending = new Map<string, string>();
  return {
    async send(url: string, headers: Record<string, string>, body: Record<string, unknown> & { sessionId?: string }) {
      const { sessionId } = body;
      // Message IDs survive an edit or resend. Stop applies to a single HTTP attempt.
      const backgroundInvocationId = sessionId ? generateMessageId() : undefined;
      if (sessionId && backgroundInvocationId) pending.set(sessionId, backgroundInvocationId);
      try {
        return await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ ...body, ...(backgroundInvocationId ? { backgroundInvocationId } : {}) }),
        });
      } finally {
        // The registered handle takes over once the server sends the stream headers.
        if (sessionId && pending.get(sessionId) === backgroundInvocationId) pending.delete(sessionId);
      }
    },
    handoffBody(sessionId: string) {
      const backgroundInvocationId = pending.get(sessionId);
      return { sessionId, ...(backgroundInvocationId ? { backgroundInvocationId } : {}) };
    },
  };
}
