import React, { useEffect, useState } from 'react';
import type { DesktopAccess, DesktopReadback, DesktopReadbackProblem } from '@shared/contract/desktopDemo';
import { type DemoDraft, type DemoTrial, type TrialStep } from '@shared/contract/demoDraft';
import { DEMO_OBSERVATION } from '@shared/constants/timeouts';
import { SKILL_CHANNELS } from '@shared/ipc';
import { WorkspaceSchemas } from '@shared/ipc/schemas/workspace';
import { typedInvokeDomain } from '../../services/typedInvoke';
import { pickNativeFile } from '../../services/tauriPluginFacade';
import ipcService from '../../services/ipcService';
import { useI18n } from '../../hooks/useI18n';
import { toast } from '../../hooks/useToast';
import { demoCopy } from '../../i18n/demoDraft';
import { desktopCopy } from '../../i18n/desktopDemo';
import { runCopy } from '../../i18n/demoRun';
import { desktopRequest } from '../../stores/desktopDemoStore';
import { isTauriMode } from '../../utils/platform';
import { Button, Input, Modal, Select } from '../primitives';

type Props = {
  draft: DemoDraft;
  conversationId: string;
  draftId: string;
  onBack: () => void;
  onClose: () => void;
  /** The steps were shown in Excel: they are tried on a copy of a workbook. */
  desktop?: boolean;
};

