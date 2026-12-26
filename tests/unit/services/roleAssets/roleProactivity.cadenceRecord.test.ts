
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const mockOrchestrator = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  setExecutionTopology: vi.fn(),
  cancel: vi.fn(async () => undefined),
}));
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
const mockSessionManager = vi.hoisted(() => ({
  getCurrentSessionId: vi.fn(() => null),
  getSession: vi.fn(),
  createSession: vi.fn(),
  archiveSession: vi.fn(),
  updateMessage: vi.fn(),
}));
const mockRunRoleWriteBack = vi.hoisted(() => vi.fn(async () => ({ written: [], skipped: [], historyAppended: true })));
// advance→goal run（P4）：Electron 路径用落库事件读 goal 终态。
// 签名对齐真实 SessionEventService.getEventsByType(sessionId, eventType)——0 参箭头会让
// 带参 mockImplementation 撞 TS2345（tsc-tests-ratchet 2026-11-04 返修）。
const mockSessionEvents = vi.hoisted(() => ({
  getEventsByType: vi.fn((_sessionId: string, _eventType: string) => [] as Array<{ eventData?: unknown }>),
}));
const mockSessionAutomation = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async (_event: { recordStatus?: string; configPatch?: { pendingReview?: { digest?: { summaryLine?: string; summaryText?: string } } } }) => undefined),
}));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
  getAgentsMdDir: () => ({ user: path.join(mockConfigDir.dir, 'agents') }),
}));

// Match production's unsupported electron alias; notificationService itself stays real.
vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => false },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => mockLogger,
  logger: mockLogger,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => mockSessionManager,
}));

// settings 可变 mock：默认空（= 出厂 silent），各测试按需 opt-in
const mockSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => mockSettings.value,
    getApiKey: () => '',
  }),
}));

vi.mock('../../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({
    provider: 'xiaomi',
    model: 'mimo-v2.5-pro',
    apiKey: 'test',
    temperature: 0.7,
    maxTokens: 4096,
  }),
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => mockOrchestrator,
    setWorkingDirectory: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: mockRunRoleWriteBack,
}));

vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => mockSessionAutomation,
}));

vi.mock('@host/session/sessionEventService', () => ({
  getSessionEventService: () => mockSessionEvents,
}));

// agentRegistry：测试角色无 frontmatter 配置 → 走 settings / 出厂默认
vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: (id: string) => id.startsWith('delivery') ? { tools: ['mail', 'calendar', 'Read'] }
    : id === 'cli-role' ? { tools: ['Read'], connectors: [{ id: 'feishu', level: 'core' }] } : undefined,
}));
const fixture = vi.hoisted(() => ({
  enabled: false, mail: 301, size: 1, events: 1, title: 'Friday delivery', failure: '', account: 'Fixture Mail',
  connected: true, inventory: undefined as unknown[] | undefined,
}));
vi.mock('../../../../src/host/connectors/registry', () => ({
  getConnectorRegistry: () => ({
    get: (id: string) => ({
      readWakeSnapshot: async () => {
        if (id === 'calendar') {
          if (fixture.failure === 'calendar-cut') return { truncated: true };
          return { stamp: JSON.stringify([fixture.events, fixture.title]) };
        }
        if (fixture.failure === 'partial') return { partial: true, ids: [], total: 0 };
        const cut = ['short-prefix', 'mail-cut'].includes(fixture.failure);
        if (fixture.failure && !cut && fixture.failure !== 'calendar-cut') {
          throw Object.assign(new Error('read failed'), { code: fixture.failure });
        }
        return { total: fixture.size, ids: Array.from({ length: fixture.size - Number(cut) }, (_, i) => fixture.mail + i) };
      },
      getStatus: async () => ({ connected: fixture.connected, readiness: fixture.connected ? 'ready' : 'unchecked' }),
      execute: async (action: string, args: { limit: number }) => {
        if (action === 'sync_before_read') throw new Error('refresh requires a mail tool call');
        if (action === 'list_accounts') return { data: [{ name: fixture.account }] };
        if (action === 'list_calendars') return { data: ['Delivery'] };
        if (action === 'list_events') {
          return { data: Array.from({ length: Math.min(args.limit, fixture.events) }, (_, i) => ({
            uid: `cal-${301 + i}`, title: i === 0 ? fixture.title : 'Delivery', startAtMs: i + 1, endAtMs: i + 2,
          })) };
        }
        if (fixture.failure === 'short-prefix') return { data: Array.from({ length: args.limit > 100 ? 99 : 100 }, (_, i) => ({ id: fixture.mail + i })) };
        if (fixture.failure === 'partial') return { data: [], partial: true };
        if (fixture.failure) throw Object.assign(new Error('read failed'), { code: fixture.failure });
        return { data: Array.from({ length: Math.min(args.limit, fixture.size) }, (_, i) => ({ id: fixture.mail + i })) };
      },
    }),
  }),
}));
// 能力中心：默认无已连接源（外部增量段不进 prompt；带源行为见 roleWakeFindWork.test.ts）
vi.mock('../../../../src/host/services/capabilities/capabilityCenterService', () => ({
  getCapabilityCenterService: () => ({ listCapabilities: async () => ({ items: fixture.inventory ?? (fixture.enabled ? ['mail', 'calendar'].map(id => ({
    name: id, kind: 'connector', tags: ['native', id], state: { runtime: 'connected' },
  })) : []) }) }),
}));

