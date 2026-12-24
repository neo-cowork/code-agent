import React, { useEffect, useState } from 'react';
import type { RoutinePreview } from '@shared/contract/demoRun';
import type { CronJobDefinition } from '@shared/contract/cron';
import { routineCopy } from '@shared/i18n/demoRoutine';
import { WorkspaceSchemas } from '@shared/ipc/schemas/workspace';
import { typedInvokeDomain } from '../../services/typedInvoke';
import { listRoles } from '../../services/rolesClient';
import { useLocalizeRole } from '../../hooks/useLocalizeRole';
import { useI18n } from '../../hooks/useI18n';
import { useCronStore } from '../../stores/cronStore';
import { formatDateTime } from '../../utils/formatDateTime';
import { Button, Input, Modal, TimeInput24 } from '../primitives';
import { Select } from '../primitives/Select';
import { compileSimpleSchedule, decompileSimpleSchedule } from '../features/cron/CronSimpleCreate';

async function request<T>(payload: object) {
  const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST, { action: 'demoRoutine', payload }) as { data?: T };
  if (!reply?.data) throw new Error('DEMO_UNAVAILABLE');
  return reply.data;
}

type Props = { conversationId?: string; job?: CronJobDefinition; close: () => void; saved?: () => void };

export function DemoRoutineDialog({ conversationId, job, close, saved }: Props) {
  const { language, t } = useI18n();
  const cc = t.cronCenter;
  const c = routineCopy[language];
  const localize = useLocalizeRole();
  const old = job?.action.type === 'demonstration' ? job.action : undefined;
  const [roles, setRoles] = useState<Awaited<ReturnType<typeof listRoles>>>();
  const [selectedRole, setRole] = useState(old?.roleId);
  const roleIndex = roles?.findIndex(r => r.roleId === selectedRole) ?? -1;
  const roleId = roles?.[roleIndex]?.roleId ?? '';
  const [selected, select] = useState(old?.skillId);
  const [preview, show] = useState<RoutinePreview>();
  const [schedule, setSchedule] = useState(() => decompileSimpleSchedule(
    job?.schedule.type === 'cron' ? job.schedule.expression : '0 9 * * 1') ?? { freq: 'weekly' as const, weekday: '1', time: '09:00' });
  const [texts, setTexts] = useState(() => old?.answers.map(a => typeof a === 'object' ? a.text : '') ?? []);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const expression = compileSimpleSchedule({ ...schedule, intervalHours: '', onceAt: '' }).cronExpression;
  const jobId = job?.id;
  useEffect(() => {
    void listRoles().then(items => {
      setRoles(items);
      setRole(v => v ?? items[0]?.roleId);
    }).catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    let stale = false;
    setFailed(false);
    void request<RoutinePreview>({ op: 'preview', conversationId, jobId, roleId, expression }).then(data => {
      if (stale) return;
      show(data);
      select(v => v ?? data.skills[0]?.id);
    }).catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [conversationId, jobId, expression, roleId]);
  const skills = preview?.skills ?? [];
  const skillIndex = skills.findIndex(s => s.id === selected);
  const skill = skills[skillIndex];
  const asks = skill?.draft?.steps.filter(row => row.value?.source === 'ask') ?? [];
  const answers = asks.map((row, i) => row.value?.type === 'text' ? { text: texts[i] ?? '' } : 'lastWeek');
  const usesWeek = skill?.draft?.steps.some(row => row.value?.source === 'lastWeek') || answers.includes('lastWeek');
  async function save() {
    setBusy(true);
    try {
      await request({ op: 'save', conversationId, jobId, roleId, skillId: skill?.id, answers, expression, revision: preview?.revision });
      void useCronStore.getState().loadJobs();
      saved?.();
      close();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return <Modal portal isOpen size="lg" title={c.offer} onClose={busy ? undefined : close}
    footer={<Button onClick={save} disabled={busy || !skill || !roleId || !schedule.time ||
      answers.some(a => typeof a === 'object' && !a.text.trim())}>{c.save}</Button>}>
    <div className="space-y-4 text-sm">
      <label className="block">{c.steps}
        <Select value={skillIndex < 0 ? '' : String(skillIndex)} placeholder={c.chooseSteps} options={skills.map((s, i) => ({
          value: String(i), label: (i + 1) + '. ' + s.summary + ' ' + (s.draft?.steps.map(r => r.value?.candidate).filter(Boolean).join(' ') ?? ''),
        }))} onChange={e => { select(skills[Number(e.target.value)]?.id); setTexts([]); }} />
      </label>
      {skill && <p className="break-words text-xs">{skill.summary}</p>}
      {asks.map((row, i) => <label key={i} className="block">{row.value?.label}
        {row.value?.type === 'text' ? <Input value={texts[i] ?? ''} onChange={e => {
          const next = [...texts]; next[i] = e.target.value; setTexts(next);
        }} /> : ' · ' + c.week}</label>)}
      <label className="block">{c.role}
        <Select value={roleIndex < 0 ? '' : String(roleIndex)} placeholder={c.chooseRole}
          options={(roles ?? []).map((r, i) => ({ value: String(i),
            label: localize(r.roleId, { name: r.displayName ?? '' }).name || c.role + ' ' + (i + 1),
          }))} onChange={e => setRole(roles?.[Number(e.target.value)]?.roleId)} />
      </label>
      {roles?.length === 0 && <p>{c.empty}</p>}
      <div className="grid grid-cols-3 gap-2">
        <Select value={schedule.freq} aria-label={c.next} options={(['daily','weekdays','weekly'] as const)
          .map(value => ({ value, label: c[value] }))} onChange={e => setSchedule({ ...schedule, freq: e.target.value as typeof schedule.freq })} />
        {schedule.freq === 'weekly' && <Select value={schedule.weekday} aria-label={c.weekly}
          options={cc.weekdays.map((label, index) => ({ value: String(index), label }))}
          onChange={e => setSchedule({ ...schedule, weekday: e.target.value })} />}
        <TimeInput24 testId="demo-routine-time" value={schedule.time}
          hourLabel={cc.simpleHourLabel} minuteLabel={cc.simpleMinuteLabel}
          onChange={time => setSchedule({ ...schedule, time })} />
      </div>
      {preview && <div className="space-y-2 rounded-lg border border-zinc-700 p-3">
        <p>{c.next} · {formatDateTime(preview.next, language, preview.timezone)} ({preview.timezone})</p>
        {usesWeek && <p>{c.week} · {preview.week.join(' – ')}</p>}
        <p>{c.folderLabel} · {preview.folder}</p>
        <p>{preview.site} · {c.notice}</p>
        {preview.replace && !job && <p className="text-badge-warning">{c.replace} {preview.replace}</p>}
      </div>}
      {(failed || preview?.skills.length === 0) && <p role="alert">{c.failed}</p>}
    </div>
  </Modal>;
}

export function RoutineControls({ id, changed, refresh }: { id: string; changed?: () => void; refresh?: unknown }) {
  const { language } = useI18n();
  const c = routineCopy[language];
  const [status, setStatus] = useState<Pick<RoutinePreview, 'job' | 'last'>>();
  const [editing, edit] = useState(false);
  const [failed, fail] = useState(false);
  const [revision, bump] = useState(0);
  useEffect(() => {
    let stale = false;
    void request<Pick<RoutinePreview, 'job' | 'last'>>({ op: 'status', jobId: id })
      .then(s => { if (!stale) setStatus(s); }).catch(() => fail(true));
    return () => { stale = true; };
  }, [id, revision, refresh]);
  function reload() {
    bump(v => v + 1);
    changed?.();
    void useCronStore.getState().loadJobs();
  }
  const job = status?.job;
  const stop = job?.action.type === 'demonstration' && job.action.stop;
  return <>
    {status?.last && <p className="text-xs">{status.last}</p>}
    {stop && !status?.last?.includes(c[stop]) && <p className="text-badge-warning">{c[stop]}</p>}
    <Button size="sm" variant="ghost" disabled={!job} onClick={() => edit(true)}>{c.edit}</Button>
    {stop !== 'revoked' && <Button size="sm" variant="secondary" onClick={() =>
      void request({ op: 'revoke', jobId: id }).then(reload).catch(() => fail(true))}>{c.revoke}</Button>}
    {failed && <p role="alert">{c.failed}</p>}
    {editing && job && <DemoRoutineDialog job={job} close={() => edit(false)} saved={reload} />}
  </>;
}
