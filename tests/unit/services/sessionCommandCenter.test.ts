import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskManager, TaskManagerEvent } from '../../../src/host/task/TaskManager';
import { TaskProgressSchema } from '../../../src/shared/ipc/schemas/backgroundTask';
import type { AgentEvent } from '../../../src/shared/contract';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';
import {
  SessionCommandCenter,
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
  type SessionCommandTask,
} from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { composeSessionCommandTaskDisplayText } from '../../../src/shared/constants/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import {
  describeDelegateTaskResult,
  executeDelegateTask,
  executeTaskStatus,
} from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import {
  getBackgroundTaskLedger,
  resetBackgroundTaskLedgerForTest,
} from '../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import {
  SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS,
  SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS,
  TASK_STATUS_UNCHANGED_HINT,
  resolveSessionCommandTaskIdleTimeoutMs,
  resolveSessionCommandTaskApprovalWaitCapMs,
} from '../../../src/shared/constants/sessionCommandCenter';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import {
  dropTaskStatusRecordIfIdle,
  recordTaskStatusAnswer,
  shouldReturnTaskStatusUnchangedHint,
} from '../../../src/host/tools/modules/commandCenter/taskStatusDedupe';
import { getBackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';

// N-FIX-WEBFETCH-BLOCK-PRIVATE-NET-FU2：executeTaskStatus 走单例指挥台，单例构造默认拿
// 真实 getTaskManager()——未 initialize 时 startBackgroundTask 同步抛错，任务会被立刻
// fail 收尾，喂不进自定义 conclusion。这里把单例的 manager 换成本文件的 FakeTaskManager。
const singletonTaskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => singletonTaskManagerHolder.manager,
}));

import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '../../../src/shared/constants';
import { getKeptBrowserRegistry } from '../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import { notificationService } from '../../../src/host/services/infra/notificationService';

const PROJECT_SCOPE = createWorkspaceScope('project-session-a', [{
  sourceId: 'source-session-a',
  path: '/tmp/session-a-project',
  role: 'primary',
  access: 'read_write',
}]);

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  private readonly agentObservers = new Set<(sessionId: string, event: AgentEvent, taskId?: string) => void>();

  observeAgentEvents(observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    this.agentObservers.add(observer);
    return () => this.agentObservers.delete(observer);
  }

  emitAgent(sessionId: string, event: AgentEvent, taskId?: string): void {
    this.agentObservers.forEach((observer) => observer(sessionId, event, taskId));
  }

  emitTask(event: TaskManagerEvent): void {
    this.emit(event.type, event);
  }
}

function input(index: number, laneKey = `lane-${index}`) {
  return {
    sessionId: 'session-a',
    title: `任务 ${index}`,
    shortName: `任务${index}`,
    laneKey,
    submissionKey: `submission-${index}`,
    prompt: `执行任务 ${index}`,
    workspaceScope: PROJECT_SCOPE,
  };
}

