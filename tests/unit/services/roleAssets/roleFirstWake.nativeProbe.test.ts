// ============================================================================
// 已启用但未检查的 native 连接器：醒来前补一次 probe_access
// 真实 calendar 连接器模块 + 真实 ConnectorRegistry + 真实能力中心；只把原生桥（EventKit）换成假桥。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const harness = vi.hoisted(() => ({
  configDir: '',
  registry: null as null | import('../../../../src/host/connectors/registry').ConnectorRegistry,
  logs: { info: [] as string[], warn: [] as string[] },
  runnerCalls: [] as Array<{ prompt: string; allowedToolNames?: string[] }>,
}));
const mockSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => harness.configDir,
  getAgentsMdDir: () => ({ user: path.join(harness.configDir, 'agents') }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: (message: string) => { harness.logs.info.push(message); },
    warn: (message: string) => { harness.logs.warn.push(message); },
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => null,
    getSession: async () => ({ messages: [{ id: 'intro', role: 'assistant', content: 'I can review your calendar.' }] }),
    createSession: async () => ({ id: `fw-${Date.now()}`, workingDirectory: undefined, messages: [] }),
    updateMessage: vi.fn(),
  }),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => mockSettings.value, getServiceApiKey: () => undefined }),
}));
vi.mock('../../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({ provider: 'test', model: 'test' }),
}));
vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({ getOrCreateCurrentOrchestrator: () => ({ sendMessage: vi.fn() }), setWorkingDirectory: vi.fn(), cleanup: vi.fn() }),
}));
vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn().mockResolvedValue(undefined),
    recordEvent: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock('../../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getAllToolDefinitions: () => ['Read', 'calendar', 'mail', 'reminders', 'photos'].map((name) => ({ name, permissionLevel: 'read' })),
}));
vi.mock('../../../../src/host/mcp/mcpClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/mcp/mcpClient')>();
  const client = new actual.MCPClient();
  return { ...actual, getMCPClient: () => client };
});
vi.mock('../../../../src/host/services/skills/skillDiscoveryService', () => ({
  getSkillDiscoveryService: () => ({ ensureInitialized: vi.fn(), getAllSkills: () => [], refreshLibraries: vi.fn() }),
}));
vi.mock('../../../../src/host/services/skills/skillRepositoryService', () => ({
  getSkillRepositoryService: () => ({
    initialize: vi.fn(), getLocalLibraries: () => [], enableSkill: vi.fn(), disableSkill: vi.fn(), isSkillEnabled: () => true,
  }),
}));
vi.mock('../../../../src/host/channels', () => ({
  getChannelManager: () => ({ getRegisteredPlugins: () => [], getAccounts: () => [] }),
}));
vi.mock('../../../../src/host/lightMemory/indexLoader', () => ({ getMemoryDir: () => '/tmp/code-agent-test-missing-memory-dir' }));
vi.mock('../../../../src/host/services/agentEngine', () => ({ getAgentEngineRegistry: () => ({ list: async () => [] }) }));
vi.mock('../../../../src/host/services/capabilities/remoteCapabilityRegistryService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/services/capabilities/remoteCapabilityRegistryService')>(),
  getRemoteCapabilityRegistryService: () => { throw new Error('单测不许落到真实远程注册表单例'); },
}));

// 只换原生桥：真实 calendar.ts 的 probe_access / readiness 全部照跑（日历走 EventKit，N-CALENDAR-ONE-PERMISSION-EVENTKIT）。
const { fake } = await vi.hoisted(async () => ({ fake: (await import('../../connectors/fakeCalendarBridge')).createFakeCalendarBridge() }));
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/permissions/envAssist/shellBridge/client')>(),
  resolveShellBridgeClientFromEnv: () => fake.client,
}));
const calendarReads = () => fake.paths().filter((p) => p === '/v1/read/calendars').length;

