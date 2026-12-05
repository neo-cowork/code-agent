import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import type { TaskManagerEvent } from '../../../../src/host/task/TaskManager';
import type { AgentEvent } from '../../../../src/shared/contract';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import {
  resetBackgroundTaskLedgerForTest,
} from '../../../../src/host/task/backgroundTaskLedger';
import {
  cancelTaskModule,
  delegateTaskModule,
  executeCancelTask,
  executeDelegateTask,
  executeTaskStatus,
} from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { delegateTaskSchema } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter.schema';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

const persistMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const uiLanguage = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ addMessageToSession: persistMessage }) }));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: uiLanguage.current } }),
    onSettingsUpdated: vi.fn(),
  }),
}));

const promptMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/tools/utils/userQuestionPrompt', () => ({
  promptUserInChat: promptMock,
}));

const singletonTaskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => singletonTaskManagerHolder.manager,
}));

class FakeTaskManager extends EventEmitter {
  private readonly sessionByTask = new Map<string, string>();
  startBackgroundTask = vi.fn().mockImplementation(async (taskId: string, sessionId: string) => {
    this.sessionByTask.set(taskId, sessionId);
  });
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockImplementation(async (taskId: string) => {
    const sessionId = this.sessionByTask.get(taskId) ?? 'session-replace';
    this.emit('task_cancelled', {
      type: 'task_cancelled',
      sessionId,
      data: { taskId },
    } satisfies TaskManagerEvent);
    return true;
  });

  observeAgentEvents(_observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    return () => {};
  }
}

const WORKSPACE_SCOPE = createWorkspaceScope('project-overflow', [{
  sourceId: 'source-overflow',
  path: '/tmp/overflow-project',
  role: 'primary',
  access: 'read_write',
}]);

function toolContext(sessionId: string, overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId,
    workingDir: WORKSPACE_SCOPE.primaryRoot,
    workspace: WORKSPACE_SCOPE.primaryRoot,
    workspaceScope: WORKSPACE_SCOPE,
    abortSignal: new AbortController().signal,
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    emit: vi.fn(),
    ...overrides,
  };
}

function taskArgs(index: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: `后台任务 ${index}`,
    short_name: `任务${index}`,
    lane_key: `lane-${index}`,
    submission_key: `sub-${index}`,
    prompt: `执行第 ${index} 项任务`,
    ...overrides,
  };
}

const allow: CanUseToolFn = vi.fn().mockResolvedValue({ allow: true });
const ENGINEERING_JARGON = /槽位|终态|占位|lane|slot/i;
const ZH_UNANSWERED = '后台同时能做的任务已经满了，任务「任务3」尚未创建，也没有加入排队。要排队等前面的做完，请回复“排队”。';

function assertPlain(text: string): void {
  expect(text).not.toMatch(ENGINEERING_JARGON);
}

