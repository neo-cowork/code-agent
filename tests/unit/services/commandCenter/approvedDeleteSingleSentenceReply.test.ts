import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import type { TaskManager } from '../../../../src/host/task/TaskManager';

const resolverState = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));
vi.mock('../../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => resolverState,
}));

const signals = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/model/jevTurnSignals', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/host/model/jevTurnSignals')>()),
  readTurnSignals: signals,
}));

import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  createForegroundWake,
  type ForegroundWakeDependencies,
} from '../../../../src/host/services/commandCenter/foregroundWake';
import { recordApprovedRmSettlementTargets } from '../../../../src/host/session/approvedRmSettlementTargets';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { filterToolsByRunPolicy } from '../../../../src/host/agent/runtime/toolRunPolicy';
import { wrapWithTurnSystemContext } from '../../../../src/shared/utils/turnScaffold';

const SESSION_ID = 'session-approved-delete-reply';

const SCOPE = createWorkspaceScope(SESSION_ID, [{
  sourceId: 'primary',
  path: '/tmp/approved-delete-reply-project',
  role: 'primary',
  access: 'read_write',
}]);

type AgentEventObserver = (sessionId: string, event: AgentEvent, taskId?: string) => void;

class TestTaskManager extends EventEmitter {
  readonly sendMessage = vi.fn(async () => undefined);
  private readonly orchestrator = { isProcessing: () => false, sendMessage: this.sendMessage };
  private readonly observers = new Set<AgentEventObserver>();

  startBackgroundTask = vi.fn(async () => undefined);
  cancelBackgroundTask = vi.fn(async () => true);
  interruptBackgroundTask = vi.fn(async () => ({ delivered: true }));
  getSessionState = () => ({ status: 'idle' });
  getWaitingQueue = (): string[] => [];
  hasActivePrimaryRun = () => false;
  getOrCreateCurrentOrchestrator = () => this.orchestrator as never;
  setSessionContext = vi.fn();
  deliverForegroundReply = vi.fn(async (_sessionId: string, _message: Message) => undefined);
  setWorkingDirectory = vi.fn();
  onRunIdle = vi.fn();
  emitAgentEventForSession = vi.fn();
  observeAgentEvents = (observer: AgentEventObserver) => {
    this.observers.add(observer);
    return () => { this.observers.delete(observer); };
  };

  emitTaskEvent(event: Record<string, unknown>): void {
    this.emit(String(event.type), event);
  }

  emitAgentEvent(sessionId: string, event: AgentEvent, taskId: string): void {
    for (const observer of [...this.observers]) observer(sessionId, event, taskId);
  }
}

function createWake(manager: TestTaskManager, userText: string) {
  const deps: ForegroundWakeDependencies = {
    getTaskManager: () => manager as unknown as ReturnType<ForegroundWakeDependencies['getTaskManager']>,
    loadSession: async (sessionId) => ({
      id: sessionId,
      title: '会话',
      modelConfig: { provider: 'openai', model: 'test' },
      type: 'chat',
      workingDirectory: '/tmp/approved-delete-reply-project',
      createdAt: 1,
      updatedAt: 1,
      messages: [{ id: 'user-1', role: 'user', content: userText, timestamp: 1 }],
      todos: [],
      messageCount: 1,
    }),
    hasQueuedUserInput: () => false,
    isVoiceSession: () => false,
    recordWakeFailureNote: vi.fn(async () => undefined),
    recordWakeDeferredNote: vi.fn(async () => undefined),
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn() },
  };
  return createForegroundWake(deps);
}

/** The tools the model really receives in a wake turn: the captured options after the run loop wraps the prompt. */
function wakeToolFace(manager: TestTaskManager, userText: string): string[] {
  const [prompt, , options, metadata] = manager.sendMessage.mock.calls[0] as unknown as [string, undefined, {
    turnSystemContext: string[]; allowedToolNames: string[]; deniedToolNames: string[]; foregroundToolFace: boolean;
  }, Message['metadata']];
  const tools = ['Read', 'Write', 'delegate_task', 'spawn_agent'].map((name) => ({
    name, description: name, inputSchema: { type: 'object' as const, properties: {} },
    outputSchema: { type: 'object' as const, properties: {} }, requiresPermission: false, permissionLevel: 'read' as const,
  }));
  return filterToolsByRunPolicy(tools, {
    ...options,
    turn: { runUserPrompt: wrapWithTurnSystemContext(options.turnSystemContext, prompt) },
    messages: [
      { id: 'user-1', role: 'user', content: userText, timestamp: 1 },
      { id: 'wake-1', role: 'user', content: prompt, timestamp: 2, isMeta: true, metadata },
    ],
  } as unknown as RuntimeContext).map((tool) => tool.name);
}