export function DemoTrialPanel({ draft, conversationId, draftId, onBack, onClose, desktop }: Props) {
  const { language } = useI18n();
  const c = demoCopy(language);
  const d = desktopCopy(language);
  const [values, setValues] = useState(() => draft.steps.map(row =>
    row.value?.source === 'ask' ? desktop ? [''] : row.targets.map(() => '') : []));
  const [workbook, setWorkbook] = useState<{ file: string; name: string }>();
  const [result, setResult] = useState<DemoTrial>();
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [step, setStep] = useState(1);
  const access = useReplayAccess(desktop ? conversationId : '');
  const busy = running || saving;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      if (desktop) {
        setStep(await desktopRequest<number>('desktopReplayProgress', conversationId).catch(() => 1) || 1);
        return;
      }
      const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST,
        { action: 'demoTrialProgress', payload: { conversationId } }).catch(() => null) as { data?: number } | null;
      if (reply?.data) setStep(reply.data);
    }, DEMO_OBSERVATION.refreshMs);
    return () => clearInterval(timer);
  }, [running, conversationId, desktop]);

  async function run() {
    setRunning(true);
    setResult(undefined);
    setStep(1);
    try {
      if (desktop) {
        const trial = await desktopRequest<DemoTrial>('desktopReplayTrial', conversationId,
          { draftId, values, workbook: workbook?.file });
        setResult(trial);
        if (trial.error === 'DEMO_PERMISSION') void access.load();
      } else {
        const reply = await typedInvokeDomain(WorkspaceSchemas.REQUEST,
          { action: 'demoTrial', payload: { conversationId, draftId, values } }) as { data?: DemoTrial };
        if (!reply?.data) throw new Error();
        setResult(reply.data);
      }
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
        toast.error(reply?.error === 'DEMO_RECORDING_GAPS' ? d.recordingGaps
          : reply?.error === 'DEMO_TRIAL_REQUIRED' ? desktop ? d.tryFirst : c.trial : c.enableFailed);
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
  const missing = values.flat().some(v => !v.trim());
  // A step that was not done says why under the line that says where it stopped.
  const reason = desktop && result && !result.error ? stepReason(language, result) : '';
  return <Modal isOpen portal size="full" title={c.trySample} closeOnBackdropClick={false}
    onClose={busy ? undefined : onClose} showCloseButton={!busy}
    footer={<div className="flex gap-3">
      <Button size="sm" variant="ghost" disabled={busy} onClick={onBack}>{c.edit}</Button>
      <Button size="sm" disabled={busy || missing || (desktop && !workbook)} onClick={run}>{c.run}</Button>
      {result?.passed && <Button size="sm" disabled={busy} onClick={enable}>{c.enable}</Button>}
    </div>}>
    <div className="space-y-4 text-sm" data-testid="demo-trial">
      <p>{desktop ? d.trial : c.prepare}</p>
      {values.map((fields, i) => fields.map((v, j) => {
        const value = draft.steps[i].value;
        if (!value) return null;
        return <label className="block" key={[i, j].join('-')}>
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
      {desktop && <>
        <ReplayAccess conversationId={conversationId} access={access.access} onChange={() => void access.load()} />
        <WorkbookPicker conversationId={conversationId} disabled={busy}
          chosen={(file, name) => { setWorkbook({ file, name }); setResult(undefined); }} />
      </>}
      <strong role="status">{running ? (desktop ? d.running : c.running).replace('{n}', String(step)) :
        result?.error ? replayReason(language, result, desktop ? 'copy' : 'web') : result?.passed ?
          [desktop ? d.passed : c.passed, table && c.equal.replace('{n}', String(table.pageRows))].filter(Boolean).join(' · ') :
          result && c.stop.replace('{n}', String(result.results.length))}</strong>
      {reason && <p data-testid="replay-reason">{reason}</p>}
      {desktop && result?.readback && <ReplaySummary readback={result.readback} language={language} />}
      {!!result?.results.length && <DemoResultTable draft={draft} result={result} />}
    </div>
  </Modal>;
}

/** Access to Excel, read without asking. Asking is a separate step the user takes. */
export function useReplayAccess(conversationId: string) {
  const [state, setState] = useState<DesktopAccess>();
  async function load() {
    if (!conversationId) return;
    try {
      setState(await desktopRequest<DesktopAccess>('desktopReplayAccess', conversationId));
    } catch {
      setState({ accessibility: false, automation: 'unavailable' });
    }
  }
  useEffect(() => { void load(); }, [conversationId]);
  return { access: state, load };
}

/** Access to Excel, explained before it is asked for. A refusal says where to turn it on. */
export function ReplayAccess({ conversationId, access, onChange }: {
  conversationId: string; access?: DesktopAccess; onChange: () => void;
}) {
  const c = desktopCopy(useI18n().language);
  const [asking, setAsking] = useState(false);
  async function grant(action: 'desktopAllow' | 'desktopReplayAccess', extra?: Record<string, unknown>) {
    setAsking(true);
    try {
      await desktopRequest<unknown>(action, conversationId, extra);
      onChange();
    } catch {
      toast.error(c.error);
    } finally {
      setAsking(false);
    }
  }
  if (!access) return null;
  if (access.automation === 'unavailable') return <p data-testid="replay-access">{c.DEMO_UNAVAILABLE}</p>;
  // Accessibility first: without it Neo cannot even see which window is in front.
  if (!access.accessibility) return <div className="space-y-2" data-testid="replay-access">
    <p>{c.permission}</p>
    <Button size="sm" disabled={asking} onClick={() => void grant('desktopAllow')}>{c.allow}</Button>
  </div>;
  if (access.automation === 'denied') return <p data-testid="replay-access">{c.automationDenied}</p>;
  if (access.automation === 'undecided') return <div className="space-y-2" data-testid="replay-access">
    <p>{c.automation}</p>
    <Button size="sm" disabled={asking} onClick={() => void grant('desktopReplayAccess', { request: true })}>
      {c.allowAutomation}</Button>
  </div>;
  return null;
}

/** The xlsx files of the conversation folder by name. On the desktop, any other file chosen in a dialog. */
export function WorkbookPicker({ conversationId, disabled, chosen }: {
  conversationId: string; disabled?: boolean; chosen: (file: string, name: string) => void;
}) {
  const c = desktopCopy(useI18n().language);
  const [names, setNames] = useState<string[]>([]);
  const [picked, setPicked] = useState<{ file: string; name: string }>();
  useEffect(() => {
    let live = true;
    void desktopRequest<string[]>('desktopReplayWorkbooks', conversationId)
      .then(list => { if (live) setNames(Array.isArray(list) ? list : []); }, () => { if (live) setNames([]); });
    return () => { live = false; };
  }, [conversationId]);
  const choose = (file: string, name: string) => {
    setPicked({ file, name });
    chosen(file, name);
  };
  const listed = !!picked && picked.file === picked.name;
  return <div className="space-y-2" data-testid="replay-workbook">
    <label className="block">{c.workbook}
      <Select selectSize="sm" disabled={disabled} placeholder={c.chooseFile} value={listed ? picked?.file ?? '' : ''}
        options={names.map(name => ({ value: name, label: name }))}
        onChange={e => choose(e.target.value, e.target.value)} />
    </label>
    {picked && !listed && <p>{c.chosen} · {picked.name}</p>}
    {!names.length && <p className="text-zinc-400">{c.noWorkbooks}</p>}
    {isTauriMode() && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => {
      void pickNativeFile({ title: c.chooseFile, extensions: ['xlsx'] }).then(path => {
        if (path) choose(path, path.split(/[\\/]/).pop() || path);
      }, () => undefined);
    }}>{c.another}</Button>}
  </div>;
}

/** The sentence a book has for a code; codes the book does not know, or that name no sentence, say nothing. */
function sentence(book: Record<string, unknown>, code: string): string {
  const found = Object.hasOwn(book, code) ? book[code] : undefined;
  return typeof found === 'string' ? found : '';
}

// The sentence that says what to do about the step that stopped a run on a copy, by verdict.
const explained: Partial<Record<TrialStep['verdict'], keyof ReturnType<typeof desktopCopy>>> = {
  window: 'DEMO_WINDOW', nameTaken: 'DEMO_NAME_TAKEN', unidentified: 'DEMO_UNIDENTIFIED',
  touched: 'DEMO_TOUCHED', permission: 'permissionLost', lost: 'DEMO_LOST',
};

/** Why the last step of a trial on a copy was not done, and what to do about it. */
function stepReason(language: string, trial: DemoTrial): string {
  const verdict = trial.results[trial.results.length - 1]?.verdict;
  const key = verdict && explained[verdict];
  return key ? desktopCopy(language)[key] : '';
}

/**
 * Why a trial or a run stopped, in the words of the interface. A code, a path or an English state is never shown.
 * `web` is a trial on a website, `copy` a trial on a copy of a workbook, `run` an enabled Excel skill.
 */
export function replayReason(language: string, trial: DemoTrial, scope: 'web' | 'copy' | 'run' = 'web'): string {
  const c = demoCopy(language);
  const d = desktopCopy(language);
  const run = scope === 'run';
  const code = trial.error;
  // A run that stopped because its result name was taken says so, not where it stopped.
  const taken = run && trial.results[trial.results.length - 1]?.verdict === 'nameTaken';
  if (!code) return taken ? d.nameTakenOutput :
    [c.stop.replace('{n}', String(trial.results.length)), scope === 'web' ? '' : stepReason(language, trial)]
      .filter(Boolean).join(' ');
  if (code === 'DEMO_OUTPUT_EXISTS' && run) return d.nameTakenOutput;
  if (code === 'DEMO_CHANGED') return runCopy(language).changed;
  return (scope === 'web' ? '' : sentence(d, code)) || sentence(c, code) || d.error;
}

/** What Neo read from the saved copy: columns, rows and the amount column's total. */
export function ReplaySummary({ readback, language }: { readback: DesktopReadback; language: string }) {
  const c = desktopCopy(language);
  const findings: Record<DesktopReadbackProblem, string> = { file: c.fileProblem, sheets: c.sheets, headers: c.headers,
    rows: c.rowCount, amount: c.amountProblem, cell: c.cell, formula: c.formula, original: c.originalChanged };
  if (!readback.passed) {
    return <p data-testid="replay-summary">{[c.mismatch, ...new Set(readback.problems.map(problem => findings[problem]))]
      .join(' · ')}</p>;
  }
  const total = readback.total === undefined ? '' : c.total.replace('{column}', readback.column ?? '').replace('{n}',
    new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(readback.total));
  return <p data-testid="replay-summary">{[c.sameColumns, c.rows.replace('{n}', String(readback.rows)), total, c.original]
    .filter(Boolean).join(' · ')}</p>;
}

export function DemoResultTable({ draft, result, formal }: { draft: DemoDraft; result: DemoTrial; formal?: boolean }) {
  const { language } = useI18n();
  const c = demoCopy(language);
  const d = desktopCopy(language);
  // For Excel the sheet, the address and the sheet name are the step; what was found is said in words.
  const said: Partial<Record<TrialStep['verdict'], string>> = { mismatch: d.mismatch, failed: d.failedStep, window: d.window,
    nameTaken: d.nameTaken, unidentified: d.unidentified, touched: d.touched, lost: d.lost, permission: d.noAutomation,
    stopped: d.stopped };
  return <table className="w-full table-fixed text-left">
        <thead><tr>{[c.step, c.expected, c.actual, c.verdict].map(label =>
          <th className="p-2" key={label}>{label}</th>)}</tr></thead>
        <tbody>{result.results.map(({ step: n, verdict, pageRows, fileRows, count }) => {
          const row = draft.steps[n - 1];
          if (!row) return null;
          const target = row.targets[0];
          const ok = verdict === 'ok';
          const desktop = !!draft.desktopSource;
          const actual = desktop
            ? (ok ? d[row.kind === 'cell' ? 'cellOk' : row.kind === 'sheet' ? 'sheetOk' : 'copyOk'] :
              said[verdict] ?? d.error)
            : formal && (verdict === 'unsafe' || verdict === 'intercepted') ? runCopy(language).halted
            : ok ? (row.kind === 'field' ? c.fieldOk : row.kind === 'click' ? c.clickOk :
              row.kind === 'navigation' ? c.navOk : c.rows)
            : verdict === 'mismatch' ? (row.kind === 'field' ? c.fieldMismatch : c.rowMismatch) : sentence(c, verdict);
          return <tr key={n} className="border-t border-zinc-700/30 align-top break-words">
            <td className="p-2">{n}. {row.cells.action.text}</td>
            <td className="p-2">{row.kind === 'download' ? c.checkRows : row.cells.after.text}</td>
            <td className="p-2">{actual.replace('{n}', String(count ?? pageRows)).replace('{m}', String(fileRows))
              .replace('{name}', () => target && 'name' in target ? target.name : c.page)}</td>
            <td className="p-2">{ok ? c.pass : verdict === 'intercepted' ? c.blocked : c.stop.replace('{n}', String(n))}</td>
          </tr>;
        })}</tbody>
      </table>;
}
