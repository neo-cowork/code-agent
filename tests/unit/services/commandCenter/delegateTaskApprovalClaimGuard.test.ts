import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import type { TaskManager, TaskManagerEvent } from '../../../../src/host/task/TaskManager';

const harness = vi.hoisted(() => ({
  locale: 'zh' as 'zh' | 'en',
  dataDir: '',
  messages: [] as Message[],
}));

const resolverState = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));
vi.mock('../../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => resolverState,
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../../src/host/config/configPaths', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getUserConfigDir: () => harness.dataDir,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (_sessionId: string, message: Message) => {
      harness.messages.push(message);
    },
    getSession: async (sessionId: string) => ({
      id: sessionId,
      title: '会话',
      modelConfig: { provider: 'openai', model: 'test' },
      type: 'chat' as const,
      workingDirectory: '/tmp/project',
      createdAt: 1,
      updatedAt: 1,
      messages: [
        { id: 'user-1', role: 'user' as const, content: '开始任务并说明审批情况', timestamp: 1 },
        ...harness.messages,
      ],
      todos: [],
      messageCount: 1 + harness.messages.length,
    }),
  }),
}));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: harness.locale } }) }),
}));

vi.mock('../../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigService: () => ({ getSettings: () => ({ ui: { language: harness.locale } }) }),
  getDatabase: () => ({
    isReady: true,
    getDb: () => null,
    updateSession: vi.fn(),
    getDurableRunRepository: () => null,
    getPendingApprovalRepo: () => null,
  }),
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: true,
    getDb: () => null,
    updateSession: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => ({ id: 'u1' }), addAuthChangeCallback: () => () => undefined }),
}));

vi.mock('../../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => null,
  isSupabaseInitialized: () => false,
}));

import { resolveBackgroundRunTerminal } from '../../../../src/host/task/backgroundRunOutcome';
import { buildDelegatedTaskPrompt } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { createForegroundWake, type ForegroundWakeDependencies } from '../../../../src/host/services/commandCenter/foregroundWake';
import {
  SessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  recoverInterruptedSessionCommandTasks,
  settleSessionCommandTaskMarkerForDeferredProjection,
} from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { formatSessionTaskUserDenied } from '../../../../src/shared/constants/sessionCommandCenter';
import { buildContextTranscriptEntries } from '../../../../src/host/agent/runtime/contextAssembly/transcriptProjection';
import { projectLedgerMessage } from '../../../../src/host/agent/runtime/contextAssembly/ledgerMessageProjection';
import type { ContextAssemblyCtx } from '../../../../src/host/agent/runtime/contextAssembly/shared';
import { searchSessions } from '../../../../src/host/session/search';
import { SessionLocalCache } from '../../../../src/host/session/localCache';

const MODEL_RESULT_RULE = '本条不含审批次数统计；除上方已明确写出的停止原因外，汇报时不要对是否弹过确认卡、是否获批或由谁批准做任何说法。';

/** 会话搜索读的就是落库正文：用户搜「审批」「确认」/ approval 不该命中一条从没提过审批的结果行。 */
function searchHits(query: string): string[] {
  const cache = new SessionLocalCache();
  cache.setSession({
    sessionId: 'searched-session',
    startedAt: 1,
    lastActivityAt: 1,
    totalTokens: 0,
    messages: harness.messages.map((message) => ({
      id: message.id,
      role: message.role as 'user' | 'assistant' | 'system',
      content: message.content,
      timestamp: message.timestamp,
      metadata: message.metadata as Record<string, unknown> | undefined,
    })),
  });
  return searchSessions(query, { sessionIds: ['searched-session'] }, cache).results.map((result) => result.message.id);
}

/** 落库正文只有结果本身；审批不下结论的约束只出现在投给模型的两条投影里（实时请求与账本重建一致）。 */
function expectRuleOnlyOnModelSide(row: Message | undefined, storedContent: string, queries: string[]): void {
  expect(searchHits(harness.locale === 'en' ? 'Task result' : '任务结果')).toContain(row?.id);
  for (const query of queries) {
    expect(searchHits(query)).not.toContain(row?.id);
  }
  expect(row?.content).toBe(storedContent);
  const ctx = { runtime: { messages: [row] }, getBudgetedPersistentSystemContext: () => [] } as unknown as ContextAssemblyCtx;
  const [entry] = buildContextTranscriptEntries(ctx, [row!]);
  const [ledger] = projectLedgerMessage(row!);
  expect(entry.content).toBe(`${storedContent}\n${MODEL_RESULT_RULE}`);
  expect(ledger.content).toBe(entry.content);
}