describe('SessionCommandCenter + createForegroundWake single-sentence delete receipt', () => {
  let dataDir = '';
  let tempDir = '';
  let previousDataDir: string | undefined;
  let previousDryRun: string | undefined;

  beforeEach(() => {
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    previousDryRun = process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    signals.mockReset().mockResolvedValue({});
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-delete-receipt-data-'));
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-delete-receipt-files-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    process.env.CODE_AGENT_NOTIFICATION_DRY_RUN = '1';
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  afterEach(() => {
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    if (previousDryRun === undefined) delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    else process.env.CODE_AGENT_NOTIFICATION_DRY_RUN = previousDryRun;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['done_verified', true, false, 'The form was submitted', 'error'],
    ['done_verified', true, false, 'The form was submitted', 'completed'],
    ['done_verified', true, false, 'The form was submitted', 'content'],
    ['done_verified', true, false, '', 'mixed'],
    ['fallback', true, true, '不能报告成功', 'content'],
    ['done_verified', true, false, 'A later step failed', 'mixed-error'],
    ['fallback', true, true, 'couldn’t verify', 'error'],
    ['done_verified', true, true, 'couldn’t verify', 'error'],
    ['fallback', false, true, '', 'error'],
    ['done_verified', false, false, '', 'error'],
  ] as const)('reports browser %s (sent=%s fallback=%s) with %s on %s', async (status, sentFormData, fallback, expected, terminal) => {
    const manager = new TestTaskManager();
    const prompt = 'Submit the registration form and verify the result.';
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(async () => undefined),
      wakeForegroundBrain: createWake(manager, prompt),
    });
    const spawned = await center.spawn({
      sessionId: SESSION_ID, title: 'Registration', shortName: 'Register', laneKey: 'form',
      submissionKey: 'form', prompt, workspaceScope: SCOPE, parentTurnId: 'turn-form',
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const taskId = spawned.task.id;
    manager.emitAgentEvent(SESSION_ID, {
      type: 'tool_call_start', data: { id: 'goal', name: 'Browser', arguments: { action: 'execute_goal' } },
    }, taskId);
    manager.emitAgentEvent(SESSION_ID, {
      type: 'tool_call_end', data: {
        toolCallId: 'goal', success: true, output: 'Registration complete for private@example.test',
        metadata: { action: 'execute_goal', status, fallback, sentFormData },
      },
    }, taskId);
    if (terminal === 'mixed-error') {
      manager.emitAgentEvent(SESSION_ID, {
        type: 'tool_call_start', data: { id: 'next', name: 'Read', arguments: {} },
      }, taskId);
    }
    if (terminal === 'error' || terminal === 'mixed-error') {
      manager.emitTaskEvent({ type: 'task_error', sessionId: SESSION_ID, data: { taskId, error: 'HTTP 400 traceId' } });
    } else {
      const action = terminal === 'mixed' ? 'click' : terminal === 'content' ? 'get_content' : 'get_dom_snapshot';
      manager.emitAgentEvent(SESSION_ID, {
        type: 'tool_call_start',
        data: { id: 'check', name: 'Browser', arguments: { action } },
      }, taskId);
      manager.emitTaskEvent({
        type: 'task_completed', sessionId: SESSION_ID, data: { taskId, conclusion: 'Membership number M-421.' },
      });
    }
    await vi.waitFor(() => expect(manager.sendMessage.mock.calls.length + manager.deliverForegroundReply.mock.calls.length).toBe(1));
    if (terminal === 'completed' || terminal === 'content' || terminal === 'mixed') {
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      const handoff = JSON.stringify(manager.sendMessage.mock.calls);
      expect(handoff).toContain('Membership number M-421');
      expect(handoff).toContain(status === 'done_verified' ? '页面已确认该表单目标' : '不能报告成功');
      expect(handoff).toContain('不要再次提交');
      expect(handoff).not.toContain('private@example.test');
      return;
    }
    if (!expected) {
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      if (terminal === 'error') expect(JSON.stringify(manager.sendMessage.mock.calls)).toContain('已失败');
      return;
    }
    expect(manager.sendMessage).not.toHaveBeenCalled();
    const reply = manager.deliverForegroundReply.mock.calls[0][1].content;
    expect(reply).toContain(expected);
    expect(reply).toMatch(/don’t submit again|No further submission/);
    expect(reply).not.toMatch(/private@|traceId|400|fallback|done_verified|execute_goal/);
  });

  async function runTrackedDelete(input: {
    userText: string;
    fileNames: string[];
    unlinkAll?: boolean;
    artifacts?: Array<{ path: string; label: string; kind: 'file' }>;
    userInputCount?: number;
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown>; observedCwd?: string }>;
    /** The host cut this task's plan down to the first file of a longer request. */
    hostScoped?: boolean;
    /** The user refused the removal, so no approved target was ever recorded. */
    denied?: boolean;
    /** The task itself ended in an error instead of finishing. */
    taskError?: string;
  }) {
    const manager = new TestTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn(async () => undefined),
      persistMemberInput: vi.fn(async () => undefined),
      wakeForegroundBrain: createWake(manager, input.userText),
    });
    const spawned = await center.spawn({
      sessionId: SESSION_ID,
      title: '删除临时文件',
      shortName: '删文件',
      laneKey: 'delete-tmp',
      submissionKey: `delete-${Date.now()}-${Math.random()}`,
      prompt: input.userText,
      workspaceScope: SCOPE,
      parentTurnId: 'turn-delete',
      ...(input.hostScoped ? { pendingDraftPath: path.join(tempDir, input.fileNames[0]!) } : {}),
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    if (input.userInputCount) {
      await center.steer(SESSION_ID, spawned.task.id, '顺便核对一下目录', {
        origin: 'user',
        mode: 'supplement',
        memberName: '删文件',
      });
    }

    const fullPaths = input.fileNames.map((name) => {
      const target = path.join(tempDir, name);
      fs.writeFileSync(target, 'temp');
      return target;
    });
    if (!input.denied) recordApprovedRmSettlementTargets(SESSION_ID, spawned.task.id, fullPaths);
    for (const call of input.toolCalls ?? []) {
      manager.emitAgentEvent(SESSION_ID, {
        type: 'tool_call_start',
        data: { id: call.id, name: call.name, arguments: call.arguments },
      }, spawned.task.id);
      if (call.observedCwd) {
        manager.emitAgentEvent(SESSION_ID, {
          type: 'tool_call_end',
          data: {
            toolCallId: call.id,
            success: true,
            output: '',
            metadata: { process: { cwd: call.observedCwd } },
          },
        }, spawned.task.id);
      }
    }
    if (input.unlinkAll !== false) {
      for (const target of fullPaths) fs.unlinkSync(target);
    }

    const multiLineConclusion = [
      '已删除以下文件并完成检查：',
      ...fullPaths.map((target) => `- ${target}: 已删除`),
    ].join('\n');

    manager.emitTaskEvent(input.taskError ? {
      type: 'task_error', sessionId: SESSION_ID, data: { taskId: spawned.task.id, error: input.taskError },
    } : {
      type: 'task_completed',
      sessionId: SESSION_ID,
      data: {
        taskId: spawned.task.id,
        conclusion: multiLineConclusion,
        ...(input.artifacts ? { artifacts: input.artifacts } : {}),
      },
    });

    if (input.unlinkAll !== false) {
      await vi.waitFor(() => {
        expect(manager.deliverForegroundReply.mock.calls.length + manager.sendMessage.mock.calls.length).toBe(1);
      });
    } else {
      await vi.waitFor(() => {
        expect(center.list(SESSION_ID)[0]?.status).toBe('failed');
      });
    }
    return { manager, center, taskId: spawned.task.id, fullPaths };
  }

  it('delivers one plain-language zh sentence with basenames only and skips orchestrator.sendMessage', async () => {
    const aPath = path.join(tempDir, 'alpha.tmp');
    const bPath = path.join(tempDir, 'beta.tmp');
    const { manager, center, taskId } = await runTrackedDelete({
      userText: '帮我在后台把 alpha.tmp 和 beta.tmp 删掉',
      fileNames: ['alpha.tmp', 'beta.tmp'],
      toolCalls: [
        { id: 'c1', name: 'Bash', arguments: { command: `rm -v -- '${aPath}' '${bPath}'; echo "exit=$?"` } },
        { id: 'c2', name: 'Bash', arguments: { command: `for p in ${aPath} ${bPath}; do if [ -e "$p" ]; then echo STILL; else echo GONE; fi; done` } },
      ],
    });
    try {
      expect(manager.sendMessage).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).toHaveBeenCalledTimes(1);
      expect(manager.deliverForegroundReply).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
        id: `session-delete-complete-${taskId}`,
        role: 'assistant',
        content: '已删除 alpha.tmp 和 beta.tmp。',
        metadata: { correlation: { turnId: 'turn-delete' } },
      }));
      const reply = manager.deliverForegroundReply.mock.calls[0][1].content;
      expect(reply).not.toContain('\n');
      expect(reply).not.toContain(tempDir);
      expect(center.list(SESSION_ID)[0]).toMatchObject({
        status: 'completed',
        deletedTargetBasenames: ['alpha.tmp', 'beta.tmp'],
        resultDisplayText: '已删除 alpha.tmp 和 beta.tmp。',
      });
    } finally {
      center.dispose();
    }
  });

  it('delivers one plain-language en sentence with basenames only when the user asked in English', async () => {
    const { manager, center, taskId } = await runTrackedDelete({
      userText: 'Please delete alpha.tmp and beta.tmp in the background.',
      fileNames: ['alpha.tmp', 'beta.tmp'],
    });
    try {
      expect(manager.sendMessage).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).toHaveBeenCalledTimes(1);
      expect(manager.deliverForegroundReply).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
        id: `session-delete-complete-${taskId}`,
        role: 'assistant',
        content: 'Deleted alpha.tmp and beta.tmp.',
        metadata: { correlation: { turnId: 'turn-delete' } },
      }));
      const reply = manager.deliverForegroundReply.mock.calls[0][1].content;
      expect(reply).not.toContain('\n');
      expect(reply).not.toContain(tempDir);
      expect(center.list(SESSION_ID)[0]).toMatchObject({
        status: 'completed',
        deletedTargetBasenames: ['alpha.tmp', 'beta.tmp'],
        summary: 'Deleted alpha.tmp and beta.tmp.',
        resultDisplayText: 'Deleted alpha.tmp and beta.tmp.',
      });
    } finally {
      center.dispose();
    }
  });

  it('falls back to wake model turn with the one-sentence delete contract for mixed tasks (deliverable artifacts or user input)', async () => {
    const reportPath = path.join(tempDir, 'cleanup-summary.md');
    fs.writeFileSync(reportPath, '# Summary');
    const { manager, center } = await runTrackedDelete({
      userText: '删掉 alpha.tmp 并生成一份清理报告',
      fileNames: ['alpha.tmp'],
      artifacts: [{ path: reportPath, label: 'cleanup-summary.md', kind: 'file' }],
    });
    try {
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(manager.sendMessage).toHaveBeenCalledTimes(1);
      const [, , options] = manager.sendMessage.mock.calls[0] as unknown as [string, undefined, { turnSystemContext?: string[] }];
      expect(options.turnSystemContext?.join('\n')).toContain('已完成的删除任务用一句自然的话说明结果');
    } finally {
      center.dispose();
    }

    const steered = await runTrackedDelete({
      userText: '删掉 gamma.tmp',
      fileNames: ['gamma.tmp'],
      userInputCount: 1,
    });
    try {
      expect(steered.manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(steered.manager.sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      steered.center.dispose();
    }

    const nonDeleteTool = await runTrackedDelete({
      userText: '删掉 delta.tmp 并查一下 README 内容',
      fileNames: ['delta.tmp'],
      toolCalls: [
        { id: 'c1', name: 'Bash', arguments: { command: 'rm -v /tmp/delta.tmp' } },
        { id: 'c2', name: 'Read', arguments: { path: 'README.md' } },
      ],
    });
    try {
      expect(nonDeleteTool.manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(nonDeleteTool.manager.sendMessage).toHaveBeenCalledTimes(1);
      expect(nonDeleteTool.center.list(SESSION_ID)[0]?.deletedTargetBasenames).toBeUndefined();
    } finally {
      nonDeleteTool.center.dispose();
    }

    const nonDeleteShell = await runTrackedDelete({
      userText: '删掉 epsilon.tmp 并查一下目录内容',
      fileNames: ['epsilon.tmp'],
      toolCalls: [
        { id: 'c1', name: 'Bash', arguments: { command: `rm -v '${path.join(tempDir, 'epsilon.tmp')}'` } },
        { id: 'c2', name: 'Bash', arguments: { command: `ls -la '${tempDir}'` } },
      ],
    });
    try {
      expect(nonDeleteShell.manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(nonDeleteShell.manager.sendMessage).toHaveBeenCalledTimes(1);
      expect(nonDeleteShell.center.list(SESSION_ID)[0]?.deletedTargetBasenames).toBeUndefined();
    } finally {
      nonDeleteShell.center.dispose();
    }

    // Relative-path Bash command in a different working_directory (or without observed cwd) must NOT be treated as pure delete.
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-delete-other-cwd-'));
    try {
      const differentCwd = await runTrackedDelete({
        userText: '删掉 zeta.tmp 并检查另一个目录的同名文件',
        fileNames: ['zeta.tmp'],
        toolCalls: [
          { id: 'c1', name: 'Bash', arguments: { command: `rm -v '${path.join(tempDir, 'zeta.tmp')}'` }, observedCwd: tempDir },
          { id: 'c2', name: 'Bash', arguments: { command: 'ls -la zeta.tmp', working_directory: otherDir }, observedCwd: otherDir },
        ],
      });
      try {
        expect(differentCwd.manager.deliverForegroundReply).not.toHaveBeenCalled();
        expect(differentCwd.manager.sendMessage).toHaveBeenCalledTimes(1);
        expect(differentCwd.center.list(SESSION_ID)[0]?.deletedTargetBasenames).toBeUndefined();
      } finally {
        differentCwd.center.dispose();
      }

      const unobservedRelativeCwd = await runTrackedDelete({
        userText: '删掉 eta.tmp 并跑一条相对路径检查',
        fileNames: ['eta.tmp'],
        toolCalls: [
          { id: 'c1', name: 'Bash', arguments: { command: `rm -v '${path.join(tempDir, 'eta.tmp')}'` } },
          { id: 'c2', name: 'Bash', arguments: { command: 'ls -la eta.tmp' } },
        ],
      });
      try {
        expect(unobservedRelativeCwd.manager.deliverForegroundReply).not.toHaveBeenCalled();
        expect(unobservedRelativeCwd.manager.sendMessage).toHaveBeenCalledTimes(1);
        expect(unobservedRelativeCwd.center.list(SESSION_ID)[0]?.deletedTargetBasenames).toBeUndefined();
      } finally {
        unobservedRelativeCwd.center.dispose();
      }

      // When tool_call_end reports the ground-truth cwd matching the deleted file's directory, relative-path verify still converges to one sentence.
      const observedMatchingCwd = await runTrackedDelete({
        userText: '帮我在后台删掉 theta.tmp',
        fileNames: ['theta.tmp'],
        toolCalls: [
          { id: 'c1', name: 'Bash', arguments: { command: 'rm -v theta.tmp' }, observedCwd: tempDir },
          { id: 'c2', name: 'Bash', arguments: { command: 'test -e theta.tmp && echo STILL || echo GONE' }, observedCwd: tempDir },
        ],
      });
      try {
        expect(observedMatchingCwd.manager.sendMessage).not.toHaveBeenCalled();
        expect(observedMatchingCwd.manager.deliverForegroundReply).toHaveBeenCalledTimes(1);
        expect(observedMatchingCwd.manager.deliverForegroundReply).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
          content: '已删除 theta.tmp。',
        }));
      } finally {
        observedMatchingCwd.center.dispose();
      }
    } finally {
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  // Real runs 2026-12-27: the host handed off only the deletion, then the fixed receipt ended the request.
  it.each([
    ['zh', '请先在前台帮我把临时草稿 FILE 删掉，然后再派一个后台任务读取工作区里的 meeting-notes.md 整理成 3 条要点写入 summary.md', { otherWork: true }],
    ['en', 'Please delete the temp draft at FILE first, then summarize meeting-notes.md into 3 bullet points', { otherWork: true }],
    ['unanswered', 'Please delete the temp draft at FILE first, then summarize meeting-notes.md into 3 bullet points', {}],
  ] as const)('continues the rest of the request after a host-scoped deletion (%s)', async (_label, request, answers) => {
    signals.mockResolvedValue(answers);
    const target = path.join(tempDir, 'temp-draft.txt');
    const { manager, center } = await runTrackedDelete({
      userText: request.replace('FILE', target), fileNames: ['temp-draft.txt'], hostScoped: true,
    });
    try {
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(manager.sendMessage).toHaveBeenCalledTimes(1);
      const [, , options] = manager.sendMessage.mock.calls[0] as unknown as [string, undefined, {
        turnSystemContext: string[]; allowedToolNames: string[]; deniedToolNames: string[];
      }];
      expect(options.allowedToolNames).toEqual(expect.arrayContaining(['delegate_task', 'Read']));
      expect(options.allowedToolNames).not.toContain('wake_noop');
      expect(options.deniedToolNames).not.toContain('delegate_task');
      // The host's own 「不要再对用户说它仍在后台运行」 must not read as the user declining background work.
      expect(wakeToolFace(manager, request)).toEqual(['Read', 'delegate_task']);
      expect(wakeToolFace(manager, '别交给后台')).toEqual(['Read']);
      expect(options.turnSystemContext.join('\n')).toContain('其余要求');
      expect(options.turnSystemContext.join('\n')).not.toContain('也不要从这一轮开始新的工作');
      expect(signals).toHaveBeenCalledWith('user', request.replace('FILE', '[TARGET]'), { otherWork: expect.objectContaining({ type: 'noul' }) });
      expect(center.list(SESSION_ID)[0]?.status).toBe('completed');
    } finally {
      center.dispose();
    }
  });

  it('keeps the one-sentence receipt when a host-scoped request asked only for the deletion', async () => {
    signals.mockResolvedValue({ otherWork: false });
    const { manager, center } = await runTrackedDelete({
      userText: `帮我把 ${path.join(tempDir, 'temp-draft.txt')} 删掉`, fileNames: ['temp-draft.txt'], hostScoped: true,
    });
    try {
      expect(manager.sendMessage).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({ content: '已删除 temp-draft.txt。' }));
    } finally {
      center.dispose();
    }
  });

  // Real run yd2 2026-12-27: the refused deletion was reported, and the notes summary was dropped without a word.
  it.each([
    ['the file is still there', undefined, '用户已经看到这个结果', true],
    ['the task failed', 'The deletion was denied', '没有删掉和摘要里写明的原因', false],
  ] as const)('continues the rest of the request when %s', async (_label, taskError, outcome, mayStaySilent) => {
    signals.mockResolvedValue({ otherWork: true });
    const request = `先把 ${path.join(tempDir, 'temp-draft.txt')} 删掉，然后把 meeting-notes.md 整理成 summary.md`;
    const { manager, center } = await runTrackedDelete({
      userText: request, fileNames: ['temp-draft.txt'], hostScoped: true, unlinkAll: false, denied: true, taskError,
    });
    try {
      await vi.waitFor(() => expect(manager.sendMessage).toHaveBeenCalledTimes(1));
      const [, , options] = manager.sendMessage.mock.calls[0] as unknown as [string, undefined, {
        turnSystemContext: string[]; allowedToolNames: string[];
      }];
      const contract = options.turnSystemContext.join('\n');
      expect(contract).toContain(outcome);
      expect(contract).toContain('不要重试删除');
      expect(contract).not.toContain('已经完成');
      expect(options.allowedToolNames.includes('wake_noop')).toBe(mayStaySilent);
      expect(wakeToolFace(manager, request)).toEqual(['Read', 'delegate_task']);
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(center.list(SESSION_ID)[0]?.status).toBe('failed');
    } finally {
      center.dispose();
    }
  });

  it('adds no second turn when the only thing asked for was the deletion that did not happen', async () => {
    signals.mockResolvedValue({ otherWork: false });
    const { manager, center } = await runTrackedDelete({
      userText: `帮我把 ${path.join(tempDir, 'temp-draft.txt')} 删掉`, fileNames: ['temp-draft.txt'], hostScoped: true, unlinkAll: false, denied: true,
    });
    try {
      await vi.waitFor(() => expect(signals).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      expect(manager.sendMessage).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(center.list(SESSION_ID)[0]?.leftoverPaths).toHaveLength(1);
    } finally {
      center.dispose();
    }
  });

  it('never asks about the rest of a request whose task the host did not narrow', async () => {
    const { manager, center } = await runTrackedDelete({ userText: '帮我在后台删掉 iota.tmp', fileNames: ['iota.tmp'] });
    try {
      expect(signals).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).toHaveBeenCalledTimes(1);
    } finally {
      center.dispose();
    }
  });

  it('does not send a delete-complete receipt when any tracked file is left behind', async () => {
    const { manager, center } = await runTrackedDelete({
      userText: '帮我删掉 leftover.tmp',
      fileNames: ['leftover.tmp'],
      unlinkAll: false,
    });
    try {
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(center.list(SESSION_ID)[0]?.deletedTargetBasenames).toBeUndefined();
      expect(center.list(SESSION_ID)[0]?.leftoverPaths).toHaveLength(1);
      expect(signals).not.toHaveBeenCalled();
      expect(manager.sendMessage).not.toHaveBeenCalled();
    } finally {
      center.dispose();
    }
  });
});
