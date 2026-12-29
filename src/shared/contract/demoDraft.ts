import { isFormulaText, type DesktopReadback, type DesktopSource, type DesktopStep } from './desktopDemo';
import type { DemoControl, DemoStep } from './demoObservation';

export const demoColumns = ['action', 'before', 'after', 'mismatch'] as const;
export type DemoValue = {
  type: 'period' | 'date' | 'text';
  label: string;
  required: boolean;
  source: null | 'ask' | 'lastWeek' | 'fixed';
  candidate?: string;
  fixed?: string[];
};
export type DemoRow = {
  kind: DemoStep['kind'] | DesktopStep['kind'];
  desktopTarget?: { sheet: string; address?: string } | { fileName: string };
  targets: (DemoControl | Extract<DemoStep, { kind: 'navigation' | 'download' }>)[];
  events: number[];
  cells: Record<typeof demoColumns[number], { text: string; origin: 'observed' | 'inferred' | 'edited' }>;
  value?: DemoValue;
};
export type DemoDraft = {
  siteOrigin?: string;
  desktopSource?: DesktopSource;
  copyEvent?: number;
  hasGaps?: true;
  language: 'zh' | 'en';
  revision: number;
  steps: DemoRow[];
  success: string;
  downloadEvent?: number;
};

export function demoReadiness(draft: DemoDraft) {
  const missing: Missing[] = [];
  const { downloadEvent } = draft;
  draft.steps.forEach(({ value, cells }, index) => {
    if (value?.required) {
      const { type, source, fixed = [] } = value;
      const validFixed = type === 'text' ? !!value.candidate?.trim() :
        fixed.length === (type === 'period' ? 2 : 1) &&
        fixed.every(date => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
          new Date(date).toISOString().startsWith(date)) &&
        (type !== 'period' || fixed[0] <= fixed[1]);
      if (!(source === 'ask' || (source === 'lastWeek' && type !== 'text') ||
        (source === 'fixed' && validFixed))) missing.push({ source: value.label });
    }
    if (demoColumns.some(key => !cells[key].text.trim())) missing.push({ step: index + 1 });
  });
  const bound = draft.desktopSource
    ? draft.desktopSource.appId === 'com.microsoft.Excel' && !!draft.desktopSource.fileName
    : !!draft.siteOrigin && /^https?:\/\//.test(draft.siteOrigin);
  if (!bound || !draft.steps.length || !draft.success.trim() || (downloadEvent !== undefined &&
    !draft.steps.some(row => row.kind === 'download' && row.events.includes(downloadEvent)))) {
    missing.push({ success: true });
  }
  // An Excel trial works on a copy and ends by saving it. It writes text only.
  if (draft.desktopSource && draft.steps.length) {
    if (draft.steps.at(-1)?.kind !== 'copy') missing.push({ copy: true });
    draft.steps.forEach(({ kind, value }, index) => {
      if (kind === 'cell' && value?.source === 'fixed' && isFormulaText(value.candidate?.trimStart() ?? '')) {
        missing.push({ formula: index + 1 });
      }
    });
  }
  if (draft.hasGaps) missing.push({ gaps: true });
  return { trialReady: missing.length === 0, missing };
}

type Missing = { source: string } | { step: number } | { success: true } | { copy: true } | { formula: number } | { gaps: true };

export type TrialStep = {
  step: number;
  verdict: 'ok' | 'intercepted' | 'ambiguous' | 'notFound' | 'noResponse' | 'mismatch' |
    'noTable' | 'badFile' | 'noDownload' | 'wrongPage' | 'failed' | 'unsafe' |
    'window' | 'nameTaken' | 'unidentified' | 'touched' | 'lost' | 'permission' | 'stopped';
  count?: number;
  pageRows?: number;
  fileRows?: number;
};
export type DemoTrial = {
  passed: boolean;
  results: TrialStep[];
  intercepted: number;
  /** Set when the steps ran on a copy of an Excel workbook. */
  readback?: DesktopReadback;
  /** A stop before the first step. Later stops name their step in the results. */
  error?: 'DEMO_NOT_READY' | 'DEMO_RECORDING' | 'DEMO_NO_TAB' | 'DEMO_WRONG_SITE' |
    'DEMO_UNSAFE' | 'DEMO_BUSY' | 'DEMO_VALUES' | 'DEMO_UNAVAILABLE' |
    'DEMO_FILE' | 'DEMO_PERMISSION' | 'DEMO_NAME_TAKEN' | 'DEMO_WINDOW' | 'DEMO_UNIDENTIFIED' |
    'DEMO_ISOLATION' | 'DEMO_OUTPUT_EXISTS' | 'DEMO_LOST' | 'DEMO_COPY_OPEN' | 'DEMO_TOUCHED' | 'DEMO_CHANGED';
};

type DesktopReceipt = DemoTrial & { hash: string; revision: number; trialTime: number };

/** The same evidence is required at promotion and on every manual launch. */
export function passedDesktopTrial(draft: DemoDraft, hash: string, trial?: DesktopReceipt) {
  const check = trial?.readback;
  return trial?.passed === true && !trial.error && trial.intercepted === 0 &&
    trial.hash === hash && trial.revision === draft.revision && Number.isFinite(trial.trialTime) &&
    Array.isArray(trial.results) && trial.results.length === draft.steps.length &&
    trial.results.every((r, i) => r.step === i + 1 && r.verdict === 'ok') &&
    check?.passed === true && check.problems.length === 0 && !!check.column?.trim() &&
    check.headers.includes(check.column) && Number.isFinite(check.total) && check.rows > 0;
}
