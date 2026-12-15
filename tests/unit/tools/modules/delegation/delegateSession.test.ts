import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');

vi.mock('../../../../../src/host/config/hostUiLocale', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/config/hostUiLocale')>(),
  getHostUiLocale: vi.fn(() => 'en'),
}));

// ADR-072 E6 打点：捕获 PostHog 与 host log 的结局记录（两处都 mock，测试不写真日志）。
const loggerInfo = vi.hoisted(() => vi.fn());
const loggerWarn = vi.hoisted(() => vi.fn());
// 澄清守卫在会话里读不到用户消息时的留痕 warn（与本文件其余断言的 warn 无关）。
const nonGuardWarnCalls = () => loggerWarn.mock.calls.filter((call) => !String(call[0] ?? '').includes('clarify guard'));
const trackNodeCalls: Array<{ event: string; properties?: Record<string, unknown> }> = [];
vi.mock('../../../../../src/host/observability/posthogNode', () => ({
  trackNode: vi.fn((event: string, properties?: Record<string, unknown>) => {
    trackNodeCalls.push({ event, properties });
  }),
}));
vi.mock('../../../../../src/host/services/infra/logger', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../../../src/host/services/infra/logger')>();
  return {
    ...mod,
    createLogger: () => ({ info: loggerInfo, warn: loggerWarn, error: () => {}, debug: () => {} }),
  };
});

import { applySchema } from '../../../../../src/host/services/core/database/schema';
import { SessionDelegationRepository } from '../../../../../src/host/services/core/repositories/SessionDelegationRepository';
import { QueuedInputRepository } from '../../../../../src/host/services/core/repositories/QueuedInputRepository';
import { DurableRunRepository } from '../../../../../src/host/services/core/repositories/DurableRunRepository';
import { commitDelegation } from '../../../../../src/host/services/delegation/delegationDelivery';
import { deriveActionFingerprint, deriveSubmissionKey } from '../../../../../src/host/services/delegation/delegationKeys';
import { getDelegationCandidateSecret } from '../../../../../src/host/services/delegation/delegationToolRuntime';
import { projectSessionCandidates } from '../../../../../src/host/services/delegation/delegationCandidates';
import { getHostUiLocale } from '../../../../../src/host/config/hostUiLocale';
import { delegateSessionModule, executeDelegateSession } from '../../../../../src/host/tools/modules/delegation/delegateSession';

const ctx = {
  sessionId: 'origin', turnId: 'turn-1', workingDir: '/workspace/origin',
  workspace: '/workspace/origin', modelConfig: { provider: 'local', model: 'test' },
  workspaceScope: { projectId: 'p', primaryRoot: '/workspace/origin', roots: [{ sourceId: 's', path: '/workspace/origin', access: 'read_write', role: 'primary' }], version: '1' },
  abortSignal: new AbortController().signal,
} as never;

const setRuntime = (value: unknown) => {
  (ctx as unknown as { delegationRuntime?: unknown }).delegationRuntime = value;
};

afterEach(() => {
  delete process.env.CODE_AGENT_CROSS_SESSION_DELEGATION;
  setRuntime(undefined);
  trackNodeCalls.length = 0;
  loggerInfo.mockClear();
  loggerWarn.mockClear();
});

