// A role talking to its user can suggest a dedicated new role. These run a real
// AgentLoop against the real role and proposal files; only the model reply is given.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

const probe = vi.hoisted(() => ({ input: '', reply: '', interrupted: false, broadcast: vi.fn() }));

vi.mock('../../../src/host/agent/runtime/conversationRuntime', () => ({
  ConversationRuntime: class {
    constructor(private readonly ctx: RuntimeContext) {}
    setModules(): void {}
    async run(userMessage: string): Promise<void> {
      probe.input = userMessage;
      const content = await this.ctx.roleChatProposal?.takeFrom(probe.reply) ?? probe.reply;
      this.ctx.messages.push({ id: `reply-${this.ctx.messages.length}`, role: 'assistant', content, timestamp: 2 });
    }
    wasInterrupted(): boolean { return probe.interrupted; }
  },
}));
vi.mock('../../../src/host/agent/runtime/toolExecutionEngine', () => ({
  ToolExecutionEngine: class { setModules(): void {} resetRepairGate(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({ ContextAssembly: class { setModules(): void {} } }));
vi.mock('../../../src/host/agent/runtime/runFinalizer', () => ({ RunFinalizer: class { setModules(): void {} } }));
vi.mock('../../../src/host/agent/runtime/learningPipeline', () => ({ LearningPipeline: class {} }));
vi.mock('../../../src/host/agent/runtime/runtimeStatePersistence', () => ({ loadPersistedRuntimeState: vi.fn(() => null) }));
vi.mock('../../../src/host/agent/runtime/scaffoldProfile', () => ({
  resolveScaffoldProfileForModel: vi.fn(() => ({
    tier: 'standard', thinkingInjection: true, auditNudgeIntervalMultiplier: 1, repairInstructionStyle: 'full',
  })),
}));
vi.mock('../../../src/host/agent/runtime/turnCostPersistence', () => ({
  createTurnCostEventHandler: vi.fn(({ onEvent }: { onEvent: (event: unknown) => void }) => onEvent),
}));
vi.mock('../../../src/host/agent/capabilityGapTurnRecorder', () => ({ recordCapabilityGapTurn: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: vi.fn(async () => ({ executed: false, written: 0, rejected: 0, historyAppended: false })),
}));
vi.mock('../../../src/host/services/cloud/featureFlagService', () => ({ getMaxIterations: vi.fn(() => 1) }));
vi.mock('../../../src/host/services/skills/comboRecorder', () => ({
  getComboRecorder: () => ({ startRecording: vi.fn(), markTurn: vi.fn() }),
}));
vi.mock('../../../src/host/context/autoCompressor', () => ({ getAutoCompressor: vi.fn(() => ({})) }));
vi.mock('../../../src/host/telemetry/telemetryAdapter', () => ({ createTelemetryAdapter: vi.fn(() => ({})) }));
vi.mock('../../../src/host/agent/metricsCollector', () => ({ composeTelemetryAdapters: vi.fn((adapter: unknown) => adapter) }));
vi.mock('../../../src/host/platform/windowBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/platform/windowBridge')>()),
  broadcastToRenderer: probe.broadcast,
}));

import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { getPermissionModeManager } from '../../../src/host/permissions/modes';
import { getRoleDir, getRoleWakeProposalsPath } from '../../../src/host/services/roleAssets/roleAssetPaths';
import {
  acceptWakeProposal, dismissWakeProposal, listWakeProposals, storeWakeProposalsFromWake,
} from '../../../src/host/services/roleAssets/roleWakeFindWork';
import * as roleAssets from '../../../src/host/services/roleAssets/roleAssetService';

const ROLE = 'Researcher';
const DAY_MS = 24 * 60 * 60 * 1000;
const DRAFT = {
  name: 'Supplier Liaison',
  responsibilities: 'Track supplier quotes and delivery commitments',
  initialRoutine: 'Check outstanding quotes weekly',
};
const SUGGESTION = { kind: 'create_role', title: 'Assign a dedicated supplier liaison', draft: DRAFT };
const REASON = 'Quotes come up every week, so this is worth a dedicated owner.';
const reply = (...items: object[]) => 'The quotes are compared.\n\n```wake_proposals\n'
  + JSON.stringify(items.map((item) => ({ reason: REASON, ...item }))) + '\n```';

type LoopOptions = ConstructorParameters<typeof AgentLoop>[0];

async function chat(text: string, options: Partial<LoopOptions> = {}): Promise<RuntimeContext['messages']> {
  const messages = options.messages ?? [];
  messages.push({ id: `user-${messages.length}`, role: 'user', content: text, timestamp: 1 });
  await new AgentLoop({
    modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'test' },
    toolExecutor: {} as never,
    onEvent: vi.fn(),
    workingDirectory: '/workspace',
    sessionId: 'chat-1',
    agentId: ROLE,
    enableHooks: false,
    ...options,
    messages,
  } as LoopOptions).run(text);
  return messages;
}