describe('SessionCommandCenter', () => {
  beforeEach(() => {
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it.each([true, false])('settles a parked handoff and clears its waiting marker on claim=%s', async (claim) => {
    const manager = new FakeTaskManager();
    const result = vi.fn();
    const wake = vi.fn();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: result, wakeForegroundBrain: wake,
    });
    const notify = vi.spyOn(notificationService, 'notifyNeedsInput').mockImplementation(() => {});
    const retract = vi.spyOn(notificationService, 'retractNeedsInput').mockImplementation(() => {});
    const registry = getKeptBrowserRegistry();
    const sessionId = 'session-a';
    const serviceKey = 'browser-handoff-integration';
    let browserClosed: ((reason: string) => void) | undefined;
    try {
      const spawned = await center.spawn(input(1));
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      registry.register({
        conversationId: sessionId, serviceKey, url: 'http://example.test/login', title: 'Login', reason: 'takeover',
        browserService: { listTabs: () => [{}], onSessionChanged: (listener) => { browserClosed = listener; return undefined; } },
      });
      manager.emitTask({ type: 'task_waiting_for_user', sessionId, data: {
        taskId: spawned.task.id, serviceKey, detail: 'The browser is yours — finish there, then press Continue',
      } });
      const readTask = () => getBackgroundTaskLedger().getTask(spawned.task.id);
      expect(readTask()?.failure?.reason).toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
      await vi.waitFor(() => expect(wake).toHaveBeenCalledWith(expect.objectContaining({ browserTakeoverWaiting: true }), 'completed'));
      expect(result).toHaveBeenCalledWith(expect.objectContaining({ browserTakeoverWaiting: true }), 'completed');
      expect(result.mock.calls[0]?.[0].stopped).toBeUndefined();
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: 'browser-takeover:session-a', tool: 'Browser' }));
      expect(registry.consumeTakeoverPark(sessionId, 'some-other-browser')).toBe(false);
      if (claim) expect(registry.consumeTakeoverPark(sessionId, serviceKey)).toBe(true);
      else browserClosed?.('close');
      expect(readTask()?.status).toBe(claim ? 'completed' : 'cancelled');
      expect(readTask()?.failure?.reason).toBeUndefined();
      expect(retract).toHaveBeenCalledWith('browser-takeover:session-a', { reusable: true });
    } finally {
      registry.markClosed(sessionId, serviceKey);
      notify.mockRestore();
      retract.mockRestore();
      center.dispose();
    }
  });

  it('projects the new-message withdrawal reason on the cancelled task', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(), wakeForegroundBrain: vi.fn(),
    });
    const spawned = await center.spawn(input(1));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    manager.emitTask({ type: 'task_cancelled', sessionId: 'session-a', data: {
      taskId: spawned.task.id, cancellationReason: 'approval-withdrawn',
    } });
    await vi.waitFor(() => expect(getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' }))
      .toContainEqual(expect.objectContaining({ id: spawned.task.id, status: 'cancelled',
        summary: expect.stringMatching(/收到新消息，已取消等待确认的后台任务|A new message cancelled the background task awaiting approval/) })));
    center.dispose();
  });

  it('projects one stable identity across task control, UI ledger and durable relation metadata', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
    });
    const spawned = await center.spawn({
      ...input(1),
      parentRunId: 'run-parent-1',
      parentTurnId: 'turn-parent-1',
      toolCallId: 'call-spawn-1',
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    expect(manager.startBackgroundTask).toHaveBeenCalledWith(
      spawned.task.id,
      'session-a',
      '执行任务 1',
      undefined,
      expect.objectContaining({
        runRegistration: 'auxiliary',
        runId: spawned.task.id,
        parentRunId: 'run-parent-1',
      }),
      // 存档来源：这条是转交给后台任务的说明，不是用户原话（模型收到的正文不变）。
      { relayedInput: { source: 'delegated-task', taskId: spawned.task.id, title: '任务 1' } },
      PROJECT_SCOPE,
      '任务 1',
      '任务1',
    );
    expect(getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })).toEqual([
      expect.objectContaining({
        id: spawned.task.id,
        runId: spawned.task.id,
        parentTurnId: 'turn-parent-1',
        toolCallId: 'call-spawn-1',
        status: 'running',
        metadata: expect.objectContaining({
          parentRunId: 'run-parent-1',
          childRunId: spawned.task.id,
        }),
      }),
    ]);
    center.dispose();
  });

  it('enforces lanes, session capacity and idempotent submissions', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
    });

    const first = await center.spawn(input(1, 'report'));
    const sameLane = await center.spawn(input(2, 'report'));
    const secondLane = await center.spawn(input(3, 'research'));
    const overCapacity = await center.spawn(input(4, 'build'));
    const repeated = await center.spawn({ ...input(9), submissionKey: 'submission-1' });

    expect(first.outcome).toBe('started');
    expect(sameLane.outcome).toBe('queued');
    expect(secondLane.outcome).toBe('started');
    expect(overCapacity.outcome).toBe('requires_choice');
    expect(repeated).toMatchObject({ outcome: 'reused', task: { shortName: '任务1' } });
    expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    center.dispose();
  });

  it('keeps command-center rows stable and appends the running status guidance with id-free metadata', async () => {
    singletonTaskManagerHolder.manager = new FakeTaskManager();
    resetSessionCommandCenterForTest();
    const allow = vi.fn().mockResolvedValue({ allow: true }) as CanUseToolFn;
    const ctx = {
      sessionId: 'session-meta',
      workspace: PROJECT_SCOPE.primaryRoot,
      workspaceScope: PROJECT_SCOPE,
      abortSignal: new AbortController().signal,
    } as unknown as ToolContext;
    const firstArgs = {
      title: '读取项目名',
      short_name: '首项',
      lane_key: 'inspect',
      submission_key: 'inspect-1',
      prompt: '读取 package.json 的 name',
    };

    try {
      const accepted = await executeDelegateTask(firstArgs, ctx, allow);
      const queued = await executeDelegateTask({
        ...firstArgs,
        title: '读取版本号',
        short_name: '排队',
        submission_key: 'inspect-2',
        prompt: '读取 package.json 的 version',
        queue_when_full: true,
      }, ctx, allow);
      const reused = await executeDelegateTask(firstArgs, ctx, allow);
      const status = await executeTaskStatus({}, ctx, allow);

      // 派活回执带一句给模型的交接指引（meta.modelGuidance）：不让用户去等还没出现的审批卡。
      const handoffGuidance = '交接说明只说已开始或已排队。审批卡出没出由后台那次调用决定：不要让用户去等或确认一张还没出现的审批卡。';
      expect(accepted).toEqual({
        ok: true,
        output: `后台任务「首项」已开始，尚未完成；完成后会在这里告诉你结果。`,
        meta: { sessionTask: { outcome: 'accepted', tasks: [{ shortName: '首项', status: 'running' }] }, modelGuidance: handoffGuidance },
      });
      expect(queued).toEqual({
        ok: true,
        output: `已把「排队」加入排队，空闲后自动开始。`,
        meta: { sessionTask: { outcome: 'queued', tasks: [{ shortName: '排队', status: 'queued' }] }, modelGuidance: handoffGuidance },
      });
      expect(reused).toEqual({
        ok: true,
        output: `继续跟踪「首项」，当前进行中。`,
        meta: { sessionTask: { outcome: 'reused', tasks: [{ shortName: '首项', status: 'running' }] }, modelGuidance: handoffGuidance },
      });
      expect(status).toEqual({
        ok: true,
        output: `1. 首项：进行中\n2. 排队：等待开始\n没有剩余时间数据，请勿估算完成时间。请以本次查询为准，已结束的任务不能说成仍在进行。`,
        meta: {
          sessionTaskWorkspaceRoots: [PROJECT_SCOPE.primaryRoot],
          sessionTask: {
            outcome: 'status',
            tasks: [
              { shortName: '首项', status: 'running' },
              { shortName: '排队', status: 'queued' },
            ],
          },
        },
      });
      expect(JSON.stringify([accepted.meta, queued.meta, reused.meta, status.meta]))
        .not.toContain('session-work-');
    } finally {
      resetSessionCommandCenterForTest();
      singletonTaskManagerHolder.manager = undefined;
    }
  });

  it('projects task_progress to the exact taskId when two background runs share one session', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const first = await center.spawn(input(1, 'report'));
    const second = await center.spawn(input(2, 'research'));
    if (first.outcome === 'requires_choice' || second.outcome === 'requires_choice') {
      throw new Error('unexpected admission result');
    }

    manager.emitAgent('session-a', {
      type: 'task_progress',
      data: {
        turnId: 'turn-a',
        phase: 'tool_running',
        step: '执行 Read',
        tool: 'Read',
        toolIndex: 0,
        toolTotal: 2,
        target: '/repo/a.md',
      },
    }, first.task.id);
    manager.emitAgent('session-a', {
      type: 'task_progress',
      data: {
        turnId: 'turn-b',
        phase: 'tool_running',
        step: '执行 Bash',
        tool: 'Bash',
        toolIndex: 1,
        toolTotal: 3,
        target: 'npm test',
      },
    }, second.task.id);
    manager.emitAgent('session-a', {
      type: 'task_progress',
      data: { turnId: 'turn-front', phase: 'tool_running', tool: 'Write' },
    });

    const ledgerTasks = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' });
    expect(ledgerTasks.find((task) => task.id === first.task.id)?.progress?.lastToolStep).toEqual({
      tool: 'Read',
      toolIndex: 0,
      toolTotal: 2,
      target: '/repo/a.md',
      at: expect.any(Number),
    });
    expect(ledgerTasks.find((task) => task.id === second.task.id)?.progress?.lastToolStep).toEqual({
      tool: 'Bash',
      toolIndex: 1,
      toolTotal: 3,
      target: 'npm test',
      at: expect.any(Number),
    });
    center.dispose();
  });

  it('returns terminal results to the foreground and starts the next lane item', async () => {
    const manager = new FakeTaskManager();
    const projected: Array<{ task: SessionCommandTask; status: string }> = [];
    const wakeForegroundBrain = vi.fn();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(async (task, status) => {
        projected.push({ task: { ...task }, status });
      }),
      wakeForegroundBrain,
    });
    const first = await center.spawn(input(1, 'report'));
    const second = await center.spawn(input(2, 'report'));
    if (first.outcome === 'requires_choice' || second.outcome === 'requires_choice') {
      throw new Error('unexpected admission result');
    }

    manager.emitTask({
      type: 'task_completed',
      sessionId: 'session-a',
      data: { taskId: first.task.id, conclusion: '报告已生成并通过检查。' },
    });

    await vi.waitFor(() => {
      expect(projected).toMatchObject([
        { status: 'completed', task: { shortName: '任务1', summary: '报告已生成并通过检查。' } },
      ]);
      expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2);
    });
    expect(center.list('session-a')).toMatchObject([
      { status: 'completed' },
      { status: 'running' },
    ]);
    expect(wakeForegroundBrain).toHaveBeenCalledWith(
      expect.objectContaining({ id: first.task.id, summary: '报告已生成并通过检查。' }),
      'completed',
    );
    center.dispose();
  });

  it('releases the next slot when the fire-and-forget foreground wake rejects', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn().mockRejectedValue(new Error('wake failed')),
    });
    const first = await center.spawn(input(1, 'report'));
    await center.spawn(input(2, 'report'));
    if (first.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitTask({
      type: 'task_completed',
      sessionId: 'session-a',
      data: { taskId: first.task.id, conclusion: 'done' },
    });

    await vi.waitFor(() => expect(manager.startBackgroundTask).toHaveBeenCalledTimes(2));
    expect(center.list('session-a')).toMatchObject([
      { status: 'completed' },
      { status: 'running' },
    ]);
    center.dispose();
  });

  it('projects existing deliverable artifact metadata into completed task outputRefs', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const spawned = await center.spawn(input(1));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitTask({
      type: 'task_completed',
      sessionId: 'session-a',
      data: {
        taskId: spawned.task.id,
        conclusion: '报告已生成。',
        artifacts: [{
          artifactId: 'report-1',
          kind: 'document',
          role: 'deliverable',
          label: '最终报告',
          path: '/repo/report.md',
          mimeType: 'text/markdown',
        }],
      },
    });

    await vi.waitFor(() => {
      expect(getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })[0]?.outputRefs).toEqual([
        expect.objectContaining({
          type: 'file',
          label: '最终报告',
          path: '/repo/report.md',
          mimeType: 'text/markdown',
        }),
      ]);
    });
    center.dispose();
  });

  it('retries a failed submission key as a new attempt and preserves the failure in its receipt', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
    });
    const first = await center.spawn(input(1));
    if (first.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitTask({
      type: 'task_error',
      sessionId: 'session-a',
      data: { taskId: first.task.id, error: '上游超时' },
    });
    await vi.waitFor(() => expect(center.list('session-a')[0]).toMatchObject({ status: 'failed' }));

    const retry = await center.spawn({ ...input(2), submissionKey: 'submission-1' });
    if (retry.outcome === 'requires_choice') throw new Error('unexpected admission result');
    expect(retry).toMatchObject({
      outcome: 'started',
      task: {
        attempt: 2,
        retryOf: { taskId: first.task.id, status: 'failed', detail: '上游超时' },
      },
    });
    expect(retry.task.id).not.toBe(first.task.id);
    expect(center.list('session-a')).toHaveLength(2);
    expect(describeDelegateTaskResult(retry)).toContain('上一次未完成：上游超时');
    center.dispose();
  });

  it('resolves short names for steer and cancel without guessing ambiguous targets', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
    });
    const first = await center.spawn(input(1, 'report'));
    await center.spawn(input(2, 'research'));
    if (first.outcome === 'requires_choice') throw new Error('unexpected admission result');

    expect(center.resolve('session-a').outcome).toBe('ambiguous');
    await expect(center.steer('session-a', '任务1', '优先给业务结论'))
      .resolves.toMatchObject({ outcome: 'resolved' });
    expect(manager.interruptBackgroundTask).toHaveBeenCalledWith(
      first.task.id,
      '优先给业务结论',
      undefined,
      undefined,
      // 团长补话同样是转交给后台任务的说明，存档带来源。
      { relayedInput: { source: 'delegated-task', taskId: first.task.id, title: '任务 1' } },
    );

    await expect(center.cancel('session-a', '任务1'))
      .resolves.toMatchObject({ outcome: 'resolved', task: { status: 'cancelling' } });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledWith(first.task.id);
    center.dispose();
  });

  // 顺手抓到的老病：resolve() 经 list() 返回快照拷贝，steer 改的 prompt 从没落到台账那份，
  // 排队任务开工时读到的还是老任务书。断言落在台账（list 再读）而不是 steer 的返回值上。
  it('steer on a queued task appends to the ledger copy of the prompt, not a snapshot', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
      persistMemberInput: vi.fn().mockResolvedValue(undefined),
    });
    await center.spawn(input(1, 'report'));
    const queued = await center.spawn({ ...input(2, 'report'), queueWhenFull: true });
    if (queued.outcome !== 'queued') throw new Error(`expected queued, got ${queued.outcome}`);

    await center.steer('session-a', queued.task.id, '顺便把页码加上');
    expect(center.list('session-a').find((task) => task.id === queued.task.id)?.prompt)
      .toContain('补充要求：顺便把页码加上');
    // 排队任务的改道也要落到任务书里，且带改道指令行（否则开工时沿用原思路）
    await center.steer('session-a', queued.task.id, '换成按季度汇总', { origin: 'user', mode: 'redirect', memberName: '任务2', messageId: 'm-9', timestamp: 4200 });
    const prompt = center.list('session-a').find((task) => task.id === queued.task.id)?.prompt ?? '';
    expect(prompt).toContain('改道要求：换成按季度汇总');
    expect(prompt).toContain('改道指令');
    expect(manager.interruptBackgroundTask).not.toHaveBeenCalled();
    center.dispose();
  });

  // N-SUBAGENT-INPUT：用户在成员视图亲手补的话，与团长 steer_task 走同一条 interruptBackgroundTask，
  // 但要带两档指令行 + runtimeInputMode/memberInput 元数据，并给终态唤醒摘要计数。
  it('user-origin steer carries the runtime input line, member metadata and counts toward the wake summary', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
    });
    const first = await center.spawn(input(1, 'report'));
    if (first.outcome === 'requires_choice') throw new Error('unexpected admission result');

    const result = await center.steer('session-a', first.task.id, '顺便把页码加上', {
      origin: 'user', mode: 'redirect', memberName: '报告任务',
    });
    expect(result).toMatchObject({ outcome: 'resolved', task: { userInputCount: 1 } });
    expect(manager.interruptBackgroundTask).toHaveBeenCalledWith(
      first.task.id,
      '顺便把页码加上',
      undefined,
      expect.objectContaining({
        turnSystemContext: expect.arrayContaining([expect.stringContaining('改道指令')]),
      }),
      {
        workbench: { runtimeInputMode: 'redirect' },
        memberInput: { memberId: first.task.id, memberName: '报告任务', mode: 'redirect' },
      },
    );

    await center.steer('session-a', first.task.id, '再补一句', { origin: 'user', mode: 'supplement', memberName: '报告任务' });
    expect(center.list('session-a').find((task) => task.id === first.task.id)?.userInputCount).toBe(2);
    // 团长 steer_task 不计入用户补话
    await center.steer('session-a', first.task.id, '团长转述');
    expect(center.list('session-a').find((task) => task.id === first.task.id)?.userInputCount).toBe(2);
    center.dispose();
  });

  // N-SUBAGENT-INPUT：排队任务收到用户补话时，主会话要落一条 isMeta+memberInput 记录（刷新/回放/团长汇总都看得见）；
  // 团长 steer_task 不落（那是模型转述，不是用户说的）
  it('persists a member-input record for a queued task on user-origin steer only', async () => {
    const manager = new FakeTaskManager();
    const persistMemberInput = vi.fn().mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
      persistMemberInput,
    });
    await center.spawn(input(1, 'report'));
    const queued = await center.spawn({ ...input(2, 'report'), queueWhenFull: true });
    if (queued.outcome !== 'queued') throw new Error(`expected queued, got ${queued.outcome}`);

    await center.steer('session-a', queued.task.id, '顺便把页码加上', { origin: 'user', mode: 'supplement', memberName: '任务2', messageId: 'm-7', timestamp: 4100 });
    expect(persistMemberInput).toHaveBeenCalledWith('session-a', expect.objectContaining({
      id: 'm-7', role: 'user', content: '顺便把页码加上', timestamp: 4100, isMeta: true,
      metadata: {
        workbench: { runtimeInputMode: 'supplement' },
        memberInput: { memberId: queued.task.id, memberName: '任务2', mode: 'supplement' },
      },
    }));

    await center.steer('session-a', queued.task.id, '团长转述');
    expect(persistMemberInput).toHaveBeenCalledTimes(1);
    center.dispose();
  });

  // 落库失败不能报成「没送到」：任务书已经改了，用户重发会重复追加。降级为 recorded:false 让回执说「已送到、没记下、别重发」
  it('reports recorded:false instead of throwing when the member-input record fails after the prompt changed', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
      persistMemberInput: vi.fn().mockRejectedValue(new Error('db down')),
    });
    await center.spawn(input(1, 'report'));
    const queued = await center.spawn({ ...input(2, 'report'), queueWhenFull: true });
    if (queued.outcome !== 'queued') throw new Error(`expected queued, got ${queued.outcome}`);

    const result = await center.steer('session-a', queued.task.id, '顺便把页码加上', { origin: 'user', mode: 'supplement', memberName: '任务2', messageId: 'm-8' });
    expect(result).toMatchObject({ outcome: 'resolved', recorded: false });
    expect(center.list('session-a').find((task) => task.id === queued.task.id)?.prompt).toContain('补充要求：顺便把页码加上');
    center.dispose();
  });

  // ── N-MEDIA-GEN-MUSIC-FALLBACK-FU1：终局工具失败出路（progress.lastToolFailure）──

  function musicFailureEnd(alternatives?: string): AgentEvent {
    return {
      type: 'tool_call_end',
      data: {
        toolCallId: 'call-music-1',
        success: false,
        error: 'The default MiniMax music service is unavailable (no key)',
        metadata: {
          code: 'MUSIC_SERVICE_UNAVAILABLE',
          ...(alternatives ? { alternatives } : {}),
        },
      },
    } as AgentEvent;
  }

  it('projects a GUI disclosure from tool start and keeps it after subsequent progress', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager);
    try {
      const spawned = await center.spawn(input(1));
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      const taskId = spawned.task.id;
      const guiDisclosures = [{ app: 'Keynote', callId: 'keynote-call' }];
      const start: AgentEvent = {
        type: 'tool_call_start',
        data: { id: 'keynote-call', name: 'Bash', arguments: {}, guiTakeoverDisclosure: { code: 'gui_takeover', app: 'Keynote' } },
      };
      const readProgress = () => TaskProgressSchema.parse(
        getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' }).find((task) => task.id === taskId)?.progress,
      );

      manager.emitAgent('session-a', start, taskId);
      expect(readProgress().guiDisclosures).toEqual(guiDisclosures);
      manager.emitAgent('session-a', start, taskId);
      manager.emitAgent('session-a', {
        type: 'task_progress',
        data: { turnId: 'turn-1', phase: 'tool_running', tool: 'Read', toolCallId: 'read-call' },
      }, taskId);
      expect(readProgress()).toMatchObject({ guiDisclosures, lastToolStep: { callId: 'read-call' } });
    } finally {
      center.dispose();
    }
  });

  it('attributes file deliverables to the task whose own tool_call_end produced them, not to a sibling task in the same session', async () => {
    const manager = new FakeTaskManager();
    const projectTerminalResult = vi.fn();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, { projectTerminalResult });
    const a = await center.spawn(input(1, 'lane-a'));
    const b = await center.spawn(input(2, 'lane-b'));
    if (a.outcome === 'requires_choice' || b.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const docEnd = (callId: string, name: string) => ({
      type: 'tool_call_end',
      data: {
        toolCallId: callId,
        success: true,
        output: 'ok',
        metadata: { artifacts: [{ artifactId: name, kind: 'document', role: 'deliverable', sourceTool: 'Bash', name, path: `/work/${name}` }] },
      },
    }) as AgentEvent;
    manager.emitAgent('session-a', docEnd('call-a', 'a.docx'), a.task.id);
    manager.emitAgent('session-a', docEnd('call-b', 'b.docx'), b.task.id);
    manager.emitTask({ type: 'task_completed', sessionId: 'session-a', data: { taskId: a.task.id, conclusion: 'done a' } });
    manager.emitTask({ type: 'task_completed', sessionId: 'session-a', data: { taskId: b.task.id, conclusion: 'done b' } });
    await vi.waitFor(() => expect(projectTerminalResult).toHaveBeenCalledTimes(2));
    const byId = new Map(projectTerminalResult.mock.calls.map(([task]) => [task.id, task]));
    expect(byId.get(a.task.id).deliverableArtifacts.map((x: { path: string }) => x.path)).toEqual(['/work/a.docx']);
    expect(byId.get(b.task.id).deliverableArtifacts.map((x: { path: string }) => x.path)).toEqual(['/work/b.docx']);
    center.dispose();
  });

  it('writes progress.lastToolFailure from an allow-listed tool_call_end failure', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const spawned = await center.spawn(input(1, 'media'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-music-1', name: 'music_generate', arguments: { prompt: '轻快的背景音乐' } },
    } as AgentEvent, spawned.task.id);
    manager.emitAgent('session-a', musicFailureEnd('zhipu:glm-5.3'), spawned.task.id);

    const projected = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })
      .find((task) => task.id === spawned.task.id);
    expect(projected?.progress?.lastToolFailure).toEqual({
      tool: 'music_generate',
      code: 'MUSIC_SERVICE_UNAVAILABLE',
      alternatives: 'zhipu:glm-5.3',
      at: expect.any(Number),
    });
    center.dispose();
  });

  it('counts every failed tool call in progress.failedToolCalls, even without an allow-listed code', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const spawned = await center.spawn(input(1, 'media'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-read-1', name: 'Read', arguments: { file_path: 'a.pdf' } },
    } as AgentEvent, spawned.task.id);
    manager.emitAgent('session-a', {
      type: 'tool_call_end',
      data: { toolCallId: 'call-read-1', success: false, error: 'cannot read' },
    } as AgentEvent, spawned.task.id);
    const projected = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })
      .find((task) => task.id === spawned.task.id);
    expect(projected?.progress?.failedToolCalls).toBe(1);
    expect(projected?.progress?.lastToolFailure).toBeUndefined();
    center.dispose();
  });

  it('clears lastToolFailure when the same tool later succeeds, not when another tool does', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const spawned = await center.spawn(input(1, 'media'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-music-1', name: 'music_generate', arguments: {} },
    } as AgentEvent, spawned.task.id);
    manager.emitAgent('session-a', musicFailureEnd('zhipu:glm-5.3'), spawned.task.id);

    const projected = () => getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })
      .find((task) => task.id === spawned.task.id);

    // 别的工具成功不清：出路针对的是失败的那个工具
    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-read-1', name: 'Read', arguments: {} },
    } as AgentEvent, spawned.task.id);
    manager.emitAgent('session-a', {
      type: 'tool_call_end',
      data: { toolCallId: 'call-read-1', success: true, output: 'ok' },
    } as AgentEvent, spawned.task.id);
    expect(projected()?.progress?.lastToolFailure?.code).toBe('MUSIC_SERVICE_UNAVAILABLE');

    // 用户按出路补配后重跑：同名工具成功即清除，提示要消失
    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-music-2', name: 'music_generate', arguments: { model: 'zhipu:glm-5.3' } },
    } as AgentEvent, spawned.task.id);
    manager.emitAgent('session-a', {
      type: 'tool_call_end',
      data: { toolCallId: 'call-music-2', success: true, output: '1/1 saved' },
    } as AgentEvent, spawned.task.id);
    expect(projected()?.progress?.lastToolFailure).toBeUndefined();
    center.dispose();
  });

  it('does not record failures whose code is outside the allow-list', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const spawned = await center.spawn(input(1, 'media'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-shell-1', name: 'Bash', arguments: {} },
    } as AgentEvent, spawned.task.id);
    manager.emitAgent('session-a', {
      type: 'tool_call_end',
      data: {
        toolCallId: 'call-shell-1',
        success: false,
        error: 'command not found',
        metadata: { code: 'ENV_DEPENDENCY_MISSING' },
      },
    } as AgentEvent, spawned.task.id);

    const projected = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })
      .find((task) => task.id === spawned.task.id);
    expect(projected?.progress?.lastToolFailure).toBeUndefined();
    center.dispose();
  });

  it('does not write lastToolFailure after the task already reached a terminal status', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
    });
    const spawned = await center.spawn(input(1, 'media'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitTask({ type: 'task_error', sessionId: 'session-a', data: { taskId: spawned.task.id, error: '上游超时' } });
    manager.emitAgent('session-a', musicFailureEnd('zhipu:glm-5.3'), spawned.task.id);

    const projected = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })
      .find((task) => task.id === spawned.task.id);
    expect(projected?.status).toBe('failed');
    expect(projected?.progress?.lastToolFailure).toBeUndefined();
    center.dispose();
  });

  it.each(['Write', 'Edit'])('tracks %s through decline, success, failure and late results', async (tool) => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(), wakeForegroundBrain: vi.fn(),
    });
    try {
      const spawned = await center.spawn(input(1, 'file-outcomes'));
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      const taskId = spawned.task.id;
      const read = () => getBackgroundTaskLedger().getTask(taskId)?.progress?.lastToolStep;
      const start = (toolCallId: string) => manager.emitAgent('session-a', {
        type: 'task_progress', data: { turnId: 'turn', phase: 'tool_running', tool, toolCallId, target: 'weekly.md' },
      }, taskId);
      const end = (toolCallId: string, success: boolean, declined = false) => manager.emitAgent('session-a', {
        type: 'tool_call_end', data: { toolCallId, success,
          metadata: declined ? { failureCode: AgentFailureCode.PermissionDenied } : { executionStarted: true } },
      }, taskId);
      start('declined');
      const before = read();
      expect(before).toEqual({ tool, callId: 'declined', target: 'weekly.md', at: expect.any(Number) });
      end('declined', false, true);
      expect(read()).toEqual({ ...before, notRun: true });
      start('ok');
      end('declined', false, true);
      expect(read()?.notRun).toBeUndefined();
      end('ok', true);
      expect(read()).toMatchObject({ callId: 'ok', succeeded: true });
      start('failed');
      end('failed', false);
      expect(read()).toMatchObject({ callId: 'failed', failed: true });
      start('late');
      manager.emitTask({ type: 'task_error', sessionId: 'session-a', data: { taskId, error: 'timeout' } });
      end('late', true);
      expect(read()).toEqual({ tool, callId: 'late', target: 'weekly.md', at: expect.any(Number) });
    } finally {
      center.dispose();
    }
  });

  it('tracks Bash step states (no result yet, declined, succeeded, ran and failed) from agent events by callId', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(),
      wakeForegroundBrain: vi.fn(),
    });
    const spawned = await center.spawn(input(1, 'bash-outcomes'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const taskId = spawned.task.id;
    const command = 'python3 -c "print(23+56)"';
    const readProgress = () => getBackgroundTaskLedger().getTask(taskId)?.progress;
    const startBash = (callId: string, toolIndex: number) => {
      manager.emitAgent('session-a', {
        type: 'task_progress',
        data: { turnId: 'turn-1', phase: 'tool_running', tool: 'Bash', toolIndex, toolTotal: 3, toolCallId: callId, target: command },
      }, taskId);
      manager.emitAgent('session-a', {
        type: 'tool_call_start',
        data: { id: callId, name: 'Bash', arguments: { command } },
      }, taskId);
    };

    try {
      // 1. No result yet: step has callId and no outcome marks.
      startBash('bash-1', 0);
      expect(readProgress()?.lastToolStep).toMatchObject({ tool: 'Bash', target: command, callId: 'bash-1' });
      expect(readProgress()?.lastToolStep?.notRun).toBeUndefined();
      expect(readProgress()?.lastToolStep?.failed).toBeUndefined();
      expect(readProgress()?.lastToolStep?.succeeded).toBeUndefined();
      expect(readProgress()?.bashSteps).toEqual([{ command, callId: 'bash-1' }]);

      // 2. Declined by user: marked notRun by callId, never failed or succeeded.
      manager.emitAgent('session-a', {
        type: 'tool_call_end',
        data: {
          toolCallId: 'bash-1',
          success: false,
          error: 'Permission denied by user.',
          metadata: {
            executionStarted: false,
            failureCode: AgentFailureCode.PermissionDenied,
            denialSource: 'user',
            hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'Permission denied by user.' },
          },
        },
      }, taskId);
      const afterDecline = TaskProgressSchema.parse(readProgress());
      expect(afterDecline.lastToolStep).toMatchObject({ tool: 'Bash', callId: 'bash-1', notRun: true });
      expect(afterDecline.lastToolStep?.failed).toBeUndefined();
      expect(afterDecline.lastToolStep?.succeeded).toBeUndefined();
      expect(afterDecline.bashSteps).toEqual([{ command, callId: 'bash-1', notRun: true }]);

      // 3. Succeeded (same command text, distinct callId): publishes once and marks only bash-2 succeeded.
      startBash('bash-2', 1);
      const upsertSpy = vi.spyOn(getBackgroundTaskLedger(), 'upsertTask');
      manager.emitAgent('session-a', {
        type: 'tool_call_end',
        data: { toolCallId: 'bash-2', success: true, output: '79' },
      }, taskId);
      expect(upsertSpy).toHaveBeenCalledTimes(1);
      upsertSpy.mockRestore();
      const afterSuccess = TaskProgressSchema.parse(readProgress());
      expect(afterSuccess.lastToolStep).toMatchObject({ tool: 'Bash', callId: 'bash-2', succeeded: true });
      expect(afterSuccess.lastToolStep?.notRun).toBeUndefined();
      expect(afterSuccess.lastToolStep?.failed).toBeUndefined();
      expect(afterSuccess.bashSteps).toEqual([
        { command, callId: 'bash-1', notRun: true },
        { command, callId: 'bash-2', succeeded: true },
      ]);

      // 4. Ran and failed: marked failed by callId, never notRun or succeeded.
      startBash('bash-3', 2);
      manager.emitAgent('session-a', {
        type: 'tool_call_end',
        data: { toolCallId: 'bash-3', success: false, error: 'exit code 1', metadata: { executionStarted: true } },
      }, taskId);
      const afterFail = TaskProgressSchema.parse(readProgress());
      expect(afterFail.lastToolStep).toMatchObject({ tool: 'Bash', callId: 'bash-3', failed: true });
      expect(afterFail.lastToolStep?.notRun).toBeUndefined();
      expect(afterFail.lastToolStep?.succeeded).toBeUndefined();
      expect(afterFail.bashSteps).toEqual([
        { command, callId: 'bash-1', notRun: true },
        { command, callId: 'bash-2', succeeded: true },
        { command, callId: 'bash-3', failed: true },
      ]);
    } finally {
      center.dispose();
    }
  });

  it('publishes nothing for a success that marks no step and clears no failure', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, { projectTerminalResult: vi.fn() });
    const spawned = await center.spawn(input(1, 'silent-success'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const upsertSpy = vi.spyOn(getBackgroundTaskLedger(), 'upsertTask');
    upsertSpy.mockClear();
    try {
      manager.emitAgent('session-a', {
        type: 'tool_call_end',
        data: { toolCallId: 'call-unknown', success: true, output: 'ok' },
      }, spawned.task.id);
      expect(upsertSpy).not.toHaveBeenCalled();
      expect(getBackgroundTaskLedger().getTask(spawned.task.id)?.progress).toBeUndefined();
    } finally {
      upsertSpy.mockRestore();
      center.dispose();
    }
  });

  describe('ledger launch time', () => {
    const sessionId = 'session-a';
    const epoch = Date.UTC(2026, 11, 25);
    const tick = () => vi.setSystemTime(Date.now() + 1000);
    let manager: FakeTaskManager;
    let center: SessionCommandCenter;

    beforeEach(() => {
      vi.setSystemTime(epoch);
      manager = new FakeTaskManager();
      center = new SessionCommandCenter(manager as unknown as TaskManager, {
        projectTerminalResult: vi.fn(), wakeForegroundBrain: vi.fn(),
      });
    });

    afterEach(() => {
      center.dispose();
      vi.useRealTimers();
    });

    it.each([
      ['failed call', 'task_completed', 'completed'],
      ['declined call', 'task_cancelled', 'cancelled'],
      ['registered failure', 'task_error', 'failed'],
    ] as const)('keeps launch through %s and %s', async (step, type, status) => {
      const spawned = await center.spawn(input(1));
      if (spawned.outcome !== 'started') throw new Error('expected immediate launch');
      const taskId = spawned.task.id;
      const read = () => getBackgroundTaskLedger().getTask(taskId);
      const publish = (event: AgentEvent, label: string) => {
        tick();
        manager.emitAgent(sessionId, event, taskId);
        expect(read()?.updatedAt, label).toBe(Date.now());
        expect.soft(read()?.startedAt, label).toBe(epoch);
      };
      expect(read()).toMatchObject({ startedAt: epoch, updatedAt: epoch });
      publish({
        type: 'task_progress',
        data: { turnId: 'turn-1', phase: 'tool_running', tool: 'Bash', toolIndex: 0, toolTotal: 2, toolCallId: 'first' },
      }, 'first step');
      publish({
        type: 'tool_call_start',
        data: { id: 'first', name: 'Bash', arguments: {}, guiTakeoverDisclosure: { code: 'gui_takeover', app: 'Keynote' } },
      }, 'gui_takeover');
      expect(read()?.progress?.guiDisclosures).toEqual([{ app: 'Keynote', callId: 'first' }]);
      const beforeSuccess = Date.now();
      tick();
      manager.emitAgent(sessionId, { type: 'tool_call_end', data: { toolCallId: 'first', success: true, output: 'ok' } }, taskId);
      expect(read()?.updatedAt).toBe(beforeSuccess);
      expect.soft(read()?.startedAt, 'success').toBe(epoch);

      const registered = step === 'registered failure';
      const declined = step === 'declined call';
      const toolCallId = registered ? 'call-music-1' : 'second';
      publish({
        type: 'task_progress',
        data: { turnId: 'turn-2', phase: 'tool_running', tool: registered ? 'music_generate' : 'Bash', toolIndex: 1, toolTotal: 2, toolCallId },
      }, 'second step');
      expect(read()?.progress?.toolSteps).toBe(2);
      publish(registered ? musicFailureEnd() : {
        type: 'tool_call_end',
        data: {
          toolCallId, success: false, error: declined ? 'Permission denied by user.' : 'command failed',
          metadata: declined ? {
            executionStarted: false, failureCode: AgentFailureCode.PermissionDenied, denialSource: 'user',
            hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'Permission denied by user.' },
          } : undefined,
        },
      }, step);
      expect(read()?.progress?.failedToolCalls).toBe(1);
      if (declined) expect(read()?.progress?.lastToolStep?.notRun).toBe(true);
      if (registered) expect(read()?.progress?.lastToolFailure?.code).toBe('MUSIC_SERVICE_UNAVAILABLE');

      tick();
      manager.emitTask({ type, sessionId, data: { taskId, conclusion: 'done', error: 'failed' } });
      await vi.waitFor(() => expect(read()?.status).toBe(status));
      expect(read()).toMatchObject({ updatedAt: Date.now(), completedAt: Date.now() });
      expect.soft(read()?.startedAt, status).toBe(epoch);
    });

    it('projects the queued task launch through failure, continued work and completion', async () => {
      const first = await center.spawn(input(1, 'report'));
      if (first.outcome !== 'started') throw new Error('expected occupied slot');
      tick();
      const queued = await center.spawn({ ...input(2, 'report'), queueWhenFull: true });
      if (queued.outcome !== 'queued') throw new Error('expected queued task');
      const taskId = queued.task.id;
      const createdAt = Date.now();
      const task = () => center.list(sessionId).find(row => row.id === taskId);
      const row = () => getBackgroundTaskLedger().getTask(taskId);
      tick();
      const startedAt = Date.now();
      manager.emitTask({ type: 'task_completed', sessionId, data: { taskId: first.task.id, conclusion: 'done' } });
      await vi.waitFor(() => expect(row()?.status).toBe('running'));
      const checkTimes = () => {
        const times = { createdAt, startedAt, updatedAt: Date.now() };
        expect(task(), 'SessionCommandCenter').toMatchObject(times);
        expect(row(), 'projectSessionCommandTask').toMatchObject(times);
      };
      checkTimes();

      const startStep = (toolCallId: string, toolIndex: number) => {
        tick();
        manager.emitAgent(sessionId, {
          type: 'task_progress',
          data: { turnId: 'turn-1', phase: 'tool_running', tool: 'Read', toolIndex, toolTotal: 2, toolCallId },
        }, taskId);
      };
      startStep('missing', 0);
      tick();
      manager.emitAgent(sessionId, {
        type: 'tool_call_end', data: { toolCallId: 'missing', success: false, error: 'File missing' },
      }, taskId);
      expect(row()?.progress?.failedToolCalls).toBe(1);
      checkTimes();
      startStep('retry', 1);
      expect(row()?.progress?.toolSteps).toBe(2);
      checkTimes();

      tick();
      manager.emitTask({ type: 'task_completed', sessionId, data: { taskId, conclusion: 'done' } });
      await vi.waitFor(() => expect(row()?.status).toBe('completed'));
      expect(row()?.completedAt).toBe(Date.now());
      checkTimes();
    });

    it.each([true, false])('excludes queue time with cancelBeforeLaunch=%s', async (cancelBeforeLaunch) => {
      const first = await center.spawn(input(1, 'report'));
      if (first.outcome !== 'started') throw new Error('expected immediate launch');
      tick();
      const queued = await center.spawn({ ...input(2, 'report'), queueWhenFull: true });
      if (queued.outcome !== 'queued') throw new Error('expected queued task');
      const read = () => getBackgroundTaskLedger().getTask(queued.task.id);
      const createdAt = Date.now();
      expect(read()).toMatchObject({ status: 'queued', createdAt, updatedAt: createdAt });
      expect(read()?.startedAt).toBeUndefined();
      tick();
      if (cancelBeforeLaunch) {
        await center.cancel(sessionId, queued.task.id);
        expect(read()).toMatchObject({ status: 'cancelled', updatedAt: Date.now(), completedAt: Date.now() });
        expect(read()?.startedAt).toBeUndefined();
      } else {
        manager.emitTask({ type: 'task_completed', sessionId, data: { taskId: first.task.id, conclusion: 'done' } });
        await vi.waitFor(() => expect(read()?.status).toBe('running'));
        expect(read()).toMatchObject({ createdAt, startedAt: Date.now(), updatedAt: Date.now() });
      }
    });
  });

  it('publishes a Bash success without moving the update time the ledger reads the start time from', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T00:00:00.000Z'));
    const startedAt = Date.now();
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, { projectTerminalResult: vi.fn() });
    try {
      const spawned = await center.spawn(input(1, 'start-time'));
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      const taskId = spawned.task.id;
      const read = () => getBackgroundTaskLedger().getTask(taskId);
      manager.emitAgent('session-a', {
        type: 'task_progress',
        data: { turnId: 'turn-1', phase: 'tool_running', tool: 'Bash', toolIndex: 0, toolTotal: 1, toolCallId: 'c1', target: 'ls' },
      }, taskId);
      manager.emitAgent('session-a', {
        type: 'tool_call_start',
        data: { id: 'c1', name: 'Bash', arguments: { command: 'ls' } },
      } as AgentEvent, taskId);
      const atStart = read();
      if (!atStart?.startedAt || !atStart.updatedAt) throw new Error('the step start must be projected with its times');
      expect(atStart.status).toBe('running');

      // A ten-minute command returns while the task is still working.
      vi.setSystemTime(new Date(startedAt + 10 * 60 * 1000));
      const upsertSpy = vi.spyOn(getBackgroundTaskLedger(), 'upsertTask');
      manager.emitAgent('session-a', {
        type: 'tool_call_end',
        data: { toolCallId: 'c1', success: true, output: 'ok' },
      } as AgentEvent, taskId);
      expect(upsertSpy).toHaveBeenCalledTimes(1);
      // The mark travels; the start time and the update time stay where the step start put them.
      expect(upsertSpy.mock.calls[0][0]).toMatchObject({
        status: 'running',
        startedAt: atStart.startedAt,
        updatedAt: atStart.updatedAt,
        progress: { lastToolStep: { callId: 'c1', succeeded: true } },
      });
      upsertSpy.mockRestore();
      expect(read()).toMatchObject({
        status: 'running',
        startedAt: atStart.startedAt,
        progress: { lastToolStep: { callId: 'c1', succeeded: true } },
      });

      // The finished row keeps that start time.
      vi.setSystemTime(new Date(startedAt + 11 * 60 * 1000));
      manager.emitTask({ type: 'task_completed', sessionId: 'session-a', data: { taskId, conclusion: 'done' } });
      await vi.waitFor(() => expect(read()?.status).toBe('completed'));
      expect(read()?.startedAt).toBe(atStart.startedAt);
    } finally {
      center.dispose();
      vi.useRealTimers();
    }
  });
});

