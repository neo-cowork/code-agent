import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../src/shared/contract/message';
import { getFoldAnchors } from '../../src/renderer/components/features/chat/turnFoldVisibility';
import { projectTurns } from '../../src/renderer/hooks/useTurnProjection';
import type { AgentEvent } from '../../src/shared/contract/agent';
import type { VoiceWorkItem, VoiceWorkNarration } from '../../src/shared/contract/voice';
import { BROWSER_TAKEOVER_TASK_COPY } from '../../src/shared/i18n/browserTakeoverTask';
import { SESSION_TASK_SLOT_TIMEOUT_MS } from '../../src/shared/constants/voice';
import {
  getVoiceTaskConcurrencyPool,
  resetVoiceTaskConcurrencyPoolForTest,
  VoiceTaskSlotLedger,
} from '../../src/host/services/voice/voiceTaskSlotLedger';

type TaskEvent = { type: string; sessionId: string; data?: unknown };

const runtime = vi.hoisted(() => ({
  messages: [] as Message[],
  addMessageToSession: vi.fn(async (_sessionId: string, message: Message) => {
    runtime.messages.push(message);
  }),
  notifyVoiceWorkSettled: vi.fn(),
  buildRoleContextBlock: vi.fn(async () => null),
  perSessionLimit: 2,
  uiLanguage: 'zh' as 'zh' | 'en',
  markLiveVoiceSession: vi.fn(),
  clearLiveVoiceSession: vi.fn(),
  notifyBrowserTakeoverTaskHandoff: vi.fn(),
  listeners: new Set<(event: TaskEvent) => void>(),
  observers: new Set<(sessionId: string, event: AgentEvent, taskId?: string) => void>(),
  startBackgroundTask: vi.fn<(
    taskId: string,
    sessionId: string,
    message: string,
    attachments?: unknown[],
    options?: unknown,
    metadata?: Message['metadata'],
  ) => Promise<void>>(async () => undefined),
  cancelBackgroundTask: vi.fn<(taskId: string) => Promise<boolean>>(async () => true),
  interruptBackgroundTask: vi.fn<(
    taskId: string,
    message: string,
    attachments?: unknown[],
    options?: unknown,
  ) => Promise<{ outcome: 'steered' }>>(async () => ({ outcome: 'steered' as const })),
  promptUserInChat: vi.fn<typeof import('../../src/host/tools/utils/userQuestionPrompt').promptUserInChat>(
    async () => ({ status: 'timeout' as const }),
  ),
  emit(type: string, taskId: string, data: Record<string, unknown> = {}) {
    for (const listener of this.listeners) {
      listener({ type, sessionId: 'session-1', data: { ...data, taskId } });
    }
  },
}));

vi.mock('../../src/shared/constants/voice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/shared/constants/voice')>();
  return {
    ...actual,
    SESSION_TASK_CONCURRENCY: {
      ...actual.SESSION_TASK_CONCURRENCY,
      get perSession() { return runtime.perSessionLimit; },
    },
  };
});

vi.mock('../../src/host/task', () => ({
  getTaskManager: vi.fn(() => ({
    on: (_event: string, listener: (event: TaskEvent) => void) => runtime.listeners.add(listener),
    off: (_event: string, listener: (event: TaskEvent) => void) => runtime.listeners.delete(listener),
    observeAgentEvents: (observer: (sessionId: string, event: AgentEvent, taskId?: string) => void) => {
      runtime.observers.add(observer);
      return () => runtime.observers.delete(observer);
    },
    startBackgroundTask: runtime.startBackgroundTask,
    cancelBackgroundTask: runtime.cancelBackgroundTask,
    interruptBackgroundTask: runtime.interruptBackgroundTask,
  })),
}));
vi.mock('../../src/host/tools/utils/userQuestionPrompt', () => ({
  promptUserInChat: runtime.promptUserInChat,
}));
vi.mock('../../src/host/session/completionSummaryService', () => ({
  readLatestCompletionSummaryRecord: async () => ({ endedAt: Date.now(), changedFiles: ['summary.md'] }),
}));
vi.mock('../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyVoiceWorkSettled: runtime.notifyVoiceWorkSettled },
}));
vi.mock('../../src/host/services/voice/voiceTaskResultProjector', { spy: true });
vi.mock('../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: runtime.buildRoleContextBlock,
}));
vi.mock('../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: runtime.uiLanguage }, voice: { live: {} } }),
  }),
}));
vi.mock('../../src/host/services/planning/taskStore', () => ({ getIncompleteTasks: () => [] }));
vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ messages: runtime.messages }),
    addMessageToSession: runtime.addMessageToSession,
  }),
}));
vi.mock('../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../src/host/permissions/modes', () => ({
  getPermissionModeManager: () => ({
    markLiveVoiceSession: runtime.markLiveVoiceSession,
    clearLiveVoiceSession: runtime.clearLiveVoiceSession,
  }),
}));
vi.mock('../../src/host/services/commandCenter/browserTakeoverTaskHandoff', () => ({
  notifyBrowserTakeoverTaskHandoff: runtime.notifyBrowserTakeoverTaskHandoff,
}));
vi.mock('../../src/host/agent/agentRegistry', () => ({ resolveAgent: () => undefined }));
vi.mock('../../src/host/connectors', () => ({ getConnectorRegistry: () => ({ get: () => undefined }) }));