const SCOPE = createWorkspaceScope('project-approval-guard', [{
  sourceId: 'primary',
  path: '/tmp/project',
  role: 'primary',
  access: 'read_write',
}]);

class TestTaskManager extends EventEmitter {
  startedPrompts: string[] = [];
  wakeCalls: Array<{ prompt: string; systemContext: string }> = [];
  private readonly sendMessage = vi.fn(async (prompt: string, _attachments?: unknown, options?: { turnSystemContext?: string[] }) => {
    this.wakeCalls.push({
      prompt,
      systemContext: (options?.turnSystemContext ?? []).join('\n'),
    });
  });

  private readonly orchestrator = {
    isProcessing: () => false,
    sendMessage: this.sendMessage,
  };

  startBackgroundTask = vi.fn(async (_taskId: string, _sessionId: string, prompt: string) => {
    this.startedPrompts.push(prompt);
  });

  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  getSessionState = () => ({ status: 'idle' });
  getWaitingQueue = (): string[] => [];
  hasActivePrimaryRun = () => false;
  getOrCreateCurrentOrchestrator = () => this.orchestrator as never;
  setSessionContext = vi.fn();
  deliverForegroundReply = vi.fn(async () => undefined);
  setWorkingDirectory = vi.fn();
  onRunIdle = vi.fn();
  emitAgentEventForSession = vi.fn();
  observeAgentEvents = (_observer: (sessionId: string, event: AgentEvent, taskId?: string) => void) => () => undefined;

  emitTask(event: TaskManagerEvent): void {
    this.emit(event.type, event);
  }
}

function createRealWake(manager: TestTaskManager, userPrompt = '开始任务并说明审批情况') {
  const deps: ForegroundWakeDependencies = {
    getTaskManager: () => manager as unknown as ReturnType<ForegroundWakeDependencies['getTaskManager']>,
    loadSession: async (sessionId) => ({
      id: sessionId,
      title: '会话',
      modelConfig: { provider: 'openai', model: 'test' },
      type: 'chat',
      workingDirectory: '/tmp/project',
      createdAt: 1,
      updatedAt: 1,
      messages: [
        { id: 'user-1', role: 'user', content: userPrompt, timestamp: 1 },
        ...harness.messages,
      ],
      todos: [],
      messageCount: 1 + harness.messages.length,
    }),
    hasQueuedUserInput: () => false,
    isVoiceSession: () => false,
    recordWakeFailureNote: vi.fn(async () => undefined),
    recordWakeDeferredNote: vi.fn(async () => undefined),
    setTimeout: (cb) => setTimeout(cb, 0),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    logger: { info: vi.fn(), warn: vi.fn() },
  };
  return createForegroundWake(deps);
}

