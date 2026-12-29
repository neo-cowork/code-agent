import { DemoTrialPanel } from './DemoTrialPanel';
import React, { useEffect, useState } from 'react';
import { demoColumns, demoReadiness, type DemoDraft, type DemoValue } from '@shared/contract/demoDraft';
import { WorkspaceSchemas } from '@shared/ipc/schemas/workspace';
import { typedInvokeDomain } from '../../services/typedInvoke';
import { useI18n } from '../../hooks/useI18n';
import { desktopCopy } from '../../i18n/desktopDemo';
import { demoCopy } from '../../i18n/demoDraft';
import { Button, Input, Modal, Select, Textarea } from '../primitives';

type Props = {
  conversationId: string;
  recordingId?: string;
  desktop?: boolean;
  draftId?: string;
  onSaved?: () => void;
  onClose: () => void;
};

async function request(action: 'desktopSynthesize' | 'desktopSave' | 'demoSynthesize' | 'demoSave' | 'demoRead' | 'demoUpdate', payload: unknown) {
  const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST, { action, payload }) as {
    success: boolean; data?: { draft: DemoDraft; draftId?: string };
  };
  if (!reply?.success || !reply.data) throw new Error('DEMO_UNAVAILABLE');
  return reply.data;
}

export function DemoDraftEditor({ conversationId, recordingId, draftId, desktop, onSaved, onClose }: Props) {
  const { language } = useI18n();
  const c = demoCopy(language);
  const [draft, setDraft] = useState<DemoDraft>();
  const [savedId, setSavedId] = useState(draftId);
  const [trial, setTrial] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void request(draftId ? 'demoRead' : desktop ? 'desktopSynthesize' : 'demoSynthesize', { conversationId, recordingId, draftId, language })
      .then(data => { if (live) setDraft(data.draft); })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [conversationId, recordingId, draftId, language, attempt, desktop]);

  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError(false);
    setDirty(false);
    try {
      const result = await request(savedId ? 'demoUpdate' : desktop ? 'desktopSave' : 'demoSave',
        { conversationId, recordingId, language: draft.language, draftId: savedId, draft });
      setSavedId(result.draftId);
      // Preserve keystrokes received during the write, then save them against the new revision.
      setDraft(latest => latest && latest !== draft ? { ...latest, revision: result.draft.revision } : result.draft);
      if (!savedId) {
        onSaved?.();
        window.dispatchEvent(new Event('demo-draft-saved'));
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (savedId && dirty && !busy && !error) void save();
  });

  const change = (mutate: (next: DemoDraft) => void) => {
    if (!draft) return;
    const next = structuredClone(draft);
    mutate(next);
    setDraft(next);
    setDirty(true);
  };
  const missing = draft ? demoReadiness(draft).missing : [];
  const d = desktopCopy(language);
  const labels = missing.map(item => 'source' in item ? item.source : 'step' in item ? [c.step, item.step].join(' ') :
    'copy' in item ? d.copyLast : 'gaps' in item ? d.recordingGaps : 'formula' in item ?
      (draft?.steps[item.formula - 1]?.value?.candidate?.trimStart().startsWith('=') ? d.startsFormula : d.unsafePrefix)
        .replace('{n}', String(item.formula)) : c.success);
  // What is left to choose, said once: one item, or how many.
  const pending = (count: number) => count === 1 ? c.one : c.left.replace('{n}', String(count));
  const blocked = busy || (!!savedId && dirty && !error);
  const isDesktop = desktop || !!draft?.desktopSource;
  if (trial && savedId && draft) return <DemoTrialPanel {...{ draft, conversationId, onClose }} draftId={savedId}
    desktop={isDesktop} onBack={() => setTrial(false)} />;
  return <Modal isOpen portal size="full" title={isDesktop ? c.desktopTitle : c.title} closeOnBackdropClick={false}
    onClose={blocked ? undefined : onClose} showCloseButton={!blocked}
    footer={<div className="flex w-full items-center gap-3 text-xs">
      <div className="min-w-0 flex-1">
        {draft && <p data-testid="demo-readiness" role="status" className="font-medium break-words">
          {draft.hasGaps ? d.recordingGaps :
            isDesktop ? (!draft.steps.length ? c.empty :
              [missing.length ? pending(missing.length) : d.ready, ...labels].join(' · ')) :
            !draft.siteOrigin ? c.missingSite : !draft.steps.length ? c.empty : !missing.length ? c.complete :
            [pending(missing.length), ...labels].join(' · ')}
        </p>}
        {error ? <p role="alert">{c.error}</p> :
          <p className="text-zinc-400">{busy ? c.saving : savedId ? (draftId ? c.savedEdit : c.saved) : c.clear}</p>}
      </div>
      {savedId && <Button size="sm" disabled={blocked || error || !!missing.length || !draft}
        onClick={() => setTrial(true)}>{c.trySample}</Button>}
      {error ? <Button size="sm" onClick={() => {
        if (draft) void save();
        else { setError(false); setAttempt(n => n + 1); }
      }}>{c.retry}</Button> : savedId ?
        <Button size="sm" disabled={blocked} onClick={onClose}>{c.close}</Button> :
        <Button size="sm" disabled={busy || !draft} onClick={() => void save()}>{c.save}</Button>}
    </div>}>
    {!draft ? !error && c.loading : <div data-testid="demo-draft" className="space-y-4 text-sm">
      {draft.desktopSource && <p>{draft.desktopSource.fileName}</p>}
      <h3 className="font-medium">{c.sources}</h3>
      {draft.steps.map(({ value, events }, i) => value && <Source key={events[0]} value={value}
        update={next => change(d => { d.steps[i].value = next; })} />)}
      <label className="block space-y-1">{c.success}
        <Input value={draft.success} placeholder={c.choose} onChange={e => change(d => { d.success = e.target.value; })} />
      </label>
      <div className="space-y-2 overflow-x-auto">
        <div className="grid min-w-[640px] grid-cols-[repeat(4,minmax(0,1fr))_auto] gap-2">
          {demoColumns.map(key => <strong key={key}>{c[key]}</strong>)}<span />
          {draft.steps.map(({ cells, events }, i) => <React.Fragment key={events[0]}>
            {demoColumns.map(key => <label key={key} className="text-xs text-zinc-400">
              {c[cells[key].origin]}
              <Textarea rows={2} aria-label={[c.step, i + 1, c[key]].join(' ')} value={cells[key].text}
                onChange={e => change(d => { d.steps[i].cells[key] = { text: e.target.value, origin: 'edited' }; })} />
            </label>)}
            <Button className="self-center" size="sm" variant="ghost" onClick={() => change(d => {
              d.steps.splice(i, 1);
              if (events.includes(d.copyEvent ?? -1)) { delete d.copyEvent; d.success = ''; }
              if (events.includes(d.downloadEvent ?? -1)) { delete d.downloadEvent; d.success = ''; }
            })}>{c.remove}</Button>
          </React.Fragment>)}
        </div>
      </div>
    </div>}
  </Modal>;
}

