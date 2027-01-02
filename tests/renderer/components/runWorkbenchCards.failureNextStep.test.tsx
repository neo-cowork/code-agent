// @vitest-environment jsdom
// ============================================================================
// 右侧任务面板的后台任务失败行：一句原因 + 一句下一步 + 可展开的原始报错
// （FB-2786 markdown 报价清单 / FB-2930 余额报错带充值链接）。
// 全程经 TaskDashboardSummary 渲染，行数据由 buildLedgerTaskRecords 产出。
// ============================================================================

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDashboardSummary } from '../../../src/renderer/components/TaskPanel/RunWorkbenchCards';
import { buildLedgerTaskRecords } from '../../../src/renderer/hooks/useRunWorkbenchModel';
import { languages, type Language } from '../../../src/renderer/i18n';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { TaskBlockedCategory } from '../../../src/shared/contract/planning';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';

const FB_2786 = [
  '对比做不下去了，问题出在 B 那份文件上。',
  '',
  '**供应商A（可正常读取）**',
  '- 螺丝 M6：0.12 元/个',
  '- 轴承 6204：8.5 元/个',
  '- 密封圈：0.9 元/个',
].join('\n');
const FB_2930 = '账户余额不足，请充值后重试。充值地址：https://tokenrhythm.studio/account/recharge';
const TYPE_ERROR = "TypeError: Cannot read properties of undefined (reading 'map')";
const ENOTFOUND = 'getaddrinfo ENOTFOUND api.example.com';

const TITLES: Record<Language, string> = { zh: '对比两份报价', en: 'Compare two quotes' };
const CATEGORIES: TaskBlockedCategory[] = [
  'network', 'rate_limit', 'permission', 'resource', 'tool', 'model', 'logic', 'handback', 'unknown',
];
const LANGUAGES: Language[] = ['zh', 'en'];

function failedTask(message: string, language: Language, overrides: Partial<Task> = {}): Task {
  return {
    id: 'agent:quotes',
    kind: 'agent_engine',
    sessionId: 'session-1',
    runId: 'run-1',
    source: 'agent_engine',
    title: TITLES[language],
    status: 'failed',
    createdAt: 100,
    updatedAt: 100,
    startedAt: 100,
    events: [],
    outputRefs: [],
    failure: { message },
    ...overrides,
  };
}

