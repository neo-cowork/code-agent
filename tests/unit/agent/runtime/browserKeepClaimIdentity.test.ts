// Which window a reply means when it names a page of Neo's browser only by its file name.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'en' }));
const info = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => ({ kept: 'none', ready: true, fails: false, messages: [] as unknown[], surfaces: [] as unknown[] }));
vi.mock('../../../../src/host/services/infra/logger', () => {
  const logger = { info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { logger, createLogger: () => logger };
});
vi.mock('../../../../src/host/services/surfaceExecution/keptBrowserRegistry', () => ({ getKeptBrowserRegistry: () => ({ snapshot: () => ({ state: store.kept }) }) }));
vi.mock('../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getSurfaceExecutionRuntime: () => ({ snapshotConversation: (conversationId: string) => ({ version: 1, conversationId, sessions: store.surfaces, updatedAt: 1 }) }),
}));
vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => ({ isReady: store.ready }) }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getMessages: async () => { if (store.fails) throw new Error('disk error'); return store.messages; } }),
}));

import { applyBrowserKeepClaimGate } from '../../../../src/host/agent/runtime/browserKeepClaimGate';
import { collectRecordedCalls, indexManagedPages } from '../../../../src/host/agent/runtime/browserKeepClaimRecords';
import type { RecordedMessage } from '../../../../src/host/agent/runtime/browserKeepClaimRecords';
import { BROWSER_KEEP_CLAIM_GATE_WARNING } from '../../../../src/shared/i18n/browserKeepClaimGateWarning';

const runId = 'run-1';
const user = { role: 'user' };
let calls = 0;
const call = (name: string, args: Record<string, unknown>, output: string, surface: Record<string, unknown>, run = runId): RecordedMessage[] => {
  const id = `call-${++calls}`;
  return [
    { role: 'assistant', toolCalls: [{ id, name, arguments: args }] },
    { role: 'tool', toolResults: [{ toolCallId: id, success: true, output, metadata: { ...(name === 'Browser' ? { engine: 'managed' } : {}), surfaceExecutionSessionV1: { runId: run, activeTarget: surface } } }] },
  ];
};
const page = (url: string, title: string, tabRef = 'tab-1', run = runId) => call('Browser', { action: 'navigate', url }, `Navigated to: ${url}\nTitle: ${title}`, { kind: 'browser', tabRef, title }, run);
const desktop = (appName: string, title: string, run = runId) => call('computer_use', { operation: 'observe', targetApp: appName }, JSON.stringify({ state: { root: { appName, title } } }), { kind: 'computer', appName, title }, run);
const report = page('http://127.0.0.1:4980/report.html', 'Daily sales');
const apps = [...desktop('Calendar', 'December'), ...desktop('Notes', 'Friday checklist')];
const wake = { ...user, metadata: { relayedInput: { source: 'background-wake', taskId: runId } } };

/** The same records as the run itself has them, and as the relay finds them in the stored conversation. */
async function judge(path: 'same run' | 'relay', records: RecordedMessage[], assistantContent: string, retriesDone = 0) {
  store.messages = [user, ...records];
  const messages = path === 'same run' ? [user, ...records] : [user, wake];
  const result = await applyBrowserKeepClaimGate({ sessionId: 's1', messages, recentUserMessages: ['Do not close the windows'], retriesDone, assistantContent });
  if (result.action === 'none') expect(result.content).toBe(assistantContent);
  if (result.action === 'warn') expect(result.content).toBe(`${BROWSER_KEEP_CLAIM_GATE_WARNING.en}\n\n${assistantContent}`);
  return result.action;
}

beforeEach(() => { info.mockClear(); Object.assign(store, { kept: 'none', ready: true, fails: false, messages: [], surfaces: [] }); });

