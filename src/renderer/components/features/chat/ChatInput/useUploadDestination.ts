import { useLayoutEffect, useMemo, useRef } from 'react';
import type { MessageAttachment } from '@shared/contract';
import { useI18n } from '../../../../hooks/useI18n';
import { toast } from '../../../../hooks/useToast';
import {
  COMPOSER_DRAFT_ADOPTED_EVENT,
  composerDraftStorageKey,
  readComposerDraftEntries,
  writeComposerDraft,
} from './composerDraftStore';

export function useUploadDestination(
  sessionId: string | null,
  sessionless: boolean,
  projectId: string | null | undefined,
  queuedId: string | null,
): (attachments: MessageAttachment[]) => boolean {
  const { t } = useI18n();
  const key = composerDraftStorageKey(sessionId, sessionless, projectId);
  const destination = useMemo(() => ({ key, queuedId }), [key, queuedId]);
  const active = useRef<typeof destination | null>(null);
  useLayoutEffect(() => {
    active.current = destination;
    return () => { active.current = null; };
  }, [destination]);

  return (attachments) => {
    if (active.current === destination) return false;
    if (queuedId) {
      toast.warning(t.chatInput.uploadEditLeft);
      return true;
    }
    if (!key) return true;
    const [head, ...older] = readComposerDraftEntries(key);
    writeComposerDraft(key, head?.text ?? '', [...(head?.attachments ?? []), ...attachments],
      localStorage, head?.dropped, older, head?.references);
    if (active.current?.key === key) window.dispatchEvent(new Event(COMPOSER_DRAFT_ADOPTED_EVENT));
    return true;
  };
}