function renderRow(task: Task, language: Language, patch: (record: ReturnType<typeof buildLedgerTaskRecords>[number]) => void = () => {}) {
  useAppStore.setState({ language });
  const records = buildLedgerTaskRecords([task], 'session-1', language);
  records.forEach(patch);
  render(<TaskDashboardSummary tasks={records} run={null} />);
  return screen.getByTestId('task-record-row');
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('failed background row: category reason + matching next step', () => {
  const cases = LANGUAGES.flatMap((language) => CATEGORIES.map((category) => [language, category] as const));

  // 九个类别逐个过：原因是该类别的兜底文案，下一步恰好是该类别那一句，别的类别的句子不出现
  it.each(cases)('%s / %s', (language, category) => {
    const t = languages[language];
    const row = renderRow(failedTask(TYPE_ERROR, language), language, (record) => {
      record.resumeHintCategory = category;
      record.failureCategory = category;
    });
    expect(row.textContent).toContain(t.taskPanel.taskBlockedReason[category]);
    expect(screen.getByTestId('task-record-next-step').textContent)
      .toBe(t.backgroundPanel.failureNextStepLine.replace('{step}', t.backgroundPanel.failureNextStep[category]));
    for (const other of CATEGORIES.filter((item) => item !== category)) {
      expect(row.textContent).not.toContain(t.backgroundPanel.failureNextStep[other]);
    }
  });

  // 能从报错文本推出来的类别：原文 → buildLedgerTaskRecords → 行，不手改行数据
  it.each([
    ['network', ENOTFOUND],
    ['rate_limit', 'Request failed with status code 429'],
    ['permission', 'AxiosError: Request failed with status code 403'],
    ['resource', "ENOENT: no such file or directory, open 'quote-b.xlsx'"],
    ['tool', 'ExecError: converter stopped, exit code 2'],
    ['model', FB_2930],
    ['unknown', TYPE_ERROR],
  ] as const)('raw text lands in %s through the ledger projection', (category, raw) => {
    for (const language of LANGUAGES) {
      const t = languages[language];
      const row = renderRow(failedTask(raw, language), language);
      expect(screen.getByTestId('task-record-next-step').textContent)
        .toBe(t.backgroundPanel.failureNextStepLine.replace('{step}', t.backgroundPanel.failureNextStep[category]));
      if (category === 'resource') {
        expect(row.textContent).toContain(t.backgroundPanel.missingResource.replace('{name}', 'quote-b.xlsx'));
      } else if (category === 'tool') {
        expect(row.textContent).toContain(language === 'zh' ? '文件转换失败' : 'File conversion failed');
      } else if (!(language === 'zh' && raw === FB_2930)) {
        expect(row.textContent).toContain(t.taskPanel.taskBlockedReason[category]);
      }
      cleanup();
    }
  });

  it.each([
    ['zh', '原因：项目文件夹“记账”已被替换，请重新选择并确认。'],
    ['en', 'Reason: Project folder “记账” has been replaced. Re-select and confirm it.'],
  ] as const)('formats the project-folder reason label in %s', (language, reason) => {
    const task = failedTask('PROJECT_SOURCE_TRUST:identity_changed:记账', language, { source: 'cron' });
    const row = renderRow(task, language);

    expect(row.textContent).toContain(reason);
    expect(row.textContent).not.toContain('PROJECT_SOURCE_TRUST');
    if (language === 'en') expect(row.textContent).not.toContain('：');
  });
});

describe('failed background row: collapsed state hides the raw error, the toggle shows it verbatim', () => {
  const samples = [
    ['FB-2786 markdown list', FB_2786],
    ['FB-2930 balance text with URL', FB_2930],
    ['TypeError', TYPE_ERROR],
    ['ENOTFOUND', ENOTFOUND],
  ] as const;
  const cases = LANGUAGES.flatMap((language) => samples.map(([name, raw]) => [language, name, raw] as const));

  it.each(cases)('%s / %s', (language, _name, raw) => {
    const t = languages[language];
    const row = renderRow(failedTask(raw, language), language);

    // 折叠态：整行 HTML（含 title 等属性）里没有 markdown 记号、链接、异语言原文
    expect(screen.queryByTestId('task-record-raw-error')).toBeNull();
    expect(row.innerHTML).not.toContain('**');
    expect(row.innerHTML).not.toMatch(/https?:\/\/|tokenrhythm/);
    if (language === 'zh') {
      expect(row.innerHTML).not.toMatch(/TypeError|Cannot read properties|getaddrinfo|ENOTFOUND/);
    } else {
      expect(row.innerHTML).not.toMatch(/\p{Script=Han}/u);
    }
    expect(screen.getByTestId('task-record-next-step').textContent).toBeTruthy();

    const toggle = screen.getByTestId('task-record-raw-error-toggle');
    expect(toggle.textContent).toBe(t.rendererHumanPipe.toolDetails.viewRawError);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(screen.getByTestId('task-record-raw-error').textContent).toBe(raw);
    expect(toggle.textContent).toBe(t.rendererHumanPipe.toolDetails.hideRawError);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(screen.queryByTestId('task-record-raw-error')).toBeNull();
    expect(toggle.textContent).toBe(t.rendererHumanPipe.toolDetails.viewRawError);
  });

  it('zh reasons: FB-2786 keeps the first sentence, FB-2930 drops the recharge link', () => {
    const quotes = renderRow(failedTask(FB_2786, 'zh'), 'zh');
    expect(quotes.textContent).toContain('原因：对比做不下去了，问题出在 B 那份文件上。');
    expect(quotes.textContent).not.toContain('螺丝');
    cleanup();

    const balance = renderRow(failedTask(FB_2930, 'zh'), 'zh');
    expect(balance.textContent).toContain('原因：账户余额不足，请充值后重试。');
    expect(balance.textContent).toContain('下一步：稍后再试；一直不行就到「设置 → 模型」检查账号余额或换个模型');
    expect(balance.textContent).not.toContain('充值地址');
  });

  it('a short reason that already is the whole message has no toggle', () => {
    renderRow(failedTask('文件读不出来', 'zh'), 'zh');
    expect(screen.getByTestId('task-record-next-step').textContent)
      .toBe('下一步：可以让我换个方式继续，或补充任务要求');
    expect(screen.queryByTestId('task-record-raw-error-toggle')).toBeNull();
  });
});

describe('rows outside the failure-message branch', () => {
  it('shell and delete-incomplete rows get the toggle but no category next step', () => {
    const shell = renderRow(failedTask('Process exited with code 1', 'zh', {
      id: 'shell:copy', kind: 'shell', source: 'shell',
      failure: { message: 'Process exited with code 1', exitCode: 1, reason: 'shell_command_failed' },
    }), 'zh');
    expect(shell.textContent).toContain('原因：命令未能成功完成');
    expect(shell.textContent).not.toContain('Process exited');
    expect(screen.queryByTestId('task-record-next-step')).toBeNull();
    fireEvent.click(screen.getByTestId('task-record-raw-error-toggle'));
    expect(screen.getByTestId('task-record-raw-error').textContent).toBe('Process exited with code 1');
    cleanup();

    renderRow(failedTask('rm: cannot remove export.csv', 'zh', {
      failure: { message: 'rm: cannot remove export.csv', reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    }), 'zh');
    expect(screen.queryByTestId('task-record-next-step')).toBeNull();
    fireEvent.click(screen.getByTestId('task-record-raw-error-toggle'));
    expect(screen.getByTestId('task-record-raw-error').textContent).toBe('rm: cannot remove export.csv');
  });

  it.each([['zh', '未完成', '失败'], ['en', 'Incomplete', 'Failed']] as const)('%s: a delete that left the file behind badges %s, other failures keep %s', (language, incomplete, failed) => {
    renderRow(failedTask('删除没有成功，文件还在', language, {
      failure: { message: '删除没有成功，文件还在', reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    }), language);
    expect(screen.getByTestId('task-record-status').textContent).toBe(incomplete);
    cleanup();
    renderRow(failedTask(TYPE_ERROR, language), language);
    expect(screen.getByTestId('task-record-status').textContent).toBe(failed);
  });

  it('completed and running rows show neither line', () => {
    for (const status of ['completed', 'running'] as const) {
      renderRow(failedTask('unused', 'zh', { status, failure: undefined, summary: '对比两份报价' }), 'zh');
      expect(screen.queryByTestId('task-record-next-step')).toBeNull();
      expect(screen.queryByTestId('task-record-raw-error-toggle')).toBeNull();
      cleanup();
    }
  });
});

it.each(['cancelled', 'failed'] as const)('labels a %s TaskRecord with reason', status => {
  const row = renderRow(failedTask('文件读不出来', 'zh', { status }), 'zh', record => {
    if (status === 'cancelled') record.resumeHint = '你停止了这次运行';
    else expect(record.failed).toBe(true);
  });
  expect(row.textContent).toContain(status === 'cancelled' ? '原因：你停止了这次运行' : '原因：文件读不出来');
  expect(row.textContent).not.toContain('当前动作：');
});

describe('incomplete delete retry in the task panel', () => {
  const task = failedTask('Files remain', 'en', {
    failure: { message: 'Files remain', reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
    leftoverPaths: ['/tmp/a.csv', '/tmp/b.csv'],
    completedAt: 200,
  });
  const prefix = 'delete-incomplete-retry-agent:quotes-';

  beforeEach(() => {
    const { currentSessionId, messages } = useSessionStore.getState();
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [] });
    return () => useSessionStore.setState({ currentSessionId, messages });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(LANGUAGES)('shows both buttons in %s', (language) => {
    const row = within(renderRow(task, language));
    const copy = languages[language].delegationFailedActions;
    for (const name of [copy.retry, copy.tryAnotherWay]) {
      expect(row.getByRole('button', { name }).hasAttribute('disabled')).toBe(false);
    }
  });

  it.each(['completed', 'failed'] as const)('omits both actions for an ordinary %s row', (status) => {
    const row = within(renderRow(failedTask(TYPE_ERROR, 'en', {
      status, failure: status === 'failed' ? { message: TYPE_ERROR } : undefined,
    }), 'en'));
    expect(row.queryByTestId('delete-incomplete-actions')).toBeNull();
  });

  it('sends one draft with the remaining names and ledger id', () => {
    const send = vi.spyOn(useMessageActionStore.getState(), 'sendPrompt').mockResolvedValue({ outcome: 'sent' });
    const retry = within(renderRow(task, 'en')).getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      languages.en.delegationFailedActions.deleteRetryDraft.replace('{files}', 'a.csv, b.csv'),
      { clientMessageId: expect.stringMatching(/^delete-incomplete-retry-agent:quotes-.+/) },
    );
  });

  it.each(LANGUAGES)('in %s names a file inside the session folder by its path from that folder', (language) => {
    const { sessions } = useSessionStore.getState();
    type StoredSession = (typeof sessions)[number];
    useSessionStore.setState({ sessions: [{ id: 'session-1', workingDirectory: '/work/cache-project' } as StoredSession] });
    try {
      const send = vi.spyOn(useMessageActionStore.getState(), 'sendPrompt').mockResolvedValue(undefined);
      const nested = failedTask('Files remain', language, {
        failure: { message: 'Files remain', reason: BACKGROUND_TASK_DELETE_INCOMPLETE },
        leftoverPaths: ['/work/cache-project/reports/cache.json', '/tmp/b.csv'],
        completedAt: 300,
      });
      const copy = languages[language].delegationFailedActions;
      fireEvent.click(within(renderRow(nested, language)).getByRole('button', { name: copy.retry }));
      expect(send).toHaveBeenCalledWith(
        copy.deleteRetryDraft.replace('{files}', 'reports/cache.json, b.csv'),
        { clientMessageId: expect.stringMatching(/^delete-incomplete-retry-agent:quotes-.+/) },
      );
    } finally {
      useSessionStore.setState({ sessions });
    }
  });

  it.each(LANGUAGES)('retries the literal bracket file or leaves an uncertain directory unnamed in %s', (language) => {
    const send = vi.spyOn(useMessageActionStore.getState(), 'sendPrompt').mockResolvedValue(undefined);
    const copy = languages[language].delegationFailedActions;
    for (const leftoverPaths of [['/tmp/report[1].csv'], ['/tmp/-report[1].csv'], []]) {
      cleanup();
      const row = within(renderRow({ ...task, leftoverPaths }, language));
      fireEvent.click(row.getByRole('button', { name: copy.retry }));
      expect(send).toHaveBeenLastCalledWith(
        copy.deleteRetryDraft.replace('{files}', leftoverPaths[0]?.slice('/tmp/'.length) ?? copy.remainingFiles),
        { clientMessageId: expect.stringMatching(/^delete-incomplete-retry-agent:quotes-.+/) },
      );
    }
  });

  it.each([
    ['zh', '重试', /上次没删掉的.*别动其他文件.*先问我/],
    ['zh', '换个方式', /上次没删掉的.*别动其他文件.*先问我/],
    ['en', 'Retry', /last attempt.*leave every other file alone.*ask me first/],
    ['en', 'Try another way', /last attempt.*leave every other file alone.*ask me first/],
  ] as const)('in %s, %s without a named file keeps to the last attempt and asks when unsure', (language, button, limits) => {
    const send = vi.spyOn(useMessageActionStore.getState(), 'sendPrompt').mockResolvedValue(undefined);
    fireEvent.click(within(renderRow({ ...task, leftoverPaths: [] }, language)).getByRole('button', { name: button }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatch(limits);
  });

  it('disables both buttons when the session contains a retry after completion', () => {
    useSessionStore.setState({ messages: [
      { role: 'user', id: prefix + 'previous', timestamp: 201, content: 'Retry' },
    ] });
    const row = within(renderRow(task, 'en'));
    for (const name of ['Retry', 'Try another way']) {
      expect(row.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
  });
});