describe('delegate_session', () => {
  it('passes admission and commits one delegation plus one queued row', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const now = 100;
    const sessions = [{ id: 'target', title: 'Target', workingDirectory: '/workspace/origin', updatedAt: now, sessionType: 'chat' as const, engineKind: 'native' }];
    const projection = projectSessionCandidates(sessions, { originSessionId: 'origin', now, secret: getDelegationCandidateSecret() });
    const notify = vi.fn();
    setRuntime({
      getDb: () => db,
      listSessions: () => sessions,
      getSessionRow: (id: string) => id === 'target' ? { id, title: 'Target', workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native', modelConfig: { provider: 'local', model: 'test' } } : null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: notify,
      now: () => now,
    });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: projection.candidateSetId, candidateRef: projection.candidates[0].candidateRef, text: 'do it' }, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    if (result.ok === true) {
      expect(JSON.parse(result.output)).toEqual({ delegationId: expect.any(String), target: 'Target', status: 'active', queuedAhead: 0 });
      expect(result.meta).not.toHaveProperty('reused');
      expect(JSON.parse(result.output)).not.toHaveProperty('reused');
      // 渲染端「查看目标会话」按钮要的目标 id：只在 meta，模型可见的 output 不带。
      expect(result.meta).toMatchObject({ targetSessionId: 'target' });
      expect(JSON.parse(result.output)).not.toHaveProperty('targetSessionId');
    }
    expect(new SessionDelegationRepository(db).listByTargetSession('target')).toHaveLength(1);
    expect(db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: 1 });
    expect(notify).toHaveBeenCalledWith('target');
    db.close();
  });

  it('candidate set stale is a structured rejection with no write', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    setRuntime({ listSessions: () => [], now: () => 1 });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: 'stale', candidateRef: 'ref', text: 'do it' }, ctx, async () => ({ allow: true }));
    expect(result).toMatchObject({ ok: false, code: 'DELEGATION_REJECTED' });
    expect((result as { error: string }).error).toContain('candidate_set_stale');
  });

  it('rework r2: distinct same-turn payloads coexist even when admission misses the first commit', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    // Admission reads the pre-commit DB. The write sees the first call already committed.
    const open = () => {
      const handle = new Database(':memory:');
      applySchema(handle, { info() {}, warn() {}, error() {}, debug() {} } as never);
      return handle;
    };
    const pre = open();
    const post = open();
    const targetIdentity = 'session:target';
    const actionFingerprint = deriveActionFingerprint({ action: 'delegate_existing', targetIdentity, content: 'first body', attachmentRefs: [] });
    const submissionKey = deriveSubmissionKey({ originSessionId: 'origin', originTurnId: 'turn-1', action: 'delegate_existing', targetIdentity, actionFingerprint });
    commitDelegation(post, {
      delegationId: 'winner', originSessionId: 'origin', originTurnId: 'turn-1', disposition: 'delegate_existing',
      targetSessionId: 'target', submissionKey,
      actionFingerprint,
      envelope: { content: 'first body', sessionId: 'target' }, now: 1,
    });
    const now = 100;
    const sessions = [{ id: 'target', title: 'Target', workingDirectory: '/workspace/origin', updatedAt: now, sessionType: 'chat' as const, engineKind: 'native' }];
    const projection = projectSessionCandidates(sessions, { originSessionId: 'origin', now, secret: getDelegationCandidateSecret() });
    const notify = vi.fn();
    let dbCalls = 0;
    setRuntime({
      getDb: () => { dbCalls += 1; return dbCalls <= 2 ? pre : post; },
      listSessions: () => sessions,
      getSessionRow: (id: string) => id === 'target' ? { id, title: 'Target', workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native', modelConfig: { provider: 'local', model: 'test' } } : null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: notify,
      now: () => now,
    });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: projection.candidateSetId, candidateRef: projection.candidates[0].candidateRef, text: 'second body' }, ctx, async () => ({ allow: true }));
    expect(result).toMatchObject({ ok: true, meta: { status: 'active' } });
    expect(notify).toHaveBeenCalledOnce();
    const rows = new QueuedInputRepository(post).listBySession('target');
    expect(rows.map((row) => JSON.parse(row.envelopeJson).content)).toEqual(['first body', 'second body']);
    pre.close();
    post.close();
  });

  // rework r3：G4 同指纹重放 ≠ 还能投。行已 stopped/aborted/superseded 时
  // 载荷永久暂停（INV-6 撤回不复活），回执必须照实报状态，不得硬编码 active。
  const commitFirstDelegation = (db: InstanceType<typeof Database>) => {
    const targetIdentity = 'session:target';
    const actionFingerprint = deriveActionFingerprint({ action: 'delegate_existing', targetIdentity, content: 'do it', attachmentRefs: [] });
    const submissionKey = deriveSubmissionKey({ originSessionId: 'origin', originTurnId: 'turn-1', action: 'delegate_existing', targetIdentity, actionFingerprint });
    commitDelegation(db, {
      delegationId: 'd-1', originSessionId: 'origin', originTurnId: 'turn-1', disposition: 'delegate_existing',
      targetSessionId: 'target', submissionKey,
      actionFingerprint,
      envelope: { content: 'do it', sessionId: 'target' }, now: 1,
    });
    return { targetIdentity, submissionKey };
  };

  it('rework r3：同指纹重放遇 active 委托 → 重用回执照实报 active，不重复入队', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const now = 100;
    commitFirstDelegation(db);
    const sessions = [{ id: 'target', title: 'Target', workingDirectory: '/workspace/origin', updatedAt: now, sessionType: 'chat' as const, engineKind: 'native' }];
    const projection = projectSessionCandidates(sessions, { originSessionId: 'origin', now, secret: getDelegationCandidateSecret() });
    const notify = vi.fn();
    setRuntime({
      getDb: () => db,
      listSessions: () => sessions,
      getSessionRow: (id: string) => id === 'target' ? { id, title: 'Target', workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native', modelConfig: { provider: 'local', model: 'test' } } : null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: notify,
      now: () => now,
    });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: projection.candidateSetId, candidateRef: projection.candidates[0].candidateRef, text: 'do it' }, ctx, async () => ({ allow: true }));
    if (result.ok !== true) throw new Error('active reuse must stay a success receipt');
    expect(result.meta).toMatchObject({ delegationId: 'd-1', status: 'active', reused: true });
    expect(JSON.parse(result.output)).toMatchObject({ delegationId: 'd-1', status: 'active', reused: true });
    expect(db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: 1 });
    expect(notify).not.toHaveBeenCalled();
    db.close();
  });

  it.each([
    ['stopped', (repo: SessionDelegationRepository, at: number) => repo.markStopped('d-1', { reason: 'user' }, at)],
    ['aborted', (repo: SessionDelegationRepository, at: number) => repo.markAborted('d-1', 'retracted_by_user', at)],
    ['superseded', (repo: SessionDelegationRepository, at: number) => repo.markSuperseded('d-1', at)],
  ] as const)('rework r3：同指纹重放遇已停委托 %s → 非成功回执照实报状态、不入新队', async (status, stop) => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const now = 100;
    commitFirstDelegation(db);
    stop(new SessionDelegationRepository(db), now + 1);
    const sessions = [{ id: 'target', title: 'Target', workingDirectory: '/workspace/origin', updatedAt: now, sessionType: 'chat' as const, engineKind: 'native' }];
    const projection = projectSessionCandidates(sessions, { originSessionId: 'origin', now, secret: getDelegationCandidateSecret() });
    const notify = vi.fn();
    setRuntime({
      getDb: () => db,
      listSessions: () => sessions,
      getSessionRow: (id: string) => id === 'target' ? { id, title: 'Target', workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native', modelConfig: { provider: 'local', model: 'test' } } : null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: notify,
      now: () => now,
    });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: projection.candidateSetId, candidateRef: projection.candidates[0].candidateRef, text: 'do it' }, ctx, async () => ({ allow: true }));
    if (result.ok !== false) throw new Error(`${status} reuse must not be reported as a success receipt`);
    expect(result.code).toBe('DELEGATION_REJECTED');
    expect(result.error).toContain('delegation_not_active');
    expect(result.error).toContain(status);
    // 不复活、不补投：队列与委托行都只有原来那一行，零成功副作用
    expect(db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: 1 });
    expect(new SessionDelegationRepository(db).listByTargetSession('target')).toHaveLength(1);
    expect(new SessionDelegationRepository(db).get('d-1')?.status).toBe(status);
    expect(notify).not.toHaveBeenCalled();
    db.close();
  });
});

