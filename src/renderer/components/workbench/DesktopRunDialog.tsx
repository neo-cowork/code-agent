import React, { useEffect, useState } from 'react';
import type { DemoDraft, DemoTrial } from '@shared/contract/demoDraft';
import type { DemoRunState, DemoSkill } from '@shared/contract/demoRun';
import { DEMO_OBSERVATION } from '@shared/constants/timeouts';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../../services/ipcService';
import { useSessionStore } from '../../stores/sessionStore';
import { useI18n } from '../../hooks/useI18n';
import { toast } from '../../hooks/useToast';
import { demoCopy } from '../../i18n/demoDraft';
import { desktopCopy } from '../../i18n/desktopDemo';
import { runCopy } from '../../i18n/demoRun';
import { desktopRequest } from '../../stores/desktopDemoStore';
import { Button, Input, Modal } from '../primitives';
import {
  DemoResultTable, ReplayAccess, ReplaySummary, WorkbookPicker, replayReason, useReplayAccess,
} from './DemoTrialPanel';

const day = () => {
  const now = new Date();
  return [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')]
    .join('-');
};

// The name of the copy the user saved while showing the steps. When the
// conversation folder already has it, the same name with the date.
function resultName(draft: DemoDraft, taken: string[]) {
  const recorded = draft.steps.find(row => row.kind === 'copy')?.desktopTarget;
  const name = recorded && 'fileName' in recorded ? recorded.fileName : '';
  return !name ? '' : taken.includes(name) ? name.replace(/\.xlsx$/i, '') + ' ' + day() + '.xlsx' : name;
}

const asks = (draft?: DemoDraft) => draft?.steps.map(row => row.value?.source === 'ask' ? [''] : []) ?? [];

/** Runs an enabled Excel skill on a copy of a workbook the user chooses. */
export function DesktopRunDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { language } = useI18n();
  const c = desktopCopy(language);
  const [skills, setSkills] = useState<DemoSkill[]>([]);
  const [taken, setTaken] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [values, setValues] = useState<string[][]>([]);
  const [workbook, setWorkbook] = useState<{ file: string; name: string }>();
  const [output, setOutput] = useState('');
  const [state, setState] = useState<DemoRunState>();
  const [starting, setStarting] = useState(false);
  // Why the host would not start, said in the dialog: the user has to change something here.
  const [refused, setRefused] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [step, setStep] = useState(1);
  const access = useReplayAccess(conversationId);
  const draft = skills[selected]?.draft;
  const live = state?.status === 'running';
  const busy = starting || live;

  useEffect(() => {
    let current = true;
    void Promise.all([
      desktopRequest<DemoSkill[]>('desktopReplaySkills', conversationId).catch(() => []),
      desktopRequest<string[]>('desktopReplayWorkbooks', conversationId).catch(() => []),
      desktopRequest<DemoRunState | null>('desktopReplayState', conversationId).catch(() => null),
    ]).then(([list, names, running]) => {
      if (!current) return;
      setSkills(list.filter(skill => skill.draft));
      setValues(asks(list.find(skill => skill.draft)?.draft));
      setTaken(names);
      // A run that is already going is followed, not started again.
      if (running?.status === 'running') setState(running);
    });
    return () => { current = false; };
  }, [conversationId]);
  useEffect(() => {
    if (draft) setOutput(resultName(draft, taken));
  }, [draft, taken]);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(async () => {
      const [latest, at] = await Promise.all([
        desktopRequest<DemoRunState | null>('desktopReplayState', conversationId).catch(() => null),
        desktopRequest<number>('desktopReplayProgress', conversationId).catch(() => 0),
      ]);
      if (at) setStep(at);
      if (latest && latest.status !== 'running') {
        setState(latest);
        setStopping(false);
      }
    }, DEMO_OBSERVATION.refreshMs);
    return () => clearInterval(timer);
  }, [live, conversationId]);

  function choose(index: number) {
    setSelected(index);
    setValues(asks(skills[index].draft));
  }

  async function reveal() {
    const folder = useSessionStore.getState().sessions.find(s => s.id === conversationId)?.workingDirectory;
    if (!folder || !state?.file || /[/\\]/.test(state.file)) return toast.error(c.revealFailed);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.WORKSPACE, 'showItemInFolder', {
        filePath: folder.replace(/\/$/, '') + '/' + state.file,
      });
    } catch {
      toast.error(c.revealFailed);
    }
  }

  async function start() {
    if (!draft || !workbook) return;
    setStarting(true);
    try {
      const reply = await desktopRequest<DemoRunState | { error: string }>('desktopReplayRun', conversationId, {
        skill: skills[selected].id, values, workbook: workbook.file, outputName: output,
      });
      if (!reply || 'error' in reply) {
        if (reply?.error === 'DEMO_PERMISSION') void access.load();
        setRefused(reply && 'error' in reply ? replayReason(language,
          { passed: false, results: [], intercepted: 0, error: reply.error as DemoTrial['error'] }, 'run') : c.failedStart);
        return;
      }
      setStep(1);
      setState(reply);
    } catch {
      setRefused(c.failedStart);
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    setStopping(true);
    try {
      setState(await desktopRequest<DemoRunState | undefined>('desktopReplayStop', conversationId));
    } catch {
      setStopping(false);
      toast.error(c.error);
    }
  }

  // The draft of the skill that ran, for the table of its steps. A run that was
  // already going when the dialog opened may be another skill than the one selected.
  const shown = skills.find(skill => skill.id === state?.skill)?.draft ?? draft;
  const result = state?.result;
  return <Modal isOpen portal size="full" title={c.runEntry} closeOnBackdropClick={false}
    onClose={busy ? undefined : onClose} showCloseButton={!busy}
    footer={<div className="flex gap-3">
      {!state && <Button size="sm" disabled={busy || !draft || !workbook || !output.trim() || values.flat().some(v => !v.trim())}
        onClick={() => void start()}>{runCopy(language).start}</Button>}
      {live && <Button size="sm" disabled={stopping} onClick={() => void stop()}>{runCopy(language).stop}</Button>}
      {state?.file && !live && <Button size="sm" variant="ghost" onClick={() => void reveal()}>{c.reveal}</Button>}
      {state && !live && <Button size="sm" onClick={onClose}>{demoCopy(language).close}</Button>}
    </div>}>
    <div className="space-y-4 text-sm" data-testid="desktop-run">
      {!state && <>
        <p>{c.notice}</p>
        {skills.length > 1 && skills.map((skill, i) => <label key={skill.id} className="flex items-center gap-2 break-words">
          <input type="radio" checked={i === selected} onChange={() => choose(i)} />
          {i + 1}. {skill.summary || c.count.replace('{n}', String(skill.draft?.steps.length ?? 0))} · {runCopy(language).version} {skill.version}
        </label>)}
        {!skills.length && <p>{c.noSkill}</p>}
        {draft && <ol className="list-decimal space-y-2 pl-5">
          {draft.steps.map((row, i) => <li key={i}>{row.cells.action.text}
            {row.value?.source === 'fixed' && ' · ' + (row.value.candidate ?? '')}
            {values[i]?.map((v, j) => <label className="block" key={j}>{c.valueLabel}
              <Input value={v} onChange={event => {
                const next = structuredClone(values);
                next[i][j] = event.target.value;
                setValues(next);
              }} />
            </label>)}
          </li>)}
        </ol>}
        <ReplayAccess conversationId={conversationId} access={access.access} onChange={() => void access.load()} />
        <WorkbookPicker conversationId={conversationId} disabled={busy}
          chosen={(file, name) => { setWorkbook({ file, name }); setRefused(undefined); }} />
        <label className="block">{c.output}
          <Input value={output} onChange={e => { setOutput(e.target.value); setRefused(undefined); }} />
        </label>
        {refused && <p role="alert">{refused}</p>}
      </>}
      {state && <strong role="status">{live ? (stopping ? c.stopping : c.running.replace('{n}', String(step))) :
        state.file ? c.file.replace('{name}', () => state.file ?? '') :
        state.status === 'stopped' ? c.stopped : state.status === 'interrupted' ? c.runInterrupted : c.none}</strong>}
      {result?.readback && <ReplaySummary readback={result.readback} language={language} />}
      {state && !live && !state.file && result && <p>{replayReason(language, result, 'run')}</p>}
      {shown && !!result?.results.length && <DemoResultTable draft={shown} result={result} />}
    </div>
  </Modal>;
}
