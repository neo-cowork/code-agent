export type DemoAction = 'start' | 'pause' | 'resume' | 'discard' | 'finish' | 'state';
export type DemoControl = { role: string; name: string; region: string };
export type DemoStep =
  | (DemoControl & { kind: 'click' })
  | (DemoControl & { kind: 'field'; value: string })
  | { kind: 'navigation'; path: string; title: string }
  | { kind: 'download'; name: string };

export type DemoState = {
  steps: DemoStep[];
  remainingMs: number;
} & (
  | { state: 'idle' | 'recording'; reason?: undefined }
  | { state: 'paused'; reason: 'user' | 'sensitive-input' }
  | { state: 'stopped'; siteOrigin: string; recordingId: string; reason: 'done' | 'time-limit' | 'left-page' | 'interrupted' }
);