function Source({ value, update }: { value: DemoValue; update: (value: DemoValue) => void }) {
  const c = demoCopy(useI18n().language);
  const date = value.type !== 'text';
  const options = [{ value: '', label: c.choose }, { value: 'ask', label: c.ask },
    ...(date ? [{ value: 'lastWeek', label: c.lastWeek }] : []),
    { value: 'fixed', label: date ? c.fixed : [c.keep, value.candidate].join(' · ') }];
  return <div className="flex flex-wrap items-center gap-2">
    <label className="flex flex-1 items-center gap-2">
      <span className="w-1/2 shrink-0 break-words">{value.type === 'period' ? c.periodQuestion : value.label}</span>
      <Select selectSize="sm" options={options} value={value.source ?? ''}
        onChange={e => update({ ...value, source: e.target.value as DemoValue['source'] || null, fixed: undefined })} />
    </label>
    {date && value.source === 'fixed' && (value.type === 'period' ? [c.start, c.end] : [value.label]).map((name, i) =>
      <Input key={name} type="date" inputSize="sm" fullWidth={false} aria-label={name} value={value.fixed?.[i] ?? ''}
        onChange={e => {
          const fixed = value.fixed?.slice() ?? (value.type === 'period' ? ['', ''] : ['']);
          fixed[i] = e.target.value;
          update({ ...value, fixed });
        }} />)}
  </div>;
}