// 注册表：真实 ConnectorRegistry（darwin 视角），由用例 configure。
vi.mock('../../../../src/host/connectors', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/connectors')>(),
  getConnectorRegistry: () => harness.registry,
}));

// Prepare the real capability graph before polling the asynchronous first wake.
// Cold module loading must not consume the state assertion's default wait budget.
import '../../../../src/host/services/capabilities/capabilityCenterService';
import { listConnectedSourceNames, enqueueFirstWake } from '../../../../src/host/services/roleAssets/roleFirstWake';
import { disposeAgentRegistry, reloadAgentRegistry, resolveAgent } from '../../../../src/host/agent/agentRegistry';
import { confirmRoleDraft, enqueueRoleDraft } from '../../../../src/host/services/roleAssets/roleDraftQueue';
import { resolveWakeExternalDelta } from '../../../../src/host/services/roleAssets/roleWakeFindWork';
import { ConnectorRegistry } from '../../../../src/host/connectors/registry';
import { resetCalendarConnectorReadiness } from '../../../../src/host/connectors/native/calendar';

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const previousDataDir = process.env.CODE_AGENT_DATA_DIR;

function enableCalendar(enabled: boolean): void {
  mockSettings.value = { connectors: { enabledNative: enabled ? ['calendar'] : [] } };
  harness.registry!.configure(enabled ? ['calendar'] : []);
}

const connectorIds = ['calendar', 'reminders', 'mail', 'photos'] as const;

function watchAllConnectorProbes() {
  mockSettings.value = { connectors: { enabledNative: [...connectorIds] } };
  harness.registry!.configure([...connectorIds]);
  return Object.fromEntries(connectorIds.map((id) => {
    const connector = harness.registry!.get(id)!;
    const execute = vi.spyOn(connector, 'execute');
    // The real calendar implementation uses the fake EventKit bridge above.
    if (id !== 'calendar') {
      const status = connector.getCachedStatus!();
      vi.spyOn(connector, 'getCachedStatus').mockReturnValue({ ...status, readiness: 'unchecked' });
      execute.mockResolvedValue({ data: status });
    }
    return [id, execute] as const;
  }));
}

function probeCalls(spies: ReturnType<typeof watchAllConnectorProbes>) {
  return Object.fromEntries(Object.entries(spies).map(([id, spy]) => [id, spy.mock.calls]));
}

async function seedCalendarRole(roleId: string) {
  const agentsDir = path.join(harness.configDir, 'agents');
  await fs.mkdir(agentsDir, { recursive: true });
  await fs.writeFile(path.join(agentsDir, `${roleId}.md`), `---\nname: ${roleId}\ndescription: Calendar expert\ntools: [calendar]\n---\nReview the calendar.`);
  await reloadAgentRegistry();
}

async function completedWake(roleId: string) {
  const statePath = path.join(harness.configDir, 'roles', roleId, 'first-wake.json');
  return vi.waitFor(async () => {
    const state = JSON.parse(await fs.readFile(statePath, 'utf-8')) as { state: string; sourcesMode: string; sourceNames: string[] };
    expect(state.state).toBe('completed');
    return state;
  });
}

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  harness.configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-first-wake-nativeprobe-'));
  process.env.CODE_AGENT_DATA_DIR = harness.configDir;
  harness.logs.info.length = 0;
  harness.logs.warn.length = 0;
  harness.runnerCalls.length = 0;
  fake.reset();
  fake.state.calendars = [{ id: 'c1', title: '工作', writable: true }, { id: 'c2', title: '家庭', writable: true }];
  harness.registry = new ConnectorRegistry('darwin');
  resetCalendarConnectorReadiness();
  mockSettings.value = {};
});

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeAgentRegistry();
  Object.defineProperty(process, 'platform', realPlatform);
  if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
  else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
  await fs.rm(harness.configDir, { recursive: true, force: true });
});

