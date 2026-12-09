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

import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  createForegroundWake,
  type ForegroundWakeDependencies,
} from '../../../../src/host/services/commandCenter/foregroundWake';
import { recordApprovedRmSettlementTargets } from '../../../../src/host/session/approvedRmSettlementTargets';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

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

describe('SessionCommandCenter + createForegroundWake single-sentence delete receipt', () => {
  let dataDir = '';
  let tempDir = '';
  let previousDataDir: string | undefined;
  let previousDryRun: string | undefined;

  beforeEach(() => {
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    previousDryRun = process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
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

  async function runTrackedDelete(input: {
    userText: string;
    fileNames: string[];
    unlinkAll?: boolean;
    artifacts?: Array<{ path: string; label: string; kind: 'file' }>;
    userInputCount?: number;
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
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
    recordApprovedRmSettlementTargets(SESSION_ID, spawned.task.id, fullPaths);
    for (const call of input.toolCalls ?? []) {
      manager.emitAgentEvent(SESSION_ID, {
        type: 'tool_call_start',
        data: call,
      }, spawned.task.id);
    }
    if (input.unlinkAll !== false) {
      for (const target of fullPaths) fs.unlinkSync(target);
    }

    const multiLineConclusion = [
      '已删除以下文件并完成检查：',
      ...fullPaths.map((target) => `- ${target}: 已删除`),
    ].join('\n');

    manager.emitTaskEvent({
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
    } finally {
      center.dispose();
    }
  });
});