const { beginVoiceDispatch, dispatchVoiceIntent, endVoiceDispatch, pushVoiceTranscript } =
  await import('../../src/host/services/voice/voiceAgentCoordinator');
const { projectVoiceTaskTerminalResult } = await import(
  '../../src/host/services/voice/voiceTaskResultProjector'
);

const holders: VoiceTaskSlotLedger[] = [];
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

let workItems: VoiceWorkItem[];
let narrations: VoiceWorkNarration[];

function spawn(index: number, laneKey = `lane-${index}`, submissionKey = `turn-${index}`) {
  return dispatchVoiceIntent({
    kind: 'delegate_task',
    title: `任务${index}`,
    shortName: `短名${index}`,
    laneKey,
    submissionKey,
    prompt: `执行任务${index}`,
  });
}

function latest(id: string): VoiceWorkItem | undefined {
  return [...workItems].reverse().find((item) => item.id === id);
}

const ENGINEERING_JARGON = /槽位|终态|占位|lane|slot/i;

function assertPlainOverflowCard(question: {
  header: string;
  question: string;
  options: Array<{ label: string; description: string }>;
}): void {
  const text = [question.header, question.question, ...question.options.flatMap((option) => [option.label, option.description])].join('\n');
  expect(text).not.toMatch(ENGINEERING_JARGON);
}

beforeEach(() => {
  endVoiceDispatch();
  resetVoiceTaskConcurrencyPoolForTest();
  runtime.perSessionLimit = 2;
  runtime.uiLanguage = 'zh';
  runtime.markLiveVoiceSession.mockClear();
  runtime.clearLiveVoiceSession.mockClear();
  runtime.notifyBrowserTakeoverTaskHandoff.mockClear();
  runtime.messages.length = 0;
  runtime.addMessageToSession.mockClear();
  runtime.listeners.clear();
  runtime.observers.clear();
  runtime.startBackgroundTask.mockClear();
  runtime.cancelBackgroundTask.mockClear();
  runtime.interruptBackgroundTask.mockClear();
  runtime.promptUserInChat.mockReset();
  runtime.promptUserInChat.mockResolvedValue({ status: 'timeout' });
  vi.mocked(projectVoiceTaskTerminalResult).mockClear();
  runtime.notifyVoiceWorkSettled.mockClear();
  workItems = [];
  narrations = [];
  bindVoice();
});

function bindVoice(activeAgentId?: string) {
  beginVoiceDispatch({
    activeAgentId,
    neoSessionId: 'session-1',
    voiceSessionId: 'voice-1',
    onWorkItem: (item) => workItems.push(item),
    onWorkFailed: () => undefined,
    onWorkNarration: (narration) => narrations.push(narration),
    onEndCall: () => undefined,
  });
}

