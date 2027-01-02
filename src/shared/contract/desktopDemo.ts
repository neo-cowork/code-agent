export type DesktopSource = { appId: 'com.microsoft.Excel'; fileName: string };
export type DesktopStep =
  | { kind: 'cell'; sheet: string; address: string; value: string }
  | { kind: 'sheet'; sheet: string }
  | { kind: 'copy'; fileName: string };
export type WorkbookChoice =
  | { windowId: string; title: string; fileName: string; disabled?: undefined }
  | { disabled: 'numbers' | 'wps' | 'xlsx'; title?: string };

export type DesktopGapReason = 'unknown-sheet' | 'unknown-address' | 'value-in-doubt' | 'late-commit' | 'unfinished-entry';

export type DesktopSnapshot = {
  state: 'recording' | 'paused' | 'stopped';
  recordingId: string;
  reason: '' | 'sensitive-input' | 'done' | 'time-limit' | 'left-window' | 'left-app' |
    'closed' | 'changed-file' | 'interrupted' | 'discarded' | 'host-lost';
  steps: DesktopStep[];
  gaps: DesktopGapReason[];
};
export type DesktopState = { state: 'idle' } | (DesktopSnapshot & { source: DesktopSource; remainingMs: number });

/** One recorded action for the copy. Saving it is always the last one. */
export type DesktopReplayStep =
  | { kind: 'cell'; sheet: string; address: string; value: string }
  | { kind: 'sheet'; sheet: string }
  | { kind: 'copy' };

/** Longest text written into one cell. The shell refuses anything longer. */
export const DESKTOP_CELL_TEXT_MAX = 1024;

/** Excel would run this as a formula instead of keeping the text as typed. */
export function isFormulaText(text: string) {
  const first = text.charAt(0);
  if (first === '=' || first === '+' || first === '@') return true;
  return first === '-' && !/^[.\d]+$/.test(text.slice(1));
}

export type DesktopAccess = {
  accessibility: boolean;
  automation: 'granted' | 'undecided' | 'denied' | 'not_running' | 'unavailable';
};

export type DesktopReadbackProblem = 'file' | 'sheets' | 'headers' | 'rows' | 'cell' | 'formula' | 'amount' | 'original';

/** What Neo read from the saved copy, compared with the input and the requested edits. */
export type DesktopReadback = {
  passed: boolean;
  /** A sheet with a named amount, otherwise the first with a numeric column. */
  sheet: string;
  headers: string[];
  rows: number;
  /** The amount column: its header names it, or it is the last numeric column. */
  column?: string;
  total?: number;
  problems: DesktopReadbackProblem[];
};
