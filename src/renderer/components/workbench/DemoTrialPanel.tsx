import { runCopy } from '../../i18n/demoRun';
import React, { useEffect, useState } from 'react';
import type { DemoDraft, DemoTrial } from '@shared/contract/demoDraft';
import { DEMO_OBSERVATION } from '@shared/constants/timeouts';
import { SKILL_CHANNELS } from '@shared/ipc';
import { WorkspaceSchemas } from '@shared/ipc/schemas/workspace';
import { typedInvokeDomain } from '../../services/typedInvoke';
import ipcService from '../../services/ipcService';
import { useI18n } from '../../hooks/useI18n';
import { toast } from '../../hooks/useToast';
import { demoCopy } from '../../i18n/demoDraft';
import { Button, Input, Modal } from '../primitives';

type Props = {
  draft: DemoDraft;
  conversationId: string;
  draftId: string;
  onBack: () => void;
  onClose: () => void;
};

export function DemoTrialPanel({ draft, conversationId, draftId, onBack, onClose }: Props) {
  const c = demoCopy(useI18n().language);
  const [values, setValues] = useState(() => draft.steps.map(row =>
    row.value?.source === 'ask' ? row.targets.map(() => '') : []));
  const [result, setResult] = useState<DemoTrial>();
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState(1);
  const busy = running || saving;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST,
        { action: 'demoTrialProgress', payload: { conversationId } }).catch(() => null) as { data?: number } | null;
      if (reply?.data) setStep(reply.data);
    }, DEMO_OBSERVATION.refreshMs);
    return () => clearInterval(timer);
  }, [running, conversationId]);

  async function run() {
    setRunning(true);
    setResult(undefined);
    setStep(1);
    try {
      const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST,
        { action: 'demoTrial', payload: { conversationId, draftId, values } }) as { data?: DemoTrial };
      if (!reply?.data) throw new Error();
      setResult(reply.data);
    } catch {
      toast.error(c.DEMO_UNAVAILABLE);
    } finally {
      setRunning(false);
    }
  }

  async function enable() {
    setSaving(true);
    try {
      const reply = await ipcService.invoke(SKILL_CHANNELS.DRAFT_CONFIRM, draftId);
      if (!reply?.success) {
        toast.error(reply?.error === 'DEMO_TRIAL_REQUIRED' ? c.trial : c.enableFailed);
        return;
      }
      toast.success(c.enabled);
      window.dispatchEvent(new CustomEvent('demo-enabled', { detail: draftId }));
      onClose();
    } catch {
      toast.error(c.enableFailed);
    } finally {
      setSaving(false);
    }
  }

  const table = result?.results.find(row => row.pageRows !== undefined);
  return <Modal isOpen portal size="full" title={c.trySample} closeOnBackdropClick={false}
    onClose={busy ? undefined : onClose} showCloseButton={!busy}
    footer={<div className="flex gap-3">
      <Button size="sm" variant="ghost" disabled={busy} onClick={onBack}>{c.edit}</Button>
      <Button size="sm" disabled={busy || values.flat().some(v => !v.trim())} onClick={run}>{c.run}</Button>
      {result?.passed && <Button size="sm" disabled={busy} onClick={enable}>{c.enable}</Button>}
    </div>}>
    <div className="space-y-4 text-sm" data-testid="demo-trial">
      <p>{c.prepare}</p>
      {values.map((fields, i) => fields.map((v, j) => {
        const value = draft.steps[i].value;
        if (!value) return null;
        return <label className="block" key={[i,j].join('-')}>
          {value.type === 'period' ? [c.start, c.end][j] : value.label}
          <Input type={value.type === 'text' ? 'text' : 'date'} value={v} disabled={busy}
            onChange={e => {
              const next = structuredClone(values);
              next[i][j] = e.target.value;
              setValues(next);
              setResult(undefined);
            }} />
        </label>;
      }))}
      <strong role="status">{running ? c.running.replace('{n}', String(step)) :
        result?.error ? c[result.error] : result?.passed ?
          [c.passed, table && c.equal.replace('{n}', String(table.pageRows))].filter(Boolean).join(' · ') :
          result && c.stop.replace('{n}', String(result.results.length))}</strong>
      {!!result?.results.length && <DemoResultTable draft={draft} result={result} />}
    </div>
  </Modal>;
}

export function DemoResultTable({ draft, result, formal }: { draft: DemoDraft; result: DemoTrial; formal?: boolean }) {
  const { language } = useI18n();
  const c = demoCopy(language);
  return <table className="w-full table-fixed text-left">
        <thead><tr>{[c.step, c.expected, c.actual, c.verdict].map(label =>
          <th className="p-2" key={label}>{label}</th>)}</tr></thead>
        <tbody>{result.results.map(({ step: n, verdict, pageRows, fileRows, count }) => {
          const row = draft.steps[n - 1];
          if (!row) return null;
          const target = row.targets[0];
          const ok = verdict === 'ok';
          const actual = formal && (verdict === 'unsafe' || verdict === 'intercepted') ? runCopy(language).halted :
            ok ? (row.kind === 'field' ? c.fieldOk : row.kind === 'click' ? c.clickOk :
            row.kind === 'navigation' ? c.navOk : c.rows) :
            verdict === 'mismatch' ? (row.kind === 'field' ? c.fieldMismatch : c.rowMismatch) : c[verdict];
          return <tr key={n} className="border-t border-zinc-700/30 align-top break-words">
            <td className="p-2">{n}. {row.cells.action.text}</td>
            <td className="p-2">{row.kind === 'download' ? c.checkRows : row.cells.after.text}</td>
            <td className="p-2">{actual.replace('{n}', String(count ?? pageRows)).replace('{m}', String(fileRows))
              .replace('{name}', () => 'name' in target ? target.name : c.page)}</td>
            <td className="p-2">{ok ? c.pass : verdict === 'intercepted' ? c.blocked : c.stop.replace('{n}', String(n))}</td>
          </tr>;
        })}</tbody>
      </table>;
}
