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
import {
  getSessionTaskConcurrencyPool,
  resetSessionTaskConcurrencyPoolForTest,
} from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import {
  resetBackgroundTaskLedgerForTest,
} from '../../../../src/host/task/backgroundTaskLedger';
import {
  cancelTaskModule,
  delegateTaskModule,
  executeCancelTask,
  executeDelegateTask,
  executeSteerTask,
  executeTaskStatus,
} from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { delegateTaskSchema } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter.schema';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { channelOverflowOptions, originalChannelSender, readChannelOverflowTurn } from '../../../../src/host/channels/channelOverflowTurn';
import type { ChannelMessage } from '../../../../src/shared/contract/channel';
import { resolveRunInitiatingText, stampInputProvenance } from '../../../../src/host/permissions/runInitiatingText';
import { beginRunPolicy, resolveRunUserRuleContext, beginRunUserRuleContext, endRunPolicy } from '../../../../src/host/permissions/runPolicySnapshot';
import type { AgentRunOptions } from '../../../../src/host/research/types';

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
    agentId: 'primary',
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

const chatHandlers = new Map<string, import('../../../../src/host/platform').HandlerFn>();
const NORMAL_TURN: AgentRunOptions = { mode: 'normal' };
const stampedRuns: string[] = [];

/**
 * 用户发一句话开始的一轮：发起话按生产入口（web 路由 / orchestrator）的盖法记进本 run
 * （beginRunUserRuleContext + resolveRunInitiatingText），typed 为 undefined 即没有用户原话的轮。
 */
function userTurn(session: string, runId: string, typed: string | undefined, overrides: Partial<ToolContext> = {}): ToolContext {
  stampedRuns.push(runId);
  beginRunUserRuleContext(runId, session, { initiatingText: typed === undefined ? undefined : resolveRunInitiatingText(typed, NORMAL_TURN) });
  return toolContext(session, { runId, turnId: `turn-of-${runId}`, currentToolCallId: `call-in-${runId}`, ...overrides });
}

const allow: CanUseToolFn = vi.fn().mockResolvedValue({ allow: true });
const ENGINEERING_JARGON = /槽位|终态|占位|lane|slot/i;
const ZH_UNANSWERED = '后台同时能做的任务已经满了，任务「任务3」尚未创建，也没有加入排队。要排队等前面的做完，请回复“排队”。';
const UNANSWERED = { status: 'timeout' as const, reason: '等待超时' };

