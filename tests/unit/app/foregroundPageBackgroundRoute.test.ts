// Out-of-scope page work must leave the text foreground through the existing
// background route: the host refuses a direct read and delegate_task starts a task.
import { mkdtempSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withSessionCommandCenterBrain } from '../../../src/host/app/sessionCommandCenterBrain';
import { createRunContext } from '../../../src/host/runtime/runContext';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { scrapeWithFirecrawl } from '../../../src/host/tools/web/firecrawlClient';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';

vi.mock('../../../src/host/tools/web/firecrawlClient', () => ({ scrapeWithFirecrawl: vi.fn() }));
const taskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => taskManagerHolder.manager,
}));

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  observeAgentEvents(): () => void {
    return () => {};
  }
}

const url = 'https://example.com';
const outbound = vi.fn<typeof fetch>();
let workRoot = '';

beforeEach(() => {
  workRoot = mkdtempSync(join(tmpdir(), 'page-background-'));
  resetSessionCommandCenterForTest();
  resetSessionTaskConcurrencyPoolForTest();
  resetBackgroundTaskLedgerForTest();
  taskManagerHolder.manager = new FakeTaskManager();
  vi.stubGlobal('fetch', outbound);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  rmSync(workRoot, { recursive: true, force: true });
});

it.each([
  ['clicks', 'Open ' + url + ' and click the "Learn more" link, then tell me where it goes.'],
  ['a click named only by its control', '打开 ' + url + '，点击按钮后告诉我出现了什么'],
  ['a colloquial click', '打开 ' + url + '，点按钮后告诉我出现了什么'],
  ['form input', 'Go to ' + url + ' and fill in the contact form with my name.'],
  ['login', 'Log in to ' + url + ' with my account and tell me my order status.'],
  ['live rendering', 'Render ' + url + ' with JavaScript and tell me what appears after it loads.'],
  ['online verification without a URL', 'Verify online whether IANA still manages the example domains.'],
  ['listed pages', '请总结 https://example.com 列出的前三个网页的内容'],
  ['multi-page research', 'Research ' + url + ' and every page it links to, then compare them.'],
])('%s starts a background task and never reads the page in the foreground', async (_label, prompt) => {
  const sessionId = 'page-background-' + _label.replace(/\W+/g, '-');
  const face = withSessionCommandCenterBrain(undefined, prompt).allowedToolNames;
  expect(face).toContain('delegate_task');
  expect(face).not.toContain('web_fetch');
  const executor = new ToolExecutor({ workingDirectory: workRoot, requestPermission: async () => true })
    .forRun(createRunContext({ sessionId, workspace: workRoot, cwd: workRoot }));
  executor.setAuditEnabled(false);
  const options = { sessionId, foregroundToolFace: true, allowedToolNames: face, foregroundUserPrompt: prompt };

  const direct = await executor.execute('web_fetch', { url, prompt: 'Read it' }, options);
  expect(direct).toMatchObject({ success: false, error: 'FOREGROUND_PAGE_MISMATCH' });
  expect(outbound).not.toHaveBeenCalled();
  expect(scrapeWithFirecrawl).not.toHaveBeenCalled();
  expect(getSessionCommandCenter().list(sessionId)).toHaveLength(0);

  const handoff = await executor.execute('delegate_task', {
    title: _label, short_name: _label, lane_key: sessionId, submission_key: sessionId + '-1', prompt,
  }, options);
  expect(handoff.success).toBe(true);
  const tasks = getSessionCommandCenter().list(sessionId);
  expect(tasks).toHaveLength(1);
  expect(tasks[0]?.prompt).toContain(prompt);
  const manager = taskManagerHolder.manager as FakeTaskManager;
  expect(manager.startBackgroundTask).toHaveBeenCalledOnce();
  expect(manager.startBackgroundTask.mock.calls[0]?.[0]).toBe(tasks[0]?.id);
  expect(outbound).not.toHaveBeenCalled();
});
