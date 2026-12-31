import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../src/shared/i18n/sessionTaskClosingCopy';
import { getHeldBackgroundShellCopy } from '../../../src/shared/i18n/heldBackgroundShell';
import type { AgentEvent } from '../../../src/shared/contract';
import type { SessionCommandTask } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  createForegroundWake,
  type ForegroundWakeDependencies,
} from '../../../src/host/services/commandCenter/foregroundWake';
import { WAKE_NOOP_TOOL_NAME } from '../../../src/shared/constants/agent';
import { getSessionCommandCenterBrainContextForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import * as brain from '../../../src/host/app/sessionCommandCenterBrain';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { logger } from '../../../src/host/services/infra/logger';
import { getConfigService } from '../../../src/host/services/core/configService';
import { narrowToolNamesByRunPolicy } from '../../../src/host/tools/runToolPolicy';

// N-FIX-BG-WAKE-TURN-KEEPS-EDIT-WRITE：隐藏唤醒轮（无用户消息）不得携带的写入/生成/派发面
const WAKE_BANNED_TOOL_NAMES = [
  'Edit',
  'Write',
  'DocEdit',
  'docx_generate',
  'excel_generate',
  'ExcelAutomate',
  'mail_draft',
  'schedule_task',
  'delegate_session',
  'delegate_task',
  'spawn_agent',
  // N-FIX-COMMAND-CENTER-SURFACE-NO-SELFWAKE-TOOLS：自唤醒常驻普通聊天前台，隐藏唤醒轮（没人说话）不得替用户再约一次
  'sleep_until',
  'wake_on',
  'wake_on_event',
] as const;

const resolverState = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => resolverState,
}));
// 常量已不导出，经单一真源函数取基块（空白轮次不命中回合级规则）
const SESSION_COMMAND_CENTER_BRAIN_CONTEXT = getSessionCommandCenterBrainContextForPrompt('')[0];
import {
  BACKGROUND_WAKE_DEFER_NOTICE_MS,
  BACKGROUND_WAKE_DEFER_PROGRESS,
  BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS,
  BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS,
  MAX_CONSECUTIVE_WAKES,
} from '../../../src/shared/constants/sessionCommandCenter';

const sendMessage = vi.fn().mockResolvedValue(undefined);
const orchestrator = {
  isProcessing: vi.fn(() => false),
  sendMessage,
};
let agentEventObserver: ((sessionId: string, event: AgentEvent, taskId?: string) => void) | undefined;
let stateChangeListener: ((event: { sessionId: string; data?: unknown }) => void) | undefined;
const manager = {
  getSessionState: vi.fn(() => ({ status: 'idle' })),
  getWaitingQueue: vi.fn((): string[] => []),
  hasActivePrimaryRun: vi.fn(() => false),
  getOrCreateCurrentOrchestrator: vi.fn(() => orchestrator),
  setSessionContext: vi.fn(),
  setWorkingDirectory: vi.fn(),
  on: vi.fn((_event: 'state_change', listener: typeof stateChangeListener) => {
    stateChangeListener = listener;
  }),
  onRunIdle: vi.fn(),
  emitAgentEventForSession: vi.fn(),
  observeAgentEvents: vi.fn((observer: typeof agentEventObserver) => {
    agentEventObserver = observer;
    return () => { agentEventObserver = undefined; };
  }),
};
const wakeLogger = {
  info: vi.fn(),
  warn: vi.fn(),
};
const session = {
  id: 'session-a',
  title: '会话',
  modelConfig: { provider: 'openai', model: 'test' },
  type: 'chat' as const,
  workingDirectory: '/tmp/project',
  createdAt: 1,
  updatedAt: 1,
  messages: [{ id: 'user-1', role: 'user' as const, content: '开始', timestamp: 1 }],
  todos: [],
  messageCount: 1,
};

function task(id = 'task-1'): SessionCommandTask {
  return {
    id,
    sessionId: 'session-a',
    title: '生成报告',
    shortName: '报告',
    laneKey: 'report',
    submissionKey: id,
    prompt: '生成报告',
    workspaceScope: {} as SessionCommandTask['workspaceScope'],
    status: 'completed',
    attempt: 1,
    createdAt: 1,
    updatedAt: 2,
    summary: '报告已生成。',
  };
}

function dependencies(overrides: Partial<ForegroundWakeDependencies> = {}): ForegroundWakeDependencies {
  return {
    getTaskManager: () => manager as unknown as ReturnType<ForegroundWakeDependencies['getTaskManager']>,
    loadSession: vi.fn(async () => session),
    hasQueuedUserInput: vi.fn(() => false),
    isVoiceSession: vi.fn(() => false),
    recordWakeFailureNote: vi.fn(async () => undefined),
    recordWakeDeferredNote: vi.fn(async () => undefined),
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
    logger: wakeLogger,
    ...overrides,
  };
}

