import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { AgentEventEnvelope } from '@shared/contract';
import type { SessionItem } from '@shared/contract/sessionItem';
import { BackgroundTaskSchemas } from '@shared/ipc/schemas';
import { RENDERER_POLLING } from '@shared/constants';
import ipcService from '../../../services/ipcService';
import { typedInvokeDomain } from '../../../services/typedInvoke';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { formatDateTime } from '../../../utils/formatDateTime';
import { sessionItems } from '../../../i18n/sessionItems';
import { Button } from '../../primitives/Button';
import { MemberOutputMarkdown } from '../expert/MemberOutputMarkdown';

type Action = 'markItemDone' | 'cancelItem';
type Confirmation = { action: Action; work: string[]; version: number };

function ItemCard({ item, refresh }: { item: SessionItem; refresh: () => void }) {
  const language = useAppStore(state => state.language);
  const copy = sessionItems[language];
  const [expanded, expand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const dialog = useRef<HTMLDialogElement>(null);
  const closed = item.status === 'done' || item.status === 'cancelled';
  const label = (action: Action) => action === 'markItemDone' ? copy.mark : copy.drop;
  const count = item.versions.length;
  const decide = async (action: Action, confirm?: Confirmation) => {
    setBusy(true);
    setError('');
    setConfirmation(undefined);
    try {
      const response = await typedInvokeDomain(BackgroundTaskSchemas.DECIDE_ITEM, {
        action, payload: { sessionId: item.sessionId, itemId: item.id,
          expectedVersion: confirm?.version ?? item.version, confirm: Boolean(confirm) },
      });
      if (!response.success) setError(copy.error);
      else if (response.data.code === 'item_has_open_work') {
        setConfirmation({ action, version: item.version, work: response.data.work ?? [] });
        dialog.current?.showModal();
      } else if (response.data.code !== 'ok') setError(copy.changed);
    } catch {
      setError(copy.error);
    } finally {
      setBusy(false);
      refresh();
    }
  };
  // Titles and file names come from the model and can be any length. Button wraps its content in a span that does
  // not shrink, so the whole card, its dialog included, lets that span shrink and breaks words that have no spaces.
  return <section data-testid="session-item" className="rounded-xl border border-zinc-700/50 bg-zinc-800/60 text-sm text-zinc-200 [overflow-wrap:anywhere] [&_button>span]:min-w-0">
    <Button variant="ghost" size="sm" className="w-full min-w-0 !justify-start gap-2 [&>span]:w-full" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      <span className="min-w-0 flex-1 truncate text-left" title={item.title}>{item.title}</span>
      <span className="max-w-[60%] whitespace-normal text-right text-xs">{copy[item.status]}</span>
    </Button>
    {expanded && <div className="space-y-2 px-3 pb-2 text-xs">
      {item.reason && <p role="status">{copy[item.reason]} {item.missing}
        {count > 0 && <> · {copy.retained} {count}</>}</p>}
      {item.wait && <p>{item.wait.reason} · {item.wait.wake || (item.wait.nextCheck && formatDateTime(item.wait.nextCheck, language))}</p>}
      <p className="whitespace-pre-wrap text-zinc-300">{copy.source} · {item.sourceText}</p>
      {item.versions.map((v, index) => <div key={v.id} className="flex flex-wrap items-center gap-1">
        <span>{copy.version}{count - index}{v.source === 'chat' && ' · ' + copy.chat}</span>
        {v.files.map(file => {
          const name = file.path.split(/[\\/]/).pop();
          return <React.Fragment key={file.path}>
            <Button variant="secondary" size="sm" className="max-w-full" title={name} onClick={() => useAppStore.getState().openPreview(file.copy ?? file.path)}>
              <span className="truncate">{name}</span>
            </Button>
            {!file.copy && <span>{copy.large}</span>}
          </React.Fragment>;
        })}
        {v.files.some(file => file.assets?.some(asset => !asset.copy)) && <span className="w-full">{copy.incomplete}</span>}
        {/* The shared renderer sets its own wrapping, which leaves its icon links as wide as their longest word. */}
        {v.text && <div className="w-full min-w-0 [&_.inline-flex]:[overflow-wrap:anywhere]" data-testid="item-answer">
          <MemberOutputMarkdown output={v.text} fallback="" />
        </div>}
      </div>)}
      {error && <p role="alert">{error}</p>}
      {!closed && <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void decide('markItemDone')}>{copy.mark}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide('cancelItem')}>{copy.drop}</Button>
      </div>}
    </div>}
    <dialog ref={dialog} aria-label={copy.confirm} onCancel={() => setConfirmation(undefined)}
      className="m-auto max-w-[90vw] rounded-xl bg-zinc-800 p-5 text-zinc-100 backdrop:bg-black/50">
      {confirmation && <>
        <h3>{copy.confirm}</h3>
        <ul className="my-3 max-h-[40vh] list-disc overflow-auto pl-5">{confirmation.work.map((title, i) => <li key={i}>{title}</li>)}</ul>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => { dialog.current?.close(); setConfirmation(undefined); }}>{copy.back}</Button>
          <Button onClick={() => { dialog.current?.close(); void decide(confirmation.action, confirmation); }}>{label(confirmation.action)}</Button>
        </div>
      </>}
    </dialog>
  </section>;
}

function Cards({ sessionId }: { sessionId: string }) {
  const [items, setItems] = useState<SessionItem[]>([]);
  const copy = sessionItems[useAppStore(state => state.language)];
  const permission = useAppStore(state => state.pendingPermissionRequest);
  const queued = useAppStore(state => state.queuedPermissionRequests);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const seq = ++generation.current;
    void typedInvokeDomain(BackgroundTaskSchemas.LIST_ITEMS, { action: 'listItems', payload: { sessionId } })
      .then(result => { if (seq === generation.current) setItems(result.success ? result.data : []); })
      .catch(() => { if (seq === generation.current) setItems([]); });
  }, [sessionId]);
  useEffect(refresh, [refresh, permission, queued]);
  useEffect(() => {
    const unsubscribe = ipcService.on('agent:event', (event: AgentEventEnvelope) => {
      if (event.type === 'background_task_ledger_changed' || event.type === 'agent_complete' || event.type === 'permission_request') refresh();
    });
    return () => unsubscribe?.();
  }, [refresh]);
  const active = items.filter(item => item.status !== 'done' && item.status !== 'cancelled');
  const watching = active.some(item => ['working', 'waiting', 'needsYou'].includes(item.status));
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(refresh, RENDERER_POLLING.BACKGROUND_TASK_BASE);
    return () => window.clearInterval(timer);
  }, [watching, refresh]);
  if (!items.length) return null;
  const card = (item: SessionItem) => <ItemCard key={item.id} item={item} refresh={refresh} />;
  return <div className="chat-col-pad w-full shrink-0 pb-1">
    <div className="mx-auto max-h-[30vh] max-w-3xl space-y-1 overflow-y-auto">
      {active.map(card)}
      {(['done', 'cancelled'] as const).map(status => {
        const group = items.filter(item => item.status === status);
        return group.length ? <details key={status}>
          <summary className="cursor-pointer px-2 text-xs text-zinc-400">{copy[status]} ({group.length})</summary>
          {group.map(card)}
        </details> : null;
      })}
    </div>
  </div>;
}

export function SessionItemCards() {
  const id = useSessionStore(state => state.currentSessionId);
  return id ? <Cards key={id} sessionId={id} /> : null;
}