afterEach(() => {
  bindVoice(); // Force disposal before holder cleanup can wake an unfinished queue.
  endVoiceDispatch();
  for (const holder of holders.splice(0)) holder.dispose();
  resetVoiceTaskConcurrencyPoolForTest();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('voice multi-slot coordinator', () => {
  it('starts two different lanes in parallel', async () => {
    pushVoiceTranscript({ role: 'user', text: '同时派两件需要澄清的活。' });
    await spawn(1);
    await spawn(2);

    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2);
    const ids = runtime.startBackgroundTask.mock.calls.map((call) => call[0] as string);
    expect(latest(ids[0])).toMatchObject({ shortName: '短名1', status: 'running' });
    expect(latest(ids[1])).toMatchObject({ shortName: '短名2', status: 'running' });
    expect(JSON.stringify(runtime.startBackgroundTask.mock.calls[0][4]))
      .toContain('需要澄清时调用 AskUserQuestion');
  });

  function fillOtherSessions() {
    const pool = getVoiceTaskConcurrencyPool();
    for (let index = 0; pool.hasCapacity(); index++) {
      expect(pool.acquire(`other-session-task-${index}`)).toBe(true);
    }
  }

  function occupyPool() {
    const pool = getVoiceTaskConcurrencyPool();
    for (let i = 0; i < 4; i++) {
      const sessionId = `holder-${i}`;
      const holder = new VoiceTaskSlotLedger(sessionId, pool);
      holders.push(holder);
      expect(holder.admit({
        sessionId, workItemId: `job-${i}`, laneKey: 'draft', submissionKey: 'draft',
      }).outcome).toBe('started');
    }
    expect(pool.runningCount()).toBe(4);
    return pool;
  }

  async function queueReport() {
    const en = runtime.uiLanguage === 'en';
    runtime.promptUserInChat.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'overflow', answers: {
        [en ? 'Background tasks full' : '任务已满']: en ? 'Queue' : '排队',
      } },
    });
    const title = en ? 'Report' : '周报';
    await dispatchVoiceIntent({
      kind: 'delegate_task', title, shortName: title, laneKey: 'weekly',
      submissionKey: 'weekly-turn', prompt: 'Write the weekly report',
    });
    await vi.waitFor(() => expect(workItems).toHaveLength(1));
    expect(workItems[0]).toMatchObject({ title, status: 'queued' });
    expect(runtime.startBackgroundTask).not.toHaveBeenCalled();
    return workItems[0].id;
  }

  const conclusion = '已通过 18 项，还剩 6 项。';
  function completeReport(id: string) {
    const answer: Message = { role: 'assistant', content: conclusion, id: 'answer', timestamp: Date.now() };
    runtime.messages.push(answer);
    for (const observe of runtime.observers) {
      observe('session-1', { type: 'message', data: answer }, id);
    }
    runtime.emit('task_completed', id);
    runtime.emit('task_completed', id);
  }

  it.each(['cancelled', 'completed'] as const)(
    'external session release starts queued voice work once (%s)', async (outcome) => {
      runtime.uiLanguage = outcome === 'completed' ? 'en' : 'zh';
      const pool = occupyPool();
      const id = await queueReport();
      const acquire = vi.spyOn(pool, 'acquire');
      holders[0].settle('job-0', outcome);
      expect(pool.runningCount()).toBe(3);
      expect(holders[0].running()).toEqual([]);
      await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledOnce());
      holders[0].settle('job-0', outcome);
      await flush();
      expect(latest(id)?.status).toBe('running');
      expect(holders.flatMap((h) => h.running().map((slot) => slot.workItemId)))
        .toEqual(['job-1', 'job-2', 'job-3']);
      expect(acquire).toHaveBeenCalledExactlyOnceWith(id);
      expect(pool.runningCount()).toBe(4);
      expect(runtime.startBackgroundTask).toHaveBeenCalledOnce();
      const call = runtime.startBackgroundTask.mock.calls[0];
      expect(call.slice(0, 3)).toEqual([id, 'session-1', 'Write the weekly report']);
      expect(call[5]).toMatchObject({ voiceDispatch: { workItemId: id } });

      // Mirror the manager's chat history using the actual dispatch metadata and observed reply.
      runtime.messages.push({
        id: 'dispatch', role: 'user', isMeta: true, content: call[2], metadata: call[5], timestamp: Date.now(),
      });
      completeReport(id);
      await vi.waitFor(() => expect(narrations).toHaveLength(1));
      await flush();
      expect(narrations).toEqual([expect.objectContaining({
        workItemId: id, title: workItems[0].title, status: 'done', sourceMessageId: 'answer', summary: conclusion,
      })]);
      expect(projectVoiceTaskTerminalResult).toHaveBeenCalledExactlyOnceWith(
        'session-1', expect.objectContaining({ id, status: 'done' }), 'done', undefined, conclusion, undefined,
      );
      expect(runtime.addMessageToSession).toHaveBeenCalledExactlyOnceWith('session-1', expect.objectContaining({
        role: 'system',
        content: expect.stringContaining(conclusion),
        metadata: expect.objectContaining({
          voiceWorkSettled: expect.objectContaining({ workItemId: id, outcome: 'done' }),
          backgroundTaskResult: expect.objectContaining({ taskId: id, summary: conclusion, status: 'completed' }),
        }),
      }));
      const { turns } = projectTurns(runtime.messages, 'session-1', false);
      const report = turns.find(turn => turn.nodes.some(node => node.metadata?.voiceDispatch?.workItemId === id));
      assert.isDefined(report);
      expect(report.voiceWorkOutcome).toBe('done');
      expect(getFoldAnchors(report, true, false).finalTextNode).toMatchObject({
        messageId: 'answer', type: 'assistant_text', content: conclusion,
      });
      expect(runtime.notifyVoiceWorkSettled).not.toHaveBeenCalled();
      expect(pool.runningCount()).toBe(3);
    },
  );

  it.each([
    ['zh', '周报已写入 summary.md，三点如下：\n\n**1. 本周进展**\n- 24 条导入流程已验证 18 条，全部通过\n- 文档组完成新手指南初稿\n- 客服组补充了工单升级说明，等导入测试结束后一起校对\n\n**2. 待测数量**\n- 剩余 6 条\n\n**3. 灰度前提**\n- 做完剩余测试，并确认新版回退指引'],
    ['en', 'Saved summary.md. Three points:\n\n**1. Progress**\n- 18 of 24 import flows were checked and all passed\n- The beginner guide draft is finished\n\n**2. Remaining**\n- 6 import flows\n\n**3. Before rollout**\n- Finish testing and confirm the rollback guidance'],
  ] as const)('shows the whole report in chat while speech gets the short version (%s)', async (language, report) => {
    runtime.uiLanguage = language;
    occupyPool();
    const id = await queueReport();
    holders[0].settle('job-0', 'completed');
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledOnce());
    const call = runtime.startBackgroundTask.mock.calls[0];
    // A background run stores its prompt and its answer as isMeta rows; only the result row is visible.
    runtime.messages.push({ id: 'dispatch', role: 'user', isMeta: true, content: call[2], metadata: call[5], timestamp: Date.now() });
    const answer: Message = { id: 'answer', role: 'assistant', isMeta: true, content: report, timestamp: Date.now() };
    runtime.messages.push(answer);
    for (const observe of runtime.observers) {
      observe('session-1', { type: 'tool_call_end', data: { toolCallId: 'write', success: true, metadata: { artifacts: [{
        artifactId: 'summary', kind: 'document', role: 'deliverable', sourceTool: 'Write',
        createdAt: '2026-12-30T00:00:00.000Z', path: '/repo/summary.md', name: 'summary.md',
      }] } } }, id);
      observe('session-1', { type: 'message', data: answer }, id);
    }
    runtime.emit('task_completed', id);
    await vi.waitFor(() => expect(runtime.addMessageToSession).toHaveBeenCalledOnce());

    const { turns } = projectTurns(runtime.messages, 'session-1', false);
    const turn = turns.find((item) => item.nodes.some((node) => node.metadata?.voiceDispatch?.workItemId === id));
    assert.isDefined(turn);
    expect(getFoldAnchors(turn, true, false).finalTextNode?.content).toBe(report);
    expect(turn.nodes.filter((node) => node.turnTimeline?.kind === 'artifact_ownership')).toHaveLength(1);
    expect(narrations).toHaveLength(1);
    expect(narrations[0].summary.length).toBeLessThan(report.length);
  });

  it('ignores a late Queue answer after the original binding was disposed', async () => {
    const pool = occupyPool();
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof runtime.promptUserInChat>>>();
    runtime.promptUserInChat.mockReturnValueOnce(answer.promise);
    await spawn(9);
    expect(runtime.promptUserInChat).toHaveBeenCalledOnce();
    bindVoice();
    holders[0].settle('job-0', 'completed');
    answer.resolve({ status: 'answered', response: { requestId: 'late', answers: { '任务已满': '排队' } } });
    await flush();
    expect(workItems).toEqual([]);
    expect(runtime.startBackgroundTask).not.toHaveBeenCalled();
    expect(pool.runningCount()).toBe(3);
  });

  it('never launches a targeted queued cancellation on external release', async () => {
    const pool = occupyPool();
    const id = await queueReport();
    await dispatchVoiceIntent({ kind: 'cancel_task', target: '周报' });
    expect(latest(id)?.status).toBe('cancelled');
    holders[0].settle('job-0', 'completed');
    await flush();
    expect(pool.runningCount()).toBe(3);
    expect(runtime.startBackgroundTask).not.toHaveBeenCalled();
  });

  it('reserves one opening for only the first of two waiters', async () => {
    const pool = occupyPool();
    const id = await queueReport();
    runtime.promptUserInChat.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'second', answers: { '任务已满': '排队' } },
    });
    await spawn(2);
    await vi.waitFor(() => expect(workItems).toHaveLength(2));
    const second = workItems[1].id;
    holders[0].settle('job-0', 'completed');
    await vi.waitFor(() => expect(latest(id)?.status).toBe('running'));
    await flush();
    expect(latest(second)?.status).toBe('queued');
    expect(runtime.startBackgroundTask).toHaveBeenCalledOnce();
    expect(pool.runningCount()).toBe(4);
  });

  it('reuses the reservation after manager setup fails', async () => {
    const pool = occupyPool();
    const id = await queueReport();
    const { getTaskManager } = await import('../../src/host/task');
    vi.mocked(getTaskManager).mockImplementationOnce(() => { throw new Error('setup failed'); });
    holders[0].settle('job-0', 'completed');
    await vi.waitFor(() => expect(latest(id)?.status).toBe('failed'));
    expect(pool.runningCount()).toBe(3);
    await spawn(2);
    expect(runtime.startBackgroundTask).toHaveBeenCalledOnce();
    expect(runtime.startBackgroundTask.mock.calls[0][2]).toBe('执行任务2');
    expect(pool.runningCount()).toBe(4);
  });

  it.each(['manager', 'payload'])('drops a replaced binding during %s setup', async (phase) => {
    bindVoice('reporter');
    const pool = occupyPool();
    await queueReport();
    const pending = Promise.withResolvers<null>();
    if (phase === 'payload') runtime.buildRoleContextBlock.mockReturnValueOnce(pending.promise);
    holders[0].settle('job-0', 'completed');
    await Promise.resolve(); // Capacity callback ran, manager import still pending.
    expect(pool.runningCount()).toBe(4);
    if (phase === 'payload') await vi.waitFor(() => expect(runtime.observers.size).toBe(1));
    bindVoice();
    pending.resolve(null);
    await flush();
    expect(runtime.listeners.size).toBe(0);
    expect(runtime.observers.size).toBe(0);
    expect(runtime.markLiveVoiceSession).not.toHaveBeenCalled();
    expect(runtime.startBackgroundTask).not.toHaveBeenCalled();
    expect(pool.runningCount()).toBe(3);
  });

  it('keeps ordinary queued work after hangup and notifies once without speech', async () => {
    occupyPool();
    const id = await queueReport();
    endVoiceDispatch();
    holders[0].settle('job-0', 'completed');
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledOnce());
    expect(runtime.startBackgroundTask.mock.calls[0][0]).toBe(id);
    completeReport(id);
    await vi.waitFor(() => expect(runtime.notifyVoiceWorkSettled).toHaveBeenCalledOnce());
    await flush();
    expect(runtime.notifyVoiceWorkSettled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: 'session-1', taskTitle: '周报', status: 'done' }),
    );
    expect(projectVoiceTaskTerminalResult).toHaveBeenCalledExactlyOnceWith(
      'session-1', expect.objectContaining({ id }), 'done', undefined, conclusion, undefined,
    );
    expect(runtime.startBackgroundTask).toHaveBeenCalledOnce();
    expect(narrations).toEqual([]);
    expect(runtime.listeners.size + runtime.observers.size).toBe(0);
  });

  it('offers Queue and Don\'t create in that order when other sessions hold all slots', async () => {
    fillOtherSessions();

    const reply = await spawn(9);

    expect(runtime.promptUserInChat).toHaveBeenCalledOnce();
    const [questions, options] = runtime.promptUserInChat.mock.calls[0];
    expect(questions[0].options.map((option) => option.label)).toEqual(['排队', '暂不创建']);
    expect(questions[0].question).toBe('后台同时能做的任务已经满了，「短名9」要排队等前面的做完，还是先不做？');
    expect(questions[0].options[0].description).toBe('前面的任务做完后，这个会自动开始。');
    assertPlainOverflowCard(questions[0]);
    expect(options).toEqual({ sessionId: 'session-1' });
    expect(reply).toContain('短名9');
    expect(reply).toContain('已通过 AskUserQuestion 请用户选择');
    expect(reply).toContain('等待回答');
    expect(reply).toContain('不要替用户选');
    expect(reply).not.toContain('已经开始');
    expect(reply).not.toMatch(/并发槽|槽|占满/);
    expect(workItems).toEqual([]);
    expect(runtime.startBackgroundTask).not.toHaveBeenCalled();
  });

  it.each([1, 3])('keeps Don\'t create last with %i running tasks and at most two replacements', async (count) => {
    if (count === 3) {
      // Exercise truncation beyond the normal two-slot session limit, using the real ledger.
      endVoiceDispatch();
      runtime.perSessionLimit = 3;
      beginVoiceDispatch({
        neoSessionId: 'session-1', voiceSessionId: 'voice-1',
        onWorkItem: (item) => workItems.push(item), onWorkFailed: () => undefined,
        onWorkNarration: (narration) => narrations.push(narration), onEndCall: () => undefined,
      });
    }
    for (let index = 1; index <= count; index++) await spawn(index);
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(count);
    fillOtherSessions();

    await spawn(9);

    expect(runtime.promptUserInChat).toHaveBeenCalledOnce();
    const question = runtime.promptUserInChat.mock.calls[0][0][0];
    expect(question.options.map((option) => option.label)).toEqual(count === 1
      ? ['排队', '替换短名1', '暂不创建']
      : ['排队', '替换短名1', '替换短名2', '暂不创建']);
    expect(question.question).toBe('后台同时能做的任务已经满了，「短名9」要排队等前面的做完，还是换掉一件正在做的？');
    assertPlainOverflowCard(question);
  });

  it.each([['暂不创建', 0], ['暂不创建', 1], ['timeout', 0]] as const)(
    'creates and stops nothing after overflow answer %s with %i running tasks', async (answer, count) => {
      if (count) await spawn(1);
      runtime.startBackgroundTask.mockClear();
      const itemsBefore = [...workItems];
      fillOtherSessions();
      if (answer !== 'timeout') runtime.promptUserInChat.mockResolvedValueOnce({
        status: 'answered', response: { requestId: 'overflow', answers: { '任务已满': answer } },
      });
      const admit = vi.spyOn(VoiceTaskSlotLedger.prototype, 'admit');

      await spawn(9);

      expect(runtime.promptUserInChat).toHaveBeenCalledOnce();
      expect(admit).toHaveBeenCalledTimes(1);
      expect(admit).toHaveReturnedWith(expect.objectContaining({ outcome: 'requires_choice' }));
      expect(workItems).toEqual(itemsBefore);
      expect(runtime.startBackgroundTask).not.toHaveBeenCalled();
      expect(runtime.cancelBackgroundTask).not.toHaveBeenCalled();
      expect(runtime.interruptBackgroundTask).not.toHaveBeenCalled();
    },
  );

  it('queues only after the Queue answer and starts when a slot frees', async () => {
    await spawn(1);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0];
    fillOtherSessions();
    runtime.promptUserInChat.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'overflow', answers: { '任务已满': '排队' } },
    });
    const admit = vi.spyOn(VoiceTaskSlotLedger.prototype, 'admit');

    await spawn(9);

    await vi.waitFor(() => expect(workItems).toContainEqual(expect.objectContaining({ shortName: '短名9', status: 'queued' })));
    expect(admit).toHaveBeenLastCalledWith(expect.objectContaining({
      sessionId: 'session-1', laneKey: 'lane-9', submissionKey: 'turn-9',
    }), { queueWhenFull: true });
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(runtime.cancelBackgroundTask).not.toHaveBeenCalled();
    const queued = workItems.find((item) => item.shortName === '短名9');
    runtime.emit('task_completed', firstId);
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2));
    await flush();
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(runtime.startBackgroundTask.mock.calls[1].slice(0, 3)).toEqual([queued?.id, 'session-1', '执行任务9']);
    expect(latest(runtime.startBackgroundTask.mock.calls[1][0])).toMatchObject({ status: 'running' });
  });

  it('queues after the English Queue answer when the UI language is English', async () => {
    runtime.uiLanguage = 'en';
    await dispatchVoiceIntent({
      kind: 'delegate_task',
      title: 'Weekly report',
      shortName: 'Weekly report',
      laneKey: 'lane-weekly',
      submissionKey: 'turn-weekly',
      prompt: 'Write the weekly report',
    });
    const firstId = runtime.startBackgroundTask.mock.calls[0][0];
    fillOtherSessions();
    runtime.promptUserInChat.mockResolvedValueOnce({
      status: 'answered',
      response: { requestId: 'overflow-en', answers: { 'Background tasks full': 'Queue' } },
    });

    await dispatchVoiceIntent({
      kind: 'delegate_task',
      title: 'Sales summary',
      shortName: 'Sales summary',
      laneKey: 'lane-sales',
      submissionKey: 'turn-sales',
      prompt: 'Summarize the sales table',
    });

    expect(runtime.promptUserInChat).toHaveBeenCalledOnce();
    const question = runtime.promptUserInChat.mock.calls[0][0][0];
    expect(question.header).toBe('Background tasks full');
    expect(question.question).toBe('Only so many background tasks can run at once. Should "Sales summary" wait until an earlier one finishes, or replace one that is running?');
    expect(question.options.map((option) => option.label)).toEqual(['Queue', 'Replace Weekly report', 'Not now']);
    assertPlainOverflowCard(question);
    expect([question.header, question.question, ...question.options.map((option) => option.description)].join('\n')).not.toMatch(/\p{Script=Han}/u);
    await vi.waitFor(() => expect(workItems).toContainEqual(expect.objectContaining({ shortName: 'Sales summary', status: 'queued' })));
    expect(runtime.cancelBackgroundTask).not.toHaveBeenCalled();
    runtime.emit('task_completed', firstId);
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2));
    expect(latest(runtime.startBackgroundTask.mock.calls[1][0])).toMatchObject({ shortName: 'Sales summary', status: 'running' });
  });

  it('waits for the selected replacement to stop before starting the new task', async () => {
    await spawn(1);
    await spawn(2);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0];
    const secondId = runtime.startBackgroundTask.mock.calls[1][0];
    runtime.promptUserInChat.mockResolvedValueOnce({
      status: 'answered', response: { requestId: 'overflow', answers: { '任务已满': '替换短名1' } },
    });

    await spawn(9);

    await vi.waitFor(() => expect(runtime.cancelBackgroundTask).toHaveBeenCalledExactlyOnceWith(firstId));
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(latest(secondId)).toMatchObject({ status: 'running' });
    runtime.emit('task_cancelled', firstId);
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(3));
    expect(runtime.startBackgroundTask.mock.calls[2].slice(1, 3)).toEqual(['session-1', '执行任务9']);
    expect(latest(secondId)).toMatchObject({ status: 'running' });
  });

  it('serializes the same lane until the first task settles', async () => {
    await spawn(1, 'report');
    await spawn(2, 'report');
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0] as string;
    const queued = workItems.find((item) => item.shortName === '短名2');
    expect(queued).toMatchObject({ status: 'queued' });

    runtime.emit('task_completed', firstId);
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2));
    expect(runtime.startBackgroundTask.mock.calls[1][0]).toBe(queued?.id);
  });

  it('settles a browser handoff and admits the queued voice task in the same lane', async () => {
    await spawn(1, 'report');
    await spawn(2, 'report');
    const firstId = runtime.startBackgroundTask.mock.calls[0][0];
    const queuedId = workItems.find((item) => item.shortName === '短名2')?.id;
    const { reason } = BROWSER_TAKEOVER_TASK_COPY.zh;
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);

    runtime.emit('task_waiting_for_user', firstId, { detail: reason, serviceKey: 'browser-park' });

    expect(latest(firstId)).toMatchObject({ status: 'unverified', detail: reason });
    expect(runtime.clearLiveVoiceSession).toHaveBeenCalledExactlyOnceWith('session-1', `run:${firstId}`);
    await vi.waitFor(() => expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2));
    expect(runtime.startBackgroundTask.mock.calls[1][0]).toBe(queuedId);
    expect(narrations).toEqual([]);
  });

  it('clears the run approval hold and sends a browser needs-input notice after hangup', async () => {
    await spawn(1);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0];
    const holdId = `run:${firstId}`;
    const { reason } = BROWSER_TAKEOVER_TASK_COPY.zh;
    expect(runtime.markLiveVoiceSession).toHaveBeenCalledWith('session-1', holdId);
    endVoiceDispatch();
    expect(runtime.clearLiveVoiceSession).not.toHaveBeenCalledWith('session-1', holdId);

    runtime.emit('task_waiting_for_user', firstId, { detail: reason, serviceKey: 'browser-park' });

    expect(runtime.clearLiveVoiceSession).toHaveBeenCalledExactlyOnceWith('session-1', holdId);
    expect(runtime.listeners.size).toBe(0);
    expect(projectVoiceTaskTerminalResult).toHaveBeenCalledExactlyOnceWith(
      'session-1', expect.objectContaining({ id: firstId, status: 'unverified' }),
      'unverified', undefined, reason, undefined,
    );
    await vi.waitFor(() => expect(runtime.notifyBrowserTakeoverTaskHandoff).toHaveBeenCalledOnce());
    expect(runtime.notifyBrowserTakeoverTaskHandoff.mock.calls[0]?.slice(0, 2)).toEqual(['session-1', 'browser-park']);
  });

  it('fails loudly and starts the same-lane successor when a voice run stops reporting terminal events', async () => {
    endVoiceDispatch();
    vi.useFakeTimers();
    beginVoiceDispatch({
      neoSessionId: 'session-1',
      voiceSessionId: 'voice-timeout',
      onWorkItem: (item) => workItems.push(item),
      onWorkFailed: () => undefined,
      onWorkNarration: (narration) => narrations.push(narration),
      onEndCall: () => undefined,
    });
    const startedAt = Date.now();

    await spawn(1, 'report');
    await spawn(2, 'report');
    const firstId = runtime.startBackgroundTask.mock.calls[0][0] as string;
    const queuedId = workItems.find((item) => item.shortName === '短名2')?.id;
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);

    vi.setSystemTime(startedAt + SESSION_TASK_SLOT_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(latest(firstId)).toMatchObject({
      status: 'failed',
      detail: '「短名1」已经 2 小时没有进展，可能中途异常退出，我已把它标记为失败。可以重试。',
      failure: {
        code: 'TASK_SLOT_TIMEOUT',
        laneKey: 'report',
        reason: 'terminal_event_timeout',
      },
    });
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2);
    expect(runtime.startBackgroundTask.mock.calls[1][0]).toBe(queuedId);
  });

  it('reuses a duplicate submission key', async () => {
    await spawn(1, 'report', 'same-turn');
    const reply = await spawn(2, 'other', 'same-turn');

    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(reply).toContain('reused');
  });

  // 账本用终态决定同一 submissionKey 还能不能重试，而这里是语音侧唯一的 settle 调用点：
  // 它曾经不传终态、吃 settle 的 'completed' 默认值，于是**失败的语音任务被记成成功**，
  // 从此不可重试。参数已改必填 + 四态映射三态，这条钉住行为侧。
  it('a failed voice task stays retryable under the same submission key', async () => {
    await spawn(1, 'report', 'same-turn');
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0] as string;

    runtime.emit('task_error', firstId, { error: '上游超时' });
    await vi.waitFor(() => expect(latest(firstId)).toMatchObject({ status: 'failed' }));

    await spawn(2, 'report', 'same-turn');
    expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it('cancels one task by short name without touching its sibling', async () => {
    await spawn(1);
    await spawn(2);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0] as string;
    const secondId = runtime.startBackgroundTask.mock.calls[1][0] as string;

    await dispatchVoiceIntent({ kind: 'cancel_task', target: '短名1' });

    expect(runtime.cancelBackgroundTask).toHaveBeenCalledWith(firstId);
    expect(runtime.cancelBackgroundTask).not.toHaveBeenCalledWith(secondId);
    expect(latest(secondId)).toMatchObject({ status: 'running' });
  });

  it('asks a voice-rendered question when the target is ambiguous', async () => {
    await spawn(1);
    await spawn(2);

    const reply = await dispatchVoiceIntent({ kind: 'cancel_task' });

    expect(runtime.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(runtime.promptUserInChat).toHaveBeenCalledOnce();
    expect(reply).toContain('AskUserQuestion');
  });

  it('deduplicates terminal events per task and prefixes each result with its short name', async () => {
    await spawn(1);
    await spawn(2);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0] as string;
    const secondId = runtime.startBackgroundTask.mock.calls[1][0] as string;
    runtime.emit('task_completed', firstId);
    runtime.emit('task_completed', firstId);
    runtime.emit('task_completed', secondId);

    await vi.waitFor(() => expect(narrations.filter((item) => item.status === 'done')).toHaveLength(2));
    expect(narrations.filter((item) => item.status === 'done').map((item) => item.title)).toEqual([
      '短名1',
      '短名2',
    ]);
  });

  it('keeps concurrent tool result ledgers isolated by background task id', async () => {
    await spawn(1);
    await spawn(2);
    const firstId = runtime.startBackgroundTask.mock.calls[0][0] as string;
    const secondId = runtime.startBackgroundTask.mock.calls[1][0] as string;
    const emitToolResult = (taskId: string, fileName: string) => {
      for (const observer of runtime.observers) {
        observer('session-1', {
          type: 'tool_call_end',
          data: {
            toolCallId: `write-${taskId}`,
            success: true,
            metadata: {
              artifacts: [{
                artifactId: `artifact-${taskId}`,
                kind: 'document',
                role: 'deliverable',
                sourceTool: 'Write',
                createdAt: '2026-08-16T00:00:00.000Z',
                path: `/repo/${fileName}`,
              }],
            },
          },
        }, taskId);
      }
    };
    emitToolResult(firstId, 'first.md');
    emitToolResult(secondId, 'second.md');

    runtime.emit('task_completed', firstId);
    await vi.waitFor(() => expect(projectVoiceTaskTerminalResult).toHaveBeenCalled());
    const firstProjection = vi.mocked(projectVoiceTaskTerminalResult).mock.calls.find(
      (call) => call[1].id === firstId,
    );

    expect(firstProjection?.[5]).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          artifacts: [expect.objectContaining({ path: '/repo/first.md' })],
        }),
      }),
    ]);
    expect(firstProjection?.[5]).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metadata: expect.objectContaining({
            artifacts: [expect.objectContaining({ path: '/repo/second.md' })],
          }),
        }),
      ]),
    );
  });
});
