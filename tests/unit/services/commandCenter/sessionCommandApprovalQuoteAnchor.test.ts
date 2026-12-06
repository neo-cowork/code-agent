// ============================================================================
// N-FIX-APPROVAL-USERREQUEST-QUOTE-WRONG-TURN ④：后台 lane 审批卡引用「发起 spawn
// 的那一轮」用户原话——锚点在 delegate_task 的 ctx.sourceMessageId 处捕获，存任务、
// 随 launch 进 startBackgroundTask，审批请求上的 sourceMessageId 锚到那一行；
// 即使开工前会话里已经存进了新一轮用户消息，卡片也不引用到别轮的话。
// 链路走真 SessionCommandCenter.spawn / executeDelegateTask + 生产入口
// OrchestratorPermissionIsland.requestPermission + 真 SQLite SessionRepository，
// 不手拼任务对象、不手拼 payload。
// ============================================================================

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { Message, PermissionRequest } from '../../../../src/shared/contract';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';

const state = vi.hoisted(() => ({ repo: null as unknown, session: null as unknown }));
vi.mock('../../../../src/host/platform', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastToRenderer: vi.fn(),
}));
vi.mock('../../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../../src/host/services/infra/notificationService', () => ({ notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() } }));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getSession: () => state.session,
    getRecentMessages: (id: string, n: number) => (state.repo as { getRecentMessages(i: string, c: number): Message[] }).getRecentMessages(id, n),
    getDb: () => null,
  }),
}));
vi.mock('../../../../src/host/services/sessionAutomation/sessionAutomationService', () => ({
  getSessionAutomationService: () => ({ getBySourceRefId: () => null, matchStandingGrant: () => false, listStandingGrantEntries: () => [] }),
}));

import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { applyTestSessionSchema } from '../../../utils/applyTestSessionSchema';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import {
  SessionCommandCenter,
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { OrchestratorPermissionIsland } from '../../../../src/host/agent/orchestratorPermissions';
import { resetPermissionModeManager } from '../../../../src/host/permissions/modes';
import { bindToolGrantDatabase } from '../../../../src/host/permissions/toolGrantStore';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import type { AgentRunOptions } from '../../../../src/host/research/types';

const TURN_1_WORDS = "delete old-notes.txt from this folder, I don't need it anymore";
const TURN_2_WORDS = 'also delete the whole drafts folder';

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents = vi.fn(() => () => undefined);
  getSessionState = vi.fn(() => ({ status: 'idle' }));
  hasActivePrimaryRun = vi.fn(() => false);
}

const allow = vi.fn().mockResolvedValue({ allow: true }) as CanUseToolFn;

function toolContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 's1',
    workingDir: '/tmp/neo-data/work',
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: vi.fn(),
    ...overrides,
  } as ToolContext;
}

function launchOptionsOf(call = 0): AgentRunOptions | undefined {
  return FakeTaskManager_launchOptions[call];
}
let FakeTaskManager_launchOptions: Array<AgentRunOptions | undefined> = [];

let db: Database.Database;
let repo: SessionRepository;

function seedSession() {
  db.prepare(`INSERT INTO sessions (id, title, model_provider, model_name, working_directory, created_at, updated_at) VALUES ('s1','t','moonshot','kimi-k2.5','/tmp',1,1)`).run();
  state.session = { title: 't' };
}

async function emittedCard(sourceMessageId: string | undefined): Promise<PermissionRequest> {
  const events: PermissionRequest[] = [];
  const island = new OrchestratorPermissionIsland({
    getSettings: () => ({ ...DEFAULT_SETTINGS, permissions: { ...DEFAULT_SETTINGS.permissions, autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [] } }),
    isDevModeAutoApproveEnabled: () => false, getExecutionTopology: () => 'main', hasApprovalUi: () => true,
    onEvent: (event) => { if (event.type === 'permission_request') events.push(event.data as PermissionRequest); },
  });
  const result = island.requestPermission({
    tool: 'Bash', type: 'command', sessionId: 's1',
    details: { command: 'rm -v old-notes.txt' },
    sourceMessageId,
  });
  expect(events).toHaveLength(1);
  island.handlePermissionResponse(events[0].id, 'deny');
  await result;
  return events[0];
}

describe('command-center 后台 lane 的审批卡引用发起轮用户原话', () => {
  beforeEach(() => {
    bindToolGrantDatabase(null, true);
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    resetPermissionModeManager();
    db = new Database(':memory:');
    applyTestSessionSchema(db);
    seedSession();
    repo = new SessionRepository(db);
    state.repo = repo;
    FakeTaskManager_launchOptions = [];
  });
  afterEach(() => {
    resetSessionCommandCenterForTest();
    db.close();
  });

  it('delegate_task 在 spawn 时捕获 ctx.sourceMessageId 存到任务上', async () => {
    const workspaceScope = createWorkspaceScope('project-anchor', [{
      sourceId: 'src-anchor', path: '/tmp/anchor-project', role: 'primary', access: 'read_write',
    }]);
    const result = await executeDelegateTask(
      {
        title: '删除旧笔记',
        short_name: '删旧笔记',
        lane_key: 'lane-anchor',
        submission_key: 'sub-anchor',
        prompt: '删除 old-notes.txt',
      },
      toolContext({ sessionId: 's1', workspaceScope, sourceMessageId: 'msg-turn-1', runId: 'run-fg', turnId: 'turn-1' }),
      allow,
    );
    expect(result).toMatchObject({ ok: true });
    expect(getSessionCommandCenter().list('s1')).toEqual([
      expect.objectContaining({ approvalQuoteMessageId: 'msg-turn-1' }),
    ]);
  });

  it('④ spawn → launch → startBackgroundTask 带锚点，卡片引用发起轮而非更新消息', async () => {
    // turn 1 的用户原话先落库（发起 spawn 的那一轮）。
    repo.addMessage('s1', { id: 'msg-turn-1', role: 'user', content: TURN_1_WORDS, timestamp: 1000 } as unknown as Message);

    const manager = new FakeTaskManager();
    manager.startBackgroundTask.mockImplementation(async (_taskId: string, _sessionId: string, _message: string, _attachments?: unknown[], options?: AgentRunOptions) => {
      FakeTaskManager_launchOptions.push(options);
    });
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });

    const spawned = await center.spawn({
      sessionId: 's1',
      title: '删除旧笔记',
      shortName: '删旧笔记',
      laneKey: 'lane-quote',
      submissionKey: 'sub-quote',
      prompt: '删除 old-notes.txt',
      workspaceScope: createWorkspaceScope('project-quote', [{
        sourceId: 'src-quote', path: '/tmp/quote-project', role: 'primary', access: 'read_write',
      }]),
      approvalQuoteMessageId: 'msg-turn-1',
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');
    expect(spawned.task.approvalQuoteMessageId).toBe('msg-turn-1');
    // launch 把锚点随 run options 带进后台 lane。
    const anchor = launchOptionsOf(0)?.approvalQuoteMessageId;
    expect(anchor).toBe('msg-turn-1');

    // 竞态：排队/开工期间 turn 2 的用户消息已经落库——卡片必须仍引用 turn 1。
    repo.addMessage('s1', { id: 'msg-turn-2', role: 'user', content: TURN_2_WORDS, timestamp: 2000 } as unknown as Message);

    // 后台 lane 里审批请求带着透传下来的锚点，走生产入口出卡。
    const card = await emittedCard(anchor);
    expect(card.details.userRequest).toEqual({ text: TURN_1_WORDS, truncated: false });

    center.dispose();
  });
});
