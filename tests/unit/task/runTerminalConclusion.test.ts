// N-FIX-TASK-COMPLETED-STATUS-IGNORES-OUTCOME-SYSTEMIC
// 终态判决必须看本轮结构化结果：助手自报 not-done、写/执行被拒或失败、
// computer-use 点击没落点、模型终态失败，都不能再落成 completed。
// 测试从 persistTaskManagerEvent 这一生产事件入口进入，同时核对三类出口：
// sessions.status、后台账本行、系统通知类型。

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { AgentEvent, Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract';
import { WAKE_NOOP_TOOL_NAME } from '../../../src/shared/constants/agent';
import { PLAN_APPROVAL_CONFIRMATION_TYPE } from '../../../src/shared/contract/planApproval';
import { applyDeliverableCloseGates } from '../../../src/host/agent/runtime/artifactRenderReview';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { resolveBackgroundRunCompletion } from '../../../src/host/task/backgroundRunFinish';
import { isStoredRunDelegateHandoff, resolveRunTerminalConclusion } from '../../../src/host/task/runTerminalConclusion';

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

  // N-FIX-TASKLIST-BLOCKED-STEP-SHOWS-COMPLETED
  it('1-step blocked task list after Write failure settles as error/failed even though task_create and task_update succeeded', async () => {
    const createCall: ToolCall = { id: 'tc-1', name: 'task_create', arguments: { subject: 'Archive report.docx', description: 'Copy report' } };
    const globCall: ToolCall = { id: 'gb-1', name: 'Glob', arguments: { pattern: '**/*.docx' } };
    const readCall: ToolCall = { id: 'rd-1', name: 'Read', arguments: { file_path: 'report.docx' } };
    const writeCall: ToolCall = { id: 'wr-1', name: 'Write', arguments: { file_path: '/nonexistent/archive/report.docx', content: 'data' } };
    const updateCall: ToolCall = { id: 'tu-1', name: 'task_update', arguments: { taskId: '1', status: 'blocked', blockedReason: 'Target directory does not exist' } };
    messages = [
      userMessage('建一个 1 步任务清单并把 report.docx 归档到 /nonexistent/archive/report.docx'),
      assistantMessage('', [createCall]),
      toolMessage([{ toolCallId: createCall.id, success: true, output: 'Task #1 created', metadata: { taskId: '1', task: { id: '1', subject: 'Archive report.docx', status: 'pending' } } }]),
      assistantMessage('', [globCall]),
      toolMessage([{ toolCallId: globCall.id, success: true, output: 'report.docx' }]),
      assistantMessage('', [readCall]),
      toolMessage([{ toolCallId: readCall.id, success: false, error: 'Binary file cannot be read directly' }]),
      assistantMessage('', [writeCall]),
      toolMessage([{ toolCallId: writeCall.id, success: false, error: 'ENOENT: no such file or directory' }]),
      assistantMessage('', [updateCall]),
      toolMessage([{ toolCallId: updateCall.id, success: true, output: 'Task #1 updated', metadata: { task: { id: '1', subject: 'Archive report.docx', status: 'blocked', blockedReason: 'Target directory does not exist' } } }]),
      assistantMessage('无法写入目标目录，已将该步骤标记为阻塞。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.status).toBe('failed');
    expect(row?.completionMessage).toBeTruthy();
    expect(row?.completionMessage).not.toMatch(/write_failed|outcome_not_done/);
    expect(await terminalNotificationType()).toBe('task_failed');
  });

  it('1-step blocked task list after Read failure (without reaching Write) settles as error/failed via outcome_not_done', async () => {
    const createCall: ToolCall = { id: 'tc-r1', name: 'task_create', arguments: { subject: 'Read missing report', description: 'Inspect report' } };
    const readCall: ToolCall = { id: 'rd-r1', name: 'Read', arguments: { file_path: 'missing-report.docx' } };
    const updateCall: ToolCall = { id: 'tu-r1', name: 'task_update', arguments: { taskId: '1', status: 'blocked', blockedReason: 'Source file is missing' } };
    messages = [
      userMessage('建一个 1 步任务清单读取 missing-report.docx'),
      assistantMessage('', [createCall]),
      toolMessage([{ toolCallId: createCall.id, success: true, output: 'Task #1 created', metadata: { taskId: '1', task: { id: '1', subject: 'Read missing report', status: 'pending' } } }]),
      assistantMessage('', [readCall]),
      toolMessage([{ toolCallId: readCall.id, success: false, error: 'ENOENT: missing-report.docx not found' }]),
      assistantMessage('', [updateCall]),
      toolMessage([{ toolCallId: updateCall.id, success: true, output: 'Task #1 updated', metadata: { task: { id: '1', subject: 'Read missing report', status: 'blocked', blockedReason: 'Source file is missing' } } }]),
      assistantMessage('源文件不存在，任务已阻塞。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.status).toBe('failed');
    expect(await terminalNotificationType()).toBe('task_failed');
  });

  it('TaskManager batch tasks with all actionable tasks blocked (ignoring cancelled) settles as error/failed', async () => {
    const patchCall: ToolCall = { id: 'tm-1', name: 'TaskManager', arguments: { action: 'patch' } };
    messages = [
      userMessage('更新任务列表'),
      assistantMessage('', [patchCall]),
      toolMessage([{
        toolCallId: patchCall.id,
        success: true,
        output: 'Task plan patched',
        metadata: {
          tasks: [
            { id: '1', subject: 'Archive report', status: 'blocked', blockedReason: 'Archive path unavailable' },
            { id: '2', subject: 'Optional cleanup', status: 'cancelled' },
          ],
        },
      }]),
      assistantMessage('任务无法继续。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    expect(background.getAllTasks().find((item) => item.sessionId === sessionId)?.status).toBe('failed');
  });

  it('deleted blocked task or task list with a completed step still settles completed', async () => {
    const createCall: ToolCall = { id: 'tc-d1', name: 'task_create', arguments: { subject: 'Temp step', description: 'Temp' } };
    const blockCall: ToolCall = { id: 'tu-d1', name: 'task_update', arguments: { taskId: '1', status: 'blocked' } };
    const deleteCall: ToolCall = { id: 'tu-d2', name: 'task_update', arguments: { taskId: '1', status: 'deleted' } };
    messages = [
      userMessage('清理临时清单'),
      assistantMessage('', [createCall]),
      toolMessage([{ toolCallId: createCall.id, success: true, metadata: { taskId: '1', task: { id: '1', subject: 'Temp step', status: 'pending' } } }]),
      assistantMessage('', [blockCall]),
      toolMessage([{ toolCallId: blockCall.id, success: true, metadata: { task: { id: '1', subject: 'Temp step', status: 'blocked' } } }]),
      assistantMessage('', [deleteCall]),
      toolMessage([{ toolCallId: deleteCall.id, success: true, metadata: { deleted: true, taskId: '1' } }]),
      assistantMessage('已清理完成。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(background.getAllTasks().find((item) => item.sessionId === sessionId)?.status).toBe('completed');
  });

  it.each([
    'task_create',
    'task_update',
    'TaskManager',
    'enter_plan_mode',
    'exit_plan_mode',
    'plan_update',
    'Plan',
    'PlanMode',
    'findings_write',
    'sleep_until',
    'wake_on',
    'wake_on_event',
  ] as const)('write-level planning meta-tool %s succeeding after a failed Write does not clear write_failed', async (planningTool) => {
    const writeCall: ToolCall = { id: 'w-fail', name: 'Write', arguments: { file_path: '/nonexistent/out.txt', content: 'x' } };
    const planCall: ToolCall = { id: 'p-ok', name: planningTool, arguments: {} };
    messages = [
      userMessage('写入文件'),
      assistantMessage('', [writeCall]),
      toolMessage([{ toolCallId: writeCall.id, success: false, error: 'ENOENT' }]),
      assistantMessage('', [planCall]),
      toolMessage([{ toolCallId: planCall.id, success: true, output: 'ok' }]),
      assistantMessage('写入失败。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    expect(background.getAllTasks().find((item) => item.sessionId === sessionId)?.status).toBe('failed');
  });

  it('space_create succeeding after a failed Write still counts as a deliverable write', async () => {
    const writeCall: ToolCall = { id: 'w-fail-sp', name: 'Write', arguments: { file_path: '/nonexistent/out.txt', content: 'x' } };
    const spaceCall: ToolCall = { id: 'sp-ok', name: 'space_create', arguments: { name: 'Q4 Space' } };
    messages = [
      userMessage('新建一个 Space'),
      assistantMessage('', [writeCall]),
      toolMessage([{ toolCallId: writeCall.id, success: false, error: 'ENOENT' }]),
      assistantMessage('', [spaceCall]),
      toolMessage([{ toolCallId: spaceCall.id, success: true, output: 'Space created' }]),
      assistantMessage('已创建 Space。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(background.getAllTasks().find((item) => item.sessionId === sessionId)?.status).toBe('completed');
  });

  it('incidental planning error during real work stays completed; failed checklist-only edit and user-denied planning still fail', async () => {
    const readCall: ToolCall = { id: 'rd-ok', name: 'Read', arguments: { file_path: 'notes.txt' } };
    const badUpdate: ToolCall = { id: 'tu-bad', name: 'task_update', arguments: { taskId: '999', status: 'completed' } };
    messages = [
      userMessage('帮我读一下 notes.txt 并回答问题'),
      assistantMessage('', [readCall]),
      toolMessage([{ toolCallId: readCall.id, success: true, output: 'Q4 notes' }]),
      assistantMessage('', [badUpdate]),
      toolMessage([{ toolCallId: badUpdate.id, success: false, error: 'Task #999 not found' }]),
      assistantMessage('这是你的答案。'),
    ];

    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('completed');

    updateSession.mockClear();
    const editOnlyFail: ToolCall = { id: 'tu-only-fail', name: 'task_update', arguments: { taskId: '999', status: 'completed' } };
    messages = [
      userMessage('把任务 #999 改成已完成'),
      assistantMessage('', [editOnlyFail]),
      toolMessage([{ toolCallId: editOnlyFail.id, success: false, error: 'Task #999 not found' }]),
      assistantMessage('找不到任务 #999，未修改清单。'),
    ];

    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('error');

    updateSession.mockClear();
    const deniedUpdate: ToolCall = { id: 'tu-deny', name: 'task_update', arguments: { taskId: '1', status: 'completed' } };
    messages = [
      userMessage('更新任务'),
      assistantMessage('', [deniedUpdate]),
      toolMessage([{
        toolCallId: deniedUpdate.id,
        success: false,
        error: 'Denied by user',
        metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser } },
      }]),
      assistantMessage('已停止。'),
    ];

    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('error');
  });

  it('read-only task_get on an old blocked task, partial multi-turn block, and mutating Bash success do not fail the turn', async () => {
    // (1) Read-only task_get on an existing blocked task
    const getCall: ToolCall = { id: 'tg-1', name: 'task_get', arguments: { taskId: '1' } };
    messages = [
      userMessage('看一下任务 #1 的状态'),
      assistantMessage('', [getCall]),
      toolMessage([{ toolCallId: getCall.id, success: true, metadata: { task: { id: '1', subject: 'Old task', status: 'blocked', blockedReason: 'Old error' } } }]),
      assistantMessage('任务 #1 目前是阻塞状态。'),
    ];
    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('completed');

    // (2) Multi-turn task list: task #1 completed in earlier turn, task #2 blocked in current turn
    updateSession.mockClear();
    const create1: ToolCall = { id: 'c-t1', name: 'task_create', arguments: { subject: 'Step 1' } };
    const done1: ToolCall = { id: 'u-t1', name: 'task_update', arguments: { taskId: '1', status: 'completed' } };
    const create2: ToolCall = { id: 'c-t2', name: 'task_create', arguments: { subject: 'Step 2' } };
    const block2: ToolCall = { id: 'u-t2', name: 'task_update', arguments: { taskId: '2', status: 'blocked' } };
    messages = [
      userMessage('做两步任务'),
      assistantMessage('', [create1]),
      toolMessage([{ toolCallId: create1.id, success: true, metadata: { task: { id: '1', subject: 'Step 1', status: 'pending' } } }]),
      assistantMessage('', [done1]),
      toolMessage([{ toolCallId: done1.id, success: true, metadata: { task: { id: '1', subject: 'Step 1', status: 'completed' } } }]),
      assistantMessage('', [create2]),
      toolMessage([{ toolCallId: create2.id, success: true, metadata: { task: { id: '2', subject: 'Step 2', status: 'pending' } } }]),
      assistantMessage('第一步完成了。'),
      userMessage('继续做第二步'),
      assistantMessage('', [block2]),
      toolMessage([{ toolCallId: block2.id, success: true, metadata: { task: { id: '2', subject: 'Step 2', status: 'blocked', blockedReason: 'Blocked on external input' } } }]),
      assistantMessage('第二步阻塞，但第一步已完成。'),
    ];
    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('completed');

    // (3) Mutating Bash succeeded in this run -> deliverable progress prevents all-blocked override
    updateSession.mockClear();
    const bashCopy: ToolCall = { id: 'b-cp', name: 'Bash', arguments: { command: 'cp report.docx archive/report.docx' } };
    const blockAfterBash: ToolCall = { id: 'u-b1', name: 'task_update', arguments: { taskId: '1', status: 'blocked' } };
    messages = [
      userMessage('复制文件'),
      assistantMessage('', [bashCopy]),
      toolMessage([{ toolCallId: bashCopy.id, success: true, output: '' }]),
      assistantMessage('', [blockAfterBash]),
      toolMessage([{ toolCallId: blockAfterBash.id, success: true, metadata: { task: { id: '1', subject: 'Archive', status: 'blocked', blockedReason: 'Follow-up step pending' } } }]),
      assistantMessage('文件已复制。'),
    ];
    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('completed');
  });

  it('editing title of an already-blocked task or patching another task cancelled settles completed', async () => {
    const create1: ToolCall = { id: 'e-c1', name: 'task_create', arguments: { subject: 'Archive report' } };
    const block1: ToolCall = { id: 'e-b1', name: 'task_update', arguments: { taskId: '1', status: 'blocked', blockedReason: 'Path missing' } };
    const rename1: ToolCall = { id: 'e-r1', name: 'task_update', arguments: { taskId: '1', subject: 'Archive Q4 report' } };
    messages = [
      userMessage('归档报告'),
      assistantMessage('', [create1]),
      toolMessage([{ toolCallId: create1.id, success: true, metadata: { task: { id: '1', subject: 'Archive report', status: 'pending' } } }]),
      assistantMessage('', [block1]),
      toolMessage([{ toolCallId: block1.id, success: true, metadata: { task: { id: '1', subject: 'Archive report', status: 'blocked', blockedReason: 'Path missing' } } }]),
      assistantMessage('已阻塞。'),
      userMessage('把任务 #1 标题改成 Archive Q4 report'),
      assistantMessage('', [rename1]),
      toolMessage([{ toolCallId: rename1.id, success: true, metadata: { task: { id: '1', subject: 'Archive Q4 report', status: 'blocked', blockedReason: 'Path missing' } } }]),
      assistantMessage('已更新标题。'),
    ];
    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('completed');

    updateSession.mockClear();
    const create2: ToolCall = { id: 'e-c2', name: 'task_create', arguments: { subject: 'Optional cleanup' } };
    const patchCancel2: ToolCall = { id: 'e-p2', name: 'TaskManager', arguments: { action: 'patch', tasks: [{ taskId: '2', status: 'cancelled' }] } };
    messages = [
      userMessage('归档报告'),
      assistantMessage('', [create1]),
      toolMessage([{ toolCallId: create1.id, success: true, metadata: { task: { id: '1', subject: 'Archive report', status: 'pending' } } }]),
      assistantMessage('', [create2]),
      toolMessage([{ toolCallId: create2.id, success: true, metadata: { task: { id: '2', subject: 'Optional cleanup', status: 'pending' } } }]),
      assistantMessage('', [block1]),
      toolMessage([{ toolCallId: block1.id, success: true, metadata: { task: { id: '1', subject: 'Archive report', status: 'blocked', blockedReason: 'Path missing' } } }]),
      assistantMessage('第一步阻塞。'),
      userMessage('取消第二步'),
      assistantMessage('', [patchCancel2]),
      toolMessage([{
        toolCallId: patchCancel2.id,
        success: true,
        metadata: {
          tasks: [
            { id: '1', subject: 'Archive report', status: 'blocked', blockedReason: 'Path missing' },
            { id: '2', subject: 'Optional cleanup', status: 'cancelled' },
          ],
        },
      }]),
      assistantMessage('已取消第二步。'),
    ];
    await persistTerminal();
    expect(terminalUpdateStatus()).toBe('completed');
  });

  it('failed Read alongside failed task_update settles as error/failed and sends task_failed notification', async () => {
    const failedRead: ToolCall = { id: 'rd-fail-1', name: 'Read', arguments: { file_path: 'missing.docx' } };
    const failedUpdate: ToolCall = { id: 'tu-fail-1', name: 'task_update', arguments: { taskId: '999', status: 'blocked' } };
    messages = [
      userMessage('读取 missing.docx 并更新任务状态'),
      assistantMessage('', [failedRead]),
      toolMessage([{ toolCallId: failedRead.id, success: false, error: 'ENOENT: no such file or directory' }]),
      assistantMessage('', [failedUpdate]),
      toolMessage([{ toolCallId: failedUpdate.id, success: false, error: 'Task #999 not found' }]),
      assistantMessage('文件不存在，任务状态更新也失败了。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.status).toBe('failed');
    expect(await terminalNotificationType()).toBe('task_failed');
  });

  it('failed Glob alongside failed task_update settles as error/failed and sends task_failed notification', async () => {
    const failedGlob: ToolCall = { id: 'gb-fail-1', name: 'Glob', arguments: { pattern: '**/*.docx', path: '/nonexistent' } };
    const failedUpdate: ToolCall = { id: 'tu-fail-2', name: 'task_update', arguments: { taskId: '999', status: 'blocked' } };
    messages = [
      userMessage('搜索文档并更新任务状态'),
      assistantMessage('', [failedGlob]),
      toolMessage([{ toolCallId: failedGlob.id, success: false, error: 'ENOENT: directory does not exist' }]),
      assistantMessage('', [failedUpdate]),
      toolMessage([{ toolCallId: failedUpdate.id, success: false, error: 'Task #999 not found' }]),
      assistantMessage('目录不存在，任务状态更新也失败了。'),
    ];

    await settleMovedToBackground();

    expect(terminalUpdateStatus()).toBe('error');
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.status).toBe('failed');
    expect(await terminalNotificationType()).toBe('task_failed');
  });

  it('preannounced delegate_task hand-off settles completed even after the spawned task persists its meta prompt', async () => {
    const call: ToolCall = { id: 'delegate-call-1', name: 'delegate_task', arguments: { title: 'Delete test file' } };
    const preview = '我先把这项任务交给后台执行，完成后回到这里交付结果。';
    messages = [
      userMessage('帮我把 ~/Desktop/neo-test.txt 删掉'),
      assistantMessage(preview, [call], {
        backgroundTaskPreannounce: { text: preview, toolCallId: call.id },
      }),
      {
        ...userMessage('执行删除 ~/Desktop/neo-test.txt'),
        isMeta: true,
        metadata: { relayedInput: { source: 'delegated-task', taskId: 'session-work-1', title: 'Delete test file' } },
      },
      toolMessage([{
        toolCallId: call.id,
        success: true,
        output: '后台任务已开始。',
        metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'session-work-1', shortName: '删文件', status: 'running' }] } },
      }]),
    ];

    await persistTerminal();

    expect(terminalUpdateStatus()).toBe('completed');
    expect(notificationService.getRecentNotifications().filter((entry) => entry.sessionId === sessionId).map((entry) => entry.type)).not.toContain('task_failed');
  });

  describe('deliverable disk-check repair exhaustion through production close gate', () => {
    const cjsRequire = createRequire(import.meta.url);
    type PptxConstructor = new () => {
      addSlide(): { addText(text: string, opts: Record<string, unknown>): void };
      write(opts: { outputType: 'nodebuffer' }): Promise<Buffer>;
    };
    const PptxGenJS = cjsRequire('pptxgenjs') as PptxConstructor;

    async function writeDeck(deckPath: string, slideText: string): Promise<Buffer> {
      const pptx = new PptxGenJS();
      pptx.addSlide().addText(slideText, { x: 1, y: 1, w: 8, h: 1 });
      const bytes = await pptx.write({ outputType: 'nodebuffer' });
      await writeFile(deckPath, bytes);
      return bytes;
    }

    function createAssembly(seedMessages: Message[], options: { historyVisibility?: 'meta' } = {}) {
      const stored: Message[] = [];
      const artifact = ArtifactState.forTest();
      const runtime = {
        sessionId,
        runId: randomUUID(),
        workingDirectory: workspace,
        foregroundToolFace: true,
        maxIterations: 30,
        historyVisibility: options.historyVisibility,
        control: ControlState.forTest(),
        turn: TurnState.forTest({ currentTurnId: 'turn-2', currentIterationSpanId: 'span-2', effortLevel: 'medium' }),
        artifact,
        messages: [...seedMessages],
        persistMessage: async (msg: Message) => {
          stored.push(structuredClone(msg));
        },
      } as unknown as RuntimeContext;
      const ca = new ContextAssembly(runtime);
      return { artifact, runtime, ca, stored };
    }

    it('unfixed PPTX placeholder after bounded repair settles foreground as error without task_complete notice', async () => {
      const deckPath = join(workspace, 'office-sales.pptx');
      await writeDeck(deckPath, '[TODO]');
      const promptMsg: Message = {
        id: randomUUID(),
        role: 'user',
        content: 'Turn office-sales.xlsx into a finished PowerPoint sales summary and save it as office-sales.pptx',
        timestamp: Date.now() - 50,
      };
      const bashCall: ToolCall = { id: 'bash-pptx-1', name: 'Bash', arguments: { command: 'node gen-sales-pptx.cjs' } };
      const callMsg = assistantMessage('', [bashCall]);
      const resultMsg = toolMessage([{
        toolCallId: bashCall.id,
        success: true,
        output: deckPath,
        metadata: {
          outputPath: deckPath,
          artifacts: [{
            artifactId: 'art-pptx-1',
            kind: 'document',
            role: 'deliverable',
            sourceTool: 'Bash',
            createdAt: new Date().toISOString(),
            name: 'office-sales.pptx',
            path: deckPath,
          }],
        },
      }]);
      const { artifact, runtime, ca, stored } = createAssembly([promptMsg, callMsg, resultMsg]);
      const claim = 'I saved the finished PowerPoint sales summary as [office-sales.pptx](office-sales.pptx).';

      const firstGate = await applyDeliverableCloseGates({
        workingDirectory: workspace,
        messages: runtime.messages,
        finalText: claim,
        diskRepairsUsed: 0,
        visualRepairsUsed: 0,
        artifact,
        deps: { libreOfficeAvailable: () => false },
      });
      expect(firstGate.action).toBe('repair');

      const exhaustedGate = await applyDeliverableCloseGates({
        workingDirectory: workspace,
        messages: runtime.messages,
        finalText: claim,
        diskRepairsUsed: 1,
        visualRepairsUsed: 0,
        artifact,
        deps: { libreOfficeAvailable: () => false },
      });
      expect(exhaustedGate.action).toBe('pass');
      if (exhaustedGate.action !== 'pass') return;
      expect(exhaustedGate.content).toContain('⚠️ 交付物核对说明');

      await ca.addAndPersistMessage(assistantMessage(exhaustedGate.content));
      messages = [promptMsg, callMsg, resultMsg, ...stored];
      const reply = stored.at(-1)?.content;
      expect(reply).toContain('office-sales.pptx（正文仍有未替换的占位符：第 1 页：「[TODO]」）');
      expect(reply).not.toContain('I saved the finished PowerPoint sales summary');
      expect(reply).toMatch(/^交付尚未完成/);

      expect(resolveRunTerminalConclusion(messages)).toEqual({
        status: 'error',
        code: 'delivery_failure',
        detail: 'deliverable_incomplete',
      });

      await persistTerminal();
      expect(terminalUpdateStatus()).toBe('error');
      expect(notificationService.getRecentNotifications().filter((entry) => entry.sessionId === sessionId)).toEqual([]);
    });

    it('unfixed PPTX placeholder in moved-to-background and delegated meta helper runs settles as failed/task_error', async () => {
      const deckPath = join(workspace, 'office-sales.pptx');
      await writeDeck(deckPath, '[TODO]');
      const delegatedPrompt: Message = {
        id: randomUUID(),
        role: 'user',
        isMeta: true,
        content: 'Generate office-sales.pptx',
        timestamp: Date.now() - 50,
        metadata: { relayedInput: { source: 'delegated-task', taskId: 'task-pptx-1', title: 'Sales deck' } },
      };
      const writeCall: ToolCall = { id: 'write-pptx-1', name: 'Write', arguments: { file_path: deckPath } };
      const callMsg: Message = { ...assistantMessage('', [writeCall]), isMeta: true };
      const resultMsg: Message = {
        ...toolMessage([{ toolCallId: writeCall.id, success: true, output: 'ok', metadata: { outputPath: deckPath } }]),
        isMeta: true,
      };
      const { artifact, runtime, ca } = createAssembly([delegatedPrompt, callMsg, resultMsg], { historyVisibility: 'meta' });
      const claim = 'Saved [office-sales.pptx](office-sales.pptx).';

      const exhaustedGate = await applyDeliverableCloseGates({
        workingDirectory: workspace,
        messages: runtime.messages,
        finalText: claim,
        diskRepairsUsed: 1,
        visualRepairsUsed: 0,
        artifact,
        deps: { libreOfficeAvailable: () => false },
      });
      expect(exhaustedGate.action).toBe('pass');
      if (exhaustedGate.action !== 'pass') return;
      await ca.addAndPersistMessage(assistantMessage(exhaustedGate.content));

      const helperOrchestrator = { getMessages: () => runtime.messages } as unknown as AgentOrchestrator;
      const completion = resolveBackgroundRunCompletion(helperOrchestrator, new Set(), workspace, sessionId);
      expect(completion.type).toBe('task_error');
      expect(completion.data).toMatchObject({
        verdict: 'deliverable_incomplete',
        rawDetail: expect.stringContaining('⚠️ 交付物核对说明'),
      });

      const fgUser = userMessage('Generate office-sales.pptx');
      const fgFinal = { ...runtime.messages[runtime.messages.length - 1], isMeta: undefined };
      messages = [fgUser, fgFinal];
      await settleMovedToBackground();
      expect(terminalUpdateStatus()).toBe('error');
      expect(background.getAllTasks().find((item) => item.sessionId === sessionId)?.status).toBe('failed');
      expect(await terminalNotificationType()).toBe('task_failed');
    });

    it('fixed PPTX after repair and user-approved placeholder write exemption both settle as completed', async () => {
      const deckPath = join(workspace, 'office-sales.pptx');
      await writeDeck(deckPath, 'East 1250, West 750, total 2000');
      const promptMsg = userMessage('Turn office-sales.xlsx into office-sales.pptx');
      const bashCall: ToolCall = { id: 'bash-pptx-ok', name: 'Bash', arguments: { command: 'node gen.cjs' } };
      const { artifact, runtime, ca, stored } = createAssembly([
        promptMsg,
        assistantMessage('', [bashCall]),
        toolMessage([{ toolCallId: bashCall.id, success: true, output: deckPath, metadata: { outputPath: deckPath } }]),
      ]);
      const fixedGate = await applyDeliverableCloseGates({
        workingDirectory: workspace,
        messages: runtime.messages,
        finalText: 'Saved [office-sales.pptx](office-sales.pptx).',
        diskRepairsUsed: 1,
        visualRepairsUsed: 0,
        artifact,
        deps: { libreOfficeAvailable: () => false },
      });
      expect(fixedGate.action).toBe('pass');
      if (fixedGate.action !== 'pass') return;
      await ca.addAndPersistMessage(assistantMessage(fixedGate.content));
      expect(stored.at(-1)?.content).toBe('Saved [office-sales.pptx](office-sales.pptx).');
      messages = [...runtime.messages.slice(0, 3), ...stored];
      await persistTerminal();
      expect(terminalUpdateStatus()).toBe('completed');
      expect(await terminalNotificationType()).toBe('task_complete');

      updateSession.mockClear();
      notificationService.clearRecentNotifications();
      const weeklyPath = join(workspace, '本周周报.md');
      await writeFile(weeklyPath, '# 本周周报\n\n## 下周计划\n\n待补充\n');
      const weeklyUser = userMessage('整理为 本周周报.md，下周计划标上 待补充');
      const approvedWrite: ToolCall = { id: 'write-weekly', name: 'Write', arguments: { file_path: weeklyPath } };
      const exemptEnv = createAssembly([
        weeklyUser,
        assistantMessage('', [approvedWrite]),
        toolMessage([{
          toolCallId: approvedWrite.id,
          success: true,
          output: 'ok',
          metadata: { outputPath: weeklyPath, userApproved: true },
        }]),
      ]);
      const exemptGate = await applyDeliverableCloseGates({
        workingDirectory: workspace,
        messages: exemptEnv.runtime.messages,
        finalText: '已生成 `本周周报.md`，请查收。',
        diskRepairsUsed: 0,
        visualRepairsUsed: 0,
        artifact: exemptEnv.artifact,
        deps: { libreOfficeAvailable: () => false },
      });
      expect(exemptGate.action).toBe('pass');
      if (exemptGate.action !== 'pass') return;
      expect(exemptGate.content).toContain('⚠️ 交付物核对说明');
      await exemptEnv.ca.addAndPersistMessage(assistantMessage(exemptGate.content));
      expect(exemptEnv.stored.at(-1)?.content).toContain('已生成 `本周周报.md`，请查收。');
      messages = [...exemptEnv.runtime.messages.slice(0, 3), ...exemptEnv.stored];
      await persistTerminal();
      expect(terminalUpdateStatus()).toBe('completed');
    });
  });
});

describe('foreground Bash checks after removal', () => {
  function afterRemoval(rm: string, check: string, error = 'No such file or directory') {
    return resolveRunTerminalConclusion([
      userMessage('删除两个缓存文件'),
      assistantMessage('', [{ id: 'remove', name: 'Bash', arguments: { command: `${rm} /tmp/a.tmp ~/Neo-dev/b.tmp` } }]),
      toolMessage([{ toolCallId: 'remove', success: true, output: '' }]),
      assistantMessage('', [{ id: 'check', name: 'Bash', arguments: { command: check } }]),
      toolMessage([{ toolCallId: 'check', success: false, error, metadata: { code: 'COMMAND_FAILED' } }]),
      assistantMessage('两个缓存文件已删除。'),
    ]);
  }

  it.each(['rm', 'rm -v'].flatMap((rm) => [
      'ls -la /tmp/a.tmp ~/Neo-dev/b.tmp 2>&1',
      'test -e ~/Neo-dev/b.tmp',
      '[ -e ~/Neo-dev/b.tmp ]',
      'stat -f %N ~/Neo-dev/b.tmp',
    ].map((probe) => [rm, probe] as const)))('completes after %s then failed %s', (rm, probe) => {
    expect(afterRemoval(rm, probe).status).toBe('completed');
  });

  it.each(['test -e /tmp/a.tmp', '[ -e ~/Neo-dev/b.tmp ]'])('accepts a silent false result from %s', (probe) => {
    expect(afterRemoval('rm', probe, 'Command failed with exit code 1').status).toBe('completed');
  });

  it.each(['cp missing.txt archive/', 'ls -la $HOME/Neo-dev/b.tmp', 'stat ~/Neo-dev/b.tmp'])(
    'keeps command_failed for unproven %s', (command) => {
      expect(afterRemoval('rm', command)).toMatchObject({ status: 'error', detail: 'command_failed' });
    },
  );

  it.each([
    ['python gen.py', 'test -f out/report.pdf', 'Command failed with exit code 1'],
    ['rm /tmp/a.tmp', 'test -e /tmp/other.tmp', 'Command failed with exit code 1'],
    ['rm /tmp/a.tmp', 'test -e /tmp/a.tmp', 'Command failed with exit code 2'],
    ['rm /tmp/a.tmp', 'ls /tmp/a.tmp', 'Permission denied'],
    ['rm /tmp/a.tmp', 'ls /tmp/a.tmp; cat /tmp/a.tmp', 'No such file or directory'],
  ])('retains command_failed after %s then %s (%s)', (command, check, error) => {
    expect(resolveRunTerminalConclusion([
      userMessage('检查文件'),
      assistantMessage('', [{ id: 'first', name: 'Bash', arguments: { command } }]),
      toolMessage([{ toolCallId: 'first', success: true }]),
      assistantMessage('', [{ id: 'check', name: 'Bash', arguments: { command: check } }]),
      toolMessage([{ toolCallId: 'check', success: false, error, metadata: { code: 'COMMAND_FAILED' } }]),
      assistantMessage('__NEO_TASK_OUTCOME__{"status":"done"}\n已完成。'),
    ])).toMatchObject({ status: 'error', detail: 'command_failed' });
  });

  it('keeps command_failed without earlier progress', () => {
    expect(resolveRunTerminalConclusion(failedShellMessages())).toMatchObject({ status: 'error', detail: 'command_failed' });
  });
});

describe('a desktop scroll that moved nothing', () => {
  function runEndingIn(kind: 'scroll' | 'click', errorKind: string, earlierClickFailed = false) {
    const act = (id: string, mutationKind: string): ToolCall => ({
      id, name: 'computer_use', arguments: { operation: 'act', stateId: 'cua_1', mutation: { kind: mutationKind } },
    });
    const failed = (toolCallId: string, failedKind: string): ToolResult => ({
      toolCallId, success: false, error: 'not done',
      metadata: {
        code: 'CUA_ACTION_FAILED',
        computerUseActionResultV1: {
          version: 1,
          delivery: failedKind === 'provider_error' ? 'rejected' : 'confirmed',
          overall: 'failed',
          error: { kind: failedKind, message: 'not done' },
        },
      },
    });
    return resolveRunTerminalConclusion([
      userMessage('Who owns the Friday delivery?'),
      ...(earlierClickFailed ? [assistantMessage('', [act('first', 'click')]), toolMessage([failed('first', 'verification_failed')])] : []),
      assistantMessage('', [act('last', kind)]),
      toolMessage([failed('last', errorKind)]),
      assistantMessage('The whole list fits on screen and has no Friday delivery.'),
    ]);
  }

  it('does not void the answer', () => {
    expect(runEndingIn('scroll', 'scroll_unchanged')).toEqual({ status: 'completed' });
  });

  it.each([
    ['a scroll that moved without bringing in the expected text', 'scroll', 'verification_failed', false],
    ['a refused scroll', 'scroll', 'provider_error', false],
    ['a failed click', 'click', 'verification_failed', false],
    ['an earlier failed click', 'scroll', 'scroll_unchanged', true],
  ] as const)('still fails the run after %s', (_name, kind, errorKind, earlierClickFailed) => {
    expect(runEndingIn(kind, errorKind, earlierClickFailed)).toMatchObject({ status: 'error', code: 'computer_use_failed' });
  });
});

describe('isStoredRunDelegateHandoff', () => {
  it('returns true when the current run accepted or queued a delegate_task handoff', async () => {
    const delegateCall: ToolCall = { id: 'd1', name: 'delegate_task', arguments: { short_name: '园艺录入' } };
    const spy = vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValueOnce([
      userMessage('完善文稿'),
      assistantMessage('我先把这项任务交给后台执行。', [delegateCall]),
      toolMessage([{
        toolCallId: 'd1',
        success: true,
        output: '已交给后台任务处理。',
        metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'bg-1' }] } },
      }]),
    ]);
    try {
      await expect(isStoredRunDelegateHandoff('session-handoff-1')).resolves.toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('returns false on normal completed replies or a subsequent background-wake reporting turn', async () => {
    const delegateCall: ToolCall = { id: 'd1', name: 'delegate_task', arguments: { short_name: '园艺录入' } };
    const spy = vi.spyOn(getSessionManager(), 'getMessages')
      .mockResolvedValueOnce([
        userMessage('你好'),
        assistantMessage('你好，有什么可以帮你？'),
      ])
      .mockResolvedValueOnce([
        userMessage('完善文稿'),
        assistantMessage('我先把这项任务交给后台执行。', [delegateCall]),
        toolMessage([{
          toolCallId: 'd1',
          success: true,
          output: '已交给后台任务处理。',
          metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'bg-1' }] } },
        }]),
        {
          id: 'wake-1',
          role: 'user',
          content: '后台任务已完成',
          isMeta: true,
          timestamp: Date.now(),
          metadata: { relayedInput: { source: 'background-wake', taskId: 'bg-1' } },
        },
        assistantMessage('已经在 TextEdit 中录入完成。'),
      ]);
    try {
      await expect(isStoredRunDelegateHandoff('session-normal-1')).resolves.toBe(false);
      await expect(isStoredRunDelegateHandoff('session-wake-1')).resolves.toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('settles completed when a user declines set_role_proactivity in an attended conversation, while preserving real failures and unattended denials', () => {
    const proposeCall: ToolCall = { id: 'rp-1', name: 'set_role_proactivity', arguments: { once_a_day: true } };
    const declinedTurn: Message[] = [
      userMessage('4 idle wakes in the last 7 days (primary source: schedule)\n\nReview these idle wakes.'),
      assistantMessage('', [proposeCall]),
      toolMessage([{
        toolCallId: proposeCall.id,
        success: false,
        error: 'User declined the confirmation card for role "溯真". The confirmation card is now closed and no proactivity or cadence changes were written.',
        metadata: {
          code: 'PERMISSION_DENIED',
          roleId: '溯真',
          changed: false,
          denialSource: 'user',
          executionStarted: false,
          hostReason: { code: HostReasonCode.PermissionDeniedByUser },
        },
      }]),
      assistantMessage('Understood — no changes were made, and your current cadence remains unchanged.'),
    ];

    // Attended user choice to decline the cadence proposal is a clean completion, not a failed background task.
    expect(resolveRunTerminalConclusion(declinedTurn, { attended: true })).toEqual({ status: 'completed' });

    // Unattended run (attended omitted/false) still reports user_denied error.
    expect(resolveRunTerminalConclusion(declinedTurn, { attended: false })).toMatchObject({
      status: 'error',
      code: 'delivery_failure',
      detail: 'user_denied',
    });

    // Real write error on set_role_proactivity still reports write_failed error.
    const failedWriteTurn: Message[] = [
      userMessage('Switch to daily brief.'),
      assistantMessage('', [proposeCall]),
      toolMessage([{
        toolCallId: proposeCall.id,
        success: false,
        error: 'disk full',
        metadata: { code: 'ROLE_PROACTIVITY_WRITE_FAILED' },
      }]),
      assistantMessage('Failed to save proactivity settings.'),
    ];
    expect(resolveRunTerminalConclusion(failedWriteTurn, { attended: true })).toMatchObject({
      status: 'error',
      code: 'delivery_failure',
      detail: 'write_failed',
    });
  });
});