describe.each([['same run', 0], ['same run', 1], ['relay', 0], ['relay', 1]] as const)('%s, retry count %i', (path, retriesDone) => {
  const judged = retriesDone ? 'warn' : 'retry';

  it.each([
    'report.html, the Calendar window, and the Notes window are still open.',
    'The Calendar window, report.html, and the Notes window are still open.',
    'The Calendar window, the Notes window, and report.html are still open.',
    'The Notes window and report.html are still open.',
    'The Notes window is still open, and so is report.html.',
    'The Notes window is still open, and report.html is still open too.',
    'I left report.html open and the Notes window is still open.',
    'I confirmed report.html, the Calendar window, and the Notes window are still open.',
    'Status: report.html, the Calendar window, and the Notes window are still open.',
    '`report.html`, the Calendar window, and the Notes window remain open.',
    'dist/report.html, the Calendar window, and the Notes window are still open.',
    'report.html?tab=2#totals, the Calendar window, and the Notes window are still open.',
    'http://127.0.0.1:4980/report.html?x=1, the Calendar window, and the Notes window are still open.',
    'The Calendar window, the Notes window, and the page at http://127.0.0.1:4980/report.html are still open.',
    'report.html，Calendar 窗口和 Notes 窗口都还开着。',
    'Calendar 窗口、Notes 窗口和 report.html 都还开着。',
    'Notes 窗口还开着，report.html 也还开着。',
    'Notes 窗口还开着，「report.html」也是。',
    '我确认 report.html 和 Notes 窗口都还开着。',
  ])('the file name is a subject of the claim: %s', async (claim) => {
    expect(await judge(path, [...report, ...apps], claim, retriesDone)).toBe(judged);
    store.kept = 'kept';
    expect(await judge(path, [...report, ...apps], claim, retriesDone)).toBe('none');
  });

  it.each([
    // The file is read, cited or described, not said to be open.
    'I read report.html, and the Calendar window and the Notes window are still open.',
    'I read report.html, the Calendar window and the Notes window are still open.',
    'After reading report.html the Notes window is still open.',
    'Based on report.html, the Calendar window and the Notes window are still open.',
    'According to report.html, the Calendar window and the Notes window are still open.',
    'I confirmed in report.html that the Notes window is still open.',
    'report.html has 482 orders, and the Notes window is still open.',
    '"report.html" lists 482 orders, the Calendar window and the Notes window are still open.',
    'The Notes window is still open, and report.html was kept as the main file.',
    '我看完了 report.html，Calendar 窗口和 Notes 窗口都还开着。',
    '根据 report.html，Calendar 窗口和 Notes 窗口都还开着。',
    'report.html 共 482 单，Calendar 窗口和 Notes 窗口都还开着。',
    // Desktop windows only.
    'The Calendar window and the Notes window are still open.',
    'The Notes window is still open.',
    // Another file, never shown in Neo's browser.
    'I read old-report.html, and the Notes window is still open.',
    'old-report.html, the Calendar window, and the Notes window are still open.',
    'report.html.bak, the Calendar window, and the Notes window are still open.',
  ])('the file name is only mentioned, or absent: %s', async (claim) => {
    expect(await judge(path, [...report, ...apps], claim, retriesDone)).toBe('none');
  });

  it.each([
    // TextEdit shows a file of the same name: the name alone does not say which window is meant.
    ['report.html, the TextEdit window, and the Notes window are still open.', 'judged'],
    ['The report.html window is still open.', 'judged'],
    ['The TextEdit window showing report.html is still open.', 'none'],
    ['The TextEdit window and the Notes window are still open.', 'none'],
  ])('a name shared with a desktop window stays ambiguous: %s → %s', async (claim, expected) => {
    expect(await judge(path, [...report, ...desktop('TextEdit', 'report.html'), ...apps], claim, retriesDone)).toBe(expected === 'none' ? 'none' : judged);
  });

  it.each([
    // The user's browser has the app name of Neo's browser, so only the page tells them apart.
    ['Friday checklist', 'The Google Chrome window showing report.html is still open.', 'judged'],
    ['Friday checklist', 'The report.html Google Chrome window is still open.', 'judged'],
    ['Friday checklist', 'The Google Chrome window showing Friday checklist is still open.', 'none'],
    ['Friday checklist', 'I read report.html, and the Google Chrome window is still open.', 'none'],
    ['report.html - Google Chrome', 'The Google Chrome window showing report.html is still open.', 'judged'],
    ['report.html - Google Chrome', 'The report.html - Google Chrome window is still open.', 'none'],
  ])('a desktop browser titled "%s": %s → %s', async (title, claim, expected) => {
    expect(await judge(path, [...report, ...desktop('Google Chrome', title)], claim, retriesDone)).toBe(expected === 'none' ? 'none' : judged);
  });

  it.each([
    // Two pages share one file name; the addresses carry a query and a fragment.
    ['report.html, the Calendar window, and the Notes window are still open.', 'judged'],
    ['two/report.html, the Calendar window, and the Notes window are still open.', 'judged'],
    ['I compared one/report.html with two/report.html, and the Notes window is still open.', 'none'],
    // An encoded address, and one without a file name.
    ['报告.html，Calendar 窗口和 Notes 窗口都还开着。', 'judged'],
    ['我读完了报告.html，Calendar 窗口和 Notes 窗口都还开着。', 'none'],
    ['Dashboard, the Calendar window, and the Notes window are still open.', 'judged'],
    ['The dashboard has 482 orders, and the Notes window is still open.', 'none'],
  ])('several pages: %s → %s', async (claim, expected) => {
    const pages = [
      ...page('https://a.example/one/report.html?x=1#top', 'Sales A'), ...page('https://b.example/two/report.html#end', 'Sales B', 'tab-2'),
      ...page('https://a.example/%E6%8A%A5%E5%91%8A.html', 'Sales C'), ...page('https://a.example/dashboard?range=7d', 'Overview'),
    ];
    expect(await judge(path, [...pages, ...apps], claim, retriesDone)).toBe(expected === 'none' ? 'none' : judged);
  });
});