describe('a role suggesting a new role in conversation', () => {
  const previousDataDir = process.env.CODE_AGENT_DATA_DIR;
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-chat-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    await fs.mkdir(getRoleDir(ROLE), { recursive: true });
    await fs.mkdir(getRoleDir('Bookkeeper'), { recursive: true });
    Object.assign(probe, { input: '', reply: reply(SUGGESTION), interrupted: false });
    probe.broadcast.mockReset();
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  const stored = () => vi.waitFor(async () => {
    const proposals = await listWakeProposals(ROLE);
    expect(proposals).toHaveLength(1);
    return proposals;
  });
  const announced = () => probe.broadcast.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.ROLE_PROPOSALS_CHANGED);
  /** The store runs after the turn, so give a wrong write time to land. */
  const nothingStored = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await listWakeProposals(ROLE)).toEqual([]);
    expect(announced()).toEqual([]);
  };

  it('asks the model for it, then stores the card and tells the open chat', async () => {
    const messages = await chat('Compare the supplier quotes again, third week running');

    expect(probe.input).toContain('<new_role_suggestion>');
    expect(probe.input).toContain('"kind":"create_role"');
    expect(probe.input).toContain('["Bookkeeper"]');
    expect(probe.input).toContain(`<role_assets role="${ROLE}">`);
    const [card] = await stored();
    expect(card).toMatchObject(SUGGESTION);
    expect(card).not.toHaveProperty('reason');
    await vi.waitFor(() => expect(announced()).toEqual([[IPC_CHANNELS.ROLE_PROPOSALS_CHANGED, { roleId: ROLE }]]));
    expect(messages.map(({ role, content }) => [role, content])).toEqual([
      ['user', 'Compare the supplier quotes again, third week running'],
      ['assistant', `The quotes are compared.\n\n${REASON}`],
    ]);
    expect(await roleAssets.listPersistentRoles()).not.toContain(DRAFT.name);
  });

  it('keeps ordinary work out of the store, because the user can ask for it right there', async () => {
    probe.reply = reply({ title: 'Email the vendor', prompt: 'Draft an email to the vendor' });
    await chat('Compare the quotes');
    await nothingStored();
  });

  it('stays quiet for seven days after a dismissal, for this chat and for the next wake', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await chat('Compare the quotes');
    await stored();
    const dismissedAt = Date.now();
    expect(await dismissWakeProposal(ROLE, SUGGESTION.title)).toEqual({ success: true });
    probe.broadcast.mockReset();

    vi.setSystemTime(dismissedAt + 7 * DAY_MS - 1);
    probe.reply = reply({ ...SUGGESTION, title: 'Someone for vendor quotes', draft: { ...DRAFT, name: 'Vendor Coordinator' } });
    await chat('Compare the quotes');
    expect(probe.input).toContain(SUGGESTION.title);
    await nothingStored();
    expect(await storeWakeProposalsFromWake({ roleId: ROLE, finalOutput: probe.reply })).toBe(0);

    vi.setSystemTime(dismissedAt + 7 * DAY_MS);
    await chat('Compare the quotes');
    expect(await stored()).toMatchObject([{ title: 'Someone for vendor quotes' }]);
  });

  it('honours a dismissal made on a wake card', async () => {
    expect(await storeWakeProposalsFromWake({ roleId: ROLE, finalOutput: reply(SUGGESTION) })).toBe(1);
    await dismissWakeProposal(ROLE, SUGGESTION.title);
    expect((await chat('Compare the quotes')).at(-1)?.content).toBe('The quotes are compared.');
    await nothingStored();

    // The model may also answer with nothing but the suggestion.
    probe.reply = probe.reply.slice(probe.reply.indexOf('```'));
    const messages = await chat('And now?');
    await nothingStored();
    expect(messages.at(-1)?.content).toBeTruthy();
    expect(messages.at(-1)?.content).not.toMatch(/liaison|dedicated owner/);
  });

  it('does not repeat a suggestion the user has accepted or still has in front of them', async () => {
    await chat('Compare the quotes');
    await stored();
    probe.broadcast.mockReset();
    expect((await chat('And the delivery dates')).at(-1)?.content).toBe('The quotes are compared.');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await listWakeProposals(ROLE)).toHaveLength(1);
    expect(announced()).toEqual([]);

    expect(await acceptWakeProposal(ROLE, SUGGESTION.title)).not.toBeNull();
    await chat('Thanks');
    await nothingStored();
  });

  it('drops the suggestion of a run the user stopped', async () => {
    probe.interrupted = true;
    await chat('Compare the quotes');
    await nothingStored();
  });

  it.each<[string, Partial<LoopOptions>]>([
    ['background run', { historyVisibility: 'meta' }],
    ['unattended turn', { unattendedTurn: true }],
    ['background worker', { toolExecutor: { getExecutionTopology: () => 'async_agent' } as never }],
    ['chat with memory off', { persistLongTermMemory: false }],
  ])('neither asks nor stores in: %s', async (_name, options) => {
    await chat('Compare the quotes', options);
    expect(probe.input).toContain(`<role_assets role="${ROLE}">`);
    expect(probe.input).not.toContain('<new_role_suggestion>');
    await nothingStored();
  });

  it('neither asks nor stores in an unattended session', async () => {
    getPermissionModeManager().markUnattendedSession('night-run');
    await chat('Compare the quotes', { sessionId: 'night-run' });
    expect(probe.input).not.toContain('<new_role_suggestion>');
    await nothingStored();
  });

  it('leaves a chat alone while it is creating a role', async () => {
    const messages = await chat('/create-role Supplier Liaison');
    expect(probe.input).not.toContain('<new_role_suggestion>');
    await chat('Make it Friday afternoons', { messages });
    expect(probe.input).not.toContain('<new_role_suggestion>');
    await nothingStored();
  });

  it('answers with the role\'s own memory when the suggestion state cannot be read', async () => {
    await fs.mkdir(getRoleWakeProposalsPath(ROLE), { recursive: true });
    vi.spyOn(roleAssets, 'listPersistentRoles').mockRejectedValue(new Error('disk unavailable'));
    await chat('Compare the quotes');
    expect(probe.input).toContain(`<role_assets role="${ROLE}">`);
    expect(probe.input).not.toContain('<new_role_suggestion>');
  });
});