// ============================================================================
// 逐码拒绝表（④）：每个拒绝码都走完整 executeDelegateSession 管线，断言
// 结构化拒绝 + AskUserQuestion 追问话术 + 零落行（不产出 create_new、不绑定会话）。
// 纯门（K1B admitDelegation）已有逐码单测；这里钉的是工具边界把它们全部翻成
// 同一个结构化拒绝形状，任何一条路径都不静默转成 create_new。
// ============================================================================
describe('delegate_session rejection codes (per-code, full pipeline)', () => {
  const bareCtx = {
    sessionId: 'origin', turnId: 'turn-1', workingDir: '/workspace/origin',
    modelConfig: { provider: 'local', model: 'test' },
    abortSignal: new AbortController().signal,
  } as never;
  const setBareRuntime = (value: unknown) => {
    (bareCtx as unknown as { delegationRuntime?: unknown }).delegationRuntime = value;
  };

  function fixture(overrides: Record<string, unknown> = {}) {
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const now = 100;
    const sessions = [{ id: 'target', title: 'Target', workingDirectory: '/workspace/origin', updatedAt: now, sessionType: 'chat' as const, engineKind: 'native' }];
    const runtime = {
      getDb: () => db,
      listSessions: () => sessions,
      getSessionRow: (id: string) => (id === 'target' || id === 'origin')
        ? { id, title: id === 'target' ? 'Target' : 'Origin', workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native' }
        : null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [] as Array<{ context: { sessionId: string; workspace?: string } }>,
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: () => {},
      now: () => now,
      ...overrides,
    };
    const projection = projectSessionCandidates(sessions, { originSessionId: 'origin', now, secret: getDelegationCandidateSecret() });
    return { db, now, runtime, projection };
  }

  type Case = {
    code: string;
    /** 在哪个 ctx 上调（bareCtx 无 workspaceScope，供 G8 用）。 */
    useBareCtx?: boolean;
    /** 预置的委托行数（self_route 的 correct 需要一行 active 目标=origin 的链）。 */
    presetRows?: number;
    build: (fixed: ReturnType<typeof fixture>) => { args: Record<string, unknown>; runtime: Record<string, unknown> };
  };

  const cases: Case[] = [
    {
      code: 'ambiguous',
      build: (fixed) => ({ args: { action: 'delegate_existing', candidateRef: 'no-such-ref', text: 'do it' }, runtime: fixed.runtime }),
    },
    {
      code: 'candidate_set_stale',
      build: (fixed) => ({ args: { action: 'delegate_existing', candidateSetId: 'stale-set', candidateRef: 'whatever', text: 'do it' }, runtime: fixed.runtime }),
    },
    {
      code: 'invalid_call',
      build: (fixed) => ({ args: { action: 'restart', delegationId: 'd-1' }, runtime: fixed.runtime }),
    },
    {
      code: 'invalid_call',
      build: (fixed) => ({ args: { action: 'delegate_existing', sessionId: 'target', candidateRef: 'r', text: 'do it' }, runtime: fixed.runtime }),
    },
    {
      code: 'invalid_call',
      build: (fixed) => ({ args: { action: 'create_new', workspace: '/etc', text: 'do it' }, runtime: fixed.runtime }),
    },
    {
      code: 'invalid_call',
      build: (fixed) => ({ args: { action: 'stop' }, runtime: fixed.runtime }),
    },
    {
      code: 'target_unavailable',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: { ...fixed.runtime, getSessionRow: (id: string) => (id === 'target' ? { id, workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native', isArchived: true } : null) },
      }),
    },
    {
      code: 'not_delegatable',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: { ...fixed.runtime, getSessionRow: (id: string) => (id === 'target' ? { id, workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'codex_cli' } : null) },
      }),
    },
    {
      code: 'workspace_boundary',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: {
          ...fixed.runtime,
          listSessions: () => [{ id: 'target', title: 'Target', workingDirectory: '/outside/target', updatedAt: fixed.now, sessionType: 'chat' as const, engineKind: 'native' }],
          getSessionRow: (id: string) => (id === 'target' ? { id, workingDirectory: '/outside/target', sessionType: 'chat', engineKind: 'native' } : null),
        },
      }),
    },
    {
      code: 'write_conflict',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: { ...fixed.runtime, getRuns: () => [{ context: { sessionId: 'bystander', workspace: '/workspace/origin' } }] },
      }),
    },
    {
      // create_new 缺 host 受信工作区根：G5（根不可解析）排在 G8 前面先红，
      // 工具边界上这个形态落到 workspace_boundary；G8 的 unauthorized_workspace
      // 码由 K1B admitDelegation 逐码单测直接覆盖（见 delegationAdmission.test.ts）。
      code: 'workspace_boundary',
      useBareCtx: true,
      build: (fixed) => ({ args: { action: 'create_new', text: 'fresh work' }, runtime: fixed.runtime }),
    },
    {
      code: 'target_busy',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: { ...fixed.runtime, getRun: (id: string) => (id === 'target' ? { context: { sessionId: 'target', runId: 'user-run' } } : undefined) },
      }),
    },
    {
      code: 'target_permission_mode',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: { ...fixed.runtime, getPermissionMode: () => 'bypassPermissions' },
      }),
    },
    {
      code: 'untrusted_workspace',
      build: (fixed) => ({
        args: { action: 'delegate_existing', candidateRef: fixed.projection.candidates[0].candidateRef, text: 'do it' },
        runtime: { ...fixed.runtime, evaluateFolderTrust: async () => ({ state: 'quarantined', blockedItems: 3 }) },
      }),
    },
    {
      code: 'self_route',
      presetRows: 1,
      build: (fixed) => ({ args: { action: 'correct', delegationId: 'd-self', text: 'again' }, runtime: fixed.runtime }),
    },
    {
      code: 'invalid_call',
      build: (fixed) => ({ args: { action: 'delegate_existing', candidateRef: 'r', text: 'do it' }, runtime: { ...fixed.runtime, listSessions: () => { throw new Error('sessions table is unavailable'); } } }),
    },
  ];

  it.each(cases)('$code → 结构化拒绝 + AskUserQuestion 话术 + 零落行', async (testCase) => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const fixed = fixture();
    const { args, runtime } = testCase.build(fixed);
    const target = testCase.useBareCtx ? bareCtx : ctx;
    const setTargetRuntime = testCase.useBareCtx ? setBareRuntime : setRuntime;
    setTargetRuntime(runtime);
    if (testCase.presetRows) {
      const identity = 'session:origin';
      const actionFingerprint = deriveActionFingerprint({ action: 'delegate_existing', targetIdentity: identity, content: 'do it', attachmentRefs: [] });
      commitDelegation(fixed.db, {
        delegationId: 'd-self', originSessionId: 'origin', originTurnId: 'turn-1', disposition: 'delegate_existing',
        targetSessionId: 'origin', submissionKey: deriveSubmissionKey({ originSessionId: 'origin', originTurnId: 'turn-1', action: 'delegate_existing', targetIdentity: identity, actionFingerprint }),
        actionFingerprint,
        envelope: { content: 'do it', sessionId: 'origin' }, now: 1,
      });
    }
    try {
      const result = await executeDelegateSession(args, target, async () => ({ allow: true }));
      expect(result.ok, `${testCase.code} must be a rejection`).toBe(false);
      expect((result as { code?: string }).code).toBe('DELEGATION_REJECTED');
      const error = (result as { error: string }).error;
      expect(error.startsWith(`${testCase.code}:`)).toBe(true);
      expect(error).toContain('AskUserQuestion');
      expect(error).toContain('do not retry with create_new');
      // 零落行：委托行与排队行都只有预置的存量（预置提交各带一行排队），本调用不新增任何行
      const expectedRows = testCase.presetRows ?? 0;
      expect(fixed.db.prepare('SELECT count(*) AS count FROM session_delegations').get()).toMatchObject({ count: expectedRows });
      expect(fixed.db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: expectedRows });
      expect(fixed.db.prepare('SELECT count(*) AS count FROM sessions').get()).toMatchObject({ count: 0 });
    } finally {
      setTargetRuntime(undefined);
      fixed.db.close();
    }
  });

  afterEach(() => {
    delete process.env.CODE_AGENT_CROSS_SESSION_DELEGATION;
    setBareRuntime(undefined);
  });
});

