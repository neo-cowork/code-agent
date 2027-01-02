// @vitest-environment jsdom
// ============================================================================
// 输入框上方后台任务面板的失败行：一句原因 + 下一步操作 + 可展开的原始报错
// （FB-2930：余额报错连同充值链接整段出现在行里）。
// 下一步与原始报错必须在「切回前台」按钮之外——点开原文不能把会话切走。
// ============================================================================

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BackgroundFailureActions } from '../../../src/renderer/components/features/background/BackgroundFailureActions';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { BackgroundSessionPanel } from '../../../src/renderer/components/features/background/BackgroundSessionPanel';
import { languages, type Language } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import type { BackgroundSessionInfo } from '../../../src/shared/contract/sessionState';
import { CONNECTOR_EXIT_PREFIX, CONNECTOR_RECONNECT_ZH } from '../../../src/shared/i18n/connectorReconnect';
import { BACKGROUND_TASK_DELETE_INCOMPLETE, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../src/shared/constants';

const FB_2786 = [
  '对比做不下去了，问题出在 B 那份文件上。',
  '',
  '**供应商A（可正常读取）**',
  '- 螺丝 M6：0.12 元/个',
  '- 轴承 6204：8.5 元/个',
].join('\n');
const FB_2930 = '账户余额不足，请充值后重试。充值地址：https://tokenrhythm.studio/account/recharge';
const TYPE_ERROR = "TypeError: Cannot read properties of undefined (reading 'map')";
const ENOTFOUND = 'getaddrinfo ENOTFOUND api.example.com';

const TITLES: Record<Language, string> = { zh: '对比两份报价', en: 'Compare two quotes' };
const LANGUAGES: Language[] = ['zh', 'en'];

function backgroundTask(overrides: Partial<BackgroundSessionInfo>): BackgroundSessionInfo {
  return {
    sessionId: 's1',
    title: '长任务',
    startedAt: Date.now(),
    backgroundedAt: Date.now(),
    status: 'running',
    ...overrides,
  };
}

function renderFailedRow(completionMessage: string | undefined, language: Language, overrides: Partial<BackgroundSessionInfo> = {}) {
  useAppStore.setState({ language });
  useSessionStore.setState({
    backgroundSessions: [backgroundTask({ status: 'failed', title: TITLES[language], completionMessage, ...overrides })],
  });
  render(<BackgroundSessionPanel />);
  fireEvent.click(screen.getByTestId('background-session-panel-collapsed'));
  return screen.getByTestId('background-session-item');
}

function itemLine(): string {
  return screen.getByTestId('background-session-item-line').textContent ?? '';
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useMessageActionStore.getState().unregister();
  useSessionStore.setState({ backgroundSessions: [], currentSessionId: null });
  useAppStore.setState({ language: 'zh' });
});

describe('failed background panel row: category reason + matching next step', () => {
  // 面板行的类别只能从报错文本推出来；logic / handback 由任务账本写入、不会出现在这条文本里，
  // 那两类的九类全表在 runWorkbenchCards.failureNextStep.test.tsx。
  const table = [
    ['network', ENOTFOUND],
    ['rate_limit', 'Request failed with status code 429'],
    ['permission', 'AxiosError: Request failed with status code 403'],
    ['resource', "ENOENT: no such file or directory, open 'quote-b.xlsx'"],
    ['tool', 'ExecError: converter stopped, exit code 2'],
    ['model', 'ProviderError: insufficient_balance'],
    ['unknown', TYPE_ERROR],
  ] as const;
  const cases = LANGUAGES.flatMap((language) => table.map(([category, raw]) => [language, category, raw] as const));

  it.each(cases)('%s / %s', (language, category, raw) => {
    const t = languages[language];
    const row = renderFailedRow(raw, language);
    const expected = category === 'resource' ? t.backgroundPanel.missingResource.replace('{name}', 'quote-b.xlsx')
      : category === 'unknown' ? t.taskPanel.taskBlockedReason.unknown + (language === 'zh' ? '。' : '. ') + t.backgroundPanel.unknownDetail
        : category === 'tool' ? (language === 'zh' ? '文件转换失败' : 'File conversion failed')
          : t.taskPanel.taskBlockedReason[category];
    expect(itemLine()).toBe(expected);
    const settings = category === 'model' || category === 'rate_limit';
    expect(screen.getByTestId('background-session-next-step').textContent)
      .toBe(t.delegationFailedActions.retry + (settings ? t.backgroundPanel.openSettings : t.delegationFailedActions.tryAnotherWay));
    for (const [other] of table) expect(row.textContent).not.toContain(t.backgroundPanel.failureNextStep[other]);
  });
});

