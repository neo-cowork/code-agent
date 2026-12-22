import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { QueuedInputStatus } from '@shared/contract/queuedInput';

export function useQueuedEditStatus(
  editingId: string | null,
  onGone: (reason: 'withdrawn' | 'gone') => void,
  setRevision: React.Dispatch<React.SetStateAction<number>>,
) {
  const [sending, setSending] = useState(false);
  const activeEdit = useRef(editingId);
  const rejected = useRef(false);

  useLayoutEffect(() => {
    activeEdit.current = editingId;
    rejected.current = false;
    setSending(false);
    return () => { activeEdit.current = null; };
  }, [editingId]);

  const leaveEdit = useCallback((reason: 'withdrawn' | 'gone') => {
    if (!activeEdit.current) return;
    activeEdit.current = null;
    onGone(reason);
  }, [onGone]);

  // An update can lose to a claim before the sending event reaches the renderer.
  const recheckEdit = useCallback(() => {
    rejected.current = true;
    setRevision(current => current + 1);
  }, [setRevision]);

  const onEditingStatus = useCallback((status: QueuedInputStatus) => {
    setSending(status === 'sending');
    // Preserve the previous rejected-update exit when retries were exhausted.
    if (status === 'failed' && rejected.current) leaveEdit('gone');
    rejected.current = false;
  }, [leaveEdit]);

  return { activeEdit, sending, recheckEdit, leaveEdit, onEditingStatus };
}