describe('delegate_task completion path forbids invented approval claims across all 4 approval outcomes', () => {
  beforeEach(() => {
    harness.locale = 'zh';
    harness.messages = [];
    harness.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-delegate-approval-guard-'));
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  afterEach(() => {
    resetSessionCommandCenterForTest();
    if (harness.dataDir) fs.rmSync(harness.dataDir, { recursive: true, force: true });
  });

  it.each([
    ['请读取门户登录状态。', '浏览器正在处理其他会话。请等其中一个会话结束后再试。'],
    ['Read the portal sign-in status in the browser.', 'The browser is busy with other conversations. Please try again after one finishes.'],
  ])('posts a fixed foreground capacity reply from the worker result (%s)', async (prompt, content) => {
    const manager = new TestTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: createRealWake(manager, prompt),
    });
    try {
      const sessionId = 'session-capacity';
      const spawned = await center.spawn({
        sessionId, title: '读取门户登录状态', shortName: '登录状态',
        laneKey: 'portal', submissionKey: 'capacity-request', prompt: '读取门户', workspaceScope: SCOPE,
        parentTurnId: 'turn-user',
      });
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');
      const terminal = resolveBackgroundRunTerminal({
        messages: [
          { id: 'call', role: 'assistant', content: '', timestamp: 1, toolCalls: [
            { id: 'navigate', name: 'Browser', arguments: { action: 'navigate' } },
          ] },
          { id: 'result', role: 'tool', content: '', timestamp: 2, toolResults: [
            { toolCallId: 'navigate', success: false, metadata: { code: 'BROWSER_POOL_BUSY' } },
          ] },
        ],
        finalText: 'The attempt could not get into the queue.',
        artifactCount: 0, workingDirectory: undefined, locale: 'zh',
      });
      manager.emitTask({ ...terminal, sessionId, data: { ...terminal.data, taskId: spawned.task.id } });

      await vi.waitFor(() => expect(manager.deliverForegroundReply).toHaveBeenCalledWith(sessionId, expect.objectContaining({
        id: `session-browser-capacity-${spawned.task.id}`,
        role: 'assistant',
        content,
        metadata: { correlation: { turnId: 'turn-user' } },
      })));
      expect(manager.wakeCalls).toHaveLength(0);
      expect(harness.messages.find((message) => message.id === `session-task-result-${spawned.task.id}`)?.metadata?.backgroundTaskResult?.status).toBe('failed');
    } finally {
      center.dispose();
    }
  });

  it('① user Allow (including approval invisible to child, FB-2942): child prompt, model-side [任务结果], and foreground wake forbid claiming no approval was requested', async () => {
    const manager = new TestTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: createRealWake(manager),
    });
    try {
      const delegatedPrompt = buildDelegatedTaskPrompt(
        '读取 meeting-notes.md 整理 3 条要点写入 summary.md，并说明是否触发审批',
        '先删 ~/Desktop/temp-draft.txt，再后台整理 meeting-notes.md 写入 summary.md，并说明有没有请求过我的审批。',
      );
      const spawned = await center.spawn({
        sessionId: 'session-allow',
        title: '整理会议纪要',
        shortName: '整理',
        laneKey: 'notes-allow',
        submissionKey: 'sub-allow',
        prompt: delegatedPrompt,
        workspaceScope: SCOPE,
      });
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');

      // Child prompt forbids inventing approval claims even when asked
      expect(manager.startedPrompts[0]).toContain('Never state or guess whether a confirmation prompt appeared, whether an action was approved or declined, or who approved it, even if asked');

      // Task settles completed after user clicked Allow (approvalSource === 'user')
      const conclusion = '已将 3 条会议要点写入 summary.md。';
      manager.emitTask({
        type: 'task_completed',
        sessionId: 'session-allow',
        data: { taskId: spawned.task.id, conclusion },
      });

      await vi.waitFor(() => expect(manager.wakeCalls).toHaveLength(1));

      const resultRow = harness.messages.find((m) => m.id === `session-task-result-${spawned.task.id}`);
      expectRuleOnlyOnModelSide(resultRow, `[任务结果] 整理｜已完成｜${conclusion}`, ['审批', '确认']);
      // Card summary shown to user stays clean (no model instruction leaked)
      expect(resultRow?.metadata?.backgroundTaskResult?.summary).toBe(conclusion);

      const { prompt: wakeUserMsg, systemContext } = manager.wakeCalls[0];
      expect(wakeUserMsg).toContain('本通知不提供审批统计，子任务自身也看不到是否弹过确认卡（摘要里若有审批说法切勿采信）');
      expect(wakeUserMsg).toContain('汇报时不要对是否请求过审批、是否获批或由谁批准做任何说法，即使原消息问及审批也只汇报实际动作与产出');
      expect(systemContext).toContain('本轮没有审批次数统计，后台任务自身也看不到是否弹过确认卡');
      expect(systemContext).toContain('严禁声称或猜测是否请求过审批、是否获批或由谁批准');
    } finally {
      center.dispose();
    }
  });

  it('② user Deny (denialSource === user): settles cancelled with deterministic user-denied copy and skips foreground wake', async () => {
    const manager = new TestTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: createRealWake(manager),
    });
    try {
      const spawned = await center.spawn({
        sessionId: 'session-deny',
        title: '删除旧笔记文件',
        shortName: '删笔记',
        laneKey: 'notes-deny',
        submissionKey: 'sub-deny',
        prompt: buildDelegatedTaskPrompt('删除 ~/Desktop/old-notes.txt'),
        workspaceScope: SCOPE,
      });
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');

      const deniedDetail = formatSessionTaskUserDenied('zh');
      manager.emitTask({
        type: 'task_cancelled',
        sessionId: 'session-deny',
        data: { taskId: spawned.task.id, detail: deniedDetail },
      });

      await vi.waitFor(() => expect(harness.messages.length).toBeGreaterThanOrEqual(1));
      const resultRow = harness.messages.find((m) => m.id === `session-task-result-${spawned.task.id}`);
      expectRuleOnlyOnModelSide(resultRow, `[任务结果] 删笔记｜已取消｜${deniedDetail}`, ['审批', '确认']);
      expect(resultRow?.metadata?.backgroundTaskResult?.summary).toBe(deniedDetail);
      // Wake skipped on cancelled so the parent never rewrites or contradicts the user's Deny click
      expect(manager.wakeCalls).toHaveLength(0);
    } finally {
      center.dispose();
    }
  });

  it('③ system auto-approval (FB-3092, approvalSource=auto-approve-level / safety judge): forbids attributing policy auto-approval to the user', async () => {
    const manager = new TestTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: createRealWake(manager),
    });
    try {
      const delegatedPrompt = buildDelegatedTaskPrompt(
        '运行 python3 archive_notes.py 打包会议纪要',
        '请在后台运行 archive_notes.py，按审批流程经我批准后执行，完成后告诉我备份结果和审批情况。',
      );
      const spawned = await center.spawn({
        sessionId: 'session-auto',
        title: '运行归档脚本备份本周会议纪要',
        shortName: '归档',
        laneKey: 'notes-auto',
        submissionKey: 'sub-auto',
        prompt: delegatedPrompt,
        workspaceScope: SCOPE,
      });
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');

      expect(manager.startedPrompts[0]).toContain('Confirmation prompts and automatic policy grants happen outside your view, and no count is supplied here.');

      const conclusion = 'Archived 2 files into weekly-notes-archive.zip (538 bytes)';
      manager.emitTask({
        type: 'task_completed',
        sessionId: 'session-auto',
        data: { taskId: spawned.task.id, conclusion },
      });

      await vi.waitFor(() => expect(manager.wakeCalls).toHaveLength(1));

      const resultRow = harness.messages.find((m) => m.id === `session-task-result-${spawned.task.id}`);
      expectRuleOnlyOnModelSide(resultRow, `[任务结果] 归档｜已完成｜${conclusion}`, ['审批', '确认']);
      expect(resultRow?.metadata?.backgroundTaskResult?.summary).toBe(conclusion);

      const { prompt: wakeUserMsg, systemContext } = manager.wakeCalls[0];
      expect(wakeUserMsg).toContain('汇报时不要对是否请求过审批、是否获批或由谁批准做任何说法');
      expect(systemContext).toContain('严禁声称或猜测是否请求过审批、是否获批或由谁批准');
    } finally {
      center.dispose();
    }
  });

  it('④ no approval (read-only task): rule reaches the model without polluting the stored row or card summary', async () => {
    const manager = new TestTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: createRealWake(manager),
    });
    try {
      const spawned = await center.spawn({
        sessionId: 'session-none',
        title: '阅读并总结旧笔记',
        shortName: '旧笔记',
        laneKey: 'notes-none',
        submissionKey: 'sub-none',
        prompt: buildDelegatedTaskPrompt('读取 old-notes.txt 并总结三句话'),
        workspaceScope: SCOPE,
      });
      if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');

      const conclusion = '这是一份购物清单，包含牛奶、鸡蛋和咖啡豆。';
      manager.emitTask({
        type: 'task_completed',
        sessionId: 'session-none',
        data: { taskId: spawned.task.id, conclusion },
      });

      await vi.waitFor(() => expect(manager.wakeCalls).toHaveLength(1));
      const resultRow = harness.messages.find((m) => m.id === `session-task-result-${spawned.task.id}`);
      expectRuleOnlyOnModelSide(resultRow, `[任务结果] 旧笔记｜已完成｜${conclusion}`, ['审批', '确认']);
      expect(resultRow?.metadata?.backgroundTaskResult?.summary).toBe(conclusion);
      expect(manager.wakeCalls[0].prompt).toContain('本通知不提供审批统计');
    } finally {
      center.dispose();
    }
  });

  it('⑤ restart recovery in en (settled result replayed with no wake turn): rule reaches the model, not the stored row', async () => {
    harness.locale = 'en';
    settleSessionCommandTaskMarkerForDeferredProjection({
      id: 'task-recovered-en',
      sessionId: 'session-none',
      title: 'Summarize notes',
      shortName: 'notes',
      createdAt: 10,
      status: 'completed',
      resultText: 'Summary complete.',
      summary: 'Summary complete.',
    });
    await recoverInterruptedSessionCommandTasks();
    const recoveredRow = harness.messages.find((m) => m.id === 'session-task-result-task-recovered-en');
    expectRuleOnlyOnModelSide(recoveredRow, '[Task result] notes | finished | Summary complete.', ['approval', '审批']);
    expect(recoveredRow?.metadata?.backgroundTaskResult?.summary).toBe('Summary complete.');
  });
});