describe('failed background panel row: collapsed state hides the raw error, the toggle shows it verbatim', () => {
  const samples = [
    ['FB-2786 markdown list', FB_2786],
    ['FB-2930 balance text with URL', FB_2930],
    ['TypeError', TYPE_ERROR],
    ['ENOTFOUND', ENOTFOUND],
  ] as const;
  const cases = LANGUAGES.flatMap((language) => samples.map(([name, raw]) => [language, name, raw] as const));

  it.each(cases)('%s / %s', (language, _name, raw) => {
    const t = languages[language];
    const moveToForeground = vi.spyOn(useSessionStore.getState(), 'moveToForeground').mockResolvedValue(undefined as never);
    const row = renderFailedRow(raw, language);

    // 折叠态：整行 HTML（含 aria-label 等属性）里没有 markdown 记号、链接、异语言原文。
    // 图标自带的 SVG 命名空间不是用户可见内容，先去掉再查链接。
    const html = row.innerHTML.replaceAll('xmlns="http://www.w3.org/2000/svg"', '');
    expect(screen.queryByTestId('background-session-raw-error')).toBeNull();
    expect(html).not.toContain('**');
    expect(html).not.toMatch(/https?:\/\/|tokenrhythm/);
    if (language === 'zh') {
      expect(html).not.toMatch(/TypeError|Cannot read properties|getaddrinfo|ENOTFOUND/);
    } else {
      expect(html).not.toMatch(/\p{Script=Han}/u);
    }

    const foreground = screen.getByTestId('background-session-foreground');
    const nextStep = screen.getByTestId('background-session-next-step');
    const toggle = screen.getByTestId('background-session-raw-error-toggle');
    expect(foreground.contains(nextStep)).toBe(false);
    expect(foreground.contains(toggle)).toBe(false);
    expect(toggle.textContent).toBe(t.rendererHumanPipe.toolDetails.viewRawError);

    fireEvent.click(toggle);
    const rawBlock = screen.getByTestId('background-session-raw-error');
    expect(rawBlock.textContent).toBe(raw);
    expect(foreground.contains(rawBlock)).toBe(false);
    expect(toggle.textContent).toBe(t.rendererHumanPipe.toolDetails.hideRawError);

    fireEvent.click(toggle);
    expect(screen.queryByTestId('background-session-raw-error')).toBeNull();
    // 点开/收起原文都不触发切前台
    expect(moveToForeground).not.toHaveBeenCalled();
  });

  it('zh reasons: FB-2786 keeps the first sentence, FB-2930 drops the recharge link', () => {
    renderFailedRow(FB_2786, 'zh');
    expect(itemLine()).toBe('对比做不下去了，问题出在 B 那份文件上。');
    expect(screen.getByTestId('background-session-next-step').textContent)
      .toBe('重试换个方式');
    cleanup();

    renderFailedRow(FB_2930, 'zh');
    expect(itemLine()).toBe('账户余额不足，请充值后重试。');
    expect(screen.getByTestId('background-session-next-step').textContent)
      .toBe('重试打开设置');
  });

  it('en UI: Chinese raw text falls back to the category line', () => {
    renderFailedRow(FB_2930, 'en');
    expect(itemLine()).toBe('Something went wrong on the AI model side');
    expect(screen.getByTestId('background-session-next-step').textContent)
      .toBe('RetryOpen settings');
    cleanup();

    renderFailedRow('未认证或登录已过期', 'en');
    expect(itemLine()).toBe(languages.en.taskPanel.taskBlockedReason.permission);
    expect(itemLine()).not.toContain(languages.en.taskPanel.taskBlockedReason.unknown);
  });

  it('a short reason that already is the whole message has a next step but no toggle', () => {
    renderFailedRow('文件读不出来', 'zh');
    expect(itemLine()).toBe('文件读不出来');
    expect(screen.getByTestId('background-session-next-step')).toBeTruthy();
    expect(screen.queryByTestId('background-session-raw-error-toggle')).toBeNull();
  });
});