function fakeTimer() {
  let now = 0;
  let nextId = 1;
  const scheduledDelays: number[] = [];
  const timers = new Map<number, { dueAt: number; callback: () => void }>();
  return {
    scheduledDelays,
    setTimeout: (callback: () => void, delayMs: number): number => {
      const id = nextId;
      nextId += 1;
      scheduledDelays.push(delayMs);
      timers.set(id, { dueAt: now + delayMs, callback });
      return id;
    },
    clearTimeout: (handle: unknown): void => {
      timers.delete(handle as number);
    },
    advanceBy: (durationMs: number): void => {
      now += durationMs;
      for (const [id, timer] of [...timers.entries()].sort((a, b) => a[1].dueAt - b[1].dueAt)) {
        if (timer.dueAt > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

describe('foreground task-result wake', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendMessage.mockResolvedValue(undefined);
    orchestrator.isProcessing.mockReturnValue(false);
    manager.getSessionState.mockReturnValue({ status: 'idle' });
    manager.getWaitingQueue.mockReturnValue([]);
    manager.hasActivePrimaryRun.mockReturnValue(false);
    manager.getOrCreateCurrentOrchestrator.mockReturnValue(orchestrator);
    agentEventObserver = undefined;
    stateChangeListener = undefined;
  });

  it('keeps the full file request visible when only one background result arrives', async () => {
    const deps = dependencies();
    vi.mocked(deps.loadSession).mockResolvedValue({ ...session, messages: [{ ...session.messages[0], content: '制作 cover.png 和 movie.mp4、game.html' }] });
    await createForegroundWake(deps)({ ...task(), resultText: 'cover.png' }, 'completed');
    expect(sendMessage.mock.calls[0][0]).toContain('movie.mp4');
    expect(sendMessage.mock.calls[0][0]).toContain('game.html');
  });

  it('reports three PPT images with spaces before a single foreground style choice', async () => {
    const directory = '/tmp/Q3 report';
    const resultText = ['corporate', 'minimal', 'bold-editorial'].map(theme =>
      `![${theme}](<${directory}/theme-samples/${theme}.png>)`).join('\n\n');
    await createForegroundWake(dependencies())({
      ...task(), resultText, options: { mode: 'normal', pptSample: { stage: 'preview', directory } },
    }, 'completed');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [prompt, , options] = sendMessage.mock.calls[0];
    expect(prompt).toContain(resultText);
    expect(prompt).toContain('AskUserQuestion once');
    expect(prompt).toContain('After the user answers, call no more tools.');
    expect(prompt).toContain('[用 <theme> 合成整套 PPT](!send)');
    expect(options.allowedToolNames).toContain('AskUserQuestion');
    expect(options.allowedToolNames).not.toContain('delegate_task');
  });

  it('does not let the wake claim a composed PPT the host cannot find', async () => {
    const directory = '/tmp/Q3 report missing';
    await createForegroundWake(dependencies())({
      ...task(), resultText: `[PPTX](<${directory}/deck.pptx>)`, options: { mode: 'normal', pptSample: { stage: 'compose', directory, theme: 'minimal' } },
    }, 'completed');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [prompt] = sendMessage.mock.calls[0];
    expect(prompt).toContain(`The host found no deck written by this task at <${directory}/Q3 report missing.pptx>.`);
    expect(prompt).toContain("In the user's language, say that the minimal deck was not delivered this time.");
    expect(prompt).toContain('Do not describe slides, figures or files');
  });

  it.each(['completed', 'failed'] as const)('wakes for %s with hidden input, a read-only tool face and no foreground brain block', async (status) => {
    const wake = createForegroundWake(dependencies());

    await wake(task(), status);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [prompt, attachments, options] = sendMessage.mock.calls[0];
    expect(prompt).toContain(status === 'completed' ? '已完成' : '已失败');
    expect(prompt).toContain('报告已生成');
    expect(attachments).toBeUndefined();
    expect(options).toMatchObject({
      mode: 'normal',
      inputHistoryVisibility: 'meta',
      runRegistration: 'auxiliary',
      maxIterations: 8,
    });
    expect(options.historyVisibility).toBeUndefined();
    // N-FIX-BG-WAKE-TURN-KEEPS-EDIT-WRITE：无用户消息的唤醒轮是正向白名单——前台基面自带的
    // Write/Edit（以及任何未来按 prompt 进面的写入/生成/派发工具）必须被滤掉
    for (const banned of WAKE_BANNED_TOOL_NAMES) {
      expect(options.allowedToolNames).not.toContain(banned);
    }
    for (const allowed of ['Read', 'Glob', 'Grep', 'ListDirectory', 'task_status', 'cancel_task', 'steer_task', 'AskUserQuestion', WAKE_NOOP_TOOL_NAME]) {
      expect(options.allowedToolNames).toContain(allowed);
    }
    expect(options.turnSystemContext?.join('\n')).toContain('<background_task_hidden_wake>');
    expect(options.turnSystemContext?.join('\n')).toContain(`只调用 ${WAKE_NOOP_TOOL_NAME}`);
    // 前台 brain 块（教模型 Edit/Write/delegate_task）不再进唤醒轮，契约与只读工具面一致
    expect(options.turnSystemContext).not.toContain(SESSION_COMMAND_CENTER_BRAIN_CONTEXT);
    expect(options.turnSystemContext?.join('\n')).not.toContain('<session_command_center>');
    expect(options.turnSystemContext?.join('\n')).not.toContain('Edit 或 Write');
    expect(options.turnSystemContext?.join('\n')).toContain('Read/Grep/ListDirectory');
    expect(manager.setSessionContext).toHaveBeenCalledWith('session-a', session.messages);
  });

  it('logs bg-return with eight steps when the wake dispatcher hands back a result', async () => {
    const stderr = vi.spyOn(console, 'error');
    try {
      await createForegroundWake(dependencies())(task(), 'completed');

      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(
        'INFO [ForegroundBrainBudget] Foreground brain budget rule=bg-return cap=8 maxIterations=8',
      ));
    } finally {
      stderr.mockRestore();
    }
  });

  // 正常前台轮的工具面必须原样：点名 docx/xlsx 的 prompt 仍拿到 Edit/Write/生成工具；
  // 同一套带写入工具的面喂进唤醒轮（模拟未来调用方把 prompt 传进 brain）只剩白名单。
  it('keeps office-deliverable foreground turns unchanged while the wake face filters their write tools', async () => {
    const officePrompt = 'write report.docx and summary.xlsx for me';
    const foreground = brain.withSessionCommandCenterBrain({ mode: 'normal' }, officePrompt);
    for (const name of ['Edit', 'Write', 'docx_generate', 'excel_generate', 'DocEdit', 'sleep_until', 'wake_on', 'wake_on_event']) {
      expect(foreground.allowedToolNames).toContain(name);
    }

    const buildBrain = vi.spyOn(brain, 'withSessionCommandCenterBrain').mockReturnValueOnce(foreground);
    try {
      await createForegroundWake(dependencies())(task(), 'completed');
      const allowed = sendMessage.mock.calls[0][2].allowedToolNames;
      for (const banned of WAKE_BANNED_TOOL_NAMES) {
        expect(allowed).not.toContain(banned);
      }
      expect(allowed).toContain('Read');
      expect(allowed).toContain(WAKE_NOOP_TOOL_NAME);
      expect(sendMessage.mock.calls[0][2].turnSystemContext).not.toContain(SESSION_COMMAND_CENTER_BRAIN_CONTEXT);
    } finally {
      buildBrain.mockRestore();
    }
  });

  // 注册表侧注入：给前台基面塞一个带 allowInTextForeground 的写入工具，正常前台轮拿得到、唤醒轮必须滤掉
  it('filters a write tool injected into the foreground registry base set', async () => {
    const registry = getProtocolRegistry();
    registry.register({
      name: 'wake_write_probe',
      description: 'synthetic write tool used only by this test',
      inputSchema: { type: 'object', properties: {}, required: [] },
      outputSchema: { type: 'string' },
      category: 'fs',
      permissionLevel: 'write',
      readOnly: false,
      allowInTextForeground: true,
    }, () => Promise.reject(new Error('probe tool never executes')));
    try {
      const foreground = brain.withSessionCommandCenterBrain({ mode: 'normal' }, '');
      expect(foreground.allowedToolNames).toContain('wake_write_probe');
      await createForegroundWake(dependencies())(task(), 'completed');
      expect(sendMessage.mock.calls[0][2].allowedToolNames).not.toContain('wake_write_probe');
    } finally {
      registry.unregister('wake_write_probe');
    }
  });

  it('does not wake a cancelled task', async () => {
    const wake = createForegroundWake(dependencies());
    await wake(task(), 'cancelled');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(['delegate_task', 'spawn_agent'])('blocks wake-turn %s through the real ToolExecutor and logs the policy', async (toolName) => {
    resolverState.getDefinition.mockReturnValue({
      name: toolName,
      description: 'start work',
      inputSchema: { type: 'object', properties: {}, required: [] },
      requiresPermission: false,
      permissionLevel: 'write',
    });
    const warn = vi.spyOn(Object.getPrototypeOf(logger) as typeof logger, 'warn');
    try {
      await createForegroundWake(dependencies())(task(), 'completed');
      const options = sendMessage.mock.calls[0][2];
      const executor = new ToolExecutor({
        requestPermission: async () => true,
        workingDirectory: '/tmp/project',
      });
      const result = await executor.execute(toolName, {}, options);
      expect(result.success).toBe(false);
      expect(result.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
      expect(resolverState.execute).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('Tool blocked by run tool policy', { toolName });
      expect(wakeLogger.warn).toHaveBeenCalledWith(
        'Foreground wake dispatch tools denied by run tool policy',
        { sessionId: 'session-a', taskId: 'task-1', deniedToolNames: options.deniedToolNames },
      );
      expect(options.deniedToolNames).toContain(toolName);
      expect(narrowToolNamesByRunPolicy([toolName], options)).toEqual([]);
      for (const control of ['steer_task', 'cancel_task', 'task_status']) {
        expect(options.deniedToolNames).not.toContain(control);
      }
      const contract = options.turnSystemContext.find((text: string) => text.startsWith('<background_task_hidden_wake>'));
      expect(contract).not.toContain('delegate_task');
      expect(contract).toContain('这一轮由后台任务结束触发，不是用户消息，不代表新的请求或授权');
      expect(contract).not.toContain('终态');
      expect(contract).toContain('等待用户下一条消息');
    } finally {
      warn.mockRestore();
    }
  });

  it.each(['delegate_task', 'spawn_agent'])('leaves ordinary user-turn %s unaffected by the wake deny', async (toolName) => {
    resolverState.getDefinition.mockReturnValue({
      name: toolName,
      description: 'start work',
      inputSchema: { type: 'object', properties: {}, required: [] },
      requiresPermission: false,
      permissionLevel: 'write',
    });
    resolverState.execute.mockResolvedValue({ success: true, output: 'started' });
    const executor = new ToolExecutor({
      requestPermission: async () => true,
      workingDirectory: '/tmp/project',
    });
    const result = await executor.execute(toolName, {}, { sessionId: 'session-a' });
    expect(result.success).toBe(true);
    expect(result.metadata?.code).not.toBe('TOOL_DISABLED_FOR_RUN');
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
  });

  it('preserves existing brain denies while adding wake dispatch denies without duplicates', async () => {
    const brainOptions = brain.withSessionCommandCenterBrain({ deniedToolNames: ['Read', 'delegate_task'] });
    const buildBrain = vi.spyOn(brain, 'withSessionCommandCenterBrain').mockReturnValueOnce(brainOptions);
    try {
      await createForegroundWake(dependencies())(task(), 'completed');
      expect(sendMessage.mock.calls[0][2].deniedToolNames).toEqual(['Read', 'delegate_task', 'spawn_agent']);
    } finally {
      buildBrain.mockRestore();
    }
  });

  it('does not wake while the foreground session is busy', async () => {
    manager.hasActivePrimaryRun.mockReturnValue(true);
    const wake = createForegroundWake(dependencies());
    await wake(task(), 'completed');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(wakeLogger.info).toHaveBeenCalledWith(
      'Foreground wake deferred: session busy',
      expect.objectContaining({ sessionId: 'session-a' }),
    );
  });

  it('keeps real foreground tool progress while a wake is deferred, and rewrites only plain thinking', async () => {
    manager.hasActivePrimaryRun.mockReturnValue(true);
    const clock = fakeTimer();
    const wake = createForegroundWake(dependencies({
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    }));
    await wake(task(), 'completed');

    manager.emitAgentEventForSession.mockClear();
    agentEventObserver?.('session-a', {
      type: 'task_progress',
      data: {
        turnId: 'turn-foreground',
        phase: 'tool_running',
        step: '执行命令',
        tool: 'Bash',
        toolIndex: 1,
        toolTotal: 3,
        progress: 40,
      },
    });
    expect(manager.emitAgentEventForSession).not.toHaveBeenCalled();

    agentEventObserver?.('session-a', {
      type: 'task_progress',
      data: { turnId: 'turn-foreground', phase: 'thinking', step: '分析请求中...' },
    });
    expect(manager.emitAgentEventForSession).toHaveBeenCalledTimes(1);
    expect(manager.emitAgentEventForSession).toHaveBeenCalledWith('session-a', {
      type: 'task_progress',
      data: { turnId: 'turn-foreground', phase: 'thinking', step: BACKGROUND_WAKE_DEFER_PROGRESS.completed },
    });
  });

  it('emits deferred status immediately and one visible note at the cap', async () => {
    manager.hasActivePrimaryRun.mockReturnValue(true);
    const clock = fakeTimer();
    const recordWakeDeferredNote = vi.fn(async (_sessionId: string, _content: string, _detail: { taskId: string; outcome: 'completed' | 'failed'; title?: string }) => undefined);
    const visibleTitle = '运行 sleep 40 并输出 X';
    const internalShortName = 'slee';
    const wake = createForegroundWake(dependencies({
      recordWakeDeferredNote,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    }));

    await wake({ ...task(), title: visibleTitle, shortName: internalShortName }, 'completed');

    expect(manager.emitAgentEventForSession).toHaveBeenCalledWith('session-a', {
      type: 'task_progress',
      data: expect.objectContaining({
        phase: 'thinking',
        step: BACKGROUND_WAKE_DEFER_PROGRESS.completed,
      }),
    });
    expect(clock.scheduledDelays).toEqual([BACKGROUND_WAKE_DEFER_NOTICE_MS]);
    expect(clock.scheduledDelays[0]).toBeLessThanOrEqual(BACKGROUND_WAKE_DEFER_NOTICE_MS);
    expect(recordWakeDeferredNote).not.toHaveBeenCalled();

    manager.emitAgentEventForSession.mockClear();
    agentEventObserver?.('session-a', {
      type: 'task_progress',
      data: { turnId: 'turn-foreground', phase: 'thinking', step: '分析请求中...' },
    });
    expect(manager.emitAgentEventForSession).toHaveBeenCalledWith('session-a', {
      type: 'task_progress',
      data: {
        turnId: 'turn-foreground',
        phase: 'thinking',
        step: '后台任务已完成，等待汇报',
      },
    });

    clock.advanceBy(BACKGROUND_WAKE_DEFER_NOTICE_MS - 1);
    expect(recordWakeDeferredNote).not.toHaveBeenCalled();
    clock.advanceBy(1);
    expect(recordWakeDeferredNote).toHaveBeenCalledTimes(1);
    expect(recordWakeDeferredNote).toHaveBeenCalledWith(
      'session-a',
      `后台任务「${visibleTitle}」已完成，结果见上方的任务结果；当前步骤结束后，我会继续汇报。`,
      { taskId: 'task-1', outcome: 'completed', title: visibleTitle },
    );
    expect(recordWakeDeferredNote.mock.calls[0]?.[1]).not.toContain(`「${internalShortName}」`);
    manager.hasActivePrimaryRun.mockReturnValue(false);
    stateChangeListener?.({ sessionId: 'session-a', data: { status: 'idle' } });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    clock.advanceBy(BACKGROUND_WAKE_DEFER_NOTICE_MS);
    expect(recordWakeDeferredNote).toHaveBeenCalledTimes(1);
  });

  it('clears a superseded task timer and surfaces only the latest failed result', async () => {
    manager.hasActivePrimaryRun.mockReturnValue(true);
    const clock = fakeTimer();
    const recordWakeDeferredNote = vi.fn(async () => undefined);
    const wake = createForegroundWake(dependencies({
      recordWakeDeferredNote,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    }));

    await wake(task('task-old'), 'completed');
    await wake({ ...task('task-new'), shortName: '新任务' }, 'failed');
    clock.advanceBy(BACKGROUND_WAKE_DEFER_NOTICE_MS);

    expect(recordWakeDeferredNote).toHaveBeenCalledTimes(1);
    expect(recordWakeDeferredNote).toHaveBeenCalledWith(
      'session-a',
      expect.stringContaining('「生成报告」已失败'),
      { taskId: 'task-new', outcome: 'failed', title: '生成报告' },
    );
    expect(manager.emitAgentEventForSession).toHaveBeenLastCalledWith(
      'session-a',
      expect.objectContaining({
        type: 'task_progress',
        data: expect.objectContaining({ step: BACKGROUND_WAKE_DEFER_PROGRESS.failed }),
      }),
    );
  });

  it('does not wake a live voice session', async () => {
    const wake = createForegroundWake(dependencies({ isVoiceSession: () => true }));
    await wake(task(), 'completed');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(wakeLogger.info).toHaveBeenCalledWith(
      'Foreground wake skipped: voice session',
      expect.objectContaining({ sessionId: 'session-a' }),
    );
  });

  it('does not wake when a durable user input is queued', async () => {
    const wake = createForegroundWake(dependencies({ hasQueuedUserInput: () => true }));
    await wake(task(), 'completed');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('re-checks queued user input on a timer and wakes once the queue clears', async () => {
    const clock = fakeTimer();
    let queuedInput = true;
    const wake = createForegroundWake(dependencies({
      hasQueuedUserInput: () => queuedInput,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    }));
    await wake(task(), 'completed');
    for (let tick = 1; tick < BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS; tick += 1) {
      clock.advanceBy(BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS);
    }
    expect(sendMessage).not.toHaveBeenCalled();
    queuedInput = false;
    clock.advanceBy(BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it('stops re-checking queued user input at the cap and leaves a distinct warning', async () => {
    const clock = fakeTimer();
    const wake = createForegroundWake(dependencies({
      hasQueuedUserInput: () => true,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    }));
    await wake(task(), 'completed');
    for (let tick = 0; tick < BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS; tick += 1) {
      clock.advanceBy(BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS);
    }
    expect(wakeLogger.warn).toHaveBeenCalledWith(
      'Foreground wake waiting: queued user input still pending after rechecks',
      expect.objectContaining({ reason: 'queued_input_recheck_exhausted', attempts: BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_MAX_ATTEMPTS }),
    );
    const scheduled = clock.scheduledDelays.length;
    clock.advanceBy(BACKGROUND_WAKE_QUEUED_INPUT_RECHECK_INTERVAL_MS * 5);
    expect(clock.scheduledDelays).toHaveLength(scheduled);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('caps consecutive hidden wakes until a new visible user message arrives', async () => {
    const wake = createForegroundWake(dependencies());
    for (let index = 0; index < MAX_CONSECUTIVE_WAKES + 1; index += 1) {
      await wake(task(`task-${index}`), 'completed');
    }

    expect(sendMessage).toHaveBeenCalledTimes(MAX_CONSECUTIVE_WAKES);
    expect(wakeLogger.warn).toHaveBeenCalledWith(
      'Foreground wake skipped: consecutive wake limit reached',
      expect.objectContaining({ consecutive: MAX_CONSECUTIVE_WAKES }),
    );
  });

  it('swallows a failed wake turn, logs the cause and records a plain-language note', async () => {
    sendMessage.mockRejectedValueOnce(new Error('model unavailable'));
    const recordWakeFailureNote = vi.fn(async () => undefined);
    const noted = createForegroundWake(dependencies({ recordWakeFailureNote }));
    await expect(noted(task(), 'completed')).resolves.toBeUndefined();
    expect(wakeLogger.warn).toHaveBeenCalledWith(
      'Foreground wake failed: wake turn failed',
      expect.objectContaining({ message: 'model unavailable' }),
    );
    expect(recordWakeFailureNote).toHaveBeenCalledWith(
      'session-a',
      expect.stringContaining('任务结果'),
      { taskId: 'task-1', reason: 'turn_error', title: '报告' },
    );
  });

  it('logs owner-missing wake failures under a distinct reason', async () => {
    sendMessage.mockRejectedValueOnce(new Error('Durable Run run-1 has no live owner lease'));
    await createForegroundWake(dependencies())(task(), 'completed');
    expect(wakeLogger.warn).toHaveBeenCalledWith(
      'Foreground wake failed: owner missing',
      expect.objectContaining({
        taskId: 'task-1',
        message: 'Durable Run run-1 has no live owner lease',
      }),
    );
  });

  it('records the note once when the wake turn resolves after capturing a terminal RUN_FAILED error', async () => {
    sendMessage.mockImplementationOnce(async (_prompt: string, _attachments: unknown, options: { terminalErrorSink?: (data: unknown) => void }) => {
      options.terminalErrorSink?.({ code: 'RUN_FAILED', message: 'model 502 bad gateway' });
    });
    const recordWakeFailureNote = vi.fn(async () => undefined);
    await createForegroundWake(dependencies({ recordWakeFailureNote }))(task(), 'completed');

    expect(wakeLogger.warn).toHaveBeenCalledTimes(2); // dispatch policy + one failure
    expect(wakeLogger.warn).toHaveBeenCalledWith(
      'Foreground wake failed: wake turn failed',
      expect.objectContaining({ sessionId: 'session-a', taskId: 'task-1', message: 'model 502 bad gateway' }),
    );
    expect(recordWakeFailureNote).toHaveBeenCalledTimes(1);
    expect(recordWakeFailureNote).toHaveBeenCalledWith(
      'session-a',
      expect.stringContaining('任务结果'),
      { taskId: 'task-1', reason: 'turn_error', title: '报告' },
    );
  });

  it('does not record a duplicate note when both terminalErrorSink and a thrown exception occur', async () => {
    sendMessage.mockImplementationOnce(async (_prompt: string, _attachments: unknown, options: { terminalErrorSink?: (data: unknown) => void }) => {
      options.terminalErrorSink?.({ message: 'first captured error' });
      options.terminalErrorSink?.({ message: 'second captured error' });
      throw new Error('rethrown error');
    });
    const recordWakeFailureNote = vi.fn(async () => undefined);
    await createForegroundWake(dependencies({ recordWakeFailureNote }))(task(), 'completed');

    expect(wakeLogger.warn).toHaveBeenCalledTimes(2); // dispatch policy + one failure
    expect(wakeLogger.warn).toHaveBeenCalledWith(
      'Foreground wake failed: wake turn failed',
      expect.objectContaining({ message: 'first captured error' }),
    );
    expect(recordWakeFailureNote).toHaveBeenCalledTimes(1);
  });

  // N-SUBAGENT-INPUT：用户绕过团长直接给任务补过话，收工摘要要带一句让团长汇总时不漏
  it('mentions how many times the user supplemented the task directly', async () => {
    const wake = createForegroundWake(dependencies());
    await wake({ ...task(), userInputCount: 2 }, 'completed');
    expect(sendMessage.mock.calls[0][0]).toContain('期间用户直接给它补了 2 句');

    await wake(task('task-2'), 'completed');
    expect(sendMessage.mock.calls[1][0]).not.toContain('期间用户');
  });

  // N-FIX-WEBFETCH-BLOCK-PRIVATE-NET-FU2：240 字 summary 截断了 SSRF 拒绝提示里的
  // 「改走 Bash curl 审批」整句（FB-577）；唤醒提示改读 1500 封顶的 resultText。
  it('quotes the full model-facing result text in the wake prompt', async () => {
    const hint = 'use a Bash curl command instead — it asks the user for approval.';
    // 铺垫恰好 240 字：旧口径（summary 硬切）必然丢句，resultText 必须原样带到
    const conclusion = `${'铺垫。'.repeat(80)}${hint}后续不再赘述。`;
    expect(conclusion.slice(0, 240)).not.toContain(hint);

    const wake = createForegroundWake(dependencies());
    await wake({
      ...task(),
      summary: conclusion.slice(0, 240),
      resultText: conclusion,
    }, 'failed');
    const prompt = sendMessage.mock.calls[0][0] as string;
    expect(prompt).toContain('已失败');
    expect(prompt).toContain(conclusion);
    expect(prompt).toContain(hint);
  });

  it.each(['zh', 'en'] as const)('tells the wake turn not to relay an unexecuted task as done (%s lead), and only then', async (locale) => {
    const wake = createForegroundWake(dependencies());
    await wake({ ...task(), resultText: `${SESSION_TASK_UNVERIFIED_REPORT_LEAD[locale]}\n\n脚本已运行，共移动 3 个文件。` }, 'completed');
    await wake(task('task-2'), 'completed');
    expect(sendMessage.mock.calls[0][0]).toContain('汇报时先说明这件事没有真的做，不要转述成已经做了');
    expect(sendMessage.mock.calls[1][0]).not.toContain('没有真的做');
  });

  it('tells the wake turn to name the failed step in the user language without an exit code or English error text', async () => {
    const wake = createForegroundWake(dependencies());
    await wake(task(), 'completed');
    const prompt = sendMessage.mock.calls[0][0] as string;
    expect(prompt).toContain('没有成功时，只说哪一步没做成、下一步怎么做，用用户的语言');
    // 汇总模型看不到子任务里的工具结果，也看不到客户端：不许它自己补「到设置里改权限/加文件夹、
    // 改完再重试」或「换个对话再做」的指路（真跑里无项目文件夹的会话先后被指到这两条，Web 版都办不到）。
    expect(prompt).toContain('结果摘要写明任务在当前对话里做不了时，就照实说做不了，不要再提重试或换一个对话再做');
    expect(prompt).toContain('不要让用户去设置里改权限或添加文件夹来让任务通过（包括链接到设置页、约定改完再重试），除非结果摘要明确写了这一步');
    // 子任务汇报里的文件位置是省略前缀的简写：汇总模型按当前工作目录找不到就回「没找到成品」并让用户重发（真跑两跑复现）。
    expect(prompt).toContain('结果摘要里的文件位置常是省略前缀的简写：核对成品前先按派单时或用户消息里给过的完整路径补全，不要按当前工作目录找不到就下结论');
    expect(prompt).toContain('不要写退出码');
    expect(prompt).toContain('不要照抄英文报错原文');
    expect(prompt).toContain('用户自己写过的命令可以点名');
    expect(prompt).toContain('不要原样引用 agent_ 开头的内部编号');
    expect(prompt).toContain('改动在分支里时只写分支名');
  });

  it.each(['zh', 'en'] as const)('tells the wake turn that the time limit is why the command stopped, whatever the helper wrote (%s)', async (locale) => {
    const limitReport = getHeldBackgroundShellCopy(locale).limitReport;
    async function prompt(overrides: Partial<SessionCommandTask>) {
      sendMessage.mockClear();
      const content = locale === 'zh' ? '在后台备份项目文件' : 'Back up the project files in the background';
      const wake = createForegroundWake(dependencies({
        loadSession: vi.fn(async () => ({ ...session, messages: [{ id: 'user-1', role: 'user' as const, content, timestamp: 1 }] })),
      }));
      await wake({ ...task(crypto.randomUUID()), resultText: 'It stopped on its own.', ...overrides }, 'failed');
      expect(sendMessage).toHaveBeenCalledOnce();
      return sendMessage.mock.calls[0][0] as string;
    }
    const stopped = await prompt({ commandLimitMs: 1_800_000 });
    expect(stopped).toContain(limitReport);
    expect(stopped.indexOf(limitReport)).toBeGreaterThan(stopped.indexOf('It stopped on its own.'));
    expect(await prompt({ commandLimitMs: 1_800_000, resultDisplayText: 'It stopped on its own.' })).toContain(limitReport);
    expect(await prompt({})).not.toContain(limitReport);
  });

  it('falls back to the 240-char summary when the task has no resultText (legacy shape)', async () => {
    const wake = createForegroundWake(dependencies());
    await wake({ ...task(), summary: 'x'.repeat(240) }, 'completed');
    expect(sendMessage.mock.calls[0][0]).toContain('x'.repeat(240));
  });

  it('NEO-072/NEO-050: keeps delegate_task available on wake when an intermediate check completes with requested deliverables still missing on disk', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-wake-missing-'));
    try {
      const deps = dependencies();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [{ ...session.messages[0], content: '请做一页 16:9 的中文投屏页 reading.pptx。' }],
      });
      await createForegroundWake(deps)({ ...task(), resultText: '环境检查完成：python3 与 python-pptx 均可用。' }, 'completed');
      const [prompt, , options] = sendMessage.mock.calls[0];
      expect(options.allowedToolNames).toContain('delegate_task');
      expect(options.deniedToolNames).not.toContain('delegate_task');
      expect(options.deniedToolNames).toContain('spawn_agent');
      expect(options.allowedToolNames).not.toContain('Write');
      expect(options.turnSystemContext.join('\n')).toContain('reading.pptx');
      expect(prompt).toContain('严禁改写成参数不兼容');
      expect(prompt).toContain('该后台任务已经结束');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('NEO-072: keeps delegate_task denied once requested deliverables exist on disk or when user declined background', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-wake-done-'));
    try {
      fs.writeFileSync(path.join(tempDir, 'reading.pptx'), 'non-empty-pptx');
      const deps = dependencies();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [{ ...session.messages[0], content: '请做一页 16:9 的中文投屏页 reading.pptx。' }],
      });
      await createForegroundWake(deps)({ ...task(), resultText: '已生成 reading.pptx。' }, 'completed');
      const [, , options] = sendMessage.mock.calls[0];
      expect(options.allowedToolNames).not.toContain('delegate_task');
      expect(options.deniedToolNames).toContain('delegate_task');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('I1: treats stale pre-existing deliverables predating the user request as still missing on wake', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-wake-stale-'));
    try {
      const stalePath = path.join(tempDir, 'reading.pptx');
      fs.writeFileSync(stalePath, 'stale-previous-pptx');
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(stalePath, oldTime, oldTime);

      const now = Date.now();
      const deps = dependencies();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [{ ...session.messages[0], content: '请做一页 16:9 的中文投屏页 reading.pptx。', timestamp: now }],
      });
      await createForegroundWake(deps)({ ...task(), createdAt: now + 10, resultText: '环境检查完成。' }, 'completed');
      const [, , options] = sendMessage.mock.calls[0];
      expect(options.allowedToolNames).toContain('delegate_task');
      expect(options.deniedToolNames).not.toContain('delegate_task');
      expect(options.turnSystemContext.join('\n')).toContain('reading.pptx');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('NEO-086: reports missing earlier-turn original deliverables during a multi-turn revision wake', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-wake-revise-'));
    try {
      fs.writeFileSync(path.join(tempDir, 'invite.svg'), '<svg/>');
      fs.writeFileSync(path.join(tempDir, 'invite-v2.svg'), '<svg/>');
      fs.writeFileSync(path.join(tempDir, 'event-v2.html'), '<html/>');
      fs.writeFileSync(path.join(tempDir, 'slides-v2.pptx'), 'pptx');
      const deps = dependencies();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [
          { id: 'u1', role: 'user', content: '请制作 invite.svg、event.html 和 slides.pptx 三件套。', timestamp: 1 },
          { id: 'u2', role: 'user', content: '现在改稿，保留原件不变，另存为 invite-v2.svg、event-v2.html 和 slides-v2.pptx。', timestamp: 2 },
        ],
      });
      await createForegroundWake(deps)({ ...task(), createdAt: 3, resultText: '三件 v2 已完成。' }, 'completed');
      const [prompt] = sendMessage.mock.calls[0];
      expect(prompt).toContain('event.html');
      expect(prompt).toContain('slides.pptx');
      expect(prompt).toContain('Earlier-turn originals missing on disk');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('R2-I4: PPT-05 real foregroundWake omits preserved input deck.pptx from wake checklist and passes deliverable gate', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { runDeliverableDiskCheckGate } = await import('../../../src/host/agent/runtime/deliverableDiskCheck');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-wake-ppt05-'));
    try {
      const turnStart = Date.now() - 20_000;
      const oldTime = new Date(turnStart - 120_000);
      const freshTime = new Date(turnStart + 5_000);
      const deckPath = path.join(tempDir, 'deck.pptx');
      const repairedPath = path.join(tempDir, 'repaired.pptx');
      fs.writeFileSync(deckPath, Buffer.from('PK\x03\x04deck-src'));
      fs.utimesSync(deckPath, oldTime, oldTime);
      fs.writeFileSync(repairedPath, Buffer.from('PK\x03\x04repaired-out'));
      fs.utimesSync(repairedPath, freshTime, freshTime);

      const originalUserRequest = '附件 deck.pptx 背景发白，请修成深蓝底并另存为 repaired.pptx，不要覆盖 deck.pptx。';
      const delegatedInstruction = '修复当前工作目录中的 deck.pptx（3页夜跑赞助提案）。统一为深蓝背景，输出 repaired.pptx 到同一目录。不要覆盖 deck.pptx。';
      const deps = dependencies();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [
          { id: 'u-ppt-05', role: 'user', content: originalUserRequest, timestamp: turnStart },
          {
            id: 'a-delegate',
            role: 'assistant',
            content: '',
            timestamp: turnStart + 1_000,
            toolCalls: [{ id: 'tc-del', name: 'delegate_task', arguments: { title: '修复PPT', prompt: delegatedInstruction } }],
          },
          {
            id: 't-delegate',
            role: 'tool',
            content: '',
            timestamp: turnStart + 1_500,
            toolResults: [{ toolCallId: 'tc-del', success: true, output: 'ok' }],
          },
        ],
      });

      await createForegroundWake(deps)({
        ...task(),
        prompt: delegatedInstruction,
        createdAt: turnStart + 1_500,
        resultText: '已将 3 页背景修复为深蓝，输出 repaired.pptx，未覆盖 deck.pptx。',
        deliverableArtifacts: [
          { artifactId: 'a-repaired', kind: 'document', role: 'deliverable', sourceTool: 'Bash', label: 'repaired.pptx', path: repairedPath },
        ],
      }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [wakePrompt, , options, metadata] = sendMessage.mock.calls[0];
      expect(wakePrompt).not.toContain('Check these filenames from the request: deck.pptx');
      expect(options.deniedToolNames).toContain('delegate_task');

      const gate = await runDeliverableDiskCheckGate({
        workingDirectory: tempDir,
        messages: [
          { id: 'u-ppt-05', role: 'user', content: originalUserRequest, timestamp: turnStart },
          {
            id: 'u-wake',
            role: 'user',
            isMeta: true,
            content: wakePrompt,
            timestamp: turnStart + 10_000,
            metadata,
          },
        ],
        finalText: '已修复完成并另存为 `repaired.pptx`，原文件 `deck.pptx` 未修改。',
        repairsUsed: 0,
      });
      expect(gate.action).toBe('pass');
      expect(gate.missing).toEqual([]);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('R5-I3: read-only validation wake for existing ./guide.html denies delegate_task and does not request creation', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-wake-readonly-'));
    try {
      const guidePath = path.join(tempDir, 'guide.html');
      fs.writeFileSync(guidePath, '<!doctype html><html><body>guide</body></html>');
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(guidePath, oldTime, oldTime);

      const originalUserRequest = '只做验证，不要修改文件。请派后台任务用应用内预览验证工具 validate_html_in_app（先用 ToolSearch 加载）验证当前目录中已有的 ./guide.html，在一次调用中依次执行以下 3 步：1) 等待 500ms；2) 点击 a[href="#steps"]；3) 点击 a[href="#top"]。如实汇报每一步的通过情况。';
      const delegatedInstruction = '只做验证，绝对不要修改任何文件。验证 guide.html 并汇报三步结果。';
      const turnStart = Date.now() - 5_000;
      const deps = dependencies();

      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [
          { id: 'u-ro', role: 'user', content: originalUserRequest, timestamp: turnStart },
          {
            id: 'a-del',
            role: 'assistant',
            content: '',
            timestamp: turnStart + 500,
            toolCalls: [{ id: 'tc-del', name: 'delegate_task', arguments: { title: '验证页面', prompt: delegatedInstruction } }],
          },
          {
            id: 't-del',
            role: 'tool',
            content: '',
            timestamp: turnStart + 1_000,
            toolResults: [{ toolCallId: 'tc-del', success: true, output: 'ok' }],
          },
        ],
      });

      await createForegroundWake(deps)({
        ...task(),
        prompt: delegatedInstruction,
        createdAt: turnStart + 1_000,
        resultText: 'validate_html_in_app 三步全部通过，未修改 guide.html。',
        deliverableArtifacts: [],
      }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [, , options] = sendMessage.mock.calls[0];
      expect(options.deniedToolNames).toContain('delegate_task');
      expect(options.allowedToolNames).not.toContain('delegate_task');
      expect((options.turnSystemContext ?? []).join('\n')).not.toContain('guide.html');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('R6-I2/I3: wake keeps only report.pdf on mixed verification+report and denies delegate_task on negated target', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-wake-r6-'));
    try {
      const guidePath = path.join(tempDir, 'guide.html');
      const gamePath = path.join(tempDir, 'game.html');
      fs.writeFileSync(guidePath, '<!doctype html><html><body>guide</body></html>');
      fs.writeFileSync(gamePath, '<!doctype html><html><body>game</body></html>');
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(guidePath, oldTime, oldTime);

      const turnStart = Date.now() - 5_000;
      const deps = dependencies();

      // Case 1 (R6-I2): mixed verification + report.pdf keeps delegate_task ONLY for report.pdf, not guide.html
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [
          { id: 'u-mix', role: 'user', content: '验证 ./guide.html，不修改原文件，输出测试报告 report.pdf。', timestamp: turnStart },
        ],
      });
      await createForegroundWake(deps)({
        ...task(),
        createdAt: turnStart + 500,
        resultText: '已完成页面检查。',
        deliverableArtifacts: [],
      }, 'completed');
      const [, , mixedOpts] = sendMessage.mock.calls[0];
      expect(mixedOpts.allowedToolNames).toContain('delegate_task');
      expect((mixedOpts.turnSystemContext ?? []).join('\n')).toContain('report.pdf');
      expect((mixedOpts.turnSystemContext ?? []).join('\n')).not.toContain('guide.html');

      // Case 2 (R6-I3): negated target absent.mp4 must NOT trigger continuation when game.html is already produced
      sendMessage.mockClear();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [
          { id: 'u-neg', role: 'user', content: '生成 game.html，不要生成 absent.mp4。', timestamp: turnStart },
        ],
      });
      await createForegroundWake(deps)({
        ...task(),
        createdAt: turnStart + 500,
        resultText: '已生成 game.html。',
        deliverableArtifacts: [
          { artifactId: 'a-g', kind: 'html', role: 'deliverable', sourceTool: 'Write', label: 'game.html', path: gamePath },
        ],
      }, 'completed');
      const [, , negOpts] = sendMessage.mock.calls[0];
      expect(negOpts.deniedToolNames).toContain('delegate_task');
      expect(negOpts.allowedToolNames).not.toContain('delegate_task');
      expect((negOpts.turnSystemContext ?? []).join('\n')).not.toContain('absent.mp4');

      // Case 3 (R7-I3): inline "且不生成其他文件" / "但不要生成其他文件" still keeps ONLY report.pdf on wake
      for (const inlineNeg of [
        '验证 ./guide.html，不修改原文件，输出测试报告 report.pdf 且不生成其他文件。',
        '验证 ./guide.html，不修改原文件，输出 report.pdf 但不要生成其他文件。',
      ]) {
        sendMessage.mockClear();
        vi.mocked(deps.loadSession).mockResolvedValue({
          ...session,
          workingDirectory: tempDir,
          messages: [{ id: 'u-r7i3', role: 'user', content: inlineNeg, timestamp: turnStart }],
        });
        await createForegroundWake(deps)({
          ...task(),
          createdAt: turnStart + 500,
          resultText: '已完成检查。',
          deliverableArtifacts: [],
        }, 'completed');
        const [, , opts] = sendMessage.mock.calls[0];
        expect(opts.allowedToolNames, inlineNeg).toContain('delegate_task');
        expect((opts.turnSystemContext ?? []).join('\n'), inlineNeg).toContain('report.pdf');
        expect((opts.turnSystemContext ?? []).join('\n'), inlineNeg).not.toContain('guide.html');
      }

      // Case 4 (R7-I4): coordinated negated targets exclude BOTH absent.mp4 and draft.pdf on wake
      sendMessage.mockClear();
      vi.mocked(deps.loadSession).mockResolvedValue({
        ...session,
        workingDirectory: tempDir,
        messages: [
          { id: 'u-r7i4', role: 'user', content: '生成 game.html，不要生成 absent.mp4 和 draft.pdf。', timestamp: turnStart },
        ],
      });
      await createForegroundWake(deps)({
        ...task(),
        createdAt: turnStart + 500,
        resultText: '已生成 game.html。',
        deliverableArtifacts: [
          { artifactId: 'a-g', kind: 'html', role: 'deliverable', sourceTool: 'Write', label: 'game.html', path: gamePath },
        ],
      }, 'completed');
      const [, , coordOpts] = sendMessage.mock.calls[0];
      expect(coordOpts.deniedToolNames).toContain('delegate_task');
      expect(coordOpts.allowedToolNames).not.toContain('delegate_task');
      expect((coordOpts.turnSystemContext ?? []).join('\n')).not.toContain('draft.pdf');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('R8-I1/I2/I3/I4: wake keeps affirmative targets across parentheticals/contrasts/quoted names and blocks negated targets', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-wake-r8-'));
    try {
      const guidePath = path.join(tempDir, 'guide.html');
      const gamePath = path.join(tempDir, 'game.html');
      fs.writeFileSync(guidePath, '<!doctype html><html><body>guide</body></html>');
      fs.writeFileSync(gamePath, '<!doctype html><html><body>game</body></html>');
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(guidePath, oldTime, oldTime);

      const turnStart = Date.now() - 5_000;
      const deps = dependencies();

      const runWakeCase = async (
        prompt: string,
        deliveredGame: boolean,
        expectedMissing: readonly string[],
        forbiddenInSys: readonly string[] = [],
      ) => {
        sendMessage.mockClear();
        vi.mocked(deps.loadSession).mockResolvedValue({
          ...session,
          workingDirectory: tempDir,
          messages: [{ id: 'u-r8', role: 'user', content: prompt, timestamp: turnStart }],
        });
        await createForegroundWake(deps)({
          ...task(),
          createdAt: turnStart + 500,
          resultText: deliveredGame ? '已生成 game.html。' : '已完成页面检查。',
          deliverableArtifacts: deliveredGame
            ? [{ artifactId: 'a-g', kind: 'html', role: 'deliverable', sourceTool: 'Write', label: 'game.html', path: gamePath }]
            : [],
        }, 'completed');
        expect(sendMessage, prompt).toHaveBeenCalledTimes(1);
        const [, , opts] = sendMessage.mock.calls[0];
        const sys = (opts.turnSystemContext ?? []).join('\n');
        if (expectedMissing.length === 0) {
          expect(opts.deniedToolNames, prompt).toContain('delegate_task');
          expect(opts.allowedToolNames, prompt).not.toContain('delegate_task');
          expect(sys, prompt).not.toContain('仍未生成');
        } else {
          expect(opts.allowedToolNames, prompt).toContain('delegate_task');
          expect(opts.deniedToolNames, prompt).not.toContain('delegate_task');
          expect(sys, prompt).toContain(`仍未生成：${expectedMissing.join('、')}。`);
        }
        for (const forbidden of forbiddenInSys) {
          expect(sys, `${prompt} should not mention ${forbidden}`).not.toContain(forbidden);
        }
      };

      // R8-I1
      await runWakeCase('生成 game.html 和 absent.mp4（不生成其他文件）。', true, ['absent.mp4']);
      await runWakeCase('生成 game.html 和 absent.mp4 并禁止生成其他文件。', true, ['absent.mp4']);
      await runWakeCase('生成 game.html，不要生成 absent.mp4 但要生成 report.pdf。', true, ['report.pdf'], ['absent.mp4']);
      await runWakeCase('验证 ./guide.html，不修改原文件，输出测试报告 report.pdf（不生成其他文件）。', false, ['report.pdf'], ['guide.html']);

      // R8-I2
      await runWakeCase('生成 game.html 和 `禁止生成说明.pdf`。', true, ['禁止生成说明.pdf']);
      await runWakeCase('生成 game.html 和 `不生成示例.pdf`。', true, ['不生成示例.pdf']);
      await runWakeCase('生成 game.html，不要生成 `draft.pdf`。', true, [], ['draft.pdf']);

      // R8-I3
      await runWakeCase('生成 game.html，不要做 absent.mp4 和 draft.pdf。', true, [], ['absent.mp4', 'draft.pdf']);
      await runWakeCase('生成 game.html，不要生成 absent.mp4，draft.pdf。', true, [], ['absent.mp4', 'draft.pdf']);
      await runWakeCase('生成 game.html，不要生成 absent.mp4 和 draft.pdf，但生成 report.pdf。', true, ['report.pdf'], ['absent.mp4', 'draft.pdf']);

      // R8-I4
      await runWakeCase('生成 game.html 并生成absent.mp4。', true, ['absent.mp4'], ['并生成absent.mp4']);
      await runWakeCase('只做game.html 和 absent.mp4。', true, ['absent.mp4'], ['只做game.html']);
      await runWakeCase('仅做game.html 和 absent.mp4。', true, ['absent.mp4'], ['仅做game.html']);

      // R9-I1: post-positioned protection/negation must never enter wake production list
      await runWakeCase('生成 game.html 和 absent.mp4，oldabsent.mp4 不要覆盖。', true, ['absent.mp4'], ['oldabsent.mp4']);
      await runWakeCase('生成 game.html，moon.mp4 不要覆盖。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html，moon.mp4不要覆盖。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html，moon.mp4 不要修改。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html，absent.mp4 不要生成。', true, [], ['absent.mp4']);

      // R9-I2/I3/I4/I5/I6/M2 wake parity
      await runWakeCase('请生成游戏和视频，分别命名为 game.html 和 absent.mp4。', true, ['absent.mp4']);
      await runWakeCase('生成 game.html，不要生成以下文件（absent.mp4，draft.pdf）。', true, [], ['absent.mp4', 'draft.pdf']);
      await runWakeCase('生成 game.html 和 absent.mp4，不要覆盖原文件（moon.mp4，moon.png）。', true, ['absent.mp4'], ['moon.mp4', 'moon.png']);
      await runWakeCase('生成 game.html 和 absent.mp4（不生成其他文件（如 draft.pdf））。', true, ['absent.mp4'], ['draft.pdf']);
      await runWakeCase('生成 game.html，不要生成 absent.mp4，但请交付 report.pdf。', true, ['report.pdf'], ['absent.mp4']);
      await runWakeCase('生成 game.html，另附测试报告 report.pdf。', true, ['report.pdf']);
      await runWakeCase('验证 ./guide.html，不修改原文件，输出测试报告，文件名为 report.pdf。', false, ['report.pdf'], ['guide.html']);
      await runWakeCase('生成 game.html 和一个 PDF，文件名固定为 输出2026.pdf。', true, ['输出2026.pdf']);
      await runWakeCase('生成 game.html 和一段视频，视频路径指定为 生成v2/absent.mp4。', true, ['生成v2/absent.mp4']);
      await runWakeCase('生成 game.html 和 absent.mp4 不生成其他文件。', true, ['absent.mp4']);
      await runWakeCase('生成一个网页和一段动画，分别保存为 game.html 和 absent.mp4。', true, ['absent.mp4']);
      await runWakeCase('生成 game.html，禁止新建 draft.pdf。', true, [], ['draft.pdf']);
      await runWakeCase('生成 game.html 和 absent.mp4，不要同时生成 draft.pdf。', true, ['absent.mp4'], ['draft.pdf']);
      await runWakeCase('生成 game.html 和 absent.mp4 和 `report.pdf`。', true, ['absent.mp4', 'report.pdf']);

      // R10-I1~I6 wake parity
      await runWakeCase('生成 game.html，不要覆盖原文件，文件名为 moon.mp4。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html，不要修改原视频，视频路径为 moon.mp4。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html，检查原视频，文件名为 moon.mp4。', true, [], ['moon.mp4']);
      await runWakeCase('验证 ./guide.html，不修改原文件，输出测试报告。文件名为 report.pdf。', false, ['report.pdf'], ['guide.html']);
      await runWakeCase('生成 game.html，检查文件 moon.mp4，不修改原文件。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html，检查文件（moon.mp4，moon.png），不要修改。', true, [], ['moon.mp4', 'moon.png']);
      await runWakeCase('生成 game.html，不要生成2026.pdf。', true, [], ['2026.pdf']);
      await runWakeCase('生成 game.html 并生成2026.pdf。', true, ['2026.pdf'], ['并生成2026.pdf']);
      await runWakeCase('生成 game.html 和 absent.mp4，生成后请不要修改 absent.mp4。', true, ['absent.mp4']);
      await runWakeCase('生成 game.html 和 absent.mp4，生成后不要修改原文件（moon.mp4，moon.png）。', true, ['absent.mp4'], ['moon.mp4', 'moon.png']);
      await runWakeCase('生成 game.html，moon.mp4 也不要覆盖。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html 和 absent.mp4，禁止覆盖 moon.mp4。', true, ['absent.mp4'], ['moon.mp4']);
      await runWakeCase('生成 game.html，另附测试报告 report.pdf，不要附上草稿 draft.pdf。', true, ['report.pdf'], ['draft.pdf']);

      // R11-I1~I6 wake parity
      await runWakeCase('验证页面能否打开。目标文件是 ./guide.html。不要改文件，只输出测试结论。', false, [], ['guide.html']);
      await runWakeCase('验证页面交互，不要改文件。页面是 ./guide.html。只输出测试结论。', false, [], ['guide.html']);
      await runWakeCase('验证页面交互，不要改文件。页面是 ./guide.html。输出测试报告，文件名为 report.pdf。', false, ['report.pdf'], ['guide.html']);
      await runWakeCase('验证页面交互，不要修改文件。页面是 ./guide.html。输出测试报告，文件名为 report.pdf。', false, ['report.pdf'], ['guide.html']);
      await runWakeCase('生成 game.html，不要覆盖原文件。测试报告文件名为 report.pdf，务必交付这份报告。', true, ['report.pdf']);
      await runWakeCase('生成 game.html，检查文件（moon.mp4，moon.png）并附上 report.pdf。', true, ['report.pdf'], ['moon.mp4', 'moon.png']);
      await runWakeCase('生成 game.html，不要生成以下文件（draft.pdf，other.pdf）并附上报告 report.pdf。', true, ['report.pdf'], ['draft.pdf', 'other.pdf']);
      await runWakeCase('生成 game.html，检查文件（moon.mp4，moon.png）并生成2026.pdf。', true, ['2026.pdf'], ['moon.mp4', 'moon.png', '并生成2026.pdf']);
      await runWakeCase('生成 game.html（不要生成其他网页）并生成2026.pdf。', true, ['2026.pdf'], ['并生成2026.pdf']);
      await runWakeCase('生成 game.html（不要生成其他网页）不要生成2026.pdf。', true, [], ['2026.pdf']);
      await runWakeCase('生成 game.html 和 absent.mp4，完成后不要修改 game.html，也不要覆盖 absent.mp4。', true, ['absent.mp4']);
      await runWakeCase('生成以下两项\ngame.html 和 absent.mp4，完成后不要修改 absent.mp4。', true, ['absent.mp4']);
      await runWakeCase('生成 game.html 和 absent.mp4，完成后不要覆盖原文件 moon.mp4，也不要修改 absent.mp4。', true, ['absent.mp4'], ['moon.mp4']);

      // R12-I1~I5 wake parity
      await runWakeCase('生成 game.html，不要生成测试报告。报告文件名为 draft.pdf。', true, [], ['draft.pdf']);
      await runWakeCase('生成 game.html，不要覆盖原文件。它的文件名为 moon.mp4。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html。原视频是 moon.mp4。完成后不要覆盖 moon.mp4。', true, [], ['moon.mp4']);
      await runWakeCase('生成 game.html。已有文件列表（moon.mp4，moon.png）。完成后不要修改 moon.mp4，也不要覆盖 moon.png。', true, [], ['moon.mp4', 'moon.png']);
      await runWakeCase('生成 game.html，检查文件（moon.mp4，moon.png）再生成2026.pdf。', true, ['2026.pdf'], ['moon.mp4', 'moon.png']);
      await runWakeCase('生成 game.html 和 absent.mp4。完成后不要修改 game.html。也不要覆盖 absent.mp4。', true, ['absent.mp4']);
      await runWakeCase('验证 ./guide.html，不要改原文件，输出测试报告。报告文件名为 report.pdf。', false, ['report.pdf'], ['guide.html']);
      await runWakeCase('验证页面交互，不要改文件。页面是 ./guide.html。输出测试报告。报告文件名为 report.pdf。', false, ['report.pdf'], ['guide.html']);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('prefers task.options.requestedOutputs over regex parsing on foreground wake while preserving pre-check continuation', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-structured-contract-'));
    try {
      const gamePath = path.join(tempDir, 'game.html');
      const moonPath = path.join(tempDir, 'moon.mp4');
      const fireflyPath = path.join(tempDir, 'firefly.html');
      fs.writeFileSync(gamePath, '<html>game</html>');
      fs.writeFileSync(moonPath, 'old-moon');
      fs.writeFileSync(fireflyPath, '<html>firefly</html>');

      const invokeWake = async (
        id: string,
        userContent: string,
        requestedOutputs: NonNullable<SessionCommandTask['options']>['requestedOutputs'],
        producedArtifacts: SessionCommandTask['deliverableArtifacts'] = [],
      ) => {
        sendMessage.mockClear();
        const wake = createForegroundWake(dependencies({
          loadSession: vi.fn(async () => ({
            ...session,
            workingDirectory: tempDir,
            messages: [{ id: `user-${id}`, role: 'user' as const, content: userContent, timestamp: 1 }],
          })),
        }));
        await wake({
          ...task(id),
          createdAt: 10,
          options: { mode: 'normal', requestedOutputs },
          deliverableArtifacts: producedArtifacts,
        }, 'completed');
        const [promptSent, , runOptions] = sendMessage.mock.calls[0] as [
          string,
          unknown,
          {
            allowedToolNames?: string[];
            deniedToolNames?: string[];
            turnSystemContext?: string[];
            requestedOutputs?: NonNullable<SessionCommandTask['options']>['requestedOutputs'];
          },
        ];
        return { promptSent, runOptions };
      };

      // 1) Structured named outputs: only checks absent.mp4 and never treats preserved input moon.mp4 or ambiguous draft.pdf as missing
      const named = await invokeWake(
        'struct-named',
        '参考 moon.mp4 和 draft.pdf，完成后把两个成品交齐。',
        {
          outputs: [
            { format: 'html', file: 'game.html' },
            { format: 'mp4', file: 'absent.mp4' },
          ],
          inputs: ['moon.mp4', 'draft.pdf'],
        },
        [{ kind: 'file', path: gamePath, label: 'game.html' }],
      );
      expect(named.runOptions.allowedToolNames).toContain('delegate_task');
      expect(named.runOptions.turnSystemContext?.[0]).toContain('absent.mp4');
      expect(named.runOptions.turnSystemContext?.[0]).not.toContain('moon.mp4');
      expect(named.runOptions.turnSystemContext?.[0]).not.toContain('draft.pdf');
      expect(named.promptSent).toContain('game.html, absent.mp4');
      expect(named.promptSent).not.toContain('moon.mp4');

      // 2) Structured named outputs all satisfied on disk -> closes wake without re-opening delegate_task
      const satisfied = await invokeWake(
        'struct-done',
        '参考 moon.mp4 和 draft.pdf，做好 game.html。',
        {
          outputs: [{ format: 'html', file: 'game.html' }],
          inputs: ['moon.mp4', 'draft.pdf'],
        },
        [{ kind: 'file', path: gamePath, label: 'game.html' }],
      );
      expect(satisfied.runOptions.deniedToolNames).toContain('delegate_task');

      // 3) Read-only contract with preserved input firefly.html suppresses continuation on tricky inspection wording
      const readOnly = await invokeWake(
        'struct-ro',
        '检查 firefly.html 里的生成按钮逻辑，输出结论。',
        { outputs: [], inputs: ['firefly.html'], readOnly: true },
      );
      expect(readOnly.runOptions.deniedToolNames).toContain('delegate_task');

      // 4) Pre-check read-only child task still allows wake continuation for user-requested unproduced outputs (excluding preserved inputs)
      fs.utimesSync(gamePath, 0, 0);
      const precheck = await invokeWake(
        'struct-precheck',
        '先检查环境，然后基于 moon.mp4 生成 game.html 和 absent.mp4。',
        { outputs: [], inputs: ['moon.mp4'], readOnly: true },
      );
      expect(precheck.runOptions.allowedToolNames).toContain('delegate_task');
      expect(precheck.runOptions.turnSystemContext?.[0]).toContain('game.html');
      expect(precheck.runOptions.turnSystemContext?.[0]).toContain('absent.mp4');
      expect(precheck.runOptions.turnSystemContext?.[0]).not.toContain('moon.mp4');

      // 5) VID-04 regression: completed task with absolute/tilde inputs & named output forwards structured contract to wake runOptions
      const captionedPath = path.join(tempDir, 'captioned.mp4');
      fs.writeFileSync(captionedPath, 'fake-mp4-bytes');
      const vid04Contract = {
        outputs: [{ format: 'mp4', file: captionedPath }],
        inputs: [path.join(tempDir, 'moon.mp4'), path.join(tempDir, 'caption.srt')],
      };
      const vid04 = await invokeWake(
        'struct-vid04',
        '把 caption.srt 的三条中文字幕直接压到 moon.mp4 里，另存 captioned.mp4。',
        vid04Contract,
        [{ kind: 'file', path: captionedPath, label: 'captioned.mp4' }],
      );
      expect(vid04.runOptions.deniedToolNames).toContain('delegate_task');
      expect(vid04.runOptions.requestedOutputs).toEqual(vid04Contract);
      expect(vid04.promptSent).not.toContain('moon.mp4');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe('explicit reply-language instruction on wake prompts', () => {
    const EN_RULE_CORE = 'Reply only in English, once; do not add a translation';
    const ZH_RULE_CORE = '只用中文回复一次，不要附带其他语言翻译';

    it('appends the English reply-language sentence on the resultDisplayText branch for an English request', async () => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [{ id: 'user-en-display', role: 'user' as const, content: 'Please summarize trip-notes.md for me.', timestamp: 1 }],
        })),
      });
      // Non-delete task with resultDisplayText set so it reaches sendMessage instead of the fixed delete receipt.
      await createForegroundWake(deps)({
        ...task('task-en-display'),
        createdAt: 2,
        resultDisplayText: 'Summary written to trip-summary.md.',
      }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt.startsWith('后台任务 报告 已完成，结果摘要：')).toBe(true);
      expect(prompt).toContain(EN_RULE_CORE);
      expect(prompt).toContain('Settings');
      expect(prompt).not.toContain(ZH_RULE_CORE);
    });

    it('appends the English reply-language sentence on the general branch for an English request', async () => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [{ id: 'user-en-general', role: 'user' as const, content: 'Use delegate_task to read trip-notes.md in the background and summarize it.', timestamp: 1 }],
        })),
      });
      await createForegroundWake(deps)({ ...task('task-en-general'), createdAt: 2 }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt.startsWith('后台任务 报告 已完成，结果摘要：')).toBe(true);
      expect(prompt).toContain(EN_RULE_CORE);
      expect(prompt).toContain('Settings');
      expect(prompt).not.toContain(ZH_RULE_CORE);
    });

    it('appends only the Chinese reply-language sentence for a Chinese request', async () => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [{ id: 'user-zh', role: 'user' as const, content: '帮我在后台整理一下 trip-notes.md 的要点。', timestamp: 1 }],
        })),
      });
      await createForegroundWake(deps)({ ...task('task-zh'), createdAt: 2 }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt.startsWith('后台任务 报告 已完成，结果摘要：')).toBe(true);
      expect(prompt).toContain(ZH_RULE_CORE);
      expect(prompt).toContain('设置');
      expect(prompt).not.toContain(EN_RULE_CORE);
    });

    it.each([undefined, 'Weekly report saved.'])('asks the first Chinese wake to report the work in familiar words (display text: %s)', async (resultDisplayText) => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [{ id: 'user-zh-naming', role: 'user' as const, content: '帮我在后台整理这周的待办。', timestamp: 1 }],
        })),
      });
      await createForegroundWake(deps)({
        ...task('task-zh-naming'), createdAt: 2, shortName: 'WeeklyDigest', resultText: 'Weekly report saved.', resultDisplayText,
      }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt).toContain('后台任务 WeeklyDigest 已完成');
      expect(prompt).toContain(ZH_RULE_CORE);
      expect(prompt).not.toContain(EN_RULE_CORE);
      expect(prompt).toContain('沿用用户自己的说法，或用回复所用语言里的常用词组说明做了什么。');
      expect(prompt).toContain('不要照搬内部短名，也不要生造简称。');
    });

    it('ignores a later hidden Chinese wake message (isMeta) when choosing the reply language', async () => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [
            { id: 'user-en-real', role: 'user' as const, content: 'Delete draft-2.txt, I do not need it any more.', timestamp: 1 },
            { id: 'wake-zh-meta', role: 'user' as const, isMeta: true, content: '后台任务 报告 已完成，结果摘要：已完成整理。', timestamp: 2 },
          ],
        })),
      });
      await createForegroundWake(deps)({ ...task('task-after-meta-wake'), createdAt: 5 }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt).toContain(EN_RULE_CORE);
      expect(prompt).not.toContain(ZH_RULE_CORE);
    });

    it('ignores a wake-shaped Chinese message that lost its hidden flag when choosing the reply language', async () => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [
            { id: 'user-en-real', role: 'user' as const, content: 'Delete draft-2.txt, I do not need it any more.', timestamp: 1 },
            { id: 'wake-zh-unflagged', role: 'user' as const, content: '后台任务 报告 已完成，结果摘要：已完成整理。', timestamp: 2 },
          ],
        })),
      });
      await createForegroundWake(deps)({ ...task('task-after-unflagged-wake'), createdAt: 5 }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt).toContain(EN_RULE_CORE);
      expect(prompt).not.toContain(ZH_RULE_CORE);
    });

    it('falls back to the UI locale when the user request has no detectable language', async () => {
      const configService = getConfigService();
      const baseSettings = configService.getSettings();
      const spy = vi.spyOn(configService, 'getSettings');
      try {
        for (const uiLanguage of ['en', 'zh'] as const) {
          sendMessage.mockClear();
          spy.mockReturnValue({
            ...baseSettings,
            ui: { ...baseSettings.ui, language: uiLanguage },
          });
          const deps = dependencies({
            loadSession: vi.fn(async () => ({
              ...session,
              messages: [{ id: `user-neutral-${uiLanguage}`, role: 'user' as const, content: '12345 👍', timestamp: 1 }],
            })),
          });
          await createForegroundWake(deps)({ ...task(`task-ui-${uiLanguage}`), createdAt: 2 }, 'completed');

          expect(sendMessage).toHaveBeenCalledTimes(1);
          const [prompt] = sendMessage.mock.calls[0] as [string];
          if (uiLanguage === 'en') {
            expect(prompt).toContain(EN_RULE_CORE);
            expect(prompt).not.toContain(ZH_RULE_CORE);
          } else {
            expect(prompt).toContain(ZH_RULE_CORE);
            expect(prompt).not.toContain(EN_RULE_CORE);
          }
        }
      } finally {
        spy.mockRestore();
      }
    });

    // PR#5352 I1：设置里的常驻回复语言偏好不是无条件优先。用户本次明确指定的回复语言排在它前面，
    // 与 user-stated-preferences 的「follow them in every chat unless the current message asks otherwise」同口径。
    const EN_EXPLICIT = "if the user's own message that started this task (not this background-task notice) explicitly asks for a specific reply language, or the user earlier gave a standing reply-language instruction in this conversation that still applies, use that language";
    const EN_EXPIRED = 'a one-time request made for an earlier reply does not count';
    const EN_SAVED = 'otherwise, if the user saved a reply-language preference in Settings, use that preference';
    const ZH_EXPLICIT = '用户发起这项任务的那条消息（不是这条后台任务通知）里明确指定了回复语言，或者用户在本次对话里提过仍然有效的长期回复语言要求的，用那种语言';
    const ZH_EXPIRED = '只针对之前某一次回复的要求不算';
    const ZH_SAVED = '否则用户在设置里保存了回复语言偏好的，用该偏好';
    // 上一版把例外写成「整个对话里最近一次指定的语言」，已经过期的单次要求会压过设置偏好。
    const CONVERSATION_WIDE = ['use the language they asked for most recently', '用最近一次指定的语言'];

    it.each([
      {
        name: 'English request that says "Reply in English"',
        request: 'Reply in English. Use delegate_task to read trip-notes.md in the background and summarize it.',
        core: EN_RULE_CORE, otherCore: ZH_RULE_CORE, explicit: EN_EXPLICIT, expired: EN_EXPIRED, saved: EN_SAVED,
      },
      {
        name: 'Chinese request that says 请用英文回复 (host names English from the directive)',
        request: '请用英文回复。帮我在后台整理一下 trip-notes.md 的要点。',
        core: EN_RULE_CORE, otherCore: ZH_RULE_CORE, explicit: EN_EXPLICIT, expired: EN_EXPIRED, saved: EN_SAVED,
      },
      {
        name: 'Chinese request whose language ask the host detector does not recognise',
        request: '帮我在后台整理一下 trip-notes.md 的要点，汇报的时候写成英语。',
        core: ZH_RULE_CORE, otherCore: EN_RULE_CORE, explicit: ZH_EXPLICIT, expired: ZH_EXPIRED, saved: ZH_SAVED,
      },
    ])('ranks an explicit reply-language request above the saved Settings preference on both branches: $name', async ({ request, core, otherCore, explicit, expired, saved }) => {
      for (const [index, resultDisplayText] of [undefined, 'Summary written to trip-summary.md.'].entries()) {
        sendMessage.mockClear();
        const deps = dependencies({
          loadSession: vi.fn(async () => ({
            ...session,
            messages: [{ id: `user-explicit-${index}`, role: 'user' as const, content: request, timestamp: 1 }],
          })),
        });
        await createForegroundWake(deps)({
          ...task(`task-explicit-language-${index}`),
          createdAt: 2,
          ...(resultDisplayText === undefined ? {} : { resultDisplayText }),
        }, 'completed');

        expect(sendMessage).toHaveBeenCalledTimes(1);
        const [prompt] = sendMessage.mock.calls[0] as [string];
        expect(prompt).toContain(core);
        expect(prompt).not.toContain(otherCore);
        expect(prompt).toContain(explicit);
        expect(prompt).toContain(saved);
        // 先后即优先级：本次明确指定在前，设置偏好只在「否则」之后生效。
        expect(prompt.indexOf(core)).toBeLessThan(prompt.indexOf(explicit));
        expect(prompt.indexOf(explicit)).toBeLessThan(prompt.indexOf(saved));
        expect(prompt.indexOf(explicit)).toBeLessThan(prompt.indexOf(expired));
        expect(prompt.indexOf(expired)).toBeLessThan(prompt.indexOf(saved));
        // 旧句式把设置偏好写成无条件优先。
        expect(prompt).not.toContain('that preference takes priority');
        expect(prompt).not.toContain('以该偏好为准');
        for (const wording of CONVERSATION_WIDE) expect(prompt).not.toContain(wording);
      }
    });

    // r4 裁定：请求里没有指定回复语言时，设置里保存的回复语言偏好排在按这句话识别出的语言之前。
    // 两个分支的通知都先点名识别出的语言，再以设置偏好这条例外收尾；这条例外不能被拿掉。
    // 上面三条不指定语言的用例只查了「Settings」「设置」两个词，通用分支的长指令里本来就有「设置」。
    it.each([
      {
        name: 'English request',
        request: 'Use delegate_task to read trip-notes.md in the background and write a three-bullet summary to trip-summary.md.',
        core: EN_RULE_CORE, otherCore: ZH_RULE_CORE, saved: EN_SAVED, tail: `${EN_SAVED}.`,
      },
      {
        name: 'Chinese request',
        request: '帮我在后台整理一下 trip-notes.md 的要点。',
        core: ZH_RULE_CORE, otherCore: EN_RULE_CORE, saved: ZH_SAVED, tail: `${ZH_SAVED}。`,
      },
    ])('keeps the saved Settings preference above the detected request language when the request names no reply language: $name', async ({ request, core, otherCore, saved, tail }) => {
      for (const [index, resultDisplayText] of [undefined, 'Summary written to trip-summary.md.'].entries()) {
        sendMessage.mockClear();
        const deps = dependencies({
          loadSession: vi.fn(async () => ({
            ...session,
            messages: [{ id: `user-no-named-language-${index}`, role: 'user' as const, content: request, timestamp: 1 }],
          })),
        });
        await createForegroundWake(deps)({
          ...task(`task-no-named-language-${index}`),
          createdAt: 2,
          ...(resultDisplayText === undefined ? {} : { resultDisplayText }),
        }, 'completed');

        expect(sendMessage).toHaveBeenCalledTimes(1);
        const [prompt] = sendMessage.mock.calls[0] as [string];
        expect(prompt).toContain(core);
        expect(prompt).not.toContain(otherCore);
        expect(prompt.indexOf(core)).toBeLessThan(prompt.indexOf(saved));
        expect(prompt.endsWith(tail)).toBe(true);
      }
    });

    // 跨任务：上一项任务里只要求过一次的语言不带到下一项任务。宿主点名的语言取自发起本任务的那条消息，
    // 句子里的例外也只认这条消息和仍有效的长期要求，过期的单次要求排在设置偏好之后。
    it.each([
      {
        name: 'earlier task asked for English once, this task is a plain Chinese request',
        earlier: 'Reply in English just this once. Use delegate_task to read trip-notes.md in the background and summarize it.',
        current: '帮我在后台把 trip-notes.md 的要点再整理一份。',
        core: ZH_RULE_CORE, otherCore: EN_RULE_CORE, explicit: ZH_EXPLICIT, expired: ZH_EXPIRED, saved: ZH_SAVED,
      },
      {
        name: 'earlier task asked for Chinese once, this task is a plain English request',
        earlier: '这一次请用中文回复。帮我在后台整理一下 trip-notes.md 的要点。',
        current: 'Use delegate_task to read trip-notes.md in the background and summarize it again.',
        core: EN_RULE_CORE, otherCore: ZH_RULE_CORE, explicit: EN_EXPLICIT, expired: EN_EXPIRED, saved: EN_SAVED,
      },
    ])('does not carry a one-time reply-language request from an earlier task into this task: $name', async ({ earlier, current, core, otherCore, explicit, expired, saved }) => {
      const deps = dependencies({
        loadSession: vi.fn(async () => ({
          ...session,
          messages: [
            { id: 'user-earlier-task', role: 'user' as const, content: earlier, timestamp: 1 },
            { id: 'wake-earlier-task', role: 'user' as const, isMeta: true, content: '后台任务 报告 已完成，结果摘要：已完成整理。', timestamp: 2 },
            { id: 'assistant-earlier-report', role: 'assistant' as const, content: 'Done.', timestamp: 3 },
            { id: 'user-current-task', role: 'user' as const, content: current, timestamp: 4 },
          ],
        })),
      });
      await createForegroundWake(deps)({ ...task('task-after-one-time-request'), createdAt: 5 }, 'completed');

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [prompt] = sendMessage.mock.calls[0] as [string];
      expect(prompt).toContain(core);
      expect(prompt).not.toContain(otherCore);
      expect(prompt).toContain(explicit);
      expect(prompt).toContain(expired);
      expect(prompt).toContain(saved);
      for (const wording of CONVERSATION_WIDE) expect(prompt).not.toContain(wording);
    });

    // 真跑里出过：存了中文偏好、本次要求英文，汇报正文是英文，末尾链接却写成「打开 trip-summary.md」。
    // 链接和按钮上的文字要和回复语言一起被直接点名（紧跟在点名的语言后面），两条例外也要写明连链接文字一起换语言。
    // 只在句末笼统写「整条回复同一种语言」的那一版真跑 10 次仍有 1 次不通过，不能退回去。
    const EN_LABELS = 'Any link or button label in the reply must be in English as well.';
    const ZH_LABELS = '回复里如果有链接或按钮，上面的文字也必须是中文。';
    const EN_LABELS_FOLLOW_EXCEPTIONS = 'each one switches the whole reply, labels included, to that language';
    const ZH_LABELS_FOLLOW_EXCEPTIONS = '命中任何一种都是整条回复连同链接文字一起改用那种语言';

    it.each([
      {
        name: 'English request that says "Reply in English"',
        request: 'Reply in English. Use delegate_task to read trip-notes.md in the background and write a summary to trip-summary.md.',
        lead: `${EN_RULE_CORE}. ${EN_LABELS}`, tail: `${EN_SAVED}.`, labels: EN_LABELS, otherLabels: ZH_LABELS, follow: EN_LABELS_FOLLOW_EXCEPTIONS, explicit: EN_EXPLICIT, saved: EN_SAVED,
      },
      {
        name: 'plain Chinese request',
        request: '帮我在后台把 trip-notes.md 的要点整理到 trip-summary.md。',
        lead: `${ZH_RULE_CORE}。${ZH_LABELS}`, tail: `${ZH_SAVED}。`, labels: ZH_LABELS, otherLabels: EN_LABELS, follow: ZH_LABELS_FOLLOW_EXCEPTIONS, explicit: ZH_EXPLICIT, saved: ZH_SAVED,
      },
    ])('names the reply language for link and button labels on both branches: $name', async ({ request, lead, tail, labels, otherLabels, follow, explicit, saved }) => {
      for (const [index, resultDisplayText] of [undefined, 'Summary written to trip-summary.md.'].entries()) {
        sendMessage.mockClear();
        const deps = dependencies({
          loadSession: vi.fn(async () => ({
            ...session,
            messages: [{ id: `user-labels-${index}`, role: 'user' as const, content: request, timestamp: 1 }],
          })),
        });
        await createForegroundWake(deps)({
          ...task(`task-link-labels-${index}`),
          createdAt: 2,
          ...(resultDisplayText === undefined ? {} : { resultDisplayText }),
        }, 'completed');

        expect(sendMessage).toHaveBeenCalledTimes(1);
        const [prompt] = sendMessage.mock.calls[0] as [string];
        expect(prompt).toContain(labels);
        expect(prompt).not.toContain(otherLabels);
        // 链接文字的语言紧跟在点名的语言后面、排在例外之前；例外写明连链接文字一起换。
        expect(prompt).toContain(lead);
        expect(prompt.indexOf(labels)).toBeLessThan(prompt.indexOf(follow));
        expect(prompt.indexOf(follow)).toBeGreaterThan(-1);
        expect(prompt.indexOf(follow)).toBeLessThan(prompt.indexOf(explicit));
        expect(prompt.indexOf(explicit)).toBeLessThan(prompt.indexOf(saved));
        // 语言句仍在通知末尾，任务名开头不变。
        expect(prompt.startsWith('后台任务 报告 已完成，结果摘要：')).toBe(true);
        expect(prompt.endsWith(tail)).toBe(true);
        // 上一版把这句放在句末、不点名语言。
        expect(prompt).not.toContain('Whichever language applies');
        expect(prompt).not.toContain('不论最后用哪种语言');
        // 带例子的那一版会让模型在大多数汇报里主动加链接（真跑 25 次里 18 次），语言句不举链接文字的例子。
        expect(prompt).not.toContain('Open notes.md');
        expect(prompt).not.toContain('打开 notes.md');
      }
    });
  });
});
