import { afterEach, expect, it, vi } from 'vitest';
import { KEPT_RESULT_PAGE_SNAPSHOT_MAX_CHARS as CAP } from '../../../../src/shared/constants';
import { getBrowserPageHtml } from '../../../../src/host/services/infra/browser/pageInspectionHelpers';
import type { BrowserTab } from '../../../../src/host/services/infra/browser/types';
import { captureKeptResultSnapshot } from '../../../../src/host/services/surfaceExecution/keptResultSnapshot';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ warn, info: vi.fn() }),
}));

const icon = String.raw`url("data:image/svg+xml,<svg xmlns=\"http://www.w3.org/2000/svg\"/>")`;
const unfinished = '@import "unfinished.css"' + ' '.repeat(4096);
const raw = '<base href="/assets/"><link rel="stylesheet" media="screen" href="css/a.css">'
  + '<img src="large.png?secret"><img src="small.png"><i style="background:url(small.png)"></i>'
  + '<style>' + unfinished + '</style>'
  + '<style>em{background:' + icon + '}</style>'
  + '<style>b{background:url(small.png)}</style><a href="../done">Private</a>';
const base = 'https://example.test/assets/';
const resources = new Map([
  ['css/a.css', '@import "b.css" print; a{color:red} /* </style> */'],
  ['css/b.css', '@import "a.css"; body{background:url(../small.png)}'],
  ['small.png', 'c21hbGw='],
  ['large.png?secret', ''],
]);

afterEach(() => {
  vi.useRealTimers();
  warn.mockClear();
});

it.each(['overBudget', 'readFailed', 'timedOut'])('stores the snapshot on %s without logging addresses', async reason => {
  vi.useFakeTimers();
  const detach = vi.fn(async () => undefined);
  const send = vi.fn(async (method: string, params?: { url: string }) => {
    if (method === 'Page.enable') return {};
    if (method === 'Page.getResourceTree') return {
      frameTree: {
        frame: { url: 'https://example.test/form', id: 'main' },
        resources: [...resources.keys()].map(name => ({
          type: name.endsWith('.css') ? 'Stylesheet' : 'Image', mimeType: 'image/png', url: base + name,
        })),
      },
    };
    const name = params?.url.slice(base.length) ?? '';
    if (name.startsWith('large')) {
      if (reason === 'timedOut') return new Promise<never>(() => {});
      if (reason === 'readFailed') throw new Error(base + name);
      return { content: 'A'.repeat(CAP), base64Encoded: true };
    }
    return { content: resources.get(name), base64Encoded: name.endsWith('.png') };
  });
  const tab = { page: {
    content: async () => raw,
    context: () => ({ newCDPSession: async () => ({ send, detach }) }),
  } } as unknown as BrowserTab;
  let saved = '';
  const pending = captureKeptResultSnapshot({
    phase: 'keep', conversationId: 'conversation', serviceKey: 'key',
    registry: {
      get: () => ({ state: 'kept', reason: 'keep_result_page', serviceKey: 'key' }),
      setSnapshot: (_, html) => { saved = html; return true; },
    },
    getPageHTML: () => getBrowserPageHtml(tab),
  });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(saved.length).toBeGreaterThan(0);
  await pending;
  expect(saved.length).toBeLessThanOrEqual(CAP);
  expect(detach).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.any(String), { timedOut: 0, overBudget: 0, readFailed: 0, [reason]: 1 });
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/http|secret|Private|example/);
  if (reason === 'timedOut') {
    expect(saved).toBe(raw);
  } else {
    expect(saved).toContain('<style media="screen">@media print');
    expect(saved).toContain('a{color:red}');
    expect(saved).toContain(icon);
    expect(saved).toContain(unfinished);
    expect(saved).toContain('<\\/style>');
    expect(saved).toContain(base + 'large.png?secret');
    expect(saved).toContain('href="https://example.test/done"');
    expect(saved.match(/data:image\/png;base64,c21hbGw=/g)).toHaveLength(4);
  }
});
