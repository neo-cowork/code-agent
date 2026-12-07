// N-FIX-TASK-COMPLETED-STATUS-IGNORES-OUTCOME-SYSTEMIC
// 终态判决必须看本轮结构化结果：助手自报 not-done、写/执行被拒或失败、
// computer-use 点击没落点、模型终态失败，都不能再落成 completed。
// 测试从 persistTaskManagerEvent 这一生产事件入口进入，同时核对三类出口：
// sessions.status、后台账本行、系统通知类型。

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AgentEvent, Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract';
import { WAKE_NOOP_TOOL_NAME } from '../../../src/shared/constants/agent';
import { PLAN_APPROVAL_CONFIRMATION_TYPE } from '../../../src/shared/contract/planApproval';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { resolveBackgroundRunCompletion } from '../../../src/host/task/backgroundRunFinish';

vi.unmock('better-sqlite3');

function userMessage(content = '把周报写到桌面'): Message {
  return { id: randomUUID(), role: 'user', content, timestamp: Date.now() - 100 };
}

function assistantMessage(content: string, toolCalls?: ToolCall[], metadata?: Message['metadata']): Message {
  return {
    id: randomUUID(), role: 'assistant', content, timestamp: Date.now(),
    ...(toolCalls ? { toolCalls } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

function toolMessage(results: ToolResult[]): Message {
  return {
    id: randomUUID(), role: 'tool', content: 'Tool results:', timestamp: Date.now(), toolResults: results,
  };
}

function deniedWriteMessages(): Message[] {
  const call: ToolCall = { id: 'write-call', name: 'Write', arguments: { file_path: '/tmp/weekly-summary.md', content: 'weekly' } };
  return [
    userMessage(),
    assistantMessage('', [call]),
    toolMessage([{
      toolCallId: call.id,
      success: false,
      error: 'The user denied this write operation.',
      metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser } },
    }]),
    assistantMessage('已经写好了。'),
  ];
}

function failedShellMessages(): Message[] {
  const call: ToolCall = { id: 'bash-call', name: 'Bash', arguments: { command: 'cat missing.txt' } };
  return [
    userMessage('读取 missing.txt'),
    assistantMessage('', [call]),
    toolMessage([{ toolCallId: call.id, success: false, error: 'No such file or directory', metadata: { code: 'COMMAND_FAILED' } }]),
    assistantMessage('读取完成。'),
  ];
}

function missedClickMessages(): Message[] {
  const call: ToolCall = { id: 'click-call', name: 'mcp__cua-driver__click', arguments: { element_index: 7 } };
  return [
    userMessage('点击保存按钮'),
    assistantMessage('', [call]),
    toolMessage([{ toolCallId: call.id, success: false, error: 'click did not land: target element is stale' }]),
    assistantMessage('已经点击保存。'),
  ];
}

function markerMessages(status: 'done' | 'partial' | 'failed'): Message[] {
  // The production store strips the visible marker before persistence; the structured
  // outcome survives on metadata. This fixture models the stored readback, not the raw stream.
  return [
    userMessage(),
    assistantMessage('这次没有写完。', undefined, {
      taskOutcome: { status, reason: '没有写完' },
    }),
  ];
}

function rawMarkerMessages(status: 'done' | 'partial' | 'failed'): Message[] {
  return [
    userMessage(),
    assistantMessage(`__NEO_TASK_OUTCOME__{"status":"${status}","reason":"没有写完"}
这次没有写完。`),
  ];
}

function cronNotDoneMessages(): Message[] {
  return [
    userMessage('生成周报'),
    assistantMessage('<cron_summary>没有生成周报。\noutcome: not_done</cron_summary>'),
  ];
}

describe('run terminal conclusion through the production event entry', () => {
  const background = getBackgroundTaskManager();
  let workspace = '';
  let sessionId = '';
  let messages: Message[] = [];
  let updateSession: MockInstance;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'neo-run-conclusion-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    sessionId = randomUUID();
    messages = [userMessage(), assistantMessage('完成了。')];
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockImplementation(async (id: string) => id === sessionId ? {
      id: sessionId,
      title: '终态判决测试',
      workingDirectory: workspace,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      todos: [],
      messageCount: messages.length,
    } : null);
    vi.spyOn(sessions, 'getMessages').mockImplementation(async (id: string) => id === sessionId ? messages : []);
    vi.spyOn(sessions, 'getSessionTitle').mockImplementation((id: string) => id === sessionId ? '终态判决测试' : undefined);
    vi.spyOn(sessions, 'addMessageToSession').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    updateSession = vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    notificationService.clearRecentNotifications();
  });

  afterEach(async () => {
    background.moveToForeground(sessionId);
    notificationService.clearRecentNotifications();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  async function persistTerminal(eventType: 'agent_complete' | 'agent_cancelled' = 'agent_complete') {
    const errors = new Map();
    const deps = {
      turnStateBySession: new Map(),
      backgroundPermissionOwners: new Map(),
      backgroundRunTerminalErrors: errors,
      messageDeltaAccumulator: new MessageDeltaAccumulator(),
    };
    if (eventType === 'agent_complete') {
      await persistTaskManagerEvent(deps, sessionId, { type: 'task_complete', data: { summary: '收尾', duration: 1 } } as AgentEvent);
    }
    await persistTaskManagerEvent(deps, sessionId, { type: eventType, data: null } as AgentEvent);
  }

  async function settleMovedToBackground() {
    expect(await background.moveToBackground(sessionId)).toBe(true);
    await persistTerminal();
    await vi.waitFor(() => {
      expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).not.toBe('running');
    });
  }

  function terminalUpdateStatus(): unknown {
    return updateSession.mock.calls.find(([id]) => id === sessionId)?.[1]?.status;
  }

  async function terminalNotificationType(): Promise<string | undefined> {
    await vi.waitFor(() => {
      expect(notificationService.getRecentNotifications().some((entry) => entry.sessionId === sessionId)).toBe(true);
    });
    return notificationService.getRecentNotifications().find((entry) => entry.sessionId === sessionId)?.type;
  }

  it.each([
    ['(a) helper outcome marker failed', markerMessages('failed')],
    ['(a2) helper outcome marker partial', markerMessages('partial')],
    ['(b) user refused the write', deniedWriteMessages()],
    ['(d) shell execution failed', failedShellMessages()],
    ['(e) computer-use click did not land', missedClickMessages()],
    ['(f) terminal model failure is persisted', [
      userMessage(),
      assistantMessage('', undefined, {
        agentError: { category: 'rate_limited', message: '1308 rate limited', timestamp: Date.now() },
      } as unknown as Message['metadata']),
    ]],
    ['(cron) structured cron outcome not_done', cronNotDoneMessages()],
    ['zero output', [userMessage(), assistantMessage('')]],
  ] as const)('%s: session row, background row and notification all settle as failure', async (_name, fixture) => {
    messages = [...fixture];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.status).toBe('failed');
    expect(row?.completionMessage).toBeTruthy();
    expect(row?.completionMessage).not.toMatch(/user_denied|write_failed|command_failed|no_output|outcome_not_done|outcome: not_done/);
    expect(await terminalNotificationType()).toBe('task_failed');
  });

  it.each([
    ['refused write', deniedWriteMessages()],
    ['cron outcome not_done', cronNotDoneMessages()],
  ] as const)('foreground %s under production event order records no task_complete banner', async (_name, fixture) => {
    messages = [...fixture];

    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('error');
    expect(notificationService.getRecentNotifications().filter((entry) => entry.sessionId === sessionId).map((entry) => entry.type)).not.toContain('task_complete');
  });


  it('does not inherit earlier failures across a hidden user-turn boundary', async () => {
    const hiddenTurn = { ...userMessage('后台任务摘要：重新开始'), isMeta: true };
    messages = [...failedShellMessages(), hiddenTurn, assistantMessage('这一轮正常完成。')];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('completed');
    expect(await terminalNotificationType()).toBe('task_complete');
  });

  // PR#4512 I1：隐藏唤醒轮「没什么可说」只调 wake_noop、正文为空，是成功的静默终态，
  // 不是 zero output。夹具照 messageProcessor 的落库形状：assistant/tool 两条都带 isMeta。
  function wakeNoopMessages(): Message[] {
    const call: ToolCall = { id: 'wake-noop-call', name: WAKE_NOOP_TOOL_NAME, arguments: {} };
    return [
      userMessage('聊一下'),
      assistantMessage('好的，这是回答。'),
      { ...userMessage('后台任务摘要：没有新结果'), isMeta: true },
      { ...assistantMessage('', [call]), isMeta: true },
      { ...toolMessage([{ toolCallId: call.id, success: true, output: '' }]), isMeta: true },
    ];
  }

  it('hidden wake that only calls wake_noop settles the session completed with no failure notice', async () => {
    messages = wakeNoopMessages();

    await persistTerminal();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(notificationService.getRecentNotifications().filter((entry) => entry.sessionId === sessionId).map((entry) => entry.type)).not.toContain('task_failed');
  });

  it('hidden wake_noop on a session listed in the background does not mark the row failed', async () => {
    messages = wakeNoopMessages();

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('completed');
    expect(await terminalNotificationType()).toBe('task_complete');
  });

  it('a failed wake_noop call with an empty reply is still zero output', async () => {
    const call: ToolCall = { id: 'wake-noop-failed', name: WAKE_NOOP_TOOL_NAME, arguments: {} };
    messages = [
      { ...userMessage('后台任务摘要：没有新结果'), isMeta: true },
      { ...assistantMessage('', [call]), isMeta: true },
      { ...toolMessage([{ toolCallId: call.id, success: false, error: 'tool unavailable' }]), isMeta: true },
    ];

    await persistTerminal();

    expect(terminalUpdateStatus()).toBe('error');
  });

  // 同类静默终态：计划审批是 run 的硬边界（planApprovalRunBoundary），等用户批准时最后一条
  // assistant 消息正文可以为空。两种落库形状：模型自己调 ExitPlanMode（结果在 tool 消息上），
  // 宿主合成的审批卡（planExitFallbackCard：结果挂在 toolCall.result 上）。
  const pendingPlanResult = (toolCallId: string): ToolResult => ({
    toolCallId,
    success: true,
    output: 'Plan submitted for approval.',
    metadata: { requiresUserConfirmation: true, confirmationType: PLAN_APPROVAL_CONFIRMATION_TYPE, plan: '1. 汇总三份纪要' },
  });

  it.each([
    ['model exit', (() => {
      const call: ToolCall = { id: 'exit-plan-call', name: 'ExitPlanMode', arguments: { plan: '1. 汇总三份纪要' } };
      return [userMessage('先出个计划'), assistantMessage('我先看一下三份纪要。'), assistantMessage('', [call]), toolMessage([pendingPlanResult(call.id)])];
    })()],
    ['synthetic card', (() => {
      const call: ToolCall = { id: 'synthetic-plan-run', name: 'ExitPlanMode', arguments: { plan: '1. 汇总三份纪要' }, result: pendingPlanResult('synthetic-plan-run') };
      return [userMessage('先出个计划'), assistantMessage('1. 汇总三份纪要'), assistantMessage('', [call])];
    })()],
  ] as const)('run waiting for plan approval (%s) is not judged zero output', async (_name, fixture) => {
    messages = [...fixture];

    await persistTerminal();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(notificationService.getRecentNotifications().filter((entry) => entry.sessionId === sessionId).map((entry) => entry.type)).not.toContain('task_failed');
  });

  it('ignores a failed readonly computer observation after a successful mutation', async () => {
    const click = { id: 'click-ok', name: 'computer_use', arguments: { action: 'click' } };
    const shot = { id: 'shot-failed', name: 'computer_use', arguments: { action: 'screenshot' } };
    messages = [
      userMessage('点击保存按钮'),
      assistantMessage('', [click]),
      toolMessage([{ toolCallId: click.id, success: true, output: 'clicked' }]),
      assistantMessage('', [shot]),
      toolMessage([{ toolCallId: shot.id, success: false, error: 'screen capture unavailable' }]),
      assistantMessage('已经点击保存。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('completed');
  });

  it('(g) chat-only control with no structured failure still settles completed', async () => {
    messages = [userMessage('聊一下'), assistantMessage('好的，这是回答。')];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('completed');
    expect(await terminalNotificationType()).toBe('task_complete');
  });

  it('delegated helper production entry reads a not-done outcome marker as task_error', () => {
    const helperMessages = rawMarkerMessages('failed');
    const terminal = resolveBackgroundRunCompletion({
      getMessages: () => helperMessages,
    } as never, new Set(), undefined);

    expect(terminal.type).toBe('task_error');
  });
});
