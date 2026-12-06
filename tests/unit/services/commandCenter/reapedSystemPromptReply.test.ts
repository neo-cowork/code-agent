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
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

// FB-4070：后台任务卡在 macOS 自动化授权框被空闲回收后，主聊天必须和任务卡一个说法——
// 点「不允许」、要继续再说一次；不能交给模型轮（它曾回「允许或不允许都行」「去系统设置里打开」）。
const REPLY_ZH = '后台任务已停止：它在等系统授权框时超时了。这个授权框属于已停止的任务，请点「不允许」。要继续的话，再跟我说一次。';
const REPLY_EN = 'The background task stopped while waiting on a system permission prompt. That prompt belongs to the stopped task, so choose Don\'t Allow. To continue, ask me again.';
const OSASCRIPT = 'osascript -e \'tell application "Reminders" to count reminders\'';
const SESSION_ID = 'session-reaped-prompt';
const SLOT_TIMEOUT_MS = 1_000;

const SCOPE = createWorkspaceScope(SESSION_ID, [{
  sourceId: 'primary',
  path: '/tmp/reaped-prompt-project',
  role: 'primary',
  access: 'read_write',
}]);

type AgentEventObserver = (sessionId: string, event: AgentEvent, taskId?: string) => void;

/** 同一个假 TaskManager 同时喂给 SessionCommandCenter 和真实的 createForegroundWake。 */
class TestTaskManager extends EventEmitter {
  readonly sendMessage = vi.fn(async () => undefined);
  private readonly orchestrator = { isProcessing: () => false, sendMessage: this.sendMessage };
  private readonly observers = new Set<AgentEventObserver>();

  startBackgroundTask = vi.fn(async () => undefined);
  cancelBackgroundTask = vi.fn(async () => true);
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

  /** 子 run 的工具调用事件：和 TaskManager 广播给旁听者的形状一致（带 taskId）。 */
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
      workingDirectory: '/tmp/reaped-prompt-project',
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

/** 起一个真实 SessionCommandCenter 任务，让它的子 run 开一条 shell 调用后不再有动静，等空闲回收。 */
async function reapTaskWithInFlightCommand(input: {
  command: string;
  userText: string;
  locale: 'zh' | 'en';
}) {
  const manager = new TestTaskManager();
  const center = new SessionCommandCenter(manager as unknown as TaskManager, {
    projectTerminalResult: vi.fn(async () => undefined),
    wakeForegroundBrain: createWake(manager, input.userText),
    slotLedgerOptions: { slotTimeoutMs: SLOT_TIMEOUT_MS, cleanupIntervalMs: 100 },
    slotRecoveryLocale: input.locale,
  });
  const spawned = await center.spawn({
    sessionId: SESSION_ID,
    title: '数一下提醒事项',
    shortName: '提醒事项',
    laneKey: 'reminders',
    submissionKey: 'reminders-count',
    prompt: input.userText,
    workspaceScope: SCOPE,
    parentTurnId: 'turn-user',
  });
  if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
  manager.emitAgentEvent(SESSION_ID, {
    type: 'tool_call_start',
    data: { id: 'call-shell', name: 'Bash', arguments: { command: input.command } },
  }, spawned.task.id);

  await vi.advanceTimersByTimeAsync(SLOT_TIMEOUT_MS + 100);

  expect(manager.cancelBackgroundTask).toHaveBeenCalledWith(spawned.task.id, 'idle-reaped');
  await vi.waitFor(() => {
    expect(manager.deliverForegroundReply.mock.calls.length + manager.sendMessage.mock.calls.length).toBe(1);
  });
  return { manager, center, taskId: spawned.task.id };
}

describe('reaped background task with a macOS permission prompt possibly on screen (FB-4070)', () => {
  let dataDir = '';
  let previousDataDir: string | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T00:00:00.000Z'));
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-reaped-prompt-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('(a) posts the fixed zh Don\'t Allow reply and runs no model turn when a reaped task had osascript in flight', async () => {
    const { manager, center, taskId } = await reapTaskWithInFlightCommand({
      command: OSASCRIPT,
      userText: '后台帮我用 osascript 数一下提醒事项有几条',
      locale: 'zh',
    });
    try {
      expect(manager.sendMessage).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).toHaveBeenCalledTimes(1);
      expect(manager.deliverForegroundReply).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
        id: `session-reaped-system-prompt-${taskId}`,
        role: 'assistant',
        content: REPLY_ZH,
        metadata: { correlation: { turnId: 'turn-user' } },
      }));
      const reply = manager.deliverForegroundReply.mock.calls[0][1].content;
      expect(reply).toContain('「不允许」');
      expect(reply).not.toMatch(/系统设置|都可以|都行|点「允许」|点「好」/);
      // 任务卡这一侧的失败句与提示原样不变：主聊天和卡片现在说的是同一件事。
      expect(center.list(SESSION_ID)[0]).toMatchObject({
        status: 'failed',
        detail: '后台任务失败：命令已 1 秒没有响应，可以重试。系统授权框可能还在屏幕上，请手动点掉或点「不允许」。',
      });
    } finally {
      center.dispose();
    }
  });

  it('(b) still wakes the model normally when the reaped command cannot raise a permission prompt', async () => {
    const { manager, center } = await reapTaskWithInFlightCommand({
      command: 'python3 build.py',
      userText: '后台跑一下 python3 build.py',
      locale: 'zh',
    });
    try {
      expect(manager.deliverForegroundReply).not.toHaveBeenCalled();
      expect(manager.sendMessage).toHaveBeenCalledTimes(1);
      const [wakePrompt] = manager.sendMessage.mock.calls[0] as unknown as [string];
      expect(wakePrompt).toContain('后台任务失败：命令已 1 秒没有响应，可以重试');
      expect(wakePrompt).not.toContain('系统授权框');
      expect(center.list(SESSION_ID)[0]).toMatchObject({
        status: 'failed',
        detail: '后台任务失败：命令已 1 秒没有响应，可以重试',
      });
    } finally {
      center.dispose();
    }
  });

  it('(c) posts the fixed en reply when the user asked in English', async () => {
    const { manager, center, taskId } = await reapTaskWithInFlightCommand({
      command: OSASCRIPT,
      userText: 'In the background, use osascript to count my reminders.',
      locale: 'en',
    });
    try {
      expect(manager.sendMessage).not.toHaveBeenCalled();
      expect(manager.deliverForegroundReply).toHaveBeenCalledTimes(1);
      expect(manager.deliverForegroundReply).toHaveBeenCalledWith(SESSION_ID, expect.objectContaining({
        id: `session-reaped-system-prompt-${taskId}`,
        role: 'assistant',
        content: REPLY_EN,
        metadata: { correlation: { turnId: 'turn-user' } },
      }));
      const reply = manager.deliverForegroundReply.mock.calls[0][1].content;
      expect(reply).toContain('Don\'t Allow');
      expect(reply).not.toMatch(/System Settings|either/i);
      expect(center.list(SESSION_ID)[0]).toMatchObject({
        status: 'failed',
        detail: 'Background task failed: the command stopped responding for 1 second. You can retry it. A system permission prompt may still be on screen; dismiss it or choose Don\'t Allow.',
      });
    } finally {
      center.dispose();
    }
  });
});
