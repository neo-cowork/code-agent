import { create } from 'zustand';
import { EnvAssistNoticeSchema } from '@shared/contract/envAssistSchema';
import type { EnvAssistNotice } from '@shared/contract/envAssist';
import { useSessionStore } from './sessionStore';

interface EnvAssistState {
  notices: Record<string, EnvAssistNotice>;
  report: (data: unknown) => void;
}

export const useEnvAssistStore = create<EnvAssistState>((set) => ({
  notices: {},
  report: (data) => {
    const parsed = EnvAssistNoticeSchema.safeParse(data);
    if (!parsed.success) return;
    const notice = parsed.data;
    set((state) => ({ notices: { ...state.notices, [notice.id]: notice } }));
    // Turn projection reads the persisted notice snapshot, independently of the card.
    if (notice.class !== 'perm_calendars' || notice.phase !== 'resolved' || !notice.parkedToolCallId) return;
    const session = useSessionStore.getState();
    if (session.currentSessionId !== notice.sessionId) return;
    const message = session.messages.find(m => m.id === `env-assist:${notice.id}`);
    if (!message) return;
    const current = message.metadata?.envAssist;
    if (current?.id !== notice.id || current.sessionId !== notice.sessionId
      || current.runId !== notice.runId || current.class !== notice.class
      || current.parkedToolCallId !== notice.parkedToolCallId || current.updatedAt > notice.updatedAt
      || (current.phase === 'resolved' && current.updatedAt === notice.updatedAt)) return;
    session.updateMessage(message.id, { metadata: { ...message.metadata, envAssist: notice } });
  },
}));
