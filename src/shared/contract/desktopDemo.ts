export type DesktopSource = { appId: 'com.microsoft.Excel'; fileName: string };
export type DesktopStep =
  | { kind: 'cell'; sheet: string; address: string; value: string }
  | { kind: 'sheet'; sheet: string }
  | { kind: 'copy'; fileName: string };
export type WorkbookChoice =
  | { windowId: string; title: string; fileName: string; disabled?: undefined }
  | { disabled: 'numbers' | 'wps' | 'xlsx'; title?: string };

export type DesktopSnapshot = {
  state: 'recording' | 'paused' | 'stopped';
  recordingId: string;
  reason: '' | 'sensitive-input' | 'done' | 'time-limit' | 'left-window' | 'left-app' |
    'closed' | 'changed-file' | 'interrupted' | 'discarded' | 'host-lost';
  steps: DesktopStep[];
};
export type DesktopState = { state: 'idle' } | (DesktopSnapshot & { source: DesktopSource; remainingMs: number });
