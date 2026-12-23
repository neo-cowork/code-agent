import React, { useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { LibraryItem } from '@shared/contract/library';
import { divisionCopy } from '@shared/i18n/taskDivision';
import { useI18n } from '../../hooks/useI18n';
import { toast } from '../../hooks/useToast';
import ipcService from '../../services/ipcService';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { Button } from '../primitives/Button';
import { Textarea } from '../primitives/Textarea';

export function DivisionRevision({ sessionId, runId, refresh }: { sessionId: string; runId: string; refresh: () => void }) {
  const { language } = useI18n();
  const copy = divisionCopy[language];
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const delivered = await ipcService.invokeDomain<boolean>(IPC_DOMAINS.TEAM, 'reviseDivision', { sessionId, runId, body });
      if (!delivered) throw new Error();
      setBody('');
      toast.success(copy.sent);
      refresh();
    } catch { toast.error(copy.closed); }
    finally { setBusy(false); }
  };
  return <div className="space-y-1 py-2">
    <Textarea aria-label={copy.change} placeholder={copy.change} value={body} onChange={e => setBody(e.target.value)} rows={2} maxLength={4000} disabled={busy} />
    <Button size="sm" variant="secondary" disabled={busy || !body.trim()} onClick={() => void send()}>{copy.change}</Button>
  </div>;
}

export function DivisionBrief({ itemId, title }: { itemId: string; title: string }) {
  const { language, t } = useI18n();
  const open = async () => {
    const sessionId = useSessionStore.getState().currentSessionId;
    if (!sessionId) return;
    try {
      const item = await ipcService.invokeDomain<LibraryItem>(IPC_DOMAINS.LIBRARY, 'get', { itemId });
      if (sessionId !== useSessionStore.getState().currentSessionId) return;
      if (item.kind !== 'artifact' || item.id !== itemId) throw new Error();
      useAppStore.getState().openPreview(item.pathOrUri);
    } catch { toast.error(t.library.previewUnavailable); }
  };
  return <Button size="sm" variant="secondary" className="mt-2" onClick={() => void open()}>
    {title} · {divisionCopy[language].open}
  </Button>;
}