// ============================================================================
// ADR-072 E6 结局打点：每个到达工具体的调用记录恰好一次（PostHog
// DELEGATE_SESSION_OUTCOME + host log '[DelegateSession] outcome'），属性恰好
// outcome/code/gate/action 四个；FEATURE_DISABLED / PERMISSION_DENIED 不记录；
// 任何记录都不携带用户内容。
// ============================================================================
describe('delegate_session outcome telemetry (ADR-072 E6)', () => {
  it('a) admission rejection records exactly one outcome with the real gate (meta carries code+gate)', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    setRuntime({ listSessions: () => [], now: () => 1 });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: 'stale', candidateRef: 'ref', text: 'do it' }, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(false);
    expect(result.meta).toEqual({ code: 'candidate_set_stale', gate: 'G3' });
    expect(trackNodeCalls).toHaveLength(1);
    expect(trackNodeCalls[0].event).toBe('delegate_session_outcome');
    expect(trackNodeCalls[0].properties).toEqual({ outcome: 'rejected', code: 'candidate_set_stale', gate: 'G3', action: 'delegate_existing' });
    expect(loggerInfo).toHaveBeenCalledTimes(1);
    expect(loggerInfo).toHaveBeenCalledWith('[DelegateSession] outcome', { outcome: 'rejected', code: 'candidate_set_stale', gate: 'G3', action: 'delegate_existing' });
  });

  it('b) parse failure records invalid_call with gate none and action unknown', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    setRuntime({ listSessions: () => [], now: () => 1 });
    const result = await executeDelegateSession({ action: 'bogus-action' }, ctx, async () => ({ allow: true }));
    expect(result).toMatchObject({ ok: false, code: 'DELEGATION_REJECTED' });
    expect(result.meta).toEqual({ code: 'invalid_call', gate: 'none' });
    expect(trackNodeCalls).toHaveLength(1);
    expect(trackNodeCalls[0].properties).toEqual({ outcome: 'rejected', code: 'invalid_call', gate: 'none', action: 'unknown' });
  });

  it('c) successful create_new records outcome ok', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const createSession = vi.fn(async (input: { commit?: (write: () => void) => void }) => {
      input.commit?.(() => {});
      return { id: 'session_new' };
    });
    setRuntime({
      getDb: () => db,
      getSessionRow: () => null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: () => {},
      randomId: (prefix: string) => `${prefix}new1`,
      now: () => 100,
      getSessionManager: () => ({ createSession }),
    });
    try {
      const result = await executeDelegateSession({ action: 'create_new', content: 'fresh work' }, ctx, async () => ({ allow: true }));
      expect(result.ok).toBe(true);
      if (result.ok) expect(JSON.parse(result.output)).toEqual({ delegationId: 'delegation_new1', target: 'fresh work', status: 'active', queuedAhead: 0 });
      expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ useSettingsPermissionDefault: true }));
      expect(trackNodeCalls).toHaveLength(1);
      expect(trackNodeCalls[0].event).toBe('delegate_session_outcome');
      expect(trackNodeCalls[0].properties).toEqual({ outcome: 'ok', code: 'ok', gate: 'none', action: 'create_new' });
    } finally {
      db.close();
    }
  });

  it('d) FEATURE_DISABLED records nothing', async () => {
    setRuntime({ listSessions: () => [], now: () => 1 });
    const result = await executeDelegateSession({ action: 'create_new', content: 'x' }, ctx, async () => ({ allow: true }));
    expect(result).toMatchObject({ ok: false, code: 'FEATURE_DISABLED' });
    expect(trackNodeCalls).toHaveLength(0);
    expect(loggerInfo).not.toHaveBeenCalled();
  });

  it('d2) PERMISSION_DENIED records nothing', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    setRuntime({ listSessions: () => [], now: () => 1 });
    const result = await executeDelegateSession({ action: 'create_new', content: 'x' }, ctx, async () => ({ allow: false, reason: 'denied' }));
    expect(result).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(trackNodeCalls).toHaveLength(0);
    expect(loggerInfo).not.toHaveBeenCalled();
  });

  it('e) recorded properties never contain the user content string', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const marker = 'E6-LEAK-MARKER-7f3a9c';
    setRuntime({ listSessions: () => [], now: () => 1 });
    const result = await executeDelegateSession({ action: 'delegate_existing', candidateSetId: 'stale', candidateRef: 'ref', text: `secret body ${marker}` }, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(false);
    expect(trackNodeCalls).toHaveLength(1);
    const serialized = JSON.stringify({ track: trackNodeCalls, log: loggerInfo.mock.calls });
    expect(serialized).not.toContain(marker);
    expect(serialized).not.toContain('secret body');
    expect((result as { error: string }).error).toContain('candidate_set_stale');
  });

  // rework r1：resume 的投递复核（recheckForDelivery）pause 分支携带真实 gate
  // （G1/G2/G11/G12/INV-2），必须随 meta 记录，否则 E6 的 code × gate 分布把
  // 复核拒绝全部记成 × none，与解析失败混桶。wait 分支是排队不是门拒绝，
  // 按工单口径不传 gate（记 none）。
  const setupCommittedChain = (runtime: Record<string, unknown>) => {
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const fingerprint = deriveActionFingerprint({ action: 'delegate_existing', targetIdentity: 'session:target', content: 'work', attachmentRefs: [] });
    const key = deriveSubmissionKey({ originSessionId: 'origin', originTurnId: 'turn-1', action: 'delegate_existing', targetIdentity: 'session:target', actionFingerprint: fingerprint });
    commitDelegation(db, { delegationId: 'd-1', originSessionId: 'origin', originTurnId: 'turn-1', disposition: 'delegate_existing', targetSessionId: 'target', submissionKey: key, actionFingerprint: fingerprint, envelope: { content: 'work', sessionId: 'target' }, now: 1 });
    setRuntime({
      getDb: () => db,
      getSessionRow: () => ({ id: 'target', title: 'Target', workingDirectory: '/workspace', sessionType: 'chat', engineKind: 'native' }),
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      now: () => 2,
      notifyEnqueued: () => {},
      ...runtime,
    });
    return db;
  };
  const lastOutcome = () => trackNodeCalls[trackNodeCalls.length - 1];

  it('g) rework r1：resume 被 G12 拒（投递复核）记录真实 gate 而非 none', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    // TOCTOU 形态：stop 复核与 resume 的 admission 复核时工作区可信，
    // resume 的投递复核（collectDeliveryFacts）时翻成不可信 → recheck 以 G12 pause。
    // 恰好三次信任评估；次数不对说明走的不是这条缝，测试必须红。
    const evaluateFolderTrust = vi.fn()
      .mockResolvedValueOnce({ state: 'trusted', blockedItems: 0 })
      .mockResolvedValueOnce({ state: 'trusted', blockedItems: 0 })
      .mockResolvedValueOnce({ state: 'untrusted', blockedItems: 2 });
    const db = setupCommittedChain({ evaluateFolderTrust });
    try {
      const allow = async () => ({ allow: true as const });
      expect((await executeDelegateSession({ action: 'stop', delegationId: 'd-1' }, ctx, allow)).ok).toBe(true);
      const resumed = await executeDelegateSession({ action: 'resume', delegationId: 'd-1' }, ctx, allow);
      expect(evaluateFolderTrust).toHaveBeenCalledTimes(3);
      expect(resumed.ok).toBe(false);
      expect(resumed.meta).toEqual({ code: 'untrusted_workspace', gate: 'G12' });
      expect(lastOutcome().properties).toEqual({ outcome: 'rejected', code: 'untrusted_workspace', gate: 'G12', action: 'resume' });
    } finally {
      db.close();
    }
  });

  it('h) rework r1：resume 复核 target_busy（INV-2）记录真实 gate', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const db = setupCommittedChain({ getRun: (sessionId: string) => ({ context: { sessionId, runId: 'user-run' } }) });
    try {
      const allow = async () => ({ allow: true as const });
      expect((await executeDelegateSession({ action: 'stop', delegationId: 'd-1' }, ctx, allow)).ok).toBe(true);
      const resumed = await executeDelegateSession({ action: 'resume', delegationId: 'd-1' }, ctx, allow);
      expect(resumed.ok).toBe(false);
      expect(resumed.meta).toEqual({ code: 'target_busy', gate: 'INV-2' });
      expect(lastOutcome().properties).toEqual({ outcome: 'rejected', code: 'target_busy', gate: 'INV-2', action: 'resume' });
    } finally {
      db.close();
    }
  });

  it('i) rework r1：wait（排在前面的另一条委托）记 target_busy × none，与工单口径对齐', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const db = setupCommittedChain({ getRun: (sessionId: string) => ({ context: { sessionId, runId: 'delegated-run' } }) });
    try {
      const allow = async () => ({ allow: true as const });
      expect((await executeDelegateSession({ action: 'stop', delegationId: 'd-1' }, ctx, allow)).ok).toBe(true);
      // 活跃 run 归属另一条委托（target_run_id 对得上）→ wait，排队不是门拒绝
      db.prepare("UPDATE session_delegations SET target_run_id = 'delegated-run' WHERE delegation_id = 'd-1'").run();
      const resumed = await executeDelegateSession({ action: 'resume', delegationId: 'd-1' }, ctx, allow);
      expect(resumed.ok).toBe(false);
      expect(resumed.meta).toEqual({ code: 'target_busy', gate: 'none' });
      expect(lastOutcome().properties).toEqual({ outcome: 'rejected', code: 'target_busy', gate: 'none', action: 'resume' });
    } finally {
      db.close();
    }
  });
});