// hooks：RoleWake 事件 fire-and-forget，测试中不关心
vi.mock('../../../../src/host/hooks', () => ({
  createHookManager: () => ({
    initialize: vi.fn(),
    hasHooksFor: () => false,
    triggerRoleWake: vi.fn(),
  }),
}));


const mockCron = vi.hoisted(() => ({
  listJobs: vi.fn(() => [] as unknown[]),
  createJob: vi.fn(async (_input: { description?: string }) => undefined),
  updateJob: vi.fn(),
  deleteJob: vi.fn(),
}));
vi.mock('../../../../src/host/cron/cronService', () => ({ getCronService: () => mockCron }));

import { wakeRole, syncCadenceJobs } from '../../../../src/host/services/roleAssets/roleProactivity';
import { ensureRoleAssetDirs, appendRoleHistory } from '../../../../src/host/services/roleAssets/roleAssetService';
import { getRoleHistoryPath } from '../../../../src/host/services/roleAssets/roleAssetPaths';

const RESEARCHER = '研究员';
const TODAY = new Date().toISOString().slice(0, 10);

function primeWakeRun(decision: string, sessionId: string): void {
  mockSessionManager.createSession.mockResolvedValue({ id: sessionId, workingDirectory: undefined });
  mockSessionManager.getSession.mockResolvedValue({
    id: sessionId,
    messages: [
      { id: 'm1', role: 'user', content: 'wake prompt', timestamp: 1 },
      { id: 'm2', role: 'assistant', content: `检查完毕。<decision>${decision}</decision>`, timestamp: 2 },
    ],
  });
  mockOrchestrator.sendMessage.mockResolvedValue(undefined);
}

describe('wakeRole → withRoleWakeAutomation 记录（N-FIX-ROLE-WAKE-CADENCE-NO-RECORD）', () => {
  beforeEach(async () => {
    mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-wake-record-'));
    await ensureRoleAssetDirs(RESEARCHER);
    await appendRoleHistory(RESEARCHER, { date: TODAY, artifactLabel: '调研报告', artifactRef: '/tmp/report.md', summary: '完成初稿' });
    mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'daily' } } };
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
  });

  it('无来源会话的 cadence 醒来也留下一条 role_wake 记录', async () => {
    primeWakeRun('report', 'wake-cadence-1');
    await wakeRole(RESEARCHER, 'cadence');
    expect(mockSessionAutomation.recordCreated).toHaveBeenCalledTimes(1);
    expect(mockSessionAutomation.recordCreated).toHaveBeenCalledWith(expect.objectContaining({
      type: 'role_wake', sourceSessionId: null, config: expect.objectContaining({ roleId: RESEARCHER, trigger: 'cadence' }),
    }));
  });

  it('suggest → 记录落 pending_review 并带 pendingReview 标记（进待审收件箱）', async () => {
    primeWakeRun('suggest', 'wake-suggest-2');
    await wakeRole(RESEARCHER, 'cadence');
    const patch = mockSessionAutomation.recordEvent.mock.calls.at(-1)?.[0];
    expect(patch).toBeDefined();
    expect(patch?.recordStatus).toBe('pending_review');
    expect(patch?.configPatch?.pendingReview).toEqual(expect.objectContaining({ resultSessionId: 'wake-suggest-2', at: expect.any(Number) }));
  });

  it('suggest 的待过目记录带摘要（理由作一行摘要，全文不含 [suggest] 前缀）', async () => {
    primeWakeRun('suggest', 'wake-suggest-3');
    await wakeRole(RESEARCHER, 'cadence');
    const digest = mockSessionAutomation.recordEvent.mock.calls.at(-1)?.[0]?.configPatch?.pendingReview?.digest;
    expect(digest?.summaryText).toContain('检查完毕');
    expect(digest?.summaryText).not.toContain('[suggest]');
  });

  it.each(['report', 'advance', 'silence'])('%s → 不进待审收件箱', async (decision) => {
    primeWakeRun(decision, `wake-${decision}`);
    await wakeRole(RESEARCHER, 'cadence');
    const patch = mockSessionAutomation.recordEvent.mock.calls.at(-1)?.[0];
    expect(patch).toBeDefined();
    expect(patch?.recordStatus).not.toBe('pending_review');
    expect(patch?.configPatch?.pendingReview).toBeUndefined();
  });

  it('新注册的 cadence 任务描述不带内部字样', async () => {
    await syncCadenceJobs();
    const description = mockCron.createJob.mock.calls[0]?.[0]?.description ?? '';
    expect(description).toContain(RESEARCHER);
    expect(description).not.toContain('内部文档');
    expect(description).not.toContain('角色主动性');
  });
});

