import { DemoRunBar } from "./DemoRunBar";
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DEMO_OBSERVATION } from '@shared/constants/timeouts';
import type { DemoState, DemoStep } from '@shared/contract/demoObservation';
import { IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../hooks/useI18n';
import { demoRecordingEn, demoRecordingZh } from '../../i18n/demoRecording';
import { DemoDraftEditor } from './DemoDraftEditor';
import { demoCopy } from '../../i18n/demoDraft';
import { Button } from '../primitives';

type Command = 'demoStart' | 'demoPause' | 'demoResume' | 'demoFinish' | 'demoDiscard' | 'demoState';

function describe(step: DemoStep, copy: typeof demoRecordingZh) {
  const name = step.kind === 'navigation' ? step.title || step.path : step.name || copy.unnamed;
  return copy[step.kind].replace(/\{(name|value)\}/g, (_, key) =>
    key === 'value' && step.kind === 'field' ? step.value : name);
}

export function DemoRecordingBar({ conversationId, running, afterInputs }: {
  conversationId: string;
  running: boolean;
  afterInputs: (action: () => Promise<void>) => void;
}) {
  const { language } = useI18n();
  const copy = language === 'en' ? demoRecordingEn : demoRecordingZh;
  const [snapshot, setSnapshot] = useState<DemoState>();
  const [editing, setEditing] = useState<string>();
  const [notice, setNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const polling = useRef(false);
  const send = useCallback(async (command: Command) => {
    const poll = command === 'demoState';
    if (poll && polling.current) return;
    if (poll) polling.current = true;
    else setBusy(true);
    const request = ++sequence.current;
    try {
      const bridge = window.codeAgentDomainAPI || window.domainAPI;
      const response = await bridge?.invoke<DemoState>(IPC_DOMAINS.WORKSPACE, command, { conversationId });
      if (request !== sequence.current) return;
      if (!response?.success || !response.data) {
        setFailed(true);
        return;
      }
      setFailed(false);
      setSnapshot(response.data);
      if (!poll) setNotice(false);
    } catch {
      if (request === sequence.current) setFailed(true);
    } finally {
      if (poll) polling.current = false;
      else setBusy(false);
    }
  }, [conversationId]);

  useEffect(() => { void send('demoState'); }, [send]);
  const active = snapshot?.state === 'recording' || snapshot?.state === 'paused';
  useEffect(() => {
    if (!active || busy) return;
    const timer = setInterval(() => void send('demoState'), DEMO_OBSERVATION.refreshMs);
    return () => clearInterval(timer);
  }, [active, busy, send]);

  if (!editing && !running && (!snapshot || snapshot.state === 'idle')) return null;
  const control = (command: Command) => {
    if (command === 'demoStart' || command === 'demoResume' || command === 'demoFinish') {
      setBusy(true);
      afterInputs(() => send(command));
    } else {
      void send(command);
    }
  };
  const button = (label: string, command: Command, primary = false) => (
    <Button size="sm" variant={primary ? 'primary' : 'secondary'} disabled={busy}
      onClick={() => control(command)}>{label}</Button>
  );
  return (
    <div data-testid="demo-recording" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-700/30 px-3 py-1.5 text-xs">
      {editing && <DemoDraftEditor conversationId={conversationId} recordingId={editing}
        onSaved={() => setSnapshot({ state: 'idle', steps: [], remainingMs: 0 })} onClose={() => setEditing(undefined)} />}
      {failed && <><span role="alert">{copy.error}</span>{button(copy.retry, 'demoState')}</>}
      {snapshot?.state === 'idle' && (notice ? <>
        <div className="w-full space-y-1 leading-relaxed">
          <p>{copy.scope}</p><p>{copy.privacy}</p><p className="font-medium">{copy.warning}</p>
        </div>
        {button(copy.start, 'demoStart', true)}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setNotice(false)}>{copy.cancel}</Button>
      </> : <Button size="sm" variant="secondary" onClick={() => setNotice(true)}>{copy.offer}</Button>)}
      {snapshot?.state === "idle" && !notice && <DemoRunBar key={conversationId} conversationId={conversationId} />}
      {active && snapshot && <>
        <span role="status" className="font-medium">{snapshot.state === 'paused' ? copy[snapshot.reason] : copy.recording}</span>
        <span className="mr-auto">{copy.remaining.replace('{n}', String(Math.ceil(snapshot.remainingMs / 60_000)))}</span>
        {snapshot.state === 'paused' ? button(copy.resume, 'demoResume') : button(copy.pause, 'demoPause')}
        {button(copy.discard, 'demoDiscard')}{button(copy.finish, 'demoFinish', true)}
      </>}
      {snapshot?.state === 'stopped' && <>
        <strong role="status" className="mr-auto">{copy[snapshot.reason]}</strong>
        {!!snapshot.steps.length && <Button size="sm" disabled={busy} onClick={() => setEditing(snapshot.recordingId)}>
          {demoCopy(language).make}
        </Button>}
        {button(copy.close, 'demoDiscard')}
        <ol className="max-h-40 w-full list-decimal space-y-1 overflow-auto break-words pl-5">
          {snapshot.steps.map((step, i) => <li key={i}>{describe(step, copy)}</li>)}
        </ol>
        {!snapshot.steps.length && <p>{copy.empty}</p>}
        <p className="w-full">{copy.temporary}</p>
      </>}
    </div>
  );
}
