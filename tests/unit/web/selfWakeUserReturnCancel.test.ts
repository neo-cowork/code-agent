import express from 'express';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 全局 setup 把 better-sqlite3 mock 掉了；唤醒台账要真库跑真 SQL（与 wakeService.test.ts 同款）
vi.unmock('better-sqlite3');

import Database from 'better-sqlite3';
import { grantShortTierWait, resetShortTierWait, settleShortTierWait } from '../../../src/host/tools/shell/foregroundTier';
import type { Message, Session } from '../../../src/shared/contract';
import type { ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';
import type { DelegationOriginMarker } from '../../../src/shared/contract/queuedInput';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import { inMemorySessionsProjection, sessionMessagesProjection } from '../../../src/web/helpers/webSessionStore';
import { AgentWakeRepository } from '../../../src/host/services/core/repositories/AgentWakeRepository';
import { getWakeService } from '../../../src/host/services/wake/wakeService';

// PR#4425 I1：普通聊天里 sleep_until 的回执与 rule 3d 都对用户说「在那之前在这个对话里发新消息，
// 这次定时唤醒就会取消」。桌面 / web 主链 POST /api/run 直接跑 AgentLoop、不经 orchestrator，
// 这里走真路由 + 真唤醒台账，钉住：用户本人回来说话 → 定时唤醒在本轮开跑前撤掉、会话里留一条 system 痕迹；
// 等自动化的唤醒、本轮新设的唤醒、宿主生成的隐藏轮、别的会话委派进来的话都不动它。

type SendNow = (input: {
  id: string; sessionId: string; envelope: ConversationEnvelope; delegationOrigin?: DelegationOriginMarker;
}, route: 'active' | 'idle') => Promise<'sent' | 'steered' | 'queued'>;

const mocks = vi.hoisted(() => ({
  runs: 0,
  duringRun: undefined as undefined | (() => void),
  sendNow: undefined as undefined | SendNow,
  wakeRepo: undefined as unknown,
  db: {
    getDb: vi.fn((): unknown => ({})), getSession: vi.fn(), getMessages: vi.fn(() => []),
    getRecentMessages: vi.fn(() => []), getTodos: vi.fn(() => []),
    listRecordedWorkingDirectories: vi.fn(() => []), getSessionForkLineage: vi.fn(() => null),
    addMessage: vi.fn(), updateMessage: vi.fn(), updateSession: vi.fn(), createSessionWithId: vi.fn(),
    getAgentWakeRepo: () => mocks.wakeRepo,
  },
}));
vi.mock('../../../src/host/services/infra/logger', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/host/services/infra/logger')>(),
  createLogger: () => ({
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), setLevel: vi.fn(), dispose: vi.fn(),
  }),
}));
vi.mock('../../../src/host/model/quickModel', () => ({ quickTask: vi.fn(), isQuickModelAvailable: () => false }));
vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async () => ({ getConfig: () => ({
    modelConfig: { provider: 'xiaomi', model: 'test-model', apiKey: 'mock-key' }, systemPrompt: '',
  }) })),
}));
vi.mock('../../../src/cli/bootstrap', () => ({
  createAgentLoop: () => ({
    run: vi.fn(async () => { mocks.runs += 1; mocks.duringRun?.(); }),
    cancel: vi.fn(), steer: vi.fn(),
  }),
  createRunToolExecutor: () => ({ execute: vi.fn() }), getToolExecutor: () => undefined,
}));
vi.mock('../../../src/host/services/core/configService', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/host/services/core/configService')>(),
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(), isDevModeAutoApproveEnabled: () => false,
    getSettings: () => ({ ui: { language: 'zh' }, models: { providers: {} },
      permissions: { autoApprove: { read: true, write: false, execute: false, network: false } } }),
  }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => mocks.db }));
vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({ getWorkspaceScope: () => undefined }),
}));
vi.mock('../../../src/host/telemetry', () => ({ getTelemetryCollector: () => ({ endSession: vi.fn() }) }));

/** 与 schema.ts 的 agent_wakes 建表语句同形（抄自 wakeService.test.ts）。 */
const ledger = new Database(':memory:');
ledger.exec(`
  CREATE TABLE agent_wakes (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    due_at INTEGER,
    job_id TEXT,
    event_name TEXT,
    reason TEXT NOT NULL DEFAULT '',
    tool_scope_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    fired_at INTEGER
  )
`);
mocks.wakeRepo = new AgentWakeRepository(ledger);