describe('delegate_task overflow choice in host', () => {
  let fakeManager: FakeTaskManager;

  beforeEach(() => {
    uiLanguage.current = 'zh';
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    fakeManager = new FakeTaskManager();
    singletonTaskManagerHolder.manager = fakeManager;
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it('when this session hits its slot limit, shows Queue + replaceable tasks + Not now, creates nothing before choice, and queues on Queue answer', async () => {
    const session = 'session-local-full';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);
    expect(getSessionCommandCenter().list(session)).toHaveLength(2);

    let tasksBeforeUserChoice = -1;
    promptMock.mockImplementationOnce(async () => {
      tasksBeforeUserChoice = getSessionCommandCenter().list(session).length;
      return {
        status: 'answered',
        response: { requestId: 'req-queue', answers: { 任务已满: '排队' } },
      };
    });

    const third = await executeDelegateTask(taskArgs(3), toolContext(session), allow);

    expect(tasksBeforeUserChoice).toBe(2);
    expect(promptMock).toHaveBeenCalledOnce();
    const [questions] = promptMock.mock.calls[0];
    expect(questions).toHaveLength(1);
    expect(questions[0].header).toBe('任务已满');
    expect(questions[0].question).toBe('后台同时能做的任务已经满了，「任务3」要排队等前面的做完，还是换掉一件正在做的？');
    expect(questions[0].options[0].description).toBe('前面的任务做完后，这个会自动开始。');
    assertPlain([questions[0].header, questions[0].question, ...questions[0].options.flatMap((opt: { label: string; description: string }) => [opt.label, opt.description])].join('\n'));
    expect(questions[0].options.map((opt: { label: string }) => opt.label)).toEqual([
      '排队',
      '替换任务1',
      '替换任务2',
      '暂不创建',
    ]);
    expect(questions[0].options.length).toBeGreaterThanOrEqual(2);
    expect(questions[0].options.length).toBeLessThanOrEqual(4);

    expect(third.ok).toBe(true);
    assert(third.ok);
    expect(third.output).toContain('已把「任务3」');
    expect(third.output).not.toMatch(/session-work-|queued|accepted|requires_choice|lane_busy/);
    const allTasks = getSessionCommandCenter().list(session);
    expect(allTasks).toHaveLength(3);
    expect(allTasks[2]).toMatchObject({ shortName: '任务3', status: 'queued' });
  });

  it('queues after the English Queue answer when the UI language is English', async () => {
    uiLanguage.current = 'en';
    const session = 'session-en-queue';
    const progress: string[] = [];
    const onProgress = (event: { detail?: string }) => {
      if (event.detail) progress.push(event.detail);
    };
    await executeDelegateTask(taskArgs(1, { short_name: 'Weekly report', title: 'Weekly report' }), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2, { short_name: 'Meeting notes', title: 'Meeting notes' }), toolContext(session), allow);
    promptMock.mockResolvedValueOnce({
      status: 'answered',
      response: { requestId: 'req-en-queue', answers: { 'Background tasks full': 'Queue' } },
    });

    const third = await executeDelegateTask(
      taskArgs(3, { short_name: 'Sales summary', title: 'Sales summary' }),
      toolContext(session),
      allow,
      onProgress,
    );

    expect(promptMock).toHaveBeenCalledOnce();
    const [questions] = promptMock.mock.calls[0];
    const question = 'Only so many background tasks can run at once. Should "Sales summary" wait until an earlier one finishes, or replace one that is running?';
    expect(questions[0].header).toBe('Background tasks full');
    expect(questions[0].question).toBe(question);
    expect(questions[0].options[0].description).toBe('It starts automatically when an earlier task finishes.');
    expect(questions[0].options.map((opt: { label: string }) => opt.label)).toEqual([
      'Queue',
      'Replace Weekly report',
      'Replace Meeting notes',
      'Not now',
    ]);
    const cardText = [
      questions[0].header,
      questions[0].question,
      ...questions[0].options.flatMap((opt: { label: string; description: string }) => [opt.label, opt.description]),
    ].join('\n');
    assertPlain(cardText);
    expect(cardText).not.toMatch(/\p{Script=Han}/u);
    expect(progress.join('\n')).toContain(question);
    assertPlain(progress.join('\n'));
    assert(third.ok);
    expect(third.output).toBe('You chose to queue this. No need to choose again. "Sales summary" is queued and will start automatically when an earlier task finishes.');
    expect(getSessionCommandCenter().list(session).find((task) => task.shortName === 'Sales summary')).toMatchObject({ status: 'queued' });
  });

  it('returns the English unanswered fallback when the UI language is English', async () => {
    uiLanguage.current = 'en';
    const session = 'session-en-fallback';
    await executeDelegateTask(taskArgs(1, { short_name: 'Weekly report', title: 'Weekly report' }), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2, { short_name: 'Meeting notes', title: 'Meeting notes' }), toolContext(session), allow);
    promptMock.mockResolvedValueOnce({ status: 'timeout', reason: '等待超时' });

    const result = await executeDelegateTask(
      taskArgs(3, { short_name: 'Sales summary', title: 'Sales summary' }),
      toolContext(session),
      allow,
    );

    assert(result.ok);
    expect(result.output).toBe('Background work is already full. "Sales summary" was not created and was not queued. To queue it until an earlier task finishes, reply "Queue".');
    assertPlain(result.output);
    expect(result.output).not.toMatch(/\p{Script=Han}/u);
    expect(getSessionCommandCenter().list(session)).toHaveLength(2);
  });

  it('when global pool is filled by other sessions and this session has empty active list, still offers >= 2 options (Queue and Not now)', async () => {
    await executeDelegateTask(taskArgs(1), toolContext('other-session-1'), allow);
    await executeDelegateTask(taskArgs(2), toolContext('other-session-1'), allow);
    await executeDelegateTask(taskArgs(3), toolContext('other-session-2'), allow);
    await executeDelegateTask(taskArgs(4), toolContext('other-session-2'), allow);

    const currentSession = 'session-empty-active';
    expect(getSessionCommandCenter().active(currentSession)).toEqual([]);

    promptMock.mockResolvedValueOnce({
      status: 'answered',
      response: { requestId: 'req-global-queue', answers: { 任务已满: '排队' } },
    });

    const result = await executeDelegateTask(taskArgs(5), toolContext(currentSession), allow);

    expect(promptMock).toHaveBeenCalledOnce();
    const [questions] = promptMock.mock.calls[0];
    expect(questions[0].header).toBe('任务已满');
    expect(questions[0].question).toBe('后台同时能做的任务已经满了，「任务5」要排队等前面的做完，还是先不做？');
    assertPlain(questions[0].question);
    expect(questions[0].options.map((opt: { label: string }) => opt.label)).toEqual([
      '排队',
      '暂不创建',
    ]);
    expect(questions[0].options).toHaveLength(2);
    expect(result).toMatchObject({ ok: true });
    assert(result.ok);
    expect(result.output).toContain('已把「任务5」');
    expect(getSessionCommandCenter().list(currentSession)).toEqual([
      expect.objectContaining({ shortName: '任务5', status: 'queued' }),
    ]);
  });

  it('when user chooses to replace an active task, cancels that task via command center and starts the new task', async () => {
    const session = 'session-replace';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);

    promptMock.mockResolvedValueOnce({
      status: 'answered',
      response: { requestId: 'req-replace', answers: { 任务已满: '替换任务1' } },
    });

    const result = await executeDelegateTask(taskArgs(3), toolContext(session), allow);

    expect(fakeManager.cancelBackgroundTask).toHaveBeenCalledOnce();
    expect(result.ok).toBe(true);
    assert(result.ok);
    expect(result.output).toContain('已停止「任务1」');
    expect(result.output).toContain('后台任务「任务3」');
    expect(result.output).toContain('你刚才选择的替换');

    const tasks = getSessionCommandCenter().list(session);
    expect(tasks.find((t) => t.shortName === '任务1')?.status).toBe('cancelled');
    expect(tasks.find((t) => t.shortName === '任务3')?.status).toBe('running');
  });

  it('starts an explicitly selected replacement before an older queued task', async () => {
    const session = 'session-replace-with-queue';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);
    await executeDelegateTask(taskArgs(3, { queue_when_full: true }), toolContext(session), allow);
    promptMock.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'replace-with-queue', answers: { 任务已满: '替换任务1' } },
    });
    const result = await executeDelegateTask(taskArgs(4), toolContext(session), allow);
    assert(result.ok);
    expect(result.output.startsWith('已停止「任务1」')).toBe(true);
    const tasks = getSessionCommandCenter().list(session);
    expect(tasks.find((task) => task.shortName === '任务1')?.status).toBe('cancelled');
    expect(tasks.find((task) => task.shortName === '任务3')?.status).toBe('queued');
    expect(tasks.find((task) => task.shortName === '任务4')?.status).toBe('running');
  });

  it('reserves the next slot for a replacement when cancellation completes later', async () => {
    const session = 'session-delayed-replace-with-queue';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);
    await executeDelegateTask(taskArgs(3, { queue_when_full: true }), toolContext(session), allow);
    const original = getSessionCommandCenter().list(session).find((task) => task.shortName === '任务1');
    assert(original);
    fakeManager.cancelBackgroundTask.mockResolvedValueOnce(true);
    promptMock.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'delayed-replace', answers: { 任务已满: '替换任务1' } },
    });
    setTimeout(() => fakeManager.emit('task_cancelled', { type: 'task_cancelled', sessionId: session, data: { taskId: original.id } } satisfies TaskManagerEvent), 10);
    const result = await executeDelegateTask(taskArgs(4), toolContext(session), allow);
    assert(result.ok);
    expect(result.output).toContain('已停止「任务1」');
    await vi.waitFor(() => {
      const tasks = getSessionCommandCenter().list(session);
      expect(tasks.find((task) => task.shortName === '任务3')?.status).toBe('queued');
      expect(tasks.find((task) => task.shortName === '任务4')?.status).toBe('running');
    });
  });

  it('waits for delayed cancellation before reporting that replacement started', async () => {
    const session = 'session-confirm-replacement';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);
    await executeDelegateTask(taskArgs(3, { queue_when_full: true }), toolContext(session), allow);
    const original = getSessionCommandCenter().list(session).find((task) => task.shortName === '任务1');
    assert(original);
    fakeManager.cancelBackgroundTask.mockImplementationOnce(async () => {
      setTimeout(() => fakeManager.emit('task_cancelled', {
        type: 'task_cancelled', sessionId: session, data: { taskId: original.id },
      } satisfies TaskManagerEvent), 10);
      return true;
    });
    promptMock.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'confirm-replace', answers: { 任务已满: '替换任务1' } },
    });
    const result = await executeDelegateTask(taskArgs(4), toolContext(session), allow);
    assert(result.ok);
    expect(result.output.startsWith('已停止「任务1」')).toBe(true);
    expect(result.output).toContain('后台任务「任务4」');
    expect(getSessionCommandCenter().list(session).find((task) => task.shortName === '任务3')?.status).toBe('queued');
  });

  it.each(['missing', 'ambiguous', 'rejected'] as const)(
    'does not claim cancellation or create a replacement when cancel is %s', async (outcome) => {
      const session = 'session-cancel-failure';
      await executeDelegateTask(taskArgs(1), toolContext(session), allow);
      await executeDelegateTask(taskArgs(2), toolContext(session), allow);
      const center = getSessionCommandCenter();
      const cancel = vi.spyOn(center, 'cancel');
      if (outcome === 'rejected') fakeManager.cancelBackgroundTask.mockResolvedValueOnce(false);
      else if (outcome === 'ambiguous') cancel.mockResolvedValueOnce({ outcome, candidates: center.active(session) });
      else cancel.mockResolvedValueOnce({ outcome });
      promptMock.mockResolvedValueOnce({
        status: 'answered', response: { requestId: 'cancel-failure', answers: { 任务已满: '替换任务1' } },
      });
      const result = await executeDelegateTask(taskArgs(3), toolContext(session), allow);
      assert(result.ok);
      expect(result.output).not.toMatch(/已停止|已请求停止/);
      expect(result.output).toBe(ZH_UNANSWERED);
      assertPlain(result.output);
      expect(center.list(session)).toHaveLength(2);
      expect(result.meta).toBeUndefined();
      cancel.mockRestore();
    },
  );

  it.each([
    ['排队', false, 'queued', 'queued'],
    ['替换任务1', false, 'accepted', 'running'],
    ['替换任务1', true, 'queued', 'queued'],
  ] as const)('preserves localized receipt metadata for %s with delayed cancellation %s', async (answer, delayed, outcome, status) => {
    const session = 'session-receipt';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);
    if (delayed) fakeManager.cancelBackgroundTask.mockResolvedValueOnce(true);
    promptMock.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'receipt', answers: { 任务已满: answer } },
    });
    const result = await executeDelegateTask(taskArgs(3), toolContext(session), allow);
    assert(result.ok);
    expect(result.meta).toMatchObject({ sessionTask: { outcome, tasks: [{ shortName: '任务3', status }] } });
    if (answer.startsWith('替换')) expect(result.meta).toMatchObject({ sessionTaskReplacement: { shortName: '任务1', stopped: !delayed } });
    if (delayed) {
      expect(result.output).toContain('已请求停止「任务1」');
      expect(result.output).not.toContain('已停止「任务1」');
    }
  }, 20_000);

  it('when user chooses Not now (暂不创建), creates no task and does not queue', async () => {
    const session = 'session-not-now';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);

    promptMock.mockResolvedValueOnce({
      status: 'answered',
      response: { requestId: 'req-not-now', answers: { 任务已满: '暂不创建' } },
    });

    const result = await executeDelegateTask(taskArgs(3), toolContext(session), allow);

    expect(result.ok).toBe(true);
    assert(result.ok);
    expect(result.output).toContain('未创建');
    expect(result.output).toContain('未加入排队');
    expect(getSessionCommandCenter().list(session)).toHaveLength(2);
  });

  it.each([
    ['no-renderer', { status: 'no-renderer' as const }],
    ['aborted', { status: 'aborted' as const }],
    ['timeout', { status: 'timeout' as const, reason: '等待超时' }],
    ['declined', { status: 'declined' as const, response: { requestId: 'r-dec', declined: true, answers: {} } }],
  ])('returns plain fallback text and creates no task when prompt status is %s', async (_label, promptOutcome) => {
    const session = `session-fallback-${_label}`;
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);

    promptMock.mockResolvedValueOnce(promptOutcome);

    const result = await executeDelegateTask(taskArgs(3), toolContext(session), allow);

    expect(result.ok).toBe(true);
    assert(result.ok);
    expect(result.output).toBe(ZH_UNANSWERED);
    assertPlain(result.output);
    expect(persistMessage).toHaveBeenCalledWith(session, expect.objectContaining({ role: 'assistant', content: result.output }));
    expect(result.output).not.toMatch(/no-renderer|aborted|timeout|declined|INVALID_ARGS/i);
    expect(getSessionCommandCenter().list(session)).toHaveLength(2);
  });

  it('starts the chosen queued task on release and persists its completed result', async () => {
    const session = 'queue-completion';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2), toolContext(session), allow);
    promptMock.mockResolvedValueOnce({ status: 'answered', response: { requestId: 'queue', answers: { 任务已满: '排队' } } });
    await executeDelegateTask(taskArgs(3), toolContext(session), allow);
    const [first, , queued] = getSessionCommandCenter().list(session);
    expect(queued.status).toBe('queued');
    fakeManager.emit('task_completed', { type: 'task_completed', sessionId: session, data: { taskId: first.id, conclusion: '周报已写出' } });
    await vi.waitFor(() => expect(fakeManager.startBackgroundTask).toHaveBeenCalledTimes(3));
    expect(getSessionCommandCenter().list(session)[2].status).toBe('running');
    fakeManager.emit('task_completed', { type: 'task_completed', sessionId: session, data: { taskId: queued.id, conclusion: '三点简报已写出' } });
    await vi.waitFor(() => expect(persistMessage).toHaveBeenCalledWith(session, expect.objectContaining({
      content: expect.stringContaining('三点简报已写出'),
      metadata: expect.objectContaining({ backgroundTaskResult: expect.objectContaining({ taskId: queued.id, status: 'completed' }) }),
    })));
    expect(getSessionCommandCenter().list(session)[2].status).toBe('completed');
  });

  it('production handler adds the exact task id to accepted and queued receipts', async () => {
    const session = 'session-production-receipts';
    const handler = await delegateTaskModule.createHandler();
    const first = await handler.execute(taskArgs(1), toolContext(session), allow);
    const second = await handler.execute(taskArgs(2), toolContext(session), allow);
    assert(first.ok && second.ok);
    const tasks = getSessionCommandCenter().list(session);
    expect(first.meta).toEqual({ sessionTask: { outcome: 'accepted', tasks: [{ taskId: tasks[0].id, shortName: '任务1', status: 'running' }] }, modelGuidance: '交接说明只说已开始或已排队。审批卡出没出由后台那次调用决定：不要让用户去等或确认一张还没出现的审批卡。' });
    const reused = await handler.execute(taskArgs(1), toolContext(session), allow);
    assert(reused.ok);
    expect(reused.meta).toEqual({ sessionTask: { outcome: 'reused', tasks: [{ taskId: tasks[0].id, shortName: '任务1', status: 'running' }] }, modelGuidance: '交接说明只说已开始或已排队。审批卡出没出由后台那次调用决定：不要让用户去等或确认一张还没出现的审批卡。' });
    promptMock.mockResolvedValueOnce({ status: 'answered', response: { requestId: 'queue', answers: { 任务已满: '排队' } } });
    const third = await handler.execute(taskArgs(3), toolContext(session), allow);
    assert(third.ok);
    const queued = getSessionCommandCenter().list(session).find((task) => task.shortName === '任务3');
    assert(queued);
    expect(third.meta).toEqual({ sessionTask: { outcome: 'queued', tasks: [{ taskId: queued.id, shortName: '任务3', status: 'queued' }] }, modelGuidance: '交接说明只说已开始或已排队。审批卡出没出由后台那次调用决定：不要让用户去等或确认一张还没出现的审批卡。' });
  });

  it('documents queue_when_full without telling the model to call AskUserQuestion on overflow', () => {
    const desc = delegateTaskSchema.inputSchema.properties?.queue_when_full?.description ?? '';
    expect(desc).toContain('排队');
    expect(desc).not.toContain('AskUserQuestion');
  });

  it('task_status numbers only active tasks (same ordinals cancel_task resolves) and ambiguity lists ordinals', async () => {
    const session = 'session-ordinal';
    await executeDelegateTask(taskArgs(1), toolContext(session), allow);
    await executeDelegateTask(taskArgs(2, { short_name: '同名' }), toolContext(session), allow);
    const [first] = getSessionCommandCenter().list(session);
    fakeManager.emit('task_completed', { type: 'task_completed', sessionId: session, data: { taskId: first.id, conclusion: 'ok' } });
    await vi.waitFor(() => expect(getSessionCommandCenter().active(session)).toHaveLength(1));
    await executeDelegateTask(taskArgs(3, { short_name: '同名' }), toolContext(session), allow);

    const status = await executeTaskStatus({}, toolContext(session), allow);
    const lines = (status.ok ? status.output : '').split('\n');
    expect(lines[0]).toMatch(/^- 任务1/);
    expect(lines[1]).toMatch(/^1\. 同名/);
    expect(lines[2]).toMatch(/^2\. 同名/);

    const ambiguous = await executeCancelTask({ target: '同名' }, toolContext(session), allow);
    expect(ambiguous.ok ? ambiguous.output : '').toContain('第1个「同名」、第2个「同名」');
    const cancelled = await executeCancelTask({ target: '2' }, toolContext(session), allow);
    const active = getSessionCommandCenter().active(session);
    expect(cancelled.ok ? cancelled.output : '').toContain('同名');
    expect(active.map((t) => t.title)).toEqual(['后台任务 2']);
  });

  it('keeps readable English short_names in receipts and cancel_task ambiguity lists', async () => {
    const session = 'session-readable-en';
    const first = await executeDelegateTask(
      taskArgs(1, { short_name: 'GitHub Issues', title: 'Summarize GitHub issues notes' }),
      toolContext(session),
      allow,
    );
    const second = await executeDelegateTask(
      taskArgs(2, { short_name: 'Pricing Notes', title: 'Summarize pricing notes' }),
      toolContext(session),
      allow,
    );
    expect(first.ok ? first.output : '').toContain('后台任务「GitHub Issues」已开始');
    expect(second.ok ? second.output : '').toContain('后台任务「Pricing Notes」已开始');

    const cancelHandler = await cancelTaskModule.createHandler();
    const ambiguous = await cancelHandler.execute({ target: 'notes' }, toolContext(session), allow);
    expect(ambiguous.ok ? ambiguous.output : '').toContain('目标不唯一');
    expect(ambiguous.ok ? ambiguous.output : '').toContain('第1个「GitHub Issues」、第2个「Pricing Notes」');
  });
});
