import React, { useEffect, useRef, useState } from 'react';
import type { DesktopState, DesktopStep, WorkbookChoice } from '@shared/contract/desktopDemo';
import { desktopAction } from '@shared/demoDraftText';
import { DEMO_OBSERVATION } from '@shared/constants/timeouts';
import { useI18n } from '../../../../hooks/useI18n';
import { desktopCopy } from '../../../../i18n/desktopDemo';
import { demoCopy } from '../../../../i18n/demoDraft';
import { useRegisterComposerSlotOccupant } from '../../../../stores/composerNoticeStore';
import { desktopRequest, useDesktopDemoStore } from '../../../../stores/desktopDemoStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { Button } from '../../../primitives';
import { DemoDraftEditor } from '../../../workbench/DemoDraftEditor';

export function DesktopDemoCard() {
  const id = useSessionStore(s => s.currentSessionId);
  const session = useDesktopDemoStore(s => s.session);
  const visible = !!id && id === session;
  useRegisterComposerSlotOccupant('desktop-demo', visible);
  return visible && session ? <Recording key={id} session={session} /> : null;
}

type List = { trusted: boolean; windows: WorkbookChoice[] };
function Recording({ session }: { session: string }) {
  const { language } = useI18n();
  const c = desktopCopy(language);
  const d = demoCopy(language);
  const [view, setView] = useState<DesktopState>({ state: 'idle' });
  const [list, setList] = useState<List>();
  const [selected, select] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, edit] = useState<string>();
  const saved = useRef(false);
  const version = useRef(0);
  const close = () => useDesktopDemoStore.setState({ session: undefined });
  const id = view.state === 'idle' ? '' : view.recordingId;

  const send = async (op: 'desktopState' | 'desktopStart' | 'desktopDiscard' | 'desktopFinish' | 'desktopAllow', quiet = false) => {
    const request = ++version.current;
    if (!quiet) setBusy(true);
    try {
      if (op === 'desktopAllow') {
        await desktopRequest(op, session);
      } else {
        const next = await desktopRequest<DesktopState>(op, session, { windowId: selected, recordingId: id });
        if (request !== version.current) return;
        setView(next);
        if (next.state === 'idle') {
          if (op === 'desktopDiscard' || id) { close(); return; }
          const choices = await desktopRequest<List>('desktopList', session);
          if (request !== version.current) return;
          select('');
          setList(choices);
        }
      }
      setError('');
    } catch (err) {
      if (request === version.current) setError(err instanceof Error && err.message === 'DEMO_BUSY' ? c.busy : c.error);
    } finally {
      if (request === version.current) setBusy(false);
    }
  };

  useEffect(() => {
    void send('desktopState');
    return () => { version.current++; };
  }, [session]);
  useEffect(() => {
    if (busy || editing || error || view.state === 'stopped' || (view.state === 'idle' && list?.trusted !== false)) return;
    const timer = setTimeout(() => void send('desktopState', true),
      DEMO_OBSERVATION.refreshMs * (view.state === 'idle' ? 3 : 1));
    return () => clearTimeout(timer);
  }, [busy, editing, error, view, list]);

  const describe = (step: DesktopStep) => {
    const action = desktopAction(step, language);
    return step.kind === 'cell' ? [action, step.value, d.inferred].join(' · ') : action;
  };
  return <section data-testid="desktop-demo" className="mb-2 space-y-2 rounded-lg border border-zinc-700/50 p-3 text-xs">
    {editing && <DemoDraftEditor desktop conversationId={session} recordingId={editing}
      onSaved={() => { saved.current = true; }} onClose={() => { edit(undefined); if (saved.current) close(); }} />}
    {error && <div role="alert">{error} <Button type="button" size="sm" onClick={() => void send('desktopState')}>{d.retry}</Button></div>}
    {view.state === 'idle' ? <>
      <div className="flex items-center justify-between">
        <strong>{c.choose}</strong>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>{c.cancel}</Button>
      </div>
      {!list ? !error && <p>{c.loading}</p> : !list.trusted ? <>
        <p>{c.permission}</p>
        <Button type="button" size="sm" disabled={busy} onClick={() => void send('desktopAllow')}>{c.allow}</Button>
      </> : <>
        <div className="max-h-32 space-y-1 overflow-y-auto">
          {list.windows.map((w, i) => w.disabled
            ? <Button type="button" key={i} fullWidth disabled size="sm" variant="ghost">{[w.title, c[w.disabled]].filter(Boolean).join(' · ')}</Button>
            : <Button type="button" fullWidth key={w.windowId} size="sm" aria-pressed={selected === w.windowId}
              variant={selected === w.windowId ? 'primary' : 'secondary'} onClick={() => select(w.windowId)}>
              <span className="truncate">{w.fileName}</span></Button>)}
          {!list.windows.some(w => !w.disabled) && <p>{c.empty}</p>}
        </div>
        <p>{c.scope}</p><p>{c.privacy}</p>
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={busy || !selected} onClick={() => void send('desktopStart')}>{c.start}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void send('desktopState')}>{c.refresh}</Button>
        </div>
      </>}
    </> : <>
      <p role="status" className="break-words">{[view.source.fileName, view.reason ? c[view.reason] : c.working,
        c.count.replace('{n}', String(view.steps.length))].join(' · ')}</p>
      {view.gaps.length > 0 && <p data-testid="desktop-demo-gaps" role="alert"
        className="rounded bg-badge-warning p-2 text-badge-warning break-words">{c.recordingGaps}</p>}
      {view.state === 'stopped' && <ol className="max-h-40 list-inside list-decimal overflow-y-auto">
        {view.steps.map((step, i) => <li key={i} className="break-words">{describe(step)}</li>)}
      </ol>}
      <div className="flex gap-2">
        {view.state === 'stopped'
          ? !!view.steps.length && <Button type="button" size="sm" disabled={busy} onClick={() => edit(id)}>{d.make}</Button>
          : <Button type="button" size="sm" disabled={busy} onClick={() => void send('desktopFinish')}>{c.finish}</Button>}
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void send('desktopDiscard')}>{c.discard}</Button>
      </div>
    </>}
  </section>;
}