describe('cadence input checkpoints through wakeRole', () => {
  const role = 'delivery';
  const run = (id = role, workspacePath = mockConfigDir.dir) => wakeRole(id, 'cadence', { workspacePath });
  beforeEach(async () => {
    vi.clearAllMocks();
    mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cadence-inputs-'));
    mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'daily' } } };
    Object.assign(fixture, { enabled: true, mail: 301, size: 1, events: 1, title: 'Friday delivery', failure: '', account: 'Fixture Mail' });
    await fs.writeFile(path.join(mockConfigDir.dir, 'delivery-notes.md'), 'Delivery is Friday; no action today.');
    await appendRoleHistory(role, {
      date: TODAY, artifactLabel: 'Delivery notes', artifactRef: 'delivery-notes.md', summary: 'Delivery is Friday; no action today.',
    });
    primeWakeRun('silence', 'check');
    mockSessionManager.getSession.mockResolvedValue({
      messages: [{
        role: 'assistant', content: '<decision>silence</decision>',
        toolCalls: ['mail', 'calendar'].map(name => ({ id: name, name, arguments: { action: name === 'mail' ? 'list_messages' : 'list_events' } })),
        toolResults: ['mail', 'calendar'].map(toolCallId => ({ toolCallId, success: true })),
      }],
    });
  });
  afterEach(async () => {
    fixture.enabled = false;
    await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
  });

  it('quiet cadence does not call the model or create a session', async () => {
    expect((await run()).sessionId).toBe('check');
    mockOrchestrator.sendMessage.mockClear();
    mockSessionManager.createSession.mockClear();
    const quiet = await run();
    expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    expect(quiet.skipReason).toBe('no_delta');
    const { readRoleWakeFunnel } = await import('../../../../src/host/services/roleAssets/roleWakeLedger');
    expect(await readRoleWakeFunnel(role)).toMatchObject({ wakes: 1, skipped: 1 });
    fixture.mail++;
    expect((await run()).sessionId).toBe('check');
    fixture.title = 'Earlier delivery';
    expect((await run()).sessionId).toBe('check');
    await fs.utimes(path.join(mockConfigDir.dir, 'delivery-notes.md'), 1, 1);
    expect((await run()).sessionId).toBe('check');
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(3);
  });

  it.each([100, 351])('covers a full inbox of %i before skipping; a new deadline wakes the model', async size => {
    fixture.size = size;
    expect((await run()).sessionId).toBe('check');
    mockOrchestrator.sendMessage.mockClear();
    mockSessionManager.createSession.mockClear();
    const quiet = await run();
    expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    expect(quiet.skipReason).toBe('no_delta');
    fixture.size++;
    expect((await run()).sessionId).toBe('check');
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    expect((await run()).skipReason).toBe('no_delta');
  });

  it.each([[1600, 1], [1, 100]])('checks the boundary of %i messages and %i events before starting work', async (size, events) => {
    Object.assign(fixture, { size, events });
    expect((await run()).sessionId).toBe('check');
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    mockOrchestrator.sendMessage.mockClear();
    mockSessionManager.createSession.mockClear();
    const quiet = await run();
    expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    expect(quiet.skipReason).toBe('no_delta');
    if (size === 1600) fixture.size++;
    else fixture.title = 'Delivery moved';
    expect((await run()).sessionId).toBe('check');
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockSessionManager.createSession).toHaveBeenCalledTimes(1);
  });

  it('does not treat an asynchronous report summary as another tracked product', async () => {
    fixture.size = 1601;
    expect((await run()).sessionId).toBe('check');
    const summary = 'Client sign-off moved to today';
    await appendRoleHistory(role, { date: TODAY, artifactLabel: summary, artifactRef: '-', summary });
    mockOrchestrator.sendMessage.mockClear();
    mockSessionManager.createSession.mockClear();
    const quiet = await run();
    expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    expect(quiet.skipReason).toBe('no_delta');
    await fs.utimes(path.join(mockConfigDir.dir, 'delivery-notes.md'), 1, 1);
    expect((await run()).sessionId).toBe('check');
  });

  it.each([[1600, 1], [1, 100], [4096, 501]])('resumes quiet checks after changing %i messages and %i events', async (size, events) => {
    Object.assign(fixture, { size, events });
    expect((await run()).sessionId).toBe('check');
    if (size > 1) fixture.size++;
    else fixture.events++;
    expect((await run()).sessionId).toBe('check');
    mockOrchestrator.sendMessage.mockClear();
    mockSessionManager.createSession.mockClear();
    const quiet = await run();
    expect(mockOrchestrator.sendMessage).not.toHaveBeenCalled();
    expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    expect(quiet.skipReason).toBe('no_delta');
    if (size > 1) fixture.size++;
    else fixture.title = 'Sign-off moved again';
    expect((await run()).sessionId).toBe('check');
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    expect(mockSessionManager.createSession).toHaveBeenCalledTimes(1);
  });

  it.each([[1601, 1], [1, 101]])('never certifies a truncated prefix of %i messages and %i events', async (size, events) => {
    Object.assign(fixture, { size, events, failure: size > 1 ? 'mail-cut' : 'calendar-cut' });
    expect((await run()).sessionId).toBe('check');
    expect((await run()).sessionId).toBe('check');
    expect(mockSessionManager.createSession).toHaveBeenCalledTimes(2);
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(2);
  });

  it.each(['partial', 'short-prefix'])('keeps the full checkpoint after %s', async failure => {
    fixture.size = 351;
    await run();
    fixture.failure = failure;
    expect((await run()).sessionId).toBe('check');
    fixture.failure = '';
    expect((await run()).skipReason).toBe('no_delta');
  });

  it('retains unaccounted mail on partial reads, timeout and failed runs', async () => {
    await run();
    fixture.mail++;
    for (fixture.failure of ['partial', 'ETIMEDOUT']) expect((await run()).sessionId).toBe('check');
    const { readRecentWakeDecisions } = await import('../../../../src/host/services/roleAssets/roleWakeLedgerRecent');
    expect((await readRecentWakeDecisions(role)).at(-1)).toMatchObject({ preflightUnreadable: true });
    fixture.failure = 'not_authorized';
    expect((await run()).skipReason).toBe('connector_lost:mail');
    fixture.failure = '';
    mockOrchestrator.sendMessage.mockRejectedValueOnce(new Error('offline'));
    await expect(run()).rejects.toThrow('offline');
    expect((await run()).sessionId).toBe('check');
  });

  it('isolates workspace, role and account bindings', async () => {
    await run();
    const other = path.join(mockConfigDir.dir, 'other');
    await fs.mkdir(other);
    await fs.link(path.join(mockConfigDir.dir, 'delivery-notes.md'), path.join(other, 'delivery-notes.md'));
    expect((await run(role, other)).sessionId).toBe('check');
    await ensureRoleAssetDirs('delivery2');
    expect((await run('delivery2')).sessionId).toBe('check');
    expect((await run()).skipReason).toBe('no_delta');
    fixture.account = 'Second account';
    expect((await run()).sessionId).toBe('check');
  });

  it('does not reuse a stale, missing or uncommitted checkpoint', async () => {
    const { getRoleDir } = await import('../../../../src/host/services/roleAssets/roleAssetPaths');
    await run();
    const folder = getRoleDir(role);
    const file = path.join(folder, (await fs.readdir(folder)).find(name => name.startsWith('wake-inputs-')) ?? 'missing');
    const cursor = JSON.parse(await fs.readFile(file, 'utf8')) as { hash: string };
    await fs.writeFile(file, JSON.stringify({ ...cursor, at: 1 }));
    expect((await run()).sessionId).toBe('check');
    await fs.unlink(file);
    expect((await run()).sessionId).toBe('check');
    await fs.writeFile(file, JSON.stringify({ ...cursor, at: Date.now(), pending: 'interrupted' }));
    expect((await run()).sessionId).toBe('check');
  });

  it('does not let a delayed completion regress a newer checkpoint', async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    mockOrchestrator.sendMessage.mockImplementationOnce(async () => {
      entered.resolve();
      await finish.promise;
    });
    const first = run();
    await entered.promise;
    fixture.mail++;
    await run();
    finish.resolve();
    await first;
    expect((await run()).skipReason).toBe('no_delta');
  });

  it('treats a missing history file as empty, so the next unchanged cadence skips', async () => {
    await ensureRoleAssetDirs('delivery-new');
    await fs.unlink(getRoleHistoryPath('delivery-new'));
    expect((await run('delivery-new')).sessionId).toBe('check');
    expect((await run('delivery-new')).skipReason).toBe('no_delta');
  });

  it('reads a completed checkpoint after module restart', async () => {
    await run();
    vi.resetModules();
    const restarted = await import('../../../../src/host/services/roleAssets/roleProactivity');
    expect((await restarted.wakeRole(role, 'cadence', { workspacePath: mockConfigDir.dir })).skipReason).toBe('no_delta');
  });
});

