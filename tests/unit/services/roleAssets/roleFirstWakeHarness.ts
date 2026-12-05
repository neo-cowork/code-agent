import { vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const harness = vi.hoisted(() => ({
  configDir: '',
  listRecordedWorkingDirectories: vi.fn(),
  runnerCalls: [] as Array<{ roleId: string; sessionId: string; prompt: string; allowedToolNames: string[] }>,
  resolveAgent: vi.fn(),
  listCapabilities: vi.fn(),
  allToolDefinitions: [] as Array<{ name: string; permissionLevel: string }>,
  automationRecordCreated: vi.fn(),
  automationRecordEvent: vi.fn(),
  sendMessage: vi.fn(),
  orchestratorPresent: true,
  loops: [] as Array<{ allowedToolNames?: string[]; maxIterations?: number }>,
  sessionSeq: 0,
}));

const mockSessionManager = vi.hoisted(() => ({
  getCurrentSessionId: vi.fn<() => string | null>(() => null),
  getSession: vi.fn(),
  createSession: vi.fn(),
  addMessageToSession: vi.fn(),
  updateMessage: vi.fn(),
}));

const mockSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => harness.configDir,
  getDefaultWorkDirectory: () => path.join(harness.configDir, 'workspace'),
  getAgentsMdDir: () => ({ user: path.join(harness.configDir, 'agents') }),
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ listRecordedWorkingDirectories: harness.listRecordedWorkingDirectories }),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => mockSessionManager,
}));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => mockSettings.value,
  }),
}));

vi.mock('../../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({ provider: 'test', model: 'test' }),
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => (
      harness.orchestratorPresent ? { sendMessage: harness.sendMessage } : undefined
    ),
    setWorkingDirectory: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: harness.automationRecordCreated,
    recordEvent: harness.automationRecordEvent,
  }),
}));

vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: (roleId: string) => harness.resolveAgent(roleId),
}));

vi.mock('../../../../src/host/services/capabilities/capabilityCenterService', () => ({
  getCapabilityCenterService: () => ({ listCapabilities: harness.listCapabilities }),
}));

vi.mock('../../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getAllToolDefinitions: () => harness.allToolDefinitions.map((definition) => ({ ...definition })),
}));

vi.mock('../../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async () => {
    const config: { allowedToolNames?: string[]; systemPrompt?: string } = {};
    return { getConfig: () => config };
  }),
}));

vi.mock('../../../../src/cli/bootstrap', () => ({
  createAgentLoop: vi.fn((config: { allowedToolNames?: string[]; maxIterations?: number }) => {
    harness.loops.push({
      allowedToolNames: config.allowedToolNames ? [...config.allowedToolNames] : undefined,
      maxIterations: config.maxIterations,
    });
    return { run: vi.fn(async () => undefined) };
  }),
}));

/** 默认工具表（mock 的 getAllToolDefinitions）：read 三件 + wake_noop（只读但首次醒来必须排除） + write/execute/network 各一 + MCP 读写各一 */
const DEFAULT_TOOL_DEFINITIONS = [
  { name: 'Read', permissionLevel: 'read' },
  { name: 'Grep', permissionLevel: 'read' },
  { name: 'Glob', permissionLevel: 'read' },
  { name: 'wake_noop', permissionLevel: 'read' },
  { name: 'Write', permissionLevel: 'write' },
  { name: 'Bash', permissionLevel: 'execute' },
  { name: 'WebSearch', permissionLevel: 'network' },
  { name: 'mail_send', permissionLevel: 'write' },
  { name: 'mcp__lark__docs.list', permissionLevel: 'read' },
  { name: 'mcp__lark__docs.update', permissionLevel: 'write' },
];

export function connectedInventory(): { items: Array<{ kind: string; name: string; source: { kind: string }; tags: string[]; state: { runtime: string } }> } {
  return {
    items: [
      // 形状对齐真实 listMcpServers / listConnectors 产出（source.kind + tags）
      { kind: 'connector', name: '日历', source: { kind: 'builtin' }, tags: ['connector', 'native', 'calendar'], state: { runtime: 'connected' } },
      { kind: 'mcp_template', name: 'Lark 文档', source: { kind: 'user' }, tags: ['mcp', 'stdio', 'user'], state: { runtime: 'connected' } },
      // 非目标条目：skill / 未连接的 mcp / 未连接的 connector 都不算已连接源
      { kind: 'skill', name: 'ppt 技能', source: { kind: 'project' }, tags: ['skill'], state: { runtime: 'connected' } },
      { kind: 'mcp_template', name: '未连接 mcp', source: { kind: 'user' }, tags: ['mcp', 'stdio', 'user'], state: { runtime: 'lazy' } },
      { kind: 'connector', name: '未连接连接器', source: { kind: 'builtin' }, tags: ['connector', 'native', 'photos'], state: { runtime: 'not_configured' } },
    ],
  };
}

export function suggestionsBlock(items: Array<{ title: string; prompt: string }>): string {
  return [
    '这是自我介绍，一共两三句。',
    '```first_wake_suggestions',
    JSON.stringify(items),
    '```',
  ].join('\n');
}

export function statePath(roleId: string): string {
  return path.join(harness.configDir, 'roles', roleId, 'first-wake.json');
}

export async function readState(roleId: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(statePath(roleId), 'utf-8')) as Record<string, unknown>;
}

export function settle(ms = 25): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

beforeEach(async () => {
  harness.configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-first-wake-'));
  harness.runnerCalls.length = 0;
  harness.listRecordedWorkingDirectories.mockReset().mockReturnValue([]);
  harness.sessionSeq = 0;
  harness.orchestratorPresent = true;
  harness.loops.length = 0;
  harness.sendMessage.mockReset();
  harness.automationRecordCreated.mockReset().mockResolvedValue(undefined);
  harness.automationRecordEvent.mockReset().mockResolvedValue(undefined);
  harness.listCapabilities.mockReset().mockResolvedValue({ items: [] });
  harness.allToolDefinitions = DEFAULT_TOOL_DEFINITIONS.map((definition) => ({ ...definition }));
  mockSettings.value = {};
  mockSessionManager.getCurrentSessionId.mockReturnValue(null);
  mockSessionManager.getSession.mockReset();
  mockSessionManager.addMessageToSession.mockReset().mockResolvedValue(undefined);
  mockSessionManager.updateMessage.mockReset().mockResolvedValue(undefined);
  mockSessionManager.createSession.mockReset().mockImplementation(async () => {
    harness.sessionSeq += 1;
    return { id: `fw-${harness.sessionSeq}`, workingDirectory: undefined, messages: [] };
  });
  harness.resolveAgent.mockReset().mockImplementation(() => undefined);
  vi.clearAllMocks();
});

afterEach(async () => {
  await fs.rm(harness.configDir, { recursive: true, force: true });
});

export { harness, mockSessionManager, mockSettings };