/** 用户在选择卡上点了「排队」：卡片回答直接回给宿主，不经模型参数。 */
function queueCardAnswer(requestId: string) {
  return { status: 'answered' as const, response: { requestId, answers: { 任务已满: '排队' } } };
}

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
    // clearAllMocks 不清 once 队列：上一条用例排了却没问出来的卡片回答，不带进下一条。
    promptMock.mockReset();
  });

  afterEach(() => {
    for (const runId of stampedRuns.splice(0)) endRunPolicy(runId);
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
    promptMock.mockResolvedValueOnce(queueCardAnswer('queue-3'));
    await executeDelegateTask(taskArgs(3), toolContext(session), allow);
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
    promptMock.mockResolvedValueOnce(queueCardAnswer('queue-3'));
    await executeDelegateTask(taskArgs(3), toolContext(session), allow);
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
    promptMock.mockResolvedValueOnce(queueCardAnswer('queue-3'));
    await executeDelegateTask(taskArgs(3), toolContext(session), allow);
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
    expect(result.meta).toMatchObject({ sessionTask: { outcome: 'declined', shortName: '任务3', tasks: [] } });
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

  it.each([
    ['nobody can see the card', { status: 'no-renderer' as const }],
    ['the card times out', { status: 'timeout' as const, reason: '等待超时' }],
    ['the card is dismissed', { status: 'declined' as const, response: { requestId: 'r', declined: true, answers: {} } }],
    ['the task to replace cannot be stopped', { status: 'answered' as const, response: { requestId: 'r', answers: { 任务已满: '替换任务1' } } }],
  ])('production handler marks a receipt that created no task when %s', async (_label, promptOutcome) => {
    const session = `session-not-created-${_label}`;
    const handler = await delegateTaskModule.createHandler();
    await handler.execute(taskArgs(1), toolContext(session), allow);
    await handler.execute(taskArgs(2), toolContext(session), allow);
    if (promptOutcome.status === 'answered') fakeManager.cancelBackgroundTask.mockResolvedValueOnce(false);
    promptMock.mockResolvedValueOnce(promptOutcome);

    const result = await handler.execute(taskArgs(3), toolContext(session), allow);

    assert(result.ok);
    expect(result.output).toBe(ZH_UNANSWERED);
    expect(result.meta).toEqual({ sessionTask: { outcome: 'not_created', shortName: '任务3', tasks: [] } });
    expect(getSessionCommandCenter().list(session)).toHaveLength(2);
  });

  it('production cancel handler tells a task that is still stopping from one cancelled before it started', async () => {
    const session = 'session-cancel-receipts';
    const handler = await delegateTaskModule.createHandler();
    const cancelHandler = await cancelTaskModule.createHandler();
    await handler.execute(taskArgs(1), toolContext(session), allow);
    await handler.execute(taskArgs(2), toolContext(session), allow);
    promptMock.mockResolvedValueOnce({ status: 'answered', response: { requestId: 'queue', answers: { 任务已满: '排队' } } });
    await handler.execute(taskArgs(3), toolContext(session), allow);
    const [running, , queued] = getSessionCommandCenter().list(session);
    expect([running.status, queued.status]).toEqual(['running', 'queued']);

    // The run accepted the stop. The event that confirms it has not arrived.
    fakeManager.cancelBackgroundTask.mockResolvedValueOnce(true);
    const stopping = await cancelHandler.execute({ target: '任务1' }, toolContext(session), allow);
    const cancelled = await cancelHandler.execute({ target: '任务3' }, toolContext(session), allow);

    assert(stopping.ok && cancelled.ok);
    expect(stopping.meta).toEqual({ sessionTask: { outcome: 'cancelling', taskId: running.id, shortName: '任务1', tasks: [] } });
    expect(cancelled.meta).toEqual({ sessionTask: { outcome: 'cancelled', taskId: queued.id, shortName: '任务3', tasks: [] } });
    const after = getSessionCommandCenter().list(session);
    expect(after[0].status).not.toBe('cancelled');
    expect(after[2].status).toBe('cancelled');
  });

  it('a queued task the user cancelled does not start when a running one stops at the same moment', async () => {
    const session = 'session-cancel-queued-race';
    const handler = await delegateTaskModule.createHandler();
    const cancelHandler = await cancelTaskModule.createHandler();
    await handler.execute(taskArgs(1), toolContext(session), allow);
    await handler.execute(taskArgs(2), toolContext(session), allow);
    promptMock.mockResolvedValueOnce({ status: 'answered', response: { requestId: 'queue', answers: { 任务已满: '排队' } } });
    await handler.execute(taskArgs(3), toolContext(session), allow);
    const queued = getSessionCommandCenter().list(session)[2];

    // The stop of the first task is confirmed at once and frees its place.
    await cancelHandler.execute({ target: '任务1' }, toolContext(session), allow);
    const cancelled = await cancelHandler.execute({ target: '任务3' }, toolContext(session), allow);

    assert(cancelled.ok);
    expect(cancelled.meta).toMatchObject({ sessionTask: { outcome: 'cancelled', taskId: queued.id } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getSessionCommandCenter().list(session).map((task) => task.status)).toEqual(['cancelled', 'running', 'cancelled']);
    expect(fakeManager.startBackgroundTask.mock.calls.map(([taskId]) => taskId)).not.toContain(queued.id);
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
    expect(desc).toContain('explicitly replies asking to queue');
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
    expect(ambiguous.ok ? ambiguous.meta : undefined).toEqual({ sessionTask: { outcome: 'ambiguous', tasks: [] } });
    // 同名任务只有活跃序号能区分。转向和取消都应命中列表中的第三个任务。
    const third = getSessionCommandCenter().list(session)[2];
    const target = lines[2].split('.')[0];
    const steered = await executeSteerTask({ target, instruction: '补充风险分析' }, toolContext(session), allow);
    expect(steered.ok ? steered.output : '').toContain('同名');
    expect(fakeManager.interruptBackgroundTask.mock.calls[0].slice(0, 2)).toEqual([third.id, '补充风险分析']);
    const cancelled = await executeCancelTask({ target: '2' }, toolContext(session), allow);
    expect(fakeManager.cancelBackgroundTask.mock.calls[0][0]).toBe(third.id);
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

  // queue_when_full 只是模型的说法（N-FIX-BGTASK-QUEUE-WHEN-FULL-ACCEPTED-WITHOUT-USER-CHOICE）。
  // 每组都是同一个容量上限（本会话两件在跑），全部走生产 handler → 真 executeDelegateTask
  // → 真 SessionCommandCenter.spawn → resolveOverflowChoiceInHost。
  describe('queue_when_full is honored only for the user own Queue choice', () => {
    const IGNORED = 'delegate_task queue_when_full ignored';
    const CARD_OPTIONS = ['排队', '替换任务1', '替换任务2', '暂不创建'];
    type WarnMock = { warn: ReturnType<typeof vi.fn> };
    const warnOf = (turn: ToolContext) => (turn.logger as unknown as WarnMock).warn;
    const ledger = (session: string) => getSessionCommandCenter().list(session).map((task) => [task.shortName, task.status]);
    const RUNNING_TWO = [['任务1', 'running'], ['任务2', 'running']];

    function lastCard(): { header: string; question: string; options: Array<{ label: string }> } {
      const [questions] = promptMock.mock.calls.at(-1) as [[{ header: string; question: string; options: Array<{ label: string }> }]];
      return questions[0];
    }

    /** 日志只有稳定原因和关联 id：toEqual 连多一个字段都不许，正文里不得出现用户原话、任务书或路径。 */
    function expectIgnored(turn: ToolContext, reason: string): void {
      const warn = warnOf(turn);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(IGNORED, {
        reason,
        sessionId: turn.sessionId,
        runId: turn.runId,
        turnId: turn.turnId,
        toolCallId: turn.currentToolCallId,
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/会议纪要|执行第|overflow-project/);
    }

    async function fullSession(session: string) {
      const handler = await delegateTaskModule.createHandler();
      await handler.execute(taskArgs(1), toolContext(session), allow);
      await handler.execute(taskArgs(2), toolContext(session), allow);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      return handler;
    }

    it.each(['排队', '排着吧', 'queue it', '排着吧！', 'Queue it.', '不用了', '不用了。', '先不做', 'Not now'])('typed-open-card and receipt via direct chat: %s', async (content) => {
      const { registerAgentHandlers } = await import('../../../../src/host/ipc/agent.ipc');
      const { AppWindow, setBrowserWindowInteractionProbe, ipcHost } = await import('../../../../src/host/platform');
      const { IPC_DOMAINS, IPC_CHANNELS } = await import('../../../../src/shared/ipc');
      const questions = await vi.importActual<typeof import('../../../../src/host/tools/utils/userQuestionPrompt')>(
        '../../../../src/host/tools/utils/userQuestionPrompt',
      );
      const sendMessage = vi.fn();
      const interruptAndContinue = vi.fn();
      const handlers = chatHandlers;
      const register = vi.spyOn(ipcHost, 'handle').mockImplementation((name, fn) => { handlers.set(name, fn); });
      registerAgentHandlers(ipcHost, () => ({ sendMessage, interruptAndContinue }) as never);
      const agent = handlers.get(IPC_DOMAINS.AGENT)!;
      const windows = vi.spyOn(AppWindow, 'getAllWindows').mockReturnValue([new AppWindow()]);
      setBrowserWindowInteractionProbe(() => true);
      try {
        for (const open of [true, false]) {
          const sessionId = `ingress-${content}-${open}`;
          const send = (text: string, action = 'send', extra = {}) =>
            agent(null, { action, payload: { sessionId, content: text, ...extra } });
          const handler = await fullSession(sessionId);
          if (open) promptMock.mockImplementationOnce(questions.promptUserInChat);
          else promptMock.mockResolvedValueOnce(UNANSWERED);
          const turn = userTurn(sessionId, sessionId, '整理会议纪要');
          const attachments = [{ id: 'file', name: 'notes.md' }];
          const original = handler.execute(taskArgs(3), { ...turn, subagent: { attachments } }, allow);
          if (open) await vi.waitFor(() => expect(questions.listPendingUserQuestions()).toHaveLength(1));
          else await original;
          for (const text of ['“排队”', '排队？', 'queue it and write a report', '另做一份日报']) await send(text);
          await send(content, 'send', { sessionId: 'wrong' });
          await send(content, 'send', { context: { memoryTainted: true } });
          await send(content, 'send', { attachments: [{ name: 'notes.md' }] });
          expect(sendMessage).toHaveBeenCalledTimes(7);
          expect(ledger(sessionId)).toEqual(RUNNING_TWO);
          const card = questions.listPendingUserQuestions()[0];
          expect(await send(content, 'answerOverflow', { cardId: 'stale' })).toMatchObject({ data: false });
          const reply = content === 'queue it' ? send(content, 'answerOverflow', { cardId: card?.id }) : send(content, open ? 'interrupt' : 'send');
          if (card) await handlers.get(IPC_CHANNELS.USER_QUESTION_RESPONSE)!(null, queueCardAnswer(card.id));
          await reply;
          expect(interruptAndContinue).not.toHaveBeenCalled();
          expect(sendMessage).toHaveBeenCalledTimes(7);
          const result = await original;
          expect(questions.listPendingUserQuestions()).toEqual([]);
          const declined = ['不用了', '不用了。', '先不做', 'Not now'].includes(content);
          if (open && declined) expect(result).toMatchObject({ meta: { sessionTask: { outcome: 'declined', shortName: '任务3', tasks: [] } } });
          expect(ledger(sessionId)).toEqual(declined ? RUNNING_TWO : [...RUNNING_TWO, ['任务3', 'queued']]);
          if (!declined) expect(getSessionCommandCenter().list(sessionId)[2]).toMatchObject({
            submissionKey: 'sub-3', laneKey: 'lane-3', workspaceScope: WORKSPACE_SCOPE, parentRunId: sessionId,
            attachments, prompt: expect.stringContaining('执行第 3 项任务'),
          });
          await send('排队');
          expect(sendMessage).toHaveBeenCalledTimes(8);
          expect(sendMessage).toHaveBeenLastCalledWith({ sessionId, content: '排队' });
          sendMessage.mockClear();
        }
      } finally {
        windows.mockRestore();
        setBrowserWindowInteractionProbe(null);
        register.mockRestore();
      }
    });

    it('the Queue answer on the card still queues directly: no model flag, and no task before the answer', async () => {
      const session = 'session-queue-card-answer';
      const handler = await fullSession(session);
      const turn = userTurn(session, 'run-card', '在后台把会议纪要整理成周报');
      let tasksWhileCardPending = -1;
      promptMock.mockImplementationOnce(async () => {
        tasksWhileCardPending = getSessionCommandCenter().list(session).length;
        return queueCardAnswer('card-3');
      });

      const result = await handler.execute(taskArgs(3), turn, allow);

      expect(tasksWhileCardPending).toBe(2);
      expect(promptMock).toHaveBeenCalledOnce();
      expect(lastCard().options.map((option) => option.label)).toEqual(CARD_OPTIONS);
      expect(result.meta).toMatchObject({ sessionTask: { outcome: 'queued', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
      expect(warnOf(turn)).not.toHaveBeenCalled();
    });

    it.each([
      ['feishu', '排队', 'author', true],
      ['feishu', '排队', 'author', true, 'feishu:quoted'],
      ['feishu', '排队', 'author', true, 'feishu:thread'],
      ['feishu', '不排队', 'author', false, 'feishu:quoted'],
      ['telegram', 'Queue', 'author', true],
      ['feishu', '排队', 'other', false],
      ['telegram', 'Please reply “Queue”', 'author', false],
    ] as const)('paired IM %s reply %s by %s requires the original sender and an explicit choice', async (platform, text, sender, accepted, source?: string) => {
      const session = `session-im-${platform}-${sender}-${accepted}-${source}`;
      const handler = await fullSession(session);
      function imTurn(runId: string, content: string, senderId: string) {
        const channel = { platform, accountId: 'account', chatId: 'group', messageId: runId };
        const message: ChannelMessage = {
          id: runId, channelId: platform, content, ingressAuth: 'paired', timestamp: Date.now(),
          ...(source && runId === 'im-reply' ? {
            ownText: content, content: `${content}\n\n<untrusted-content source="${source}">Queue</untrusted-content>`,
          } : {}),
          sender: { id: senderId, name: senderId }, context: { chatType: 'group', chatId: channel.chatId },
        };
        const options = stampInputProvenance({
          ...NORMAL_TURN, ...channelOverflowOptions(message, originalChannelSender(message, 1)),
        }, { channel });
        stampedRuns.push(runId);
        beginRunPolicy(runId, session, { initiatingText: resolveRunInitiatingText(message.content, options) },
          readChannelOverflowTurn(options));
        expect(resolveRunUserRuleContext(session, runId).initiatingText).toBeUndefined();
        return toolContext(session, { runId });
      }
      promptMock.mockResolvedValue(UNANSWERED);
      await handler.execute(taskArgs(3), imTurn('im-request', 'Draft the checklist', 'author'), allow);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      const reply = imTurn('im-reply', text, sender);
      const args = taskArgs(3, { queue_when_full: true });
      await handler.execute(args, reply, allow);
      if (accepted) await handler.execute(args, reply, allow);
      expect(ledger(session)).toEqual(accepted ? [...RUNNING_TWO, ['任务3', 'queued']] : RUNNING_TWO);
      expect(promptMock).toHaveBeenCalledTimes(accepted ? 1 : 2);
    });

    it('does not stamp guest, bot, merged or forwarded IM replies or accept a JSON copy', () => {
      const message: ChannelMessage = {
        id: 'reply', channelId: 'telegram', content: 'Queue', ingressAuth: 'paired', timestamp: Date.now(),
        sender: { id: 'author', name: 'author' }, context: { chatType: 'p2p', chatId: 'chat' },
      };
      expect(originalChannelSender({ ...message, ingressAuth: 'guest' }, 1)).toBeUndefined();
      expect(originalChannelSender({ ...message, sender: { ...message.sender, isBot: true } }, 1)).toBeUndefined();
      expect(originalChannelSender({ ...message, raw: { entities: [{ type: 'blockquote' }] } }, 1)).toBeUndefined();
      expect(originalChannelSender(message, 2)).toBeUndefined();
      expect(originalChannelSender({ ...message, raw: { forward_origin: {} } }, 1)).toBeUndefined();
      const options = { ...NORMAL_TURN, ...channelOverflowOptions(message, originalChannelSender(message, 1)) };
      expect(readChannelOverflowTurn(options)?.content).toBe('Queue');
      expect(readChannelOverflowTurn(JSON.parse(JSON.stringify(options)))).toBeUndefined();
      expect(readChannelOverflowTurn({ ...options, resumeExistingDurableRun: true })).toBeUndefined();
    });

    it('(a) true with the user typed Queue reply to the matching unanswered receipt queues exactly one task', async () => {
      const session = 'session-queue-typed-reply';
      const handler = await fullSession(session);
      promptMock.mockResolvedValueOnce(UNANSWERED);
      const unanswered = await handler.execute(taskArgs(3), userTurn(session, 'run-request', '在后台把会议纪要整理成周报'), allow);
      assert(unanswered.ok);
      expect(unanswered.output).toBe(ZH_UNANSWERED);
      expect(persistMessage).toHaveBeenCalledWith(session, expect.objectContaining({ role: 'assistant', content: ZH_UNANSWERED }));
      expect(ledger(session)).toEqual(RUNNING_TWO);

      // 下一轮用户照回执回「排队」：不再出卡，直接排队。
      const replyTurn = userTurn(session, 'run-reply', '排队');
      const queued = await handler.execute(taskArgs(3, { queue_when_full: true }), replyTurn, allow);
      expect(promptMock).toHaveBeenCalledOnce();
      expect(queued.meta).toMatchObject({ sessionTask: { outcome: 'queued', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);

      // 同一轮里模型原样重试：还是同一件任务，不排第二件，也不误报 ignored 告警。
      const again = await handler.execute(taskArgs(3, { queue_when_full: true }), replyTurn, allow);
      expect(again.meta).toMatchObject({ sessionTask: { outcome: 'reused', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
      expect(warnOf(replyTurn)).not.toHaveBeenCalled();

      // 同一轮里换一个 submission_key 再试同一件任务：那句「排队」已被消费，不会排进第二件任务。
      const changedKey = await handler.execute(taskArgs(3, { queue_when_full: true, submission_key: 'sub-3-second' }), replyTurn, allow);
      expect(changedKey.meta).toMatchObject({ sessionTask: { outcome: 'reused', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
      expectIgnored(replyTurn, 'no-open-overflow-receipt');

      // 这句「排队」只认一次：换一件任务再带 true，回到选择卡。
      promptMock.mockResolvedValueOnce(UNANSWERED);
      const other = await handler.execute(taskArgs(4, { queue_when_full: true }), replyTurn, allow);
      assert(other.ok);
      expect(other.output).toContain('任务「任务4」尚未创建');
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
    });

    it.each([
      ['排队', 'zh-bare'],
      ['“排队”', 'zh-quoted'],
      ['好的，帮我排队吧', 'zh-polite'],
      ['排队，谢谢', 'zh-thanks'],
      ['Queue', 'en-bare'],
      ['"Queue"', 'en-quoted'],
      ['ok, queue it please', 'en-polite'],
    ])('the typed reply "%s" answers the matching receipt', async (typed, id) => {
      const session = `session-queue-reply-form-${id}`;
      const handler = await fullSession(session);
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await handler.execute(taskArgs(3), userTurn(session, 'run-request', '在后台把会议纪要整理成周报'), allow);

      const queued = await handler.execute(taskArgs(3, { queue_when_full: true }), userTurn(session, 'run-reply', typed), allow);

      expect(promptMock).toHaveBeenCalledOnce();
      expect(queued.meta).toMatchObject({ sessionTask: { outcome: 'queued', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
    });

    it('the reply matches its receipt by lane_key or submission_key', async () => {
      const session = 'session-queue-reply-key-match';
      const handler = await fullSession(session);
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await handler.execute(taskArgs(3), userTurn(session, 'run-request', '在后台把会议纪要整理成周报'), allow);
      const replyTurn = userTurn(session, 'run-reply', '排队');

      const newSubmissionKey = await handler.execute(taskArgs(3, { queue_when_full: true, submission_key: 'sub-3-retry' }), replyTurn, allow);
      expect(newSubmissionKey.meta).toMatchObject({ sessionTask: { outcome: 'queued', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
    });

    it('(b) true after an unanswered timeout in the same turn does not queue and shows the card again', async () => {
      const session = 'session-queue-same-turn-retry';
      const handler = await fullSession(session);
      const turn = userTurn(session, 'run-request', '在后台把会议纪要整理成周报');
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await handler.execute(taskArgs(3), turn, allow);
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const retry = await handler.execute(taskArgs(3, { queue_when_full: true }), turn, allow);

      assert(retry.ok);
      expect(retry.output).toBe(ZH_UNANSWERED);
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(lastCard().header).toBe('任务已满');
      expect(lastCard().options.map((option) => option.label)).toEqual(CARD_OPTIONS);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expect(getSessionTaskConcurrencyPool().runningCount()).toBe(2);
      expectIgnored(turn, 'turn-not-queue-reply');
    });

    it.each([
      ['a request that is not a Queue reply', '在后台把会议纪要整理成周报', 'turn-not-queue-reply', {}],
      ['a run with no user-typed initiating text', undefined, 'no-user-typed-turn', {}],
      ['a child subagent call inside a Queue-reply run', '排队', 'no-user-typed-turn', { agentId: 'subagent-1', spawnDepth: 1 }],
      ['a background task call inside a Queue-reply run', '排队', 'no-user-typed-turn', { questionTask: { id: 'bg-1', name: '周报' } }],
    ])('(c) true with %s and no card ever shown does not queue', async (_label, typed, reason, overrides) => {
      const session = `session-queue-no-choice-${reason}-${Object.keys(overrides).join('-') || 'root'}`;
      const handler = await fullSession(session);
      const turn = userTurn(session, 'run-first', typed, overrides);
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const result = await handler.execute(taskArgs(3, { queue_when_full: true }), turn, allow);

      assert(result.ok);
      expect(result.output).toBe(ZH_UNANSWERED);
      expect(promptMock).toHaveBeenCalledOnce();
      expect(lastCard().options.map((option) => option.label)).toEqual(CARD_OPTIONS);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expectIgnored(turn, reason);
    });

    it('an aborted call ends with no card and no task; a later eligible retry at capacity shows the card again', async () => {
      const session = 'session-queue-aborted-call';
      const handler = await fullSession(session);
      const aborted = new AbortController();
      aborted.abort();

      const ended = await handler.execute(taskArgs(3), toolContext(session, { abortSignal: aborted.signal }), allow);

      expect(ended).toEqual({ ok: false, error: 'aborted', code: 'ABORTED' });
      expect(promptMock).not.toHaveBeenCalled();
      expect(ledger(session)).toEqual(RUNNING_TWO);

      promptMock.mockResolvedValueOnce(queueCardAnswer('card-after-abort'));
      const retry = await handler.execute(taskArgs(3), toolContext(session), allow);
      expect(promptMock).toHaveBeenCalledOnce();
      expect(lastCard().options.map((option) => option.label)).toEqual(CARD_OPTIONS);
      expect(retry.meta).toMatchObject({ sessionTask: { outcome: 'queued', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
    });

    it('a card cancelled while waiting is no authorization: the same-turn retry with true gets the card again', async () => {
      const session = 'session-queue-cancelled-card';
      const handler = await fullSession(session);
      const turn = userTurn(session, 'run-request', '在后台把会议纪要整理成周报');
      promptMock.mockResolvedValueOnce({ status: 'aborted' });
      await handler.execute(taskArgs(3), turn, allow);
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const retry = await handler.execute(taskArgs(3, { queue_when_full: true }), turn, allow);

      assert(retry.ok);
      expect(retry.output).toBe(ZH_UNANSWERED);
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(lastCard().options.map((option) => option.label)).toEqual(CARD_OPTIONS);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expectIgnored(turn, 'turn-not-queue-reply');
    });

    it('is stale when the Queue reply came before this run opened the receipt', async () => {
      const session = 'session-queue-stale-early-reply';
      const handler = await fullSession(session);
      const turn = userTurn(session, 'run-early-reply', '排队');
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await handler.execute(taskArgs(3), turn, allow);
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const retry = await handler.execute(taskArgs(3, { queue_when_full: true }), turn, allow);

      assert(retry.ok);
      expect(retry.output).toBe(ZH_UNANSWERED);
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expectIgnored(turn, 'no-open-overflow-receipt');
    });

    it('is stale once a later card for the session was answered Not now', async () => {
      const session = 'session-queue-receipt-superseded';
      const handler = await fullSession(session);
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await handler.execute(taskArgs(3), userTurn(session, 'run-request', '在后台把会议纪要整理成周报'), allow);
      promptMock.mockResolvedValueOnce({ status: 'answered', response: { requestId: 'not-now', answers: { 任务已满: '暂不创建' } } });
      await handler.execute(taskArgs(3), userTurn(session, 'run-again', '再试一次周报'), allow);
      const replyTurn = userTurn(session, 'run-reply', '排队');
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const retry = await handler.execute(taskArgs(3, { queue_when_full: true }), replyTurn, allow);

      assert(retry.ok);
      expect(promptMock).toHaveBeenCalledTimes(3);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expectIgnored(replyTurn, 'no-open-overflow-receipt');
    });

    it('is for another session: its Queue reply and receipt cannot authorize this session', async () => {
      const other = 'session-queue-other-session';
      const otherHandler = await delegateTaskModule.createHandler();
      await otherHandler.execute(taskArgs(1), toolContext(other), allow);
      await otherHandler.execute(taskArgs(2), toolContext(other), allow);
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await otherHandler.execute(taskArgs(3), userTurn(other, 'run-other-request', '在后台整理会议纪要'), allow);

      const session = 'session-queue-own-session';
      const handler = await fullSession(session);
      const replyTurn = userTurn(session, 'run-reply', '排队');
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const result = await handler.execute(taskArgs(3, { queue_when_full: true }), replyTurn, allow);

      assert(result.ok);
      expect(result.output).toBe(ZH_UNANSWERED);
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expect(ledger(other)).toEqual(RUNNING_TWO);
      expectIgnored(replyTurn, 'no-open-overflow-receipt');
    });

    it('is for another task: the mismatched call gets the card and leaves the reply for the matching task', async () => {
      const session = 'session-queue-mismatched-task';
      const handler = await fullSession(session);
      promptMock.mockResolvedValueOnce(UNANSWERED);
      await handler.execute(taskArgs(3), userTurn(session, 'run-request', '在后台把会议纪要整理成周报'), allow);
      const replyTurn = userTurn(session, 'run-reply', '排队');
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const other = await handler.execute(taskArgs(4, { queue_when_full: true }), replyTurn, allow);

      assert(other.ok);
      expect(other.output).toContain('任务「任务4」尚未创建');
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expectIgnored(replyTurn, 'overflow-receipt-task-mismatch');

      const queued = await handler.execute(taskArgs(3, { queue_when_full: true }), replyTurn, allow);
      expect(promptMock).toHaveBeenCalledTimes(2);
      expect(queued.meta).toMatchObject({ sessionTask: { outcome: 'queued', tasks: [{ shortName: '任务3', status: 'queued' }] } });
      expect(ledger(session)).toEqual([...RUNNING_TWO, ['任务3', 'queued']]);
    });

    it.each([
      ['你说的“请回复排队”是什么意思？', 'quoted'],
      ['不要排队，直接替换任务1', 'negated'],
      ['排队，顺便把标题改成日报', 'with-another-request'],
      ['排队吗？', 'question'],
      [`${'嗯'.repeat(40)}不排队`, 'repeated-prefix-within-cap'],
      [`${'嗯'.repeat(200)}排队`, 'over-max-chars'],
    ])('a message that only mentions the instruction is not a Queue reply: %s', async (typed, id) => {
      const session = `session-queue-mentioned-${id}`;
      const handler = await fullSession(session);
      const turn = userTurn(session, 'run-reply', typed);
      promptMock.mockResolvedValueOnce(UNANSWERED);

      const result = await handler.execute(taskArgs(3, { queue_when_full: true }), turn, allow);

      assert(result.ok);
      expect(result.output).toBe(ZH_UNANSWERED);
      expect(promptMock).toHaveBeenCalledOnce();
      expect(ledger(session)).toEqual(RUNNING_TWO);
      expectIgnored(turn, 'turn-not-queue-reply');
    });
  });
});