// ============================================================================
// create_new 会话名（确定性短主题）：createSession 收到的 title 与回执里的
// target（targetName）来自同一次 deriveDelegatedSessionTitle 计算，侧栏与回执
// 同名；两个值都 ≤20 code points，截断以单个 `…` 收尾（绝不 `...`，否则
// isProvisionalAutoTitle 会把它当自动临时档让智能标题回头改写）。
// ============================================================================
describe('delegate_session create_new title (short topic)', () => {
  const LONG_TASK = 'Open a new chat and have it turn the meeting notes in notes.txt into three key points and a short summary I can paste into an email';

  function createNewFixture() {
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const created: Array<{ id: string; title: string }> = [];
    const createSession = vi.fn(async (input: { id: string; title: string; commit?: (write: () => void) => void }) => {
      created.push({ id: input.id, title: input.title });
      input.commit?.(() => {});
      return { id: input.id };
    });
    setRuntime({
      getDb: () => db,
      getSessionRow: () => null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: () => {},
      randomId: (prefix: string) => `${prefix}new1`,
      now: () => 100,
      getSessionManager: () => ({ createSession }),
    });
    return { db, createSession, created };
  }

  it('uses the Chinese UI title for an English delete task in the session and receipt', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    vi.mocked(getHostUiLocale).mockReturnValueOnce('zh');
    const { db, createSession } = createNewFixture();
    try {
      const handler = await delegateSessionModule.createHandler();
      const result = await handler.execute(
        { action: 'create_new', content: 'Delete 草稿2.tmp from the Desktop folder.' },
        ctx,
        async () => ({ allow: true }),
      );
      expect(result.ok).toBe(true);
      expect(createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: '删除 草稿2.tmp' }));
      expect(result.meta).toMatchObject({ target: '删除 草稿2.tmp', targetSessionId: 'session_new1' });
    } finally {
      db.close();
    }
  });

  it('② 长任务文本：createSession 的 title ≤20 code points 且与回执 target 同名', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, createSession, created } = createNewFixture();
    try {
      const result = await executeDelegateSession({ action: 'create_new', content: LONG_TASK }, ctx, async () => ({ allow: true }));
      expect(result.ok).toBe(true);
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(created).toHaveLength(1);
      const title = created[0].title;
      expect([...title].length, `sidebar title must be ≤20 code points, got ${[...title].length}: ${title}`).toBeLessThanOrEqual(20);
      expect(title.endsWith('…'), `truncated title must end with U+2026, got: ${title}`).toBe(true);
      expect(title.endsWith('...')).toBe(false);
      const receipt = JSON.parse((result as { output: string }).output);
      expect(receipt.target, 'receipt targetName must equal the createSession title').toBe(title);
      expect(result.meta).toMatchObject({ target: title, targetSessionId: 'session_new1' });
    } finally {
      db.close();
    }
  });

  it('② 中文长任务文本：标题取逗号前短句，侧栏与回执同名', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, created } = createNewFixture();
    try {
      const result = await executeDelegateSession({ action: 'create_new', content: '请把本周会议纪要整理成三个要点，再写一段简短的总结，方便我贴进邮件里发出去。' }, ctx, async () => ({ allow: true }));
      expect(result.ok).toBe(true);
      const title = created[0].title;
      expect(title).toBe('请把本周会议纪要整理成三个要点');
      expect([...title].length).toBeLessThanOrEqual(20);
      const receipt = JSON.parse((result as { output: string }).output);
      expect(receipt.target).toBe(title);
    } finally {
      db.close();
    }
  });
});


