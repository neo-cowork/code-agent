export const BROWSER_HOST_BUNDLE = 'browserHost.cjs';
export const VERSION = 1;
export const ASSET = 'playwright-browser-runtime';

export type BrowserRequest = {
  type: 'request';
  version: number;
  requestId: string;
  operation: 'htmlToPdf';
  payload: { html: string };
  deadline: number;
  resolver: {
    cwd: string;
    dirname: string;
    resourcesPath?: string;
    userDataPath: string;
    allowBareModule: boolean;
  };
};

export type ParentMessage = BrowserRequest
  | { type: 'cancel'; requestId: string }
  | { type: 'prepared'; requestId: string; available: boolean };

export type ChildMessage =
  | { type: 'ready'; version: number }
  | { type: 'prepare'; requestId: string; assetId: typeof ASSET }
  | { type: 'result'; requestId: string; value: Buffer }
  | { type: 'error'; requestId: string; detail?: string; code: 'host-cancelled' | 'host-timeout' | 'browser-unavailable' | 'browser-load-failed' | 'host-job-failed' };

// Keep the first diagnostic line for local logs only. Never return paths or stacks via the API.
export function diagnostic(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(/\r?\n/, 1)[0].replace(/(?:[A-Za-z]:)?[/\\][^\s]+/g, '[path]').slice(0, 240);
}