describe('醒来前探测 unchecked 的 native 连接器', () => {
  it('install confirmation loads calendar tools before first wake probes', async () => {
    const spies = watchAllConnectorProbes();
    const roleId = 'calendar-install';
    const { draft } = await enqueueRoleDraft({
      roleId,
      description: 'Calendar expert',
      systemPrompt: 'Review the calendar.',
      tools: ['calendar'],
      sessionId: 'creation-session',
    });
    // Exercise the interval before the debounced watcher reloads the new file.
    expect(resolveAgent(roleId)).toBeUndefined();
    expect(await confirmRoleDraft(draft!.id)).toMatchObject({ success: true, roleId });
    const state = await completedWake(roleId);

    const calls = probeCalls(spies);
    console.info('Install confirmation connector calls:', JSON.stringify(calls));
    expect(calls).toEqual({ calendar: [['probe_access', {}]], reminders: [], mail: [], photos: [] });
    expect(state).toMatchObject({ sourcesMode: 'connected', sourceNames: ['Calendar'] });
  });

  it('(a) 已启用+未检查+已授权 → 计入已连接源，首次醒来 sourcesMode=connected', async () => {
    enableCalendar(true);
    await seedCalendarRole('cal-role');
    expect(harness.registry!.get('calendar')!.getCachedStatus!().readiness).toBe('unchecked');

    await enqueueFirstWake('cal-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '你好。\n```first_wake_suggestions\n[{"title":"看今日日程","prompt":"汇总我今天的日程"}]\n```' };
      },
    });
    const statePath = path.join(harness.configDir, 'roles', 'cal-role', 'first-wake.json');
    await vi.waitFor(async () => {
      expect(JSON.parse(await fs.readFile(statePath, 'utf-8'))).toMatchObject({ state: 'completed' });
    });
    const state = JSON.parse(await fs.readFile(statePath, 'utf-8')) as Record<string, unknown>;

    expect(state.sourcesMode).toBe('connected');
    expect(state.suggestions).toEqual([{ title: '看今日日程', prompt: '汇总我今天的日程' }]);
    expect(harness.runnerCalls[0]!.prompt).toContain('Calendar');
    expect(harness.registry!.get('calendar')!.getCachedStatus!().readiness).toBe('ready');
  });

  it('(b) 未授权 → 不计入，也不弹框（被动探针，不缓存 failed）', async () => {
    enableCalendar(true);
    fake.state.status = 2;

    await expect(listConnectedSourceNames(['calendar'])).resolves.toEqual([]);
    expect(calendarReads()).toBe(0);
    expect(fake.state.grants).toBe(0);
    expect(harness.registry!.get('calendar')!.getCachedStatus!().readiness).toBe('unchecked');
  });

  it('(c) 未启用（不在注册表）→ 不计入，日志说明 not enabled，且不碰原生桥', async () => {
    enableCalendar(false);

    await expect(listConnectedSourceNames(['calendar'])).resolves.toEqual([]);
    expect(fake.state.calls).toEqual([]);
    expect(harness.logs.info).toContain('Native connectors not counted as sources — not enabled: [calendar]; probe-failed: []; unavailable: []');
  });

  it('(d) 已 ready 的连接器不再补探', async () => {
    enableCalendar(true);
    await harness.registry!.get('calendar')!.execute('probe_access', {});
    expect(calendarReads()).toBe(1);

    await expect(listConnectedSourceNames()).resolves.toEqual(['Calendar']);
    expect(calendarReads()).toBe(1);
  });

  it('(e) 之前没授权、后来在任一入口允许了：下一次醒来被动重探就计入（不会卡在 failed）', async () => {
    enableCalendar(true);
    fake.state.status = 2;
    await expect(listConnectedSourceNames(['calendar'])).resolves.toEqual([]);
    fake.state.status = 3;
    await expect(listConnectedSourceNames(['calendar'])).resolves.toEqual(['Calendar']);
    expect(fake.state.grants).toBe(0);
  });

  it('(e2) EventKit denial in first wake logs the reason and the next wake re-probes after grant', async () => {
    enableCalendar(true);
    fake.state.status = 2;
    await seedCalendarRole('cal-denied-role');

    await enqueueFirstWake('cal-denied-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '你好。' };
      },
    });
    const deniedState = await completedWake('cal-denied-role');

    expect(deniedState).toMatchObject({ sourcesMode: 'none', sourceNames: [] });
    expect(harness.logs.warn).toContain('Native connector probe failed (connector: calendar): calendar_denied');
    expect(harness.logs.info).toContain('Native connectors not counted as sources — not enabled: []; probe-failed: [calendar]; unavailable: []');
    expect(fake.state.grants).toBe(0);
    expect(harness.registry!.get('calendar')!.getCachedStatus!().readiness).toBe('unchecked');

    fake.state.status = 3;
    await seedCalendarRole('cal-granted-role');
    await enqueueFirstWake('cal-granted-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '你好。' };
      },
    });
    const grantedState = await completedWake('cal-granted-role');

    expect(grantedState).toMatchObject({ sourcesMode: 'connected', sourceNames: ['Calendar'] });
    expect(fake.state.grants).toBe(0);
  });

  it('(f) declared calendar in daily wake probes only calendar and lists it', async () => {
    const spies = watchAllConnectorProbes();

    const delta = await resolveWakeExternalDelta({
      roleId: 'cal-daily-role', hasProducts: false, roleToolNames: ['calendar'],
    });
    expect(delta.sourceNames).toEqual(['Calendar']);
    expect(delta.section).toContain('Calendar');
    expect(calendarReads()).toBe(1);
    expect(probeCalls(spies)).toEqual({ calendar: [['probe_access', {}]], reminders: [], mail: [], photos: [] });
  });

  it('(g) 角色只声明 calendar：首次醒来不探测、不列 reminders / mail（FB-2206）', async () => {
    const probes = watchAllConnectorProbes();
    await seedCalendarRole('cal-only-role');

    await enqueueFirstWake('cal-only-role', {
      runner: async (input) => {
        harness.runnerCalls.push(input);
        return { finalOutput: '你好。' };
      },
    });
    const statePath = path.join(harness.configDir, 'roles', 'cal-only-role', 'first-wake.json');
    await vi.waitFor(async () => {
      expect(JSON.parse(await fs.readFile(statePath, 'utf-8'))).toMatchObject({ state: 'completed' });
    });

    expect(harness.runnerCalls[0]!.allowedToolNames).toContain('calendar');
    expect(harness.runnerCalls[0]!.prompt).toContain('Calendar');
    expect(harness.runnerCalls[0]!.prompt).not.toMatch(/Reminders|Mail|Photos/);
    expect(probeCalls(probes)).toEqual({ calendar: [['probe_access', {}]], reminders: [], mail: [], photos: [] });
  });

  it.each([false, true])('(h) undeclared first and daily wake probe nothing and retain ready calendar (ready=%s)', async (ready) => {
    const spies = watchAllConnectorProbes();
    if (ready) {
      await harness.registry!.get('calendar')!.execute('probe_access', {});
      spies.calendar!.mockClear();
    } else {
      // The inventory passively reads EventKit status even without probe_access.
      fake.state.status = 2;
    }
    const expectedSources = ready ? ['Calendar'] : [];

    const roleId = 'undeclared-role';
    await enqueueFirstWake(roleId);
    const state = await completedWake(roleId);
    expect(state).toMatchObject({ sourcesMode: ready ? 'connected' : 'none', sourceNames: expectedSources });
    expect(probeCalls(spies)).toEqual({ calendar: [], reminders: [], mail: [], photos: [] });

    const delta = await resolveWakeExternalDelta({ roleId, hasProducts: false });
    expect(delta.sourceNames).toEqual(expectedSources);
    if (ready) expect(delta.section).toContain('Calendar');
    else expect(delta.section).toBeUndefined();
    expect(probeCalls(spies)).toEqual({ calendar: [], reminders: [], mail: [], photos: [] });
  });
});