// ============================================================================
// FB-772 发起轮身份：submission_key 按 origin_turn_id 派生
// （session\0turn\0action\0target）。旧代码在 ctx.turnId 缺失时落 'unknown-turn'
// 跨轮共享常量，同 origin session 同目标第二个不同正文的委托被 G4 误拒。
// 这里钉住四条边界：跨轮不同正文各自入队；同轮同正文重用不重复入队；同轮不同
// 正文仍是 G4（显式钉在测试名里）；turn/run 双缺拒绝且零落行、warn 点名双缺。
// ============================================================================
describe('delegate_session origin turn identity (FB-772)', () => {
  function fixture() {
    const db = new Database(':memory:');
    applySchema(db, { info() {}, warn() {}, error() {}, debug() {} } as never);
    const now = 100;
    const sessions = [{ id: 'target', title: 'Target', workingDirectory: '/workspace/origin', updatedAt: now, sessionType: 'chat' as const, engineKind: 'native' }];
    const projection = projectSessionCandidates(sessions, { originSessionId: 'origin', now, secret: getDelegationCandidateSecret() });
    const runtime = {
      getDb: () => db,
      listSessions: () => sessions,
      getSessionRow: (id: string) => id === 'target' ? { id, title: 'Target', workingDirectory: '/workspace/origin', sessionType: 'chat', engineKind: 'native', modelConfig: { provider: 'local', model: 'test' } } : null,
      getWorkspaceRoots: () => ['/workspace'],
      getRuns: () => [],
      getRun: () => undefined,
      getPermissionMode: () => 'default',
      evaluateFolderTrust: async () => ({ state: 'trusted', blockedItems: 0 }),
      notifyEnqueued: () => {},
      now: () => now,
    };
    return { db, projection, runtime };
  }

  const turnCtx = (runtime: unknown, overrides: { turnId?: string; runId?: string } = {}) => ({
    sessionId: 'origin',
    turnId: overrides.turnId,
    runId: overrides.runId,
    workingDir: '/workspace/origin',
    workspace: '/workspace/origin',
    modelConfig: { provider: 'local', model: 'test' },
    workspaceScope: { projectId: 'p', primaryRoot: '/workspace/origin', roots: [{ sourceId: 's', path: '/workspace/origin', access: 'read_write', role: 'primary' }], version: '1' },
    abortSignal: new AbortController().signal,
    delegationRuntime: runtime,
  } as never);

  const delegateArgs = (projection: ReturnType<typeof projectSessionCandidates>, text: string) => ({
    action: 'delegate_existing',
    candidateSetId: projection.candidateSetId,
    candidateRef: projection.candidates[0].candidateRef,
    text,
  });

  it('run A 后 run B：同 origin session 同 target 不同正文 → 第二条入队，两行 origin_turn_id 与 submission_key 互不相同', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, projection, runtime } = fixture();
    try {
      const first = await executeDelegateSession(delegateArgs(projection, 'first body'), turnCtx(runtime, { runId: 'run-A', turnId: 'turn-A' }), async () => ({ allow: true }));
      const second = await executeDelegateSession(delegateArgs(projection, 'second body'), turnCtx(runtime, { runId: 'run-B', turnId: 'turn-B' }), async () => ({ allow: true }));
      if (first.ok !== true) throw new Error('run-A delegation must be admitted');
      if (second.ok !== true) throw new Error(`run-B delegation must be enqueued, got: ${(second as { error?: string }).error ?? 'unknown'}`);
      const rows = db.prepare('SELECT origin_turn_id, submission_key FROM session_delegations ORDER BY origin_turn_id').all() as Array<{ origin_turn_id: string; submission_key: string }>;
      expect(rows.map((row) => row.origin_turn_id)).toEqual(['run-A', 'run-B']);
      expect(rows.map((row) => row.origin_turn_id)).not.toContain('unknown-turn');
      expect(rows[0].submission_key).not.toBe(rows[1].submission_key);
      expect(db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: 2 });
    } finally {
      db.close();
    }
  });

  it('同 runId + 不同 turnId + 同正文（FB-873 同轮多步重复委托）→ 1 行委托 + 1 行排队，第二次回执带 reused: true', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, projection, runtime } = fixture();
    try {
      const first = await executeDelegateSession(delegateArgs(projection, 'same body'), turnCtx(runtime, { runId: 'run-1', turnId: 'step-1' }), async () => ({ allow: true }));
      const second = await executeDelegateSession(delegateArgs(projection, 'same body'), turnCtx(runtime, { runId: 'run-1', turnId: 'step-2' }), async () => ({ allow: true }));
      if (first.ok !== true) throw new Error('first delegation in run must be admitted');
      if (second.ok !== true) throw new Error('second identical delegation in same run must be reused, not rejected');
      expect(first.meta).not.toHaveProperty('reused');
      expect(JSON.parse(first.output)).not.toHaveProperty('reused');
      expect(second.meta?.delegationId).toBe(first.meta?.delegationId);
      expect(second.meta).toMatchObject({ status: 'active', reused: true });
      expect(JSON.parse(second.output)).toMatchObject({ delegationId: first.meta?.delegationId, status: 'active', reused: true });
      expect(db.prepare('SELECT count(*) AS count FROM session_delegations').get()).toMatchObject({ count: 1 });
      expect(db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: 1 });
    } finally {
      db.close();
    }
  });

  it.each(['completed', 'failed'] as const)('terminal replay after %s returns the original receipt without enqueueing again', async (runStatus) => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, projection, runtime } = fixture();
    const notify = vi.fn();
    runtime.notifyEnqueued = notify;
    try {
      const args = delegateArgs(projection, 'same body');
      const first = await executeDelegateSession(args, turnCtx(runtime, { runId: 'run-1', turnId: 'step-1' }), async () => ({ allow: true }));
      if (!first.ok) throw new Error('first delegation must be admitted');
      const delegationId = String(first.meta?.delegationId);
      const runs = new DurableRunRepository(db);
      runs.migrate();
      await runs.create({
        schemaVersion: 1, runId: 'target-run', sessionId: 'target', engine: { kind: 'native' },
        status: 'running', attempt: 1, cursor: { nextEventSeq: 1, checkpointSeq: 0 },
        owner: { ownerId: 'owner', processInstanceId: 'process', epoch: 1, leaseExpiresAt: 1000 },
        createdAt: 100, updatedAt: 101,
      }, {
        runId: 'target-run', attempt: 1, processInstanceId: 'process', ownerId: 'owner',
        ownerEpoch: 1, status: 'active', startedAt: 100,
      });
      await runs.commitTerminal({
        runId: 'target-run', attempt: 1, expectedOwnerEpoch: 1, expectedNextEventSeq: 1,
        status: runStatus, terminalAt: 101,
        event: { type: 'run_terminal', payload: { status: runStatus }, recordedAt: 101 },
      });
      const repository = new SessionDelegationRepository(db);
      repository.backfillTargetRunId(delegationId, 'target-run');
      repository.markTerminalObserved(delegationId, 101);
      const queuedBefore = db.prepare('SELECT * FROM queued_inputs').all();
      const delegationBefore = repository.get(delegationId);
      const second = await executeDelegateSession(args, turnCtx(runtime, { runId: 'run-1', turnId: 'step-2' }), async () => ({ allow: true }));
      expect(second).toMatchObject({ ok: true, meta: { delegationId, reused: true, status: 'terminal_observed', runStatus } });
      if (!second.ok) throw new Error(second.error);
      expect(JSON.parse(second.output)).toMatchObject({ delegationId, reused: true, status: 'terminal_observed', runStatus });
      const receipt = JSON.parse(second.output);
      expect(receipt.message).toContain('already delivered');
      expect(receipt.message).not.toContain('from status/runStatus');
      expect(receipt.message).toContain('Never quote the raw status');
      expect(receipt.stateDescription).toBe(runStatus === 'completed'
        ? 'The target session has finished this request.'
        : 'The target session tried this request but it failed.');
      expect(receipt.stateDescription).not.toMatch(/terminal_observed|completed|failed_|runStatus/);
      expect(db.prepare('SELECT * FROM queued_inputs').all()).toEqual(queuedBefore);
      expect(repository.get(delegationId)).toEqual(delegationBefore);
      expect(db.prepare('SELECT count(*) AS count FROM session_delegations').get()).toEqual({ count: 1 });
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it('same turn + same target: different text queues in FIFO order, identical text is reused', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, projection, runtime } = fixture();
    try {
      const turn = turnCtx(runtime, { turnId: 'turn-A' });
      const allow = async () => ({ allow: true as const });
      const first = await executeDelegateSession(delegateArgs(projection, 'first body'), turn, allow);
      expect(first).toMatchObject({ ok: true, meta: { status: 'active' } });
      const replay = await executeDelegateSession(delegateArgs(projection, 'first body'), turn, allow);
      expect(replay).toMatchObject({ ok: true, meta: { reused: true } });
      expect(db.prepare('SELECT count(*) AS count FROM session_delegations').get()).toEqual({ count: 1 });
      expect(new QueuedInputRepository(db).listBySession('target')).toHaveLength(1);

      const second = await executeDelegateSession(delegateArgs(projection, 'different body'), turn, allow);
      expect(second).toMatchObject({ ok: true, meta: { status: 'active' } });
      const rows = new SessionDelegationRepository(db).listByTargetSession('target');
      expect(rows).toHaveLength(2);
      expect(rows.map(({ originTurnId, status }) => [originTurnId, status]))
        .toEqual([['turn-A', 'active'], ['turn-A', 'active']]);
      expect(new Set(rows.map(({ submissionKey }) => submissionKey)).size).toBe(2);
      const queued = new QueuedInputRepository(db).listBySession('target');
      expect(queued.map((row) => JSON.parse(row.envelopeJson).content)).toEqual(['first body', 'different body']);
      expect(queued[0].position).toBeLessThan(queued[1].position);
    } finally {
      db.close();
    }
  });

  it('ctx 优先取 runId 作发起轮身份（即便同时携带每步变化的 turnId）；仅在 runId 缺失时回退 turnId', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, projection, runtime } = fixture();
    try {
      const both = await executeDelegateSession(delegateArgs(projection, 'run-scoped body'), turnCtx(runtime, { runId: 'run-7', turnId: 'step-99' }), async () => ({ allow: true }));
      const turnOnly = await executeDelegateSession(delegateArgs(projection, 'turn-fallback body'), turnCtx(runtime, { turnId: 'turn-fallback-only' }), async () => ({ allow: true }));
      if (both.ok !== true || turnOnly.ok !== true) throw new Error('both contexts must be admitted');
      const rows = db.prepare('SELECT origin_turn_id FROM session_delegations ORDER BY created_at, origin_turn_id').all() as Array<{ origin_turn_id: string }>;
      expect(rows.map((row) => row.origin_turn_id)).toEqual(['run-7', 'turn-fallback-only']);
      expect(nonGuardWarnCalls()).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('turnId 与 runId 双缺 → 结构化拒绝 + warn 点名双缺 + 零落行（绝不落共享常量）', async () => {
    process.env.CODE_AGENT_CROSS_SESSION_DELEGATION = '1';
    const { db, projection, runtime } = fixture();
    try {
      const result = await executeDelegateSession(delegateArgs(projection, 'orphan body'), turnCtx(runtime), async () => ({ allow: true }));
      if (result.ok !== false) throw new Error('missing turn and run identity must be a rejection');
      expect(result.code).toBe('DELEGATION_REJECTED');
      expect(result.error.startsWith('invalid_call:')).toBe(true);
      expect(result.error).toContain('ctx.turnId and ctx.runId are empty');
      expect(result.error).toContain('Nothing was delegated');
      expect(nonGuardWarnCalls()).toHaveLength(1);
      const warnText = String(nonGuardWarnCalls()[0]?.[0] ?? '');
      expect(warnText).toContain('ctx.turnId is empty and ctx.runId is empty');
      expect(db.prepare('SELECT count(*) AS count FROM session_delegations').get()).toMatchObject({ count: 0 });
      expect(db.prepare('SELECT count(*) AS count FROM queued_inputs').get()).toMatchObject({ count: 0 });
    } finally {
      db.close();
    }
  });
});