const SID = 'wake-user-return-session';
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const NOTE = '你已回来，已取消 1 个定时唤醒';

function park(input: { kind: 'time' } | { kind: 'job'; jobId: string }): string {
  const parked = getWakeService().park({
    sessionId: SID, reason: '接着做周销售汇总',
    ...(input.kind === 'time' ? { kind: 'time', dueAt: Date.now() + TWO_HOURS_MS } : input),
  });
  if (!parked.ok) throw new Error(`park failed: ${parked.reason}`);
  return parked.record.id;
}
function statusOf(id: string): string | undefined {
  return (ledger.prepare('SELECT status FROM agent_wakes WHERE id = ?').get(id) as { status: string } | undefined)?.status;
}
/** 经宿主会话管理器落库的 system 行（撤掉定时唤醒时留的痕迹，与 orchestrator 路径同一个 helper）。 */
function persistedSystemRows(): Message[] {
  return mocks.db.addMessage.mock.calls
    .map(call => (call as unknown[])[1] as Message)
    .filter(message => message.role === 'system');
}

let server: Server | undefined;
let baseUrl = '';
let home = '';
let session: Session;
let messages: Message[];
const registry = new RunRegistry();

async function startApi() {
  const sm = {
    getSession: async () => ({ ...session, messages }),
    getMessages: vi.fn(async () => messages),
    updateSession: vi.fn(async (_id: string, updates: Partial<Session>) => { Object.assign(session, updates); }),
    addMessageToSession: async (_id: string, message: Message) => { messages.push(message); },
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createAgentRouter({
    runRegistry: registry, pendingLocalToolCalls: new Map(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    tryGetSessionManager: async () => sm, tryGetCLISessionManager: async () => sm,
    getSupabaseForSession: async () => null,
    getDurableRunRollout: () => ({ policy: resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'legacy' }), ready: true }),
    registerQueuedInputSendNowHook: (sendNow) => { mocks.sendNow = sendNow; },
  }));
  server = await new Promise<Server>(resolve => { const next = app.listen(0, '127.0.0.1', () => resolve(next)); });
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