describe('rows outside the failed free-text branch stay as they were', () => {
  it('delete recovery stays separate and never exposes the stable code', () => {
    renderFailedRow(BACKGROUND_TASK_DELETE_INCOMPLETE, 'zh', { leftoverPaths: ['/tmp/exports/a.csv'] });
    expect(screen.queryByTestId('background-session-next-step')).toBeNull();
    expect(screen.queryByTestId('background-session-raw-error-toggle')).toBeNull();
    expect(screen.getByTestId('delete-incomplete-actions')).toBeTruthy();
  });

  it.each([RUN_ERROR_CODE_MAX_ITERATIONS, undefined])('sends one retry for terminal failure %s', message => {
    useSessionStore.setState({ currentSessionId: 's1', messages: [] });
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => []);
    renderFailedRow(message, 'en', { startedAt: 200 });
    expect(screen.queryByTestId('background-session-raw-error-toggle')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try another way' })).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    expect(retry.hasAttribute('disabled')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('Please redo the task that just failed: Compare two quotes',
      { clientMessageId: expect.stringMatching(/^background-retry-s1-200-/) });
  });

  it('completed rows show the message unchanged, running rows show the timer', () => {
    renderFailedRow(FB_2930, 'zh', { status: 'completed' });
    expect(itemLine()).toBe(FB_2930);
    expect(screen.queryByTestId('background-session-next-step')).toBeNull();
    expect(screen.queryByTestId('background-session-raw-error-toggle')).toBeNull();
    cleanup();

    renderFailedRow(undefined, 'zh', { status: 'running' });
    expect(screen.queryByTestId('background-session-next-step')).toBeNull();
  });
});

it('names wed.md and sends exactly one prefixed retry to the failed session', async () => {
  useSessionStore.setState({ currentSessionId: 'other' });
  vi.spyOn(useSessionStore.getState(), 'switchSession').mockImplementation(async id => {
    useSessionStore.setState({ currentSessionId: id, messages: [], error: null });
  });
  const sent: unknown[] = [];
  useMessageActionStore.getState().register((content, context) => {
    sent.push({ session: useSessionStore.getState().currentSessionId, role: 'user', content, id: context?.clientMessageId });
  }, () => []);
  renderFailedRow("ENOENT: no such file, open '/notes/wed.md'", 'en', { startedAt: 123 });
  expect(itemLine()).toBe('Could not find the file or page “wed.md”');
  const retry = screen.getByRole('button', { name: 'Retry' });
  const other = screen.getByRole('button', { name: 'Try another way' });
  fireEvent.click(retry);
  fireEvent.click(retry);
  await waitFor(() => expect(sent).toEqual([{
    session: 's1', role: 'user', id: expect.stringMatching(/^background-retry-s1-123-.+/),
    content: 'Please redo the task that just failed: Compare two quotes',
  }]));
  expect(retry.hasAttribute('disabled')).toBe(true);
  expect(other.hasAttribute('disabled')).toBe(true);
});

