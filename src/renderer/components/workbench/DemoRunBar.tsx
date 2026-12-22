import { DemoRoutineDialog } from './DemoRoutine';
import { routineCopy } from '@shared/i18n/demoRoutine';
import React, { useEffect, useState } from 'react';
import type { DemoRunState, DemoSkill } from '@shared/contract/demoRun';
import { DEMO_OBSERVATION } from '@shared/constants/timeouts';
import { WorkspaceSchemas } from '@shared/ipc/schemas/workspace';
import { typedInvokeDomain } from '../../services/typedInvoke';
import { useI18n } from '../../hooks/useI18n';
import { toast } from '../../hooks/useToast';
import { demoCopy } from '../../i18n/demoDraft';
import { runCopy } from '../../i18n/demoRun';
import { Button, Input, Modal } from '../primitives';
import { DemoResultTable } from './DemoTrialPanel';

type Action = 'demoSkills' | 'demoRun' | 'demoRunState' | 'demoRunStop';
async function invoke<T>(action: Action, conversationId: string, skill?: string, values?: string[][]) {
  const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST,
    { action, payload: { conversationId, skill, values } }) as { data?: T };
  return reply?.data;
}

export function DemoRunBar({ conversationId }: { conversationId: string }) {
  const { language } = useI18n();
  const [routine, setRoutine] = useState(false);
  const c = runCopy(language);
  const d = demoCopy(language);
  const [skills, setSkills] = useState<DemoSkill[]>([]);
  const [state, setState] = useState<DemoRunState>();
  const [dialog, setDialog] = useState<'start' | 'result'>();
  const [selected, setSelected] = useState<DemoSkill>();
  const [values, setValues] = useState<string[][]>([]);
  const [busy, setBusy] = useState(false);
  const live = state?.status === 'running';
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const current = await invoke<DemoRunState>('demoRunState', conversationId);
        if (closed) return;
        if (current?.status === 'running') setState(current);
        else {
          const list = await invoke<DemoSkill[]>('demoSkills', conversationId);
          if (closed || !list) return;
          setSkills(list);
          setState(list.map(s => s.last).sort((a,b) => (b?.started ?? 0) - (a?.started ?? 0))[0]);
        }
      } catch {
        if (!closed) setSkills([]);
      } finally {
        if (!closed) timer = setTimeout(refresh, DEMO_OBSERVATION.refreshMs * (live ? 1 : 5));
      }
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [conversationId, live]);

  function select(skill: DemoSkill) {
    setSelected(skill);
    setValues(skill.draft?.steps.map(row => row.value?.source === 'ask' ? row.targets.map(() => '') : []) ?? []);
  }
  async function start() {
    setBusy(true);
    try {
      const reply = await invoke<DemoRunState | { error: string }>('demoRun', conversationId, selected?.id, values);
      if (!reply || 'error' in reply) {
        toast.error(reply?.error === 'DEMO_BUSY' || reply?.error === 'DEMO_RECORDING' ? c.busy :
          reply?.error === 'DEMO_CHANGED' ? c.changed : c.failedStart);
        return;
      }
      setState(reply);
      setDialog(undefined);
      setValues([]);
    } catch {
      toast.error(c.failedStart);
    } finally {
      setBusy(false);
    }
  }

  const last = skills.find(s => s.id === state?.skill);
  const draft = selected?.draft;
  const summary = state?.status === 'denied' && state.delivery === 'sent' ? c.partial :
    state && c[state.status] + ' · ' + (state.redirected && state.delivery === 'sent' ? c.redirected : c[state.delivery ?? 'none']);
  return <>
    {!live && !!skills.length && <Button size="sm" variant="secondary" onClick={() => {
      select(skills[0]);
      setDialog('start');
    }}>{c.offer}</Button>}
    {!live && skills.some(s => s.draft?.steps.some(row => row.kind === 'download')) &&
      <Button size="sm" variant="secondary" onClick={() => setRoutine(true)}>{routineCopy[language].offer}</Button>}
    {routine && <DemoRoutineDialog conversationId={conversationId} close={() => setRoutine(false)} />}
    {state && <span role="status">{live ? c.running.replace('{n}', String(state.step)) :
      summary}</span>}
    {live && <Button size="sm" onClick={() => void invoke('demoRunStop', conversationId)
      .catch(() => toast.error(d.failed))}>{c.stop}</Button>}
    {!live && last?.draft && !!state?.result?.results.length &&
      <Button size="sm" variant="ghost" onClick={() => { setSelected(last); setDialog('result'); }}>{c.result}</Button>}
    {dialog && <Modal isOpen portal title={dialog === 'start' ? c.offer : c.result} size="lg"
      onClose={busy ? undefined : () => setDialog(undefined)}
      footer={dialog === 'start' && <Button size="sm" disabled={busy || !draft || values.flat().some(v => !v.trim())}
        onClick={start}>{c.start}</Button>}>
      {dialog === 'start' ? <div className="space-y-3 text-sm">
        <p>{c.notice}</p>
        {skills.map((skill, i) => <label key={skill.id} className="flex items-center gap-2 break-words">
          <input type="radio" checked={skill.id === selected?.id} onChange={() => select(skill)} />
          {i + 1}. {skill.summary || c.changed} · {c.version} {skill.version}
        </label>)}
        <ol className="list-decimal space-y-2 pl-5">
          {draft?.steps.map((row, i) => <li key={i}>{row.cells.action.text}
            {row.value?.source === 'lastWeek' && ' · ' + d.lastWeek}
            {row.value?.source === 'fixed' && ' · ' + (row.value.candidate ?? row.value.fixed?.join(' – '))}
            {values[i]?.map((v, j) => <label className="block" key={j}>
              {row.value?.type === 'period' ? [d.start, d.end][j] : row.value?.label}
              <Input type={row.value?.type === 'text' ? 'text' : 'date'} value={v}
                onChange={event => {
                  const next = structuredClone(values);
                  next[i][j] = event.target.value;
                  setValues(next);
                }} />
            </label>)}
          </li>)}
        </ol>
      </div> : draft && selected?.last?.result && <DemoResultTable formal draft={draft} result={selected.last.result} />}
    </Modal>}
  </>;
}