const IDLE_TIMEOUT_ENV = 'CODE_AGENT_SESSION_TASK_IDLE_TIMEOUT_MS';
const APPROVAL_WAIT_CAP_ENV = 'CODE_AGENT_SESSION_TASK_APPROVAL_WAIT_CAP_MS';

describe('SessionCommandCenter idle expiry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-24T00:00:00.000Z'));
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    delete process.env[IDLE_TIMEOUT_ENV];
    delete process.env[APPROVAL_WAIT_CAP_ENV];
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env[IDLE_TIMEOUT_ENV];
    delete process.env[APPROVAL_WAIT_CAP_ENV];
  });

  it('does not expire a task that keeps emitting events past the idle window', async () => {
    const manager = new FakeTaskManager();
    const wakeForegroundBrain = vi.fn().mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain,
      slotLedgerOptions: { slotTimeoutMs: 30_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    await vi.advanceTimersByTimeAsync(20_000);
    manager.emitAgent('session-a', {
      type: 'message',
      data: { id: 'msg-1', role: 'assistant', content: 'still working', timestamp: Date.now() },
    }, spawned.task.id);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(center.list('session-a')[0]?.status).toBe('running');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(wakeForegroundBrain).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(center.list('session-a')[0]).toMatchObject({
      status: 'failed',
      detail: 'Background task failed: the command stopped responding for 30 seconds. You can retry it.',
    });
    center.dispose();
  });

  it('fails a task whose only tool_progress heartbeats report growing inactivity', async () => {
    const manager = new FakeTaskManager();
    const wakeForegroundBrain = vi.fn().mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain,
      slotLedgerOptions: { slotTimeoutMs: 30_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', {
      type: 'tool_call_start',
      data: { id: 'call-1', name: 'Bash', arguments: { command: 'sleep 900' } },
    }, spawned.task.id);
    // 守门器每 5s 必发一次心跳（REPORT_INTERVAL），挂死命令的 inactiveMs 只会滚大：
    // 回填锚钉在工具启动时刻，30s 空闲窗口照样走完。
    for (let tick = 1; tick <= 8; tick += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
      manager.emitAgent('session-a', {
        type: 'tool_progress',
        data: { toolCallId: 'call-1', toolName: 'Bash', elapsedMs: tick * 5_000, inactiveMs: tick * 5_000 },
      }, spawned.task.id);
    }

    expect(center.list('session-a')[0]).toMatchObject({
      status: 'failed',
      detail: 'Background task failed: the command stopped responding for 30 seconds. You can retry it.',
    });
    expect(wakeForegroundBrain).toHaveBeenCalledTimes(1);
    expect(manager.cancelBackgroundTask).toHaveBeenCalledTimes(1);
    // 空闲回收必须带 reason，下游才不会把系统动作记成「用户停止」
    expect(manager.cancelBackgroundTask).toHaveBeenCalledWith(spawned.task.id, 'idle-reaped');
    center.dispose();
  });

  describe('system permission prompt hint on idle reap', () => {
    const HINT = 'A system permission prompt may still be on screen; dismiss it or choose Don\'t Allow.';
    async function reapAfter(command: string, finishBeforeReap = false) {
      const manager = new FakeTaskManager();
      const center = new SessionCommandCenter(manager as unknown as TaskManager, {
        projectTerminalResult: vi.fn().mockResolvedValue(undefined),
        wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
        slotLedgerOptions: { slotTimeoutMs: 30_000, cleanupIntervalMs: 1_000 },
        slotRecoveryLocale: 'en',
      });
      const spawned = await center.spawn(input(1, 'report'));
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      manager.emitAgent('session-a', {
        type: 'tool_call_start',
        data: { id: 'call-1', name: 'Bash', arguments: { command } },
      }, spawned.task.id);
      if (finishBeforeReap) {
        manager.emitAgent('session-a', {
          type: 'tool_call_end',
          data: { toolCallId: 'call-1', success: true, output: 'ok' },
        }, spawned.task.id);
      }
      await vi.advanceTimersByTimeAsync(31_000);
      const detail = center.list('session-a')[0]?.detail;
      center.dispose();
      return detail;
    }

    it('appends the hint when the in-flight command is an osascript call', async () => {
      const detail = await reapAfter('osascript -e \'tell application "Reminders" to get name of every list\'');
      expect(detail).toBe(`Background task failed: the command stopped responding for 30 seconds. You can retry it. ${HINT}`);
    });

    it('leaves a plain command\'s failure text unchanged', async () => {
      expect(await reapAfter('sleep 600')).toBe('Background task failed: the command stopped responding for 30 seconds. You can retry it.');
    });

    it('adds no hint when the osascript command already finished before the reap', async () => {
      const detail = await reapAfter('osascript -e "return 1"', true);
      expect(detail).not.toContain('permission prompt');
    });
  });

  it('keeps running when tool_progress reports real output that resets inactivity', async () => {
    const manager = new FakeTaskManager();
    const wakeForegroundBrain = vi.fn().mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain,
      slotLedgerOptions: { slotTimeoutMs: 30_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    // 隔拍有真输出：inactiveMs 周期归零，锚跟着推进，跑满两个空闲窗口也不回收。
    for (let tick = 1; tick <= 12; tick += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
      manager.emitAgent('session-a', {
        type: 'tool_progress',
        data: {
          toolCallId: 'call-1',
          toolName: 'Bash',
          elapsedMs: tick * 5_000,
          inactiveMs: tick % 2 === 0 ? 0 : 5_000,
        },
      }, spawned.task.id);
    }
    expect(center.list('session-a')[0]?.status).toBe('running');
    // inactiveMs 缺席（schema 可选）的心跳按普通事件全量 touch，不给静默命令放水。
    manager.emitAgent('session-a', {
      type: 'tool_progress',
      data: { toolCallId: 'call-1', toolName: 'Bash', elapsedMs: 60_000 },
    }, spawned.task.id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(center.list('session-a')[0]?.status).toBe('running');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(wakeForegroundBrain).not.toHaveBeenCalled();
    center.dispose();
  });

  it('does not expire a task with a pending approval', async () => {
    const manager = new FakeTaskManager();
    const wakeForegroundBrain = vi.fn().mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain,
      slotLedgerOptions: { slotTimeoutMs: 5_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', {
      type: 'permission_request',
      data: {
        id: 'perm-1',
        type: 'command',
        tool: 'Bash',
        details: { command: 'sleep 900' },
        timestamp: Date.now(),
      },
    }, spawned.task.id);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(center.list('session-a')[0]?.status).toBe('running');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(wakeForegroundBrain).not.toHaveBeenCalled();

    manager.emitAgent('session-a', {
      type: 'permission_request',
      data: {
        id: 'perm-1',
        type: 'command',
        tool: 'Bash',
        details: { command: 'sleep 900' },
        timestamp: Date.now(),
        resolved: true,
        decision: 'once',
      },
    }, spawned.task.id);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(center.list('session-a')[0]?.status).toBe('running');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(center.list('session-a')[0]?.status).toBe('failed');
    expect(manager.cancelBackgroundTask).toHaveBeenCalledTimes(1);
    center.dispose();
  });

  // ── N-BGTASK-HANG-TERMINAL-FU2：未答审批的等待有上限 ──

  function approvalEvent(id: string, resolved?: boolean): AgentEvent {
    return {
      type: 'permission_request',
      data: {
        id,
        type: 'command',
        tool: 'Bash',
        details: { command: 'sleep 900' },
        timestamp: Date.now(),
        ...(resolved ? { resolved: true, decision: 'once' } : {}),
      },
    } as AgentEvent;
  }

  it('fails a task that waits past the approval-wait cap with the approval sentence', async () => {
    process.env[APPROVAL_WAIT_CAP_ENV] = '30000';
    const manager = new FakeTaskManager();
    const wakeForegroundBrain = vi.fn().mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain,
      slotLedgerOptions: { slotTimeoutMs: 5_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', approvalEvent('perm-cap-1'), spawned.task.id);

    await vi.advanceTimersByTimeAsync(29_000);
    expect(center.list('session-a')[0]?.status).toBe('running');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
    expect(wakeForegroundBrain).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(center.list('session-a')[0]).toMatchObject({
      status: 'failed',
      detail: 'Background task failed: waited more than 30 seconds for your approval and was cancelled. You can retry it.',
    });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledTimes(1);
    expect(manager.cancelBackgroundTask).toHaveBeenCalledWith(spawned.task.id, 'idle-reaped');
    expect(wakeForegroundBrain).toHaveBeenCalledTimes(1);
    expect(wakeForegroundBrain).toHaveBeenCalledWith(
      expect.objectContaining({ id: spawned.task.id }),
      'failed',
    );
    center.dispose();
  });

  it('restarts the approval wait when one approval resolves and another opens', async () => {
    process.env[APPROVAL_WAIT_CAP_ENV] = '30000';
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
      slotLedgerOptions: { slotTimeoutMs: 5_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', approvalEvent('perm-reset-1'), spawned.task.id);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(center.list('session-a')[0]?.status).toBe('running');
    manager.emitAgent('session-a', approvalEvent('perm-reset-1', true), spawned.task.id);
    await vi.advanceTimersByTimeAsync(2_000);
    manager.emitAgent('session-a', approvalEvent('perm-reset-2'), spawned.task.id);

    // 从第一张算起 51s 早已超上限；从第二张（t=22s）算起 29s 仍在豁免内 → 还得活着
    await vi.advanceTimersByTimeAsync(29_000);
    expect(center.list('session-a')[0]?.status).toBe('running');
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(center.list('session-a')[0]).toMatchObject({
      status: 'failed',
      detail: 'Background task failed: waited more than 30 seconds for your approval and was cancelled. You can retry it.',
    });
    center.dispose();
  });

  it('does not let approval-wait heartbeats renew the idle anchor', async () => {
    process.env[APPROVAL_WAIT_CAP_ENV] = '30000';
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
      // 空闲窗口必须大于心跳周期（5s）：否则每拍「心跳前」的清理恰好够着窗口，
      // 抑制与否都会到期，测不出锚有没有被心跳续命。
      slotLedgerOptions: { slotTimeoutMs: 8_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const spawned = await center.spawn(input(1, 'report'));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

    manager.emitAgent('session-a', approvalEvent('perm-hb-1'), spawned.task.id);
    // 等审批期间守门器照发 5s 心跳，且 inactiveMs 恒≈0（等人时间被工具钟扣除）：
    // 这些心跳不是真进展，不许把空闲锚推到当下——否则上限永远轮不到判。
    for (let tick = 1; tick <= 9; tick += 1) {
      await vi.advanceTimersByTimeAsync(5_000);
      manager.emitAgent('session-a', {
        type: 'tool_progress',
        data: { toolCallId: 'call-1', toolName: 'Bash', elapsedMs: 0, inactiveMs: 0 },
      }, spawned.task.id);
    }
    expect(center.list('session-a')[0]).toMatchObject({
      status: 'failed',
      detail: 'Background task failed: waited more than 30 seconds for your approval and was cancelled. You can retry it.',
    });
    expect(manager.cancelBackgroundTask).toHaveBeenCalledTimes(1);
    center.dispose();
  });

  it('uses the 30 minute idle default unless the env or injected ledger options override it', async () => {
    expect(SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS).toBe(30 * 60 * 1_000);
    expect(resolveSessionCommandTaskIdleTimeoutMs({})).toBe(SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS);
    expect(resolveSessionCommandTaskIdleTimeoutMs({ [IDLE_TIMEOUT_ENV]: '120000' })).toBe(120_000);
    expect(resolveSessionCommandTaskIdleTimeoutMs({ [IDLE_TIMEOUT_ENV]: 'nope' })).toBe(SESSION_COMMAND_TASK_IDLE_TIMEOUT_MS);
    // 审批等待上限默认沿用无人值守停车审批的 24h 数字，不另造魔法数；非法 env 同样回落
    expect(SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS).toBe(INTERACTION_TIMEOUTS.PARKED_APPROVAL);
    expect(resolveSessionCommandTaskApprovalWaitCapMs({})).toBe(SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS);
    expect(resolveSessionCommandTaskApprovalWaitCapMs({ [APPROVAL_WAIT_CAP_ENV]: '120000' })).toBe(120_000);
    expect(resolveSessionCommandTaskApprovalWaitCapMs({ [APPROVAL_WAIT_CAP_ENV]: 'nope' })).toBe(SESSION_COMMAND_TASK_APPROVAL_WAIT_CAP_MS);

    process.env[IDLE_TIMEOUT_ENV] = '20000';
    const envManager = new FakeTaskManager();
    const envCenter = new SessionCommandCenter(envManager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
      slotLedgerOptions: { cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const envSpawned = await envCenter.spawn(input(1, 'report'));
    if (envSpawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    await vi.advanceTimersByTimeAsync(19_000);
    expect(envCenter.list('session-a')[0]?.status).toBe('running');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(envCenter.list('session-a')[0]?.status).toBe('failed');
    envCenter.dispose();

    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    process.env[IDLE_TIMEOUT_ENV] = '20000';
    const injected = new FakeTaskManager();
    const injectedCenter = new SessionCommandCenter(injected as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
      slotLedgerOptions: { slotTimeoutMs: 5_000, cleanupIntervalMs: 1_000 },
      slotRecoveryLocale: 'en',
    });
    const injectedSpawned = await injectedCenter.spawn(input(2, 'research'));
    if (injectedSpawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(injectedCenter.list('session-a')[0]?.status).toBe('running');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(injectedCenter.list('session-a')[0]?.status).toBe('failed');
    injectedCenter.dispose();
  });
});

// ============================================================================
// N-FIX-WEBFETCH-BLOCK-PRIVATE-NET-FU2：模型侧结果文本（resultText）
// FB-577 复盘：388 字结论经 240 字 summary 硬切，SSRF 拒绝提示里
// 「use a Bash curl command instead — it asks the user for approval.」整句
// 到不了前台，四条用户可见回复全丢下一步指引。模型侧改读 8000 预算的
// resultText；UI/账本 summary 维持 240 不变。
// ============================================================================
describe('model-facing task result text', () => {
  beforeEach(() => {
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  const HINT_SENTENCE = 'use a Bash curl command instead — it asks the user for approval.';

  /** FB-577 镜像：总长 388 字，提示句从第 262 字开始——240 字旧截断必然丢句。 */
  function fb577Conclusion(): string {
    const prefix = '后台任务已结束：只调用了 web_fetch 抓取 http://127.0.0.1:8181/，工具拒绝访问私有环回地址，'
      .padEnd(262, '。');
    const tail = ' 本地地址不在 web_fetch 的可达范围。'
      .padEnd(388 - 262 - HINT_SENTENCE.length, '。');
    return `${prefix}${HINT_SENTENCE}${tail}`;
  }

  /** 提示句落在第 1000 字：截断线（1500）之前的正文必须原样到达。 */
  function overCapConclusion(): string {
    return `${'前情提要。'.repeat(200)}${HINT_SENTENCE}${'x'.repeat(5000 - 1000 - HINT_SENTENCE.length)}`;
  }

  function spawnAndSettle(center: SessionCommandCenter, manager: FakeTaskManager, conclusion: string) {
    return center.spawn(input(1)).then((spawned) => {
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      manager.emitTask({
        type: 'task_completed',
        sessionId: 'session-a',
        data: { taskId: spawned.task.id, conclusion },
      });
      return spawned;
    });
  }

  it('keeps the full curl-approval hint in the task-result system message for a 388-char conclusion', async () => {
    const conclusion = fb577Conclusion();
    // 夹具钉死 FB-577 形状：388 字、提示句在 262——改文案时先在这里对齐
    expect(conclusion).toHaveLength(388);
    expect(conclusion.indexOf(HINT_SENTENCE)).toBe(262);

    const manager = new FakeTaskManager();
    const addMessageToSession = vi
      .spyOn(getSessionManager(), 'addMessageToSession')
      .mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn(),
    });
    try {
      const spawned = await spawnAndSettle(center, manager, conclusion);
      await vi.waitFor(() => expect(addMessageToSession).toHaveBeenCalledTimes(1));

      const message = addMessageToSession.mock.calls[0][1];
      expect(addMessageToSession.mock.calls[0][0]).toBe('session-a');
      expect(message.role).toBe('system');
      expect(message.content).toBe(`[任务结果] 任务1｜已完成｜${conclusion}`);
      expect(message.content).toContain(HINT_SENTENCE);
      expect(message.content.length).toBeGreaterThan(300);
      expect(message.metadata?.backgroundTaskResult?.summary).toBe(conclusion);

      // UI/账本侧 summary 仍是 240 字硬切：被切的 summary 必然不含整句提示
      const settled = center.list('session-a').find((task) => task.id === spawned.task.id);
      expect(settled?.summary).toHaveLength(240);
      expect(settled?.summary).not.toContain(HINT_SENTENCE);
      expect(settled?.resultText).toBe(conclusion);
    } finally {
      addMessageToSession.mockRestore();
      center.dispose();
    }
  });

  it('delivers a 5000-char conclusion whole (under the 8000 model budget) with no truncation marker', async () => {
    const conclusion = overCapConclusion();
    expect(conclusion).toHaveLength(5000);

    const manager = new FakeTaskManager();
    const addMessageToSession = vi
      .spyOn(getSessionManager(), 'addMessageToSession')
      .mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn(),
    });
    try {
      await spawnAndSettle(center, manager, conclusion);
      await vi.waitFor(() => expect(addMessageToSession).toHaveBeenCalledTimes(1));

      const message = addMessageToSession.mock.calls[0][1];
      expect(message.content).toBe(`[任务结果] 任务1｜已完成｜${conclusion}`);
      expect(message.content).toContain(HINT_SENTENCE);
      expect(message.content).not.toContain('truncated');

      // 账本/UI summary 维持 240 字上限，不随 resultText 放宽
      const ledgerTask = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })[0];
      expect(ledgerTask?.summary).toHaveLength(240);
      const settled = center.list('session-a')[0];
      expect(settled?.summary).toHaveLength(240);
    } finally {
      addMessageToSession.mockRestore();
      center.dispose();
    }
  });

  it('keeps newlines of the conclusion in ledger metadata.resultMarkdown for the member page, and closes a fence cut by the cap', async () => {
    const lsLines = Array.from({ length: 12 }, (_, n) => `-rw-r--r--  1 u  staff  2 Nov 17 22:58 报表${n}.xlsx`).join('\n');
    const conclusion = `共 **9** 个表格。\n\n\`ls -la\` 原始输出：\n\n\`\`\`\n${lsLines}\n\`\`\`\n`;
    const manager = new FakeTaskManager();
    vi.spyOn(getSessionManager(), 'addMessageToSession').mockResolvedValue(undefined);
    const center = new SessionCommandCenter(manager as unknown as TaskManager, { wakeForegroundBrain: vi.fn() });
    try {
      await spawnAndSettle(center, manager, conclusion);
      const ledgerTask = getBackgroundTaskLedger().listTasks({ sessionId: 'session-a' })[0];
      // summary 仍是 240 字单行；resultMarkdown 保留换行与完整围栏
      expect(ledgerTask?.summary).not.toContain('\n');
      expect(ledgerTask?.metadata?.resultMarkdown).toBe(conclusion.trim());
      expect(String(ledgerTask?.metadata?.resultMarkdown).split('\n')).toHaveLength(conclusion.trim().split('\n').length);
    } finally {
      center.dispose();
    }

    const long = `\`\`\`\n${'-rw-r--r-- 1 u staff 2 file.xlsx\n'.repeat(400)}`;
    const display = composeSessionCommandTaskDisplayText(long) ?? '';
    expect(display.length).toBeLessThan(long.length);
    expect((display.match(/^\s*```/gm) ?? []).length % 2).toBe(0);
  });

  it('task_status lists the model-facing result text, not the 240-char summary', async () => {
    const conclusion = fb577Conclusion();
    // 旧口径（240 字 summary）必然不含整句——这条断言防「回落悄悄复活」
    expect(conclusion.slice(0, 240)).not.toContain(HINT_SENTENCE);

    singletonTaskManagerHolder.manager = new FakeTaskManager();
    resetSessionCommandCenterForTest();
    const loadSession = vi.spyOn(getSessionManager(), 'getSession').mockResolvedValue(null);
    const addMessageToSession = vi
      .spyOn(getSessionManager(), 'addMessageToSession')
      .mockResolvedValue(undefined);
    try {
      const center = getSessionCommandCenter();
      const spawned = await center.spawn({ ...input(1), sessionId: 'session-status' });
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
      (singletonTaskManagerHolder.manager as FakeTaskManager).emitTask({
        type: 'task_completed',
        sessionId: 'session-status',
        data: { taskId: spawned.task.id, conclusion },
      });
      await vi.waitFor(() => {
        expect(center.list('session-status')).toMatchObject([{ status: 'completed' }]);
      });

      const result = await executeTaskStatus(
        {},
        { sessionId: 'session-status' } as unknown as ToolContext,
        vi.fn().mockResolvedValue({ allow: true }) as CanUseToolFn,
      );
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;
      expect(result.output).toContain(spawned.task.shortName);
      expect(result.output).not.toContain(spawned.task.id);
      expect(result.output).toContain(conclusion);
      expect(result.output).toContain(HINT_SENTENCE);
    } finally {
      addMessageToSession.mockRestore();
      loadSession.mockRestore();
      resetSessionCommandCenterForTest();
      singletonTaskManagerHolder.manager = undefined;
    }
  });
});

// ============================================================================
// task_status 按用户请求去重
describe('task_status same-request dedupe', () => {
  const SESSION = 'session-dedupe';
  const allow = vi.fn().mockResolvedValue({ allow: true }) as CanUseToolFn;

  function statusCtx(sourceMessageId?: string, turnId = 'turn-1'): ToolContext {
    return {
      sessionId: SESSION,
      turnId,
      ...(sourceMessageId === undefined ? {} : { sourceMessageId }),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      abortSignal: new AbortController().signal,
    } as unknown as ToolContext;
  }

  /** 生产入口结果收窄：非 ok 直接判失败，不让失败静默溜过断言（比 if (!ok) return 更强）。 */
  async function expectOkStatus(ctx: ToolContext) {
    const result = await executeTaskStatus({}, ctx, allow);
    if (!result.ok) throw new Error(`task_status unexpectedly failed: ${result.error}`);
    return result;
  }

  async function spawnRunning() {
    const center = getSessionCommandCenter();
    const spawned = await center.spawn({ ...input(1), sessionId: SESSION });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    return spawned.task;
  }

  function emitTaskCompleted(taskId: string, conclusion: string): void {
    (singletonTaskManagerHolder.manager as FakeTaskManager).emitTask({
      type: 'task_completed',
      sessionId: SESSION,
      data: { taskId, conclusion },
    });
  }

  function emitTaskError(taskId: string, error: string): void {
    (singletonTaskManagerHolder.manager as FakeTaskManager).emitTask({
      type: 'task_error',
      sessionId: SESSION,
      data: { taskId, error },
    });
  }

  /** 终态投影会落 [任务结果] 消息并唤醒前台 brain：单测里把会话库挡掉（同上文件 1163 行的口径）。 */
  function stubSessionStore() {
    const addMessageToSession = vi.spyOn(getSessionManager(), 'addMessageToSession').mockResolvedValue(undefined);
    const loadSession = vi.spyOn(getSessionManager(), 'getSession').mockResolvedValue(null);
    return () => {
      addMessageToSession.mockRestore();
      loadSession.mockRestore();
    };
  }

  beforeEach(() => {
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    // 清上一条用例在本会话留下的去重记录：复用生产侧空闲清理（空会话即清），
    // 不为测试单开 reset 导出（knip production profile 会判 dead export）。
    dropTaskStatusRecordIfIdle(SESSION, [], []);
    singletonTaskManagerHolder.manager = new FakeTaskManager();
    resetSessionCommandCenterForTest();
  });

  afterEach(() => {
    resetSessionCommandCenterForTest();
    singletonTaskManagerHolder.manager = undefined;
    vi.useRealTimers();
  });

  it('answers the first poll of a request with the full list and two later iterations with the short hint while meta stays identical', async () => {
    await spawnRunning();
    const first = await expectOkStatus(statusCtx('message-1', 'turn-1'));
    const second = await expectOkStatus(statusCtx('message-1', 'turn-2'));
    const third = await expectOkStatus(statusCtx('message-1', 'turn-3'));

    // 第 1 次：全量列表（含运行中护栏行），不含短提示
    expect(first.output).toContain('1. 任务1：进行中');
    expect(first.output).toContain('没有剩余时间数据');
    expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    // 第 2/3 次：短提示 + 同口径标识符行（活跃序号/短名），不再重复护栏行
    expect(second.output).toBe(`${TASK_STATUS_UNCHANGED_HINT}\n1. 任务1：进行中`);
    expect(third.output).toBe(second.output);
    // meta 三次 deep-equal：用户卡片由 meta 构建、foldSessionTaskStatus 只键在 meta 上，行为不变
    expect(second.meta).toEqual(first.meta);
    expect(third.meta).toEqual(first.meta);

    const next = await expectOkStatus(statusCtx('message-2', 'turn-4'));
    expect(next.output).toBe(first.output);
  });

  it('returns the full answer again once the task completes (status and result text changed)', async () => {
    const task = await spawnRunning();
    const ctx = statusCtx('message-1');
    const first = await expectOkStatus(ctx);
    const second = await expectOkStatus(ctx);
    expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    expect(second.output).toContain(TASK_STATUS_UNCHANGED_HINT);

    const restoreSessionStore = stubSessionStore();
    try {
      emitTaskCompleted(task.id, '报告已生成并通过检查。');
      await vi.waitFor(() => {
        expect(getSessionCommandCenter().list(SESSION)).toMatchObject([{ status: 'completed' }]);
      });

      const third = await expectOkStatus(ctx);
      expect(third.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
      expect(third.output).toContain('已完成：报告已生成并通过检查。');
    } finally {
      restoreSessionStore();
    }
  });

  it('still dedupes a new task polled in the same turn after an earlier task already finished', async () => {
    const center = getSessionCommandCenter();
    const a = await spawnRunning();
    const restoreSessionStore = stubSessionStore();
    try {
      emitTaskCompleted(a.id, '任务A完成。');
      await vi.waitFor(() => {
        expect(center.list(SESSION)).toMatchObject([{ status: 'completed' }]);
      });
      const spawnedB = await center.spawn({ ...input(2), sessionId: SESSION });
      if (spawnedB.outcome === 'requires_choice') throw new Error('unexpected admission result');

      const ctx = statusCtx('message-2');
      const first = await expectOkStatus(ctx);
      const second = await expectOkStatus(ctx);
      const third = await expectOkStatus(ctx);
      expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
      expect(second.output).toContain(TASK_STATUS_UNCHANGED_HINT);
      expect(third.output).toBe(second.output);
      expect(second.meta).toEqual(first.meta);
    } finally {
      restoreSessionStore();
    }
  });

  it('keeps answering in full when every task in the session is already finished', async () => {
    const task = await spawnRunning();
    const restoreSessionStore = stubSessionStore();
    try {
      emitTaskCompleted(task.id, '全部完成。');
      await vi.waitFor(() => {
        expect(getSessionCommandCenter().list(SESSION)).toMatchObject([{ status: 'completed' }]);
      });
      const ctx = statusCtx('message-1');
      const first = await expectOkStatus(ctx);
      const second = await expectOkStatus(ctx);
      expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
      expect(second.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    } finally {
      restoreSessionStore();
    }
  });

  it('returns the full answer again once the task fails', async () => {
    const task = await spawnRunning();
    const ctx = statusCtx('message-1');
    const first = await expectOkStatus(ctx);
    const second = await expectOkStatus(ctx);
    expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    expect(second.output).toContain(TASK_STATUS_UNCHANGED_HINT);

    const restoreSessionStore = stubSessionStore();
    try {
      emitTaskError(task.id, '上游超时');
      await vi.waitFor(() => {
        expect(getSessionCommandCenter().list(SESSION)).toMatchObject([{ status: 'failed' }]);
      });

      const third = await expectOkStatus(ctx);
      expect(third.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
      expect(third.output).toContain('未完成：上游超时');
    } finally {
      restoreSessionStore();
    }
  });

  it('returns the full answer when sourceMessageId differs (the user asked again)', async () => {
    await spawnRunning();
    const firstCtx = statusCtx('message-1');
    const secondCtx = statusCtx('message-2');

    const first = await expectOkStatus(firstCtx);
    expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    const second = await expectOkStatus(secondCtx);
    expect(second.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    expect(second.output).toContain('1. 任务1：进行中');
    // 新请求的全量回答已入账：同一请求 内再查才回短提示
    const third = await expectOkStatus(secondCtx);
    expect(third.output).toContain(TASK_STATUS_UNCHANGED_HINT);
  });

  it('answers in full and logs one debug line per poll when sourceMessageId is absent', async () => {
    await spawnRunning();
    const ctx = statusCtx();

    const first = await expectOkStatus(ctx);
    const second = await expectOkStatus(ctx);
    expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    expect(second.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    expect(second.output).toContain('1. 任务1：进行中');
    const logger = (ctx as unknown as { logger: { debug: ReturnType<typeof vi.fn> } }).logger;
    expect(logger.debug).toHaveBeenCalledTimes(2);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('sourceMessageId'),
      expect.objectContaining({ sessionId: SESSION }),
    );
  });

  it('still returns the hint when only the sub-agent elapsed seconds changed, keeping the Agent ID suffix', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-24T00:00:00.000Z'));
    const agentId = getBackgroundSubagentRegistry().spawn(
      () => new Promise(() => {}),
      { sessionId: SESSION, title: '调研' },
    );
    const ctx = statusCtx('message-1');

    const first = await expectOkStatus(ctx);
    expect(first.output).toContain(`（Agent ID: ${agentId}）`);
    expect(first.output).toContain('已用时0 秒');

    vi.setSystemTime(new Date('2026-08-24T00:00:05.000Z'));
    const second = await expectOkStatus(ctx);
    // 已用时变了但签名把它排除在外：仍回短提示，且保留 collect 所需的 Agent ID 后缀
    expect(second.output).toBe(`${TASK_STATUS_UNCHANGED_HINT}\n- 调研 ：进行中（Agent ID: ${agentId}）`);
    expect(second.output).not.toContain('已用时');
    expect(second.output).not.toMatch(/\b(running|completed|failed|cancelled|queued)\b/);
  });

  it('treats a changed result text as a new answer even while the status is unchanged', () => {
    const task = { id: 'task-1', shortName: '任务1', status: 'running' } as SessionCommandTask;
    recordTaskStatusAnswer(SESSION, 'turn-1', [task], [], new Set());
    // 签名里的 resultText 变了（生产里命令任务的结果文本只在终态出现，这里直接钉签名敏感性）
    expect(shouldReturnTaskStatusUnchangedHint(SESSION, 'turn-1', [{ ...task, resultText: '新结论' }], [], new Set())).toBe(false);
    expect(shouldReturnTaskStatusUnchangedHint(SESSION, 'turn-1', [task], [], new Set())).toBe(true);
  });
});

it('preserves a completed worker result when a cancellation races the Jev read', async () => {
  const signals = await import('../../../src/host/model/jevTurnSignals');
  const ready = vi.spyOn(signals,'turnJudgeReady').mockReturnValue(true);
  const pending = Promise.withResolvers<{unfinished:boolean}>();
  const read = vi.spyOn(signals,'readTurnSignals').mockReturnValue(pending.promise);
  const manager = new FakeTaskManager();
  const center = new SessionCommandCenter(manager as unknown as TaskManager);
  try {
    const spawned = await center.spawn(input(770));
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const taskId = spawned.task.id;
    const sessionId = 'session-a';
    manager.emitTask({ type:'task_completed', sessionId, data:{taskId, conclusion:'报告写好了'} });
    expect(read).toHaveBeenCalledOnce();
    await center.cancel(sessionId, taskId);
    manager.emitTask({ type:'task_cancelled', sessionId, data:{taskId} });
    pending.resolve({unfinished:false});
    await vi.waitFor(() => expect(center.list(sessionId).find(t => t.id === taskId)?.status).toBe('completed'));
    expect(manager.cancelBackgroundTask).not.toHaveBeenCalled();
  } finally {
    pending.resolve({unfinished:false});
    ready.mockRestore();
    read.mockRestore();
    center.dispose();
  }
});