it.each([
  ['File not found: /notes/weekly.pptx. Check the path and retry.', 'weekly.pptx'],
  ['File not found: "/notes/weekly notes/wed.md"', 'wed.md'],
])('shows only the standalone basename in the collapsed Chinese row for %s', (raw, name) => {
  const row = renderFailedRow(raw, 'zh');
  expect(itemLine()).toBe(`找不到文件或页面「${name}」`);
  expect(row.textContent).not.toMatch(/\/notes\/|Check the path|File not found|"/);
  expect(screen.queryByTestId('background-session-raw-error')).toBeNull();
  fireEvent.click(screen.getByTestId('background-session-raw-error-toggle'));
  expect(screen.getByTestId('background-session-raw-error').textContent).toBe(raw);
});

it.each([
  ['File not found: /notes/weekly notes/wed.md', 'wed.md'],
  ['File not found: /notes/wed notes.md', 'wed notes.md'],
  ['File not found: /notes/weekly (draft)/wed.md', 'wed.md'],
  ['File not found: /notes/Team - Weekly/wed.md', 'wed.md'],
  ['File not found: /notes/wed (1).md', 'wed (1).md'],
])('names only the basename for the spaced path %s', (raw, name) => {
  const row = renderFailedRow(raw, 'en');
  expect(itemLine()).toBe(`Could not find the file or page “${name}”`);
  expect(row.textContent).not.toMatch(/notes\/|weekly|draft|team|\/notes/i);
});

it.each([
  ['Please install pandoc first, exit code 127', 'en', 'Please install pandoc first'],
  ['请先安装 pandoc，command not found', 'zh', '请先安装 pandoc'],
] as const)('keeps the readable cause before tool jargon in %s', (raw, language, reason) => {
  const row = renderFailedRow(raw, language);
  expect(itemLine()).toContain(reason);
  expect(row.textContent).not.toMatch(/command not found|exit code/);
});

it('uses the delegation that closed the run, not an earlier failed one', async () => {
  vi.stubGlobal('domainAPI', { invoke: vi.fn().mockResolvedValue({ success: true, data: [
    { role: 'user', timestamp: 20, metadata: { relayedInput: { source: 'delegated-task', taskId: 'old' } } },
    { role: 'tool', timestamp: 21, toolResults: [{ success: false, error: 'File not found: /notes/old.md' }] },
    { role: 'system', timestamp: 22, metadata: { backgroundTaskResult: { status: 'failed', taskId: 'old', summary: 'Stopped' } } },
    { role: 'user', timestamp: 23, metadata: { relayedInput: { source: 'delegated-task', taskId: 'daily' } } },
    { role: 'tool', timestamp: 24, toolResults: [{ success: false, error: 'File not found: /notes/wed.md' }] },
    { role: 'system', timestamp: 25, metadata: { backgroundTaskResult: { status: 'failed', taskId: 'daily', summary: 'Stopped' } } },
  ] }) });
  renderFailedRow(languages.zh.backgroundPanel.helperNotDone.failed, 'en', { startedAt: 10 });
  await waitFor(() => expect(itemLine()).toBe('Could not find the file or page “wed.md”'));
});

it('model 503 offers Retry and opens model settings', () => {
  const open = vi.spyOn(useAppStore.getState(), 'openSettingsTab').mockImplementation(() => {});
  renderFailedRow('HTTP 503 Service Unavailable', 'en');
  expect(itemLine()).toContain('Temporary model service error (503)');
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  expect(open).toHaveBeenCalledWith('model');
});

it('handback keeps its sentence without buttons', () => {
  render(<BackgroundFailureActions session={backgroundTask({ status: 'failed' })} category="handback" task="Weekly report" reason="" />);
  expect(screen.getByTestId('background-session-next-step').textContent).toContain(languages.zh.backgroundPanel.failureNextStep.handback);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

it('recovers the missing file from the matching delegation and sends a clean alternate draft', async () => {
  const invoke = vi.fn().mockResolvedValue({ success: true, data: [
    { role: 'user', timestamp: 20, metadata: { relayedInput: { source: 'delegated-task', taskId: 'daily' } } },
    { role: 'tool', timestamp: 21, toolResults: [{ success: false, error: 'File not found: /notes/wed.md' }] },
    { role: 'system', timestamp: 22, metadata: { backgroundTaskResult: { status: 'failed', taskId: 'daily', summary: 'Stopped' } } },
    { role: 'tool', timestamp: 23, toolResults: [{ success: false, error: 'File not found: /other/old.md' }] },
  ] });
  vi.stubGlobal('domainAPI', { invoke });
  const send = vi.fn();
  useSessionStore.setState({ currentSessionId: 's1', messages: [] });
  useMessageActionStore.getState().register(send, () => []);
  renderFailedRow(languages.zh.backgroundPanel.helperNotDone.failed, 'en', { startedAt: 10 });
  await waitFor(() => expect(itemLine()).toBe('Could not find the file or page “wed.md”'));
  expect(invoke).toHaveBeenCalledWith('domain:session', 'getMessages', { sessionId: 's1' });
  fireEvent.click(screen.getByRole('button', { name: 'Try another way' }));
  expect(send).toHaveBeenCalledWith('Last time it got stuck at: Could not find the file or page “wed.md”. Please find another way to finish: Compare two quotes',
    { clientMessageId: expect.stringMatching(/^background-retry-s1-10-/) });
});

it('names the matching delegated operation without exposing the command or id', async () => {
  vi.stubGlobal('domainAPI', { invoke: vi.fn().mockResolvedValue({ success: true, data: [
    { role: 'user', timestamp: 11, metadata: { relayedInput: { source: 'delegated-task', taskId: 'daily' } } },
    { role: 'assistant', timestamp: 12, toolCalls: [{ id: 'other', name: 'Read' }, { id: 'save', name: 'Write' }] },
    { role: 'tool', timestamp: 13, toolResults: [{ toolCallId: 'save', success: false, error: 'ExecError: exit code 2 /notes/private' }] },
    { role: 'system', timestamp: 14, metadata: { backgroundTaskResult: { status: 'failed', taskId: 'daily', summary: 'Stopped' } } },
  ] }) });
  const row = renderFailedRow(languages.zh.backgroundPanel.helperNotDone.failed, 'zh', { startedAt: 10 });
  await waitFor(() => expect(itemLine()).toContain('写入文件'));
  expect(row.textContent).not.toMatch(/Write|ExecError|exit code|private/);
});

it.each(LANGUAGES)('%s: a third-party 503 stays collapsed as the outside service failing, with retry and no model settings', language => {
  const t = languages[language];
  const raw = 'Share service unavailable: HTTP 503';
  const open = vi.spyOn(useAppStore.getState(), 'openSettingsTab').mockImplementation(() => {});
  const row = renderFailedRow(raw, language);
  expect(itemLine()).toBe(t.backgroundPanel.serviceFailed.replace('{status}', '503'));
  expect(row.textContent).not.toMatch(/模型|model|Share service/i);
  expect(screen.queryByTestId('background-session-raw-error')).toBeNull();
  expect(screen.getByTestId('background-session-next-step').textContent)
    .toBe(t.delegationFailedActions.retry + t.delegationFailedActions.tryAnotherWay);
  expect(screen.queryByRole('button', { name: t.backgroundPanel.openSettings })).toBeNull();
  fireEvent.click(screen.getByTestId('background-session-raw-error-toggle'));
  expect(screen.getByTestId('background-session-raw-error').textContent).toBe(raw);
  expect(open).not.toHaveBeenCalled();
});

it.each(['Text not found: "Submit"', 'Agent not found: org/team'])('a non-file "not found" (%s) is a tool error, never a missing file', raw => {
  const row = renderFailedRow(raw, 'zh');
  expect(itemLine()).toBe(languages.zh.taskPanel.taskBlockedReason.tool);
  expect(row.textContent).not.toContain('文件');
  expect(screen.getByTestId('background-session-next-step').textContent).toBe('重试换个方式');
  fireEvent.click(screen.getByTestId('background-session-raw-error-toggle'));
  expect(screen.getByTestId('background-session-raw-error').textContent).toBe(raw);
});

it('a 503 reported by a delegated tool names that operation and never opens model settings', async () => {
  vi.stubGlobal('domainAPI', { invoke: vi.fn().mockResolvedValue({ success: true, data: [
    { role: 'user', timestamp: 11, metadata: { relayedInput: { source: 'delegated-task', taskId: 'daily' } } },
    { role: 'assistant', timestamp: 12, toolCalls: [{ id: 'fetch', name: 'WebFetch' }] },
    { role: 'tool', timestamp: 13, toolResults: [{ toolCallId: 'fetch', success: false, error: 'HTTP 503 Service Unavailable' }] },
    { role: 'system', timestamp: 14, metadata: { backgroundTaskResult: { status: 'failed', taskId: 'daily', summary: 'Stopped' } } },
  ] }) });
  const row = renderFailedRow(languages.zh.backgroundPanel.helperNotDone.failed, 'zh', { startedAt: 10 });
  await waitFor(() => expect(itemLine()).toBe('「网页抓取」失败。外部服务暂时出错（503），可以稍后重试'));
  expect(row.textContent).not.toMatch(/模型|WebFetch/);
  expect(screen.queryByRole('button', { name: '打开设置' })).toBeNull();
  fireEvent.click(screen.getByTestId('background-session-raw-error-toggle'));
  expect(screen.getByTestId('background-session-raw-error').textContent).toBe('HTTP 503 Service Unavailable');
});

describe.each(LANGUAGES)('delegated connector failure in %s', (language) => {
  it.each([
    ['reminders', 'NOT_INITIALIZED', false],
    ['reminders', 'NOT_INITIALIZED', true],
    ['mail', 'not_authorized', false],
    ['mail', 'not_authorized', true],
  ] as const)('%s / %s / userMessage=%s', async (name, code, current) => {
    const t = languages[language];
    const sentence = CONNECTOR_RECONNECT_ZH[name];
    // A stale fallback makes preference for the explicit userMessage observable.
    const fallback = current ? CONNECTOR_RECONNECT_ZH.reconnect : sentence;
    const error = CONNECTOR_EXIT_PREFIX + fallback + '” Translate only that sentence for another user language. '
      + 'Wait for the user to connect it before trying again; connector authorization cannot be replaced with shell commands or background execution.';
    const result = { toolCallId: 'read', success: false, metadata: { code }, error, ...(current ? { userMessage: sentence } : {}) };
    vi.stubGlobal('domainAPI', { invoke: vi.fn().mockResolvedValue({ success: true, data: [
      { role: 'user', timestamp: 11, metadata: { relayedInput: { source: 'delegated-task', taskId: 'daily' } } },
      { role: 'assistant', timestamp: 12, toolCalls: [{ id: 'read', name }] },
      { role: 'tool', timestamp: 13, toolResults: [result] },
      { role: 'system', timestamp: 14, metadata: { backgroundTaskResult: { status: 'failed', taskId: 'daily', summary: 'Stopped' } } },
    ] }) });
    const row = renderFailedRow(t.backgroundPanel.helperNotDone.failed, language, { startedAt: 10 });
    fireEvent.click(await screen.findByTestId('background-session-raw-error-toggle'));
    expect(row.textContent).not.toMatch(/complete user-facing answer|Translate only|shell commands or background execution/i);
    if (language === 'en') expect(row.textContent).not.toMatch(/\p{Script=Han}/u);
    const expected = name === 'mail' ? t.toolStepHumanize.connectorFailureCodes.not_authorized.mail.folded
      : t.toolErrors.connectorReconnect.reminders;
    expect(screen.getByTestId('background-session-raw-error').textContent).toBe(expected);
  });
});

describe('background summary', () => {
  it.each([
    ['en', '2 background tasks', ' · 1 failed', 'Click a task to bring it back'],
    ['zh', '2 个后台任务', ' · 1 个失败', '点击任务切换到前台'],
  ] as const)('%s defaults to a single summary and expands in place', (language, total, clause, hint) => {
    useAppStore.setState({ language });
    const first = backgroundTask({ sessionId: 'a', status: 'running' });
    const second = backgroundTask({ sessionId: 'b', status: 'failed', completionMessage: TYPE_ERROR });
    useSessionStore.setState({ backgroundSessions: [first, second] });
    render(<BackgroundSessionPanel />);
    const root = screen.getByTestId('background-session-panel');
    const summary = screen.getByTestId('background-session-panel-collapsed');
    expect(root.textContent).toBe(total + clause);
    expect(root.querySelectorAll('button')).toHaveLength(1);
    expect(screen.queryByTestId('background-session-item')).toBeNull();
    expect(root.querySelector('.w-80')).toBeNull();
    expect(summary.classList.contains('w-full')).toBe(true);
    fireEvent.click(summary);
    expect(screen.getByTestId('background-session-panel')).toBe(root);
    expect(root.querySelectorAll('[data-testid="background-session-item"]')).toHaveLength(2);
    expect(root.querySelector('.w-80')).toBeNull();
    expect(document.body.textContent).not.toContain(hint);
    fireEvent.click(screen.getByRole('button', { name: languages[language].backgroundPanel.collapseAria }));
    act(() => useSessionStore.setState({ backgroundSessions: [first, { ...second, status: 'completed' }] }));
    expect(screen.getByTestId('background-session-panel-collapsed').textContent).toBe(total);
  });

  it('uses the same body size and leading, with small actions and raw text', () => {
    useSessionStore.setState({ backgroundSessions: [backgroundTask({ title: 'Weekly', status: 'failed', completionMessage: TYPE_ERROR })] });
    render(<BackgroundSessionPanel />);
    const summary = screen.getByTestId('background-session-panel-collapsed');
    fireEvent.click(summary);
    const toggle = screen.getByTestId('background-session-raw-error-toggle');
    for (const element of [summary, screen.getByRole('heading'), screen.getByText('Weekly'),
      screen.getByTestId('background-session-item-line'), screen.getByTestId('background-session-next-step'), toggle]) {
      expect(element.classList.contains('text-sm')).toBe(true);
      expect(element.classList.contains('leading-5')).toBe(true);
      expect(element.classList.contains('text-xs')).toBe(false);
    }
    expect(screen.getByTestId('background-session-next-step').querySelector('button')?.classList.contains('text-xs')).toBe(true);
    fireEvent.click(toggle);
    expect(screen.getByTestId('background-session-raw-error').classList.contains('text-xs')).toBe(true);
  });
});