describe('cadence wake with no products and no connected source stays silent after the first week', () => {
  const enabledOnly = (id: string) => ({ name: id, kind: 'connector', tags: ['native', id], state: { enable: 'enabled', runtime: 'disconnected' } });
  beforeEach(async () => {
    vi.clearAllMocks();
    mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cadence-empty-'));
    mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'daily' } } };
    Object.assign(fixture, { enabled: false, connected: true, inventory: undefined, failure: '' });
    primeWakeRun('report', 'should-not-exist');
  });
  afterEach(async () => {
    vi.useRealTimers();
    Object.assign(fixture, { connected: true, inventory: undefined });
    await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
  });

  it.each([
    ['a CLI connector that is not connected', 'cli-role', () => undefined],
    ['a native connector enabled but not connected', 'delivery-idle', () => {
      Object.assign(fixture, { connected: false, inventory: [enabledOnly('mail')] });
    }],
    ['no declared tools', 'blank-role', () => { fixture.inventory = [enabledOnly('reminders')]; }],
    ['a missing history file', 'fresh-role', async () => { await fs.unlink(getRoleHistoryPath('fresh-role')); }],
  ])('%s', async (_case, role, arrange) => {
    await ensureRoleAssetDirs(role);
    await arrange();
    const { getRoleDir } = await import('../../../../src/host/services/roleAssets/roleAssetPaths');
    const { birthtimeMs } = await fs.stat(getRoleDir(role));
    vi.setSystemTime(new Date(Math.ceil(birthtimeMs) + 7 * 24 * 60 * 60 * 1000));
    const result = await wakeRole(role, 'cadence', { workspacePath: mockConfigDir.dir });
    expect.soft(mockSessionManager.createSession, 'wake sessions').toHaveBeenCalledTimes(0);
    expect.soft(mockOrchestrator.sendMessage, 'model calls').toHaveBeenCalledTimes(0);
    expect(result).toMatchObject({ status: 'completed', decision: 'silence' });
    const { readRecentWakeDecisions } = await import('../../../../src/host/services/roleAssets/roleWakeLedgerRecent');
    expect((await readRecentWakeDecisions(role)).at(-1)).toMatchObject({ decision: 'silent', reason: 'no_products' });
    expect(await fs.readFile(getRoleHistoryPath(role), 'utf8')).toContain('巡检无需行动（履历中没有产物）');
  });
});