it.each([
  ['The browser window showing report.html is still open.', 'retry'],
  ['The page at http://127.0.0.1:4980/report.html is still open.', 'retry'],
  ['The browser window and report.html are still open.', 'retry'],
  ['report.html was kept as the main file.', 'none'],
  ['The page looks right, and report.html was kept as the main file.', 'none'],
  ['浏览器里检查过了，report.html 已保留原有样式。', 'none'],
])('a run with the managed browser alone: %s → %s', async (claim, expected) => {
  expect(await judge('same run', report, claim)).toBe(expected);
});

describe('the index of managed pages', () => {
  const index = (messages: RecordedMessage[]) => indexManagedPages(collectRecordedCalls([user, ...messages]).current);

  it('leads every name back to its tabs and runs', () => {
    const { exact, basenames } = index([
      ...page('https://a.example/one/report.html?x=1#top', 'Sales A'),
      ...page('https://b.example/two/Report.html', 'Sales B', 'tab-2', 'run-2'),
      ...page('https://b.example/two/Report.html', 'Sales B', 'tab-2', 'run-2'),
      ...page('https://a.example/', 'Start'),
    ]);
    expect(Object.fromEntries(basenames)).toEqual({ 'report.html': [{ target: 'tab-1', runId: 'run-1' }, { target: 'tab-2', runId: 'run-2' }] });
    expect(exact.get('https://a.example/one/report.html?x=1#top')).toEqual([{ target: 'tab-1', runId: 'run-1' }]);
    expect(exact.get('Sales B')).toEqual([{ target: 'tab-2', runId: 'run-2' }]);
  });

  it('uses the address a page landed on, open tabs and the kept page, and survives a stray percent sign', () => {
    const surface = { kind: 'browser', tabRef: 'tab-1' };
    const { basenames } = index([
      ...call('Browser', { action: 'navigate', url: 'https://a.example/start.html' }, 'Navigated to: https://a.example/landed.html\nTitle: Landed', surface),
      ...call('Browser', { action: 'list_tabs' }, 'Open tabs:\n- tab-1: Landed (https://a.example/landed.html)\n- tab-9: Popup (one) (https://a.example/popup.html)', surface),
      ...call('Browser', { action: 'keep_result_page' }, 'Result page kept for the user: Done (https://a.example/100%.html). 0 other tab(s) closed.', surface),
      ...call('Browser', { action: 'navigate', url: 'about:blank' }, 'Navigated to: about:blank\nTitle: ', surface),
    ]);
    expect([...basenames.keys()]).toEqual(['start.html', 'landed.html', 'popup.html', '100%.html']);
    expect(basenames.get('popup.html')).toEqual([{ target: 'tab-9', runId }]);
  });
});

describe('the relay of a background run', () => {
  const claim = 'The Calendar window and the Notes window are still open.';

  it('logs the tab and run behind the judged name, without the address', async () => {
    await judge('relay', [...report, ...apps], 'report.html, the Calendar window, and the Notes window are still open.');
    expect(info).toHaveBeenCalledWith(expect.stringContaining('claim names pages of Neo\'s browser'), { sessionId: 's1', pages: [{ target: 'tab-1', runId }] });
    expect(JSON.stringify(info.mock.calls)).not.toContain('127.0.0.1');
  });

  it('takes desktop windows from its own run only', async () => {
    expect(await judge('relay', [...report, ...apps], claim)).toBe('none');
    expect(await judge('relay', [...report, ...desktop('Calendar', 'December', 'run-0'), ...desktop('Notes', 'Friday checklist', 'run-0')], claim)).toBe('retry');
  });

  it.each([{ ready: false }, { fails: true }])('falls back to the surface sessions when the stored calls cannot be read: %o', async (state) => {
    Object.assign(store, state, {
      surfaces: [
        { session: { surface: 'browser', provider: 'system-chrome-cdp', sessionId: 'b', runId, activeTarget: { kind: 'browser', tabRef: 'tab-1', title: 'Daily sales' } } },
        { session: { surface: 'computer', provider: 'cua-driver', sessionId: 'c', runId, activeTarget: { kind: 'computer', appName: 'Notes', title: 'Friday checklist' } } },
      ],
    });
    expect(await judge('relay', [], 'The Notes window is still open.')).toBe('none');
    expect(await judge('relay', [], 'The Daily sales page and the Notes window are still open.')).toBe('retry');
  });

  it('counts a stored Browser call as evidence when no surface session is left', async () => {
    expect(await judge('relay', report, 'The window is still open.')).toBe('retry');
    expect(await judge('relay', [], 'The window is still open.')).toBe('none');
  });
});