/** 走真 web 主链发一轮（前端直连），等整段 SSE 流收完。 */
async function postRun(body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${baseUrl}/api/run`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: SID, ...body }),
  });
  const stream = await response.text();
  expect(response.status, stream).toBe(200);
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.runs = 0;
  mocks.duringRun = undefined;
  mocks.sendNow = undefined;
  mocks.db.getDb.mockImplementation(() => ({}));
  ledger.exec('DELETE FROM agent_wakes');
  home = await mkdtemp(path.join(tmpdir(), 'self-wake-return-'));
  vi.stubEnv('CODE_AGENT_HOME', home);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, '.code-agent'));
  setDbAvailable(true);
  messages = [];
  session = { id: SID, title: '周销售汇总', createdAt: 1, updatedAt: 1 } as Session;
  mocks.db.getSession.mockImplementation(() => session);
  await startApi();
});
afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve, reject) => server!.close(err => err ? reject(err) : resolve()));
  server = undefined;
  registry.clear();
  inMemorySessionsProjection.clear();
  sessionMessagesProjection.clear();
  setDbAvailable(false);
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});
afterAll(() => { ledger.close(); });

describe('POST /api/run：用户回到对话再发消息，撤掉定时唤醒（PR#4425 I1）', () => {
  it('refreshes the short-tier wait budget once per web turn', async () => {
    const spend = () => settleShortTierWait(SID, grantShortTierWait(SID, Number.MAX_SAFE_INTEGER).timeout);
    const grant = () => grantShortTierWait(SID, 1);
    const observations: ReturnType<typeof grant>[] = [];
    try {
      spend();
      expect(grant().refusal).toBeTruthy();
      mocks.duringRun = () => {
        observations.push(grant());
        spend();
        observations.push(grant());
      };
      await postRun({ prompt: '继续查看进度' });
      expect(observations).toEqual([{ timeout: 1 }, { timeout: 0, refusal: expect.any(String) }]);
    } finally {
      resetShortTierWait(SID);
    }
  });

  it('普通聊天再发一句：定时唤醒在本轮开跑前撤掉，等自动化的保留', async () => {
    const timeWake = park({ kind: 'time' });
    const jobWake = park({ kind: 'job', jobId: 'cron-weekly-report' });
    let statusWhenLoopRan: string | undefined;
    mocks.duringRun = () => { statusWhenLoopRan = statusOf(timeWake); };

    await postRun({ prompt: '我回来了，先帮我看看上周的数据对不对。' });

    expect(mocks.runs).toBe(1);
    expect(statusWhenLoopRan).toBe('cancelled');
    expect(statusOf(timeWake)).toBe('cancelled');
    expect(statusOf(jobWake)).toBe('pending');
    expect(persistedSystemRows()).toEqual([expect.objectContaining({ content: expect.stringContaining(NOTE) })]);
  });

  it('本轮里刚设的定时唤醒不会被这一轮自己撤掉', async () => {
    let parkedThisTurn = '';
    mocks.duringRun = () => { parkedThisTurn = park({ kind: 'time' }); };

    await postRun({ prompt: '我要出门开会了，两小时后叫我，继续把这份周销售汇总做完。' });

    expect(mocks.runs).toBe(1);
    expect(statusOf(parkedThisTurn)).toBe('pending');
    expect(persistedSystemRows()).toEqual([]);
  });

  it('宿主生成的隐藏轮（meta）不算用户回来', async () => {
    const timeWake = park({ kind: 'time' });

    await postRun({ prompt: '按已批准的计划继续执行。', historyVisibility: 'meta' });

    expect(mocks.runs).toBe(1);
    expect(statusOf(timeWake)).toBe('pending');
    expect(persistedSystemRows()).toEqual([]);
  });

  it.each([
    ['用户自己排队的话', undefined, 'cancelled', 1],
    ['别的会话委派进来的话', { delegationId: 'delegation-1', actionFingerprint: 'fingerprint-1' }, 'pending', 0],
  ] as const)('宿主抽干排队消息起轮：%s', async (_label, delegationOrigin, expectedStatus, notes) => {
    // 委派轮要读委派来源表；空库桩返回「查无此行」，让这一轮照常跑到 AgentLoop。
    mocks.db.getDb.mockImplementation(() => ({
      prepare: () => ({ get: () => undefined, all: () => [], run: () => ({ changes: 0 }) }),
    }));
    const timeWake = park({ kind: 'time' });

    const outcome = await mocks.sendNow!({
      id: 'queued-input-1', sessionId: SID,
      envelope: { content: '顺便把华东区的数据也加进去。', sessionId: SID },
      ...(delegationOrigin ? { delegationOrigin } : {}),
    }, 'idle');

    expect(outcome).toBe('sent');
    expect(mocks.runs).toBe(1);
    expect(statusOf(timeWake)).toBe(expectedStatus);
    expect(persistedSystemRows()).toHaveLength(notes);
  });
});

describe('foreground HTTP intake while a background task choice is pending', () => {
  it('answers before dispatch or interrupt, but a new request and an ordinary 排队 still start runs', async () => {
    const { bindOverflowCard } = await import('../../../src/host/tools/modules/commandCenter/overflowQueueChoice');
    const choose = vi.fn();
    const close = bindOverflowCard(SID, 'waiting', 'turn', choose);
    try {
      await postRun({ prompt: '排队，并给我一份新日报' });
      expect(mocks.runs).toBe(1);
      expect(choose).not.toHaveBeenCalled();
      await postRun({ prompt: '排着吧！' });
      expect(choose).toHaveBeenCalledWith('queue');
      expect(mocks.runs).toBe(1);
    } finally {
      close();
    }
    const finish = bindOverflowCard(SID, 'second', 'turn2', choose);
    try {
      const response = await fetch(`${baseUrl}/api/interrupt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: SID, content: '先不做。', expectedTurnId: 'turn2' }),
      });
      expect(await response.json()).toEqual({ success: true, data: { outcome: 'steered' } });
      expect(choose).toHaveBeenLastCalledWith('decline');
      expect(mocks.runs).toBe(1);
    } finally {
      finish();
    }
    await postRun({ prompt: '排队' });
    expect(mocks.runs).toBe(2);
  });
});
