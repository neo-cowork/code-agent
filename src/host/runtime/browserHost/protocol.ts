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
  | { type: 'error'; requestId: string; code: 'host-cancelled' | 'host-timeout' | 'browser-unavailable' | 'host-job-failed' };
