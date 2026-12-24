import React from 'react';
import type { ExpertHomeLinks } from '@shared/contract/expertThread';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../../../services/ipcService';
import { useSessionStore } from '../../../stores/sessionStore';
import { useI18n } from '../../../hooks/useI18n';
import { Button } from '../../primitives/Button';
import { composerDraftStorageKey, readComposerDraftEntry, subscribeComposerDraftChanges } from '../chat/ChatInput/composerDraftStore';

export const ExpertHomeBar = React.memo(function ExpertHomeBar({ sessionId }: { sessionId: string }) {
  const { t: { expertHome: copy } } = useI18n();
  const [links, setLinks] = React.useState<ExpertHomeLinks>();
  const running = useSessionStore(state => state.runningSessionIds);
  const waiting = useSessionStore(state => state.pendingUserQuestionsBySessionId);
  const sessions = useSessionStore(state => state.sessions);
  const [, refresh] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => subscribeComposerDraftChanges(refresh), []);
  React.useEffect(() => {
    let active = true;
    void ipcService.invokeDomain<ExpertHomeLinks>(IPC_DOMAINS.SESSION, 'expertHomeLinks', { sessionId })
      .then(value => { if (active) setLinks(value); })
      .catch(() => { if (active) setLinks(undefined); });
    return () => { active = false; };
  }, [sessionId, sessions, running, waiting]);
  if (!links) return null;
  const unfinished = links.sides.filter(({ sessionId: id, busy }) =>
    busy || running.has(id) || waiting.get(id)?.length || readComposerDraftEntry(composerDraftStorageKey(id, false)));
  if (!unfinished.length && !links.homes.length) return null;
  return (
    <div data-testid="expert-home-links" className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap px-3 text-xs text-zinc-400">
      {unfinished.length > 0 && copy.unfinished}
      {[...unfinished, ...links.homes].map(chat => (
        <Button key={chat.sessionId} variant="ghost" size="sm"
          onClick={() => void useSessionStore.getState().switchSession(chat.sessionId)}>
          <span className="max-w-64 truncate">{'busy' in chat ? chat.title : chat.workspace ?? copy.quick}</span>
          {copy.open}
        </Button>
      ))}
    </div>
  );
});
