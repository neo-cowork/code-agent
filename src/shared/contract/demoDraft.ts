import type { DesktopSource, DesktopStep } from './desktopDemo';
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
  language: 'zh' | 'en';
  revision: number;
  steps: DemoRow[];
  success: string;
  downloadEvent?: number;
};

export function demoReadiness(draft: DemoDraft) {
  const missing: Array<{ source: string } | { step: number } | { success: true }> = [];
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
  return { trialReady: !draft.desktopSource && missing.length === 0, missing };
}

export type TrialStep = {
  step: number;
  verdict: 'ok' | 'intercepted' | 'ambiguous' | 'notFound' | 'noResponse' | 'mismatch' |
    'noTable' | 'badFile' | 'noDownload' | 'wrongPage' | 'failed' | 'unsafe';
  count?: number;
  pageRows?: number;
  fileRows?: number;
};
export type DemoTrial = {
  passed: boolean;
  results: TrialStep[];
  intercepted: number;
  error?: 'DEMO_NOT_READY' | 'DEMO_RECORDING' | 'DEMO_NO_TAB' | 'DEMO_WRONG_SITE' |
    'DEMO_UNSAFE' | 'DEMO_BUSY' | 'DEMO_VALUES' | 'DEMO_UNAVAILABLE';
};
