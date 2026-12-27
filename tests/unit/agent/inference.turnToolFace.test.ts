// Production inference + real protocol schemas; only external services/model transport are mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import { inference } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { type CachePromptSampleHolder } from '../../../src/host/agent/runtime/toolTableFingerprint';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import { browserActionSchema } from '../../../src/host/plugins/builtin/browserControl/browserAction.schema';
import { browserNavigateSchema } from '../../../src/host/plugins/builtin/browserControl/browserNavigate.schema';
import { browserSchema } from '../../../src/host/plugins/builtin/browserControl/browser.schema';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { calendarSchema } from '../../../src/host/tools/modules/connectors/calendar.schema';
import { calendarCreateEventSchema } from '../../../src/host/tools/modules/connectors/calendarCreateEvent.schema';
import { calendarUpdateEventSchema } from '../../../src/host/tools/modules/connectors/calendarUpdateEvent.schema';
import { calendarDeleteEventSchema } from '../../../src/host/tools/modules/connectors/calendarDeleteEvent.schema';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { mailDraftSchema } from '../../../src/host/tools/modules/connectors/mailDraft.schema';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addRoleMaterial, deleteRoleMaterial } from '../../../src/host/services/roleAssets/roleMaterials';
import { memoryReadModule } from '../../../src/host/tools/modules/lightMemory/memoryRead';
import { applySubagentToolExitGate, resolveSubagentToolAccess } from '../../../src/host/agent/subagentExecutorToolDefs';
import { getAgentTools } from '../../../src/host/agent/agentDefinition';
import { resolveTurnToolFace } from '../../../src/host/agent/runtime/turnToolFace';
import { resolveRoleChatToolFace } from '../../../src/host/app/morningBriefSaveDraftTools';
import { getTextForegroundToolNamesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { resolveWakeRunToolScope } from '../../../src/host/services/roleAssets/roleProactivity';
import { isToolDeniedForRun } from '../../../src/host/agent/runtime/toolRunPolicy';
import { writeRolePersonalization } from '../../../src/host/services/roleAssets/rolePersonalization';
import type { MessageAttachment, ToolDefinition } from '../../../src/shared/contract';
import { buildMultimodalContent } from '../../../src/host/agent/messageHandling/converter';

const { mockGetApiKey, mockRecordUsage, mockCheckBudget } = vi.hoisted(() => ({
  mockGetApiKey: vi.fn(() => 'mock-key'),
  mockRecordUsage: vi.fn(),
  mockCheckBudget: vi.fn(() => ({ alertLevel: 'none', usagePercentage: 0 })),
}));

const replayCaches = vi.hoisted(() => ({
  content: new Map<string, string>(),
  tools: new Map<string, string>(),
}));

vi.mock('../../../src/host/telemetry/contentCache', () => ({
  getContentCache: () => ({
    store: (hash: string, content: string) => (replayCaches.content.set(hash, content), true),
    get: (hash: string) => replayCaches.content.get(hash) ?? null,
  }),
}));

vi.mock('../../../src/host/telemetry/systemPromptCache', () => ({
  getSystemPromptCache: () => ({ get: () => null, store: vi.fn() }),
}));

vi.mock('../../../src/host/telemetry/toolSchemaCache', () => ({
  getToolSchemaCache: () => ({
    store: (hash: string, content: string) => (replayCaches.tools.set(hash, content), true),
    get: (hash: string) => replayCaches.tools.get(hash) ?? null,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: mockGetApiKey }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({
    startGenerationInSpan: vi.fn(),
    endGeneration: vi.fn(),
  }),
  getBudgetService: () => ({
    recordUsage: mockRecordUsage,
    checkBudget: mockCheckBudget,
  }),
  BudgetAlertLevel: { NONE: 'none', SILENT: 'silent', WARNING: 'warning', BLOCKED: 'blocked' },
}));

vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({
    getAllToolMeta: () => ({}),
  }),
}));

vi.mock('../../../src/host/mcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/mcp')>();
  return {
    ...actual,
    getMCPClient: () => ({
      getToolDefinitions: () => [],
    }),
  };
});

vi.mock('../../../src/host/services/core/configService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/configService')>();
  return {
    ...actual,
    getConfigService: () => ({
      onSettingsUpdated: vi.fn(),
      getApiKey: () => 'mock-key',
      getServiceApiKey: () => undefined,
      getSettings: () => ({}),
    }),
  };
});

vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: {
    agent: vi.fn(),
    browser: vi.fn(),
  },
}));

vi.mock('../../../src/host/session/streamSnapshot', () => ({
  createSnapshotHandler: vi.fn().mockReturnValue(vi.fn()),
}));

vi.mock('../../../src/host/context/tokenOptimizer', () => ({
  estimateModelMessageTokens: vi.fn().mockReturnValue(12),
  estimateTokens: vi.fn().mockReturnValue(5),
}));

vi.mock('../../../src/host/model/modelRouter', () => ({
  ContextLengthExceededError: class ContextLengthExceededError extends Error {
    requestedTokens = 0;
    maxTokens = 0;
    provider = 'mock';
  },
}));

vi.mock('../../../src/host/prompts/builder', () => ({
  needsArtifactTaskBrief: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../src/host/app/applicationRunRegistry', () => ({
  getConfiguredApplicationRunRegistry: () => ({
    hasDurableOwner: () => true,
    checkpointNativeModelOperation: vi.fn(async () => {}),
  }),
}));

function buildCtx(holder: CachePromptSampleHolder): ContextAssemblyCtx {
  const modelRouter = {
    inference: vi.fn().mockResolvedValue({ type: 'text', content: 'single', finishReason: 'stop' }),
    detectRequiredCapabilities: vi.fn().mockReturnValue([]),
    getModelInfo: vi.fn().mockReturnValue({ supportsVision: true, supportsTool: true, capabilities: ['general'] }),
    getFallbackConfig: vi.fn().mockReturnValue(null),
    getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
  };

  const runtime = {
    enableToolDeferredLoading: true,
    cachePromptSample: holder,
    toolScope: undefined,
    stats: RunStatsState.forTest({ traceId: 'trace-tools' } as never),
    turn: TurnState.forTest({ currentIterationSpanId: 'span-1', currentTurnId: 'turn-1', effortLevel: 'medium' }),
    sessionId: 'session-tools',
    workingDirectory: '/tmp',
    modelConfig: {
      provider: 'mock',
      model: 'test-model',
      apiKey: 'mock-key',
      temperature: 0,
      maxTokens: 4096,
    },
    modelRouter,
    onEvent: vi.fn(),
    control: ControlState.forTest(),
    contextHealth: ContextHealthState.forTest(),
    messages: [],
    turnTrace: { record: vi.fn() },
    maxMode: false,
    artifact: ArtifactState.forTest(),
  } as any;

  return {
    runtime,
    compressionRecovery: { _autoCompactPaused: false, _summaryFailureStreak: 0, _summaryCooldownUntil: 0 },
    inferenceRecovery: {
      _artifactNonStreamingRetried: false,
      _artifactRepairCompactWriteRetried: false,
      _networkRetried: false,
    },
    taskProgress: {
      emitTaskProgress: vi.fn(),
    } as any,
    recordTokenUsage: vi.fn(),
    inference: vi.fn(),
    buildModelMessages: vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: 'status check' },
    ]),
    checkAndAutoCompress: vi.fn(),
  } as any;
}

function sentTools(ctx: ContextAssemblyCtx): ToolDefinition[] {
  const tools = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0]?.[1];
  if (!Array.isArray(tools)) throw new Error('modelRouter.inference was not called with a tools array');
  return tools as ToolDefinition[];
}


const roles = vi.hoisted(() => ({
  dir: '',
  values: new Map<string, { id: string; tools: string[] }>(),
}));
vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => roles.dir,
  getAgentsMdDir: () => ({ user: path.join(roles.dir, 'agents') }),
}));
vi.mock('../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: (id: string) => roles.values.get(id),
}));

function turn(prompt: string, policy: { allowedToolNames?: string[]; deniedToolNames?: string[]; unattendedTurn?: boolean }, agentId = 'default') {
  const ctx = buildCtx({});
  Object.assign(ctx.runtime, policy, {
    agentId,
    messages: [{ role: 'user', content: prompt }],
  });
  ctx.runtime.turn.beginRun(prompt);
  return ctx;
}

async function finalNames(ctx: ContextAssemblyCtx) {
  await inference(ctx);
  return sentTools(ctx).map((tool) => tool.name);
}

describe('ordered tool faces through production inference', () => {
  const previousEngine = process.env.CODE_AGENT_MODEL_ENGINE;
  beforeEach(async () => {
    vi.clearAllMocks();
    roles.values.clear();
    roles.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'turn-face-'));
    resetProtocolRegistry();
    getProtocolRegistry().register(browserSchema, async () => (await import('../../../src/host/plugins/builtin/browserControl/browser')).browserModule);
    getProtocolRegistry().register(browserActionSchema, async () => (await import('../../../src/host/plugins/builtin/browserControl/browserAction')).browserActionModule);
    getProtocolRegistry().register(browserNavigateSchema, async () => (await import('../../../src/host/plugins/builtin/browserControl/browserNavigate')).browserNavigateModule);
    // Connector tools register on macOS only. Register the real schemas where they are
    // missing so these gates assert the same tool tables on the Linux CI runner.
    const registry = getProtocolRegistry();
    if (!registry.has(calendarSchema.name)) registry.register(calendarSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendar')).calendarModule);
    if (!registry.has(calendarCreateEventSchema.name)) registry.register(calendarCreateEventSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendarCreateEvent')).calendarCreateEventModule);
    if (!registry.has(calendarUpdateEventSchema.name)) registry.register(calendarUpdateEventSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendarUpdateEvent')).calendarUpdateEventModule);
    if (!registry.has(calendarDeleteEventSchema.name)) registry.register(calendarDeleteEventSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendarDeleteEvent')).calendarDeleteEventModule);
    if (!registry.has(mailSchema.name)) registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
    if (!registry.has(mailDraftSchema.name)) registry.register(mailDraftSchema, async () => (await import('../../../src/host/tools/modules/connectors/mailDraft')).mailDraftModule);
    if (!registry.has(mailSendSchema.name)) registry.register(mailSendSchema, async () => (await import('../../../src/host/tools/modules/connectors/mailSend')).mailSendModule);
    resetToolSearchService();
    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
  });
  afterEach(async () => {
    if (previousEngine === undefined) delete process.env.CODE_AGENT_MODEL_ENGINE;
    else process.env.CODE_AGENT_MODEL_ENGINE = previousEngine;
    await fs.rm(roles.dir, { recursive: true, force: true });
  });

  it('exposes only current-session recall to the compacted foreground and respects hard restrictions', async () => {
    const prompt = 'What was my earlier error?';
    const allowedToolNames = [...getTextForegroundToolNamesForPrompt(prompt), 'EpisodicRecall'];
    const ctx = turn(prompt, { allowedToolNames });
    Object.assign(ctx.runtime, { foregroundToolFace: true, memoryMode: 'auto' });
    expect(await finalNames(ctx)).not.toContain('ToolSearch');
    expect(sentTools(ctx).find(tool => tool.name === 'EpisodicRecall')?.inputSchema).toMatchObject({
      properties: { session_scope: { enum: ['current'] } },
      required: expect.arrayContaining(['query', 'session_scope']),
    });

    for (const restriction of [{ memoryMode: 'off' }, { deniedToolNames: ['EpisodicRecall'] }, { unattendedTurn: true }]) {
      const restricted = turn(prompt, { allowedToolNames });
      Object.assign(restricted.runtime, { foregroundToolFace: true, memoryMode: 'auto', ...restriction });
      expect(await finalNames(restricted)).not.toContain('EpisodicRecall');
    }
    expect(resolveRoleChatToolFace(prompt, allowedToolNames, ['Read'], 'reader', true)).not.toContain('EpisodicRecall');
  });

  it('offers attached materials to the subagent without mutating the declaration or bypassing a run denial', async () => {
    const id = 'delegate';
    const tools = ['Read', 'Write', 'WebSearch'];
    const agent = { id, name: id, description: id, prompt: id, tools };
    roles.values.set(id, agent);
    expect(getAgentTools(agent)).toEqual(tools);
    const item = await addRoleMaterial(id, { kind: 'text', title: 'Dock', content: 'Cedar-731' });
    expect(getAgentTools(agent)).toEqual(['Read', 'Write', 'WebSearch', 'MemoryRead']);
    expect(agent.tools).toEqual(['Read', 'Write', 'WebSearch']);
    expect(getAgentTools({ ...agent, id: 'other' })).toEqual(tools);
    expect(getAgentTools({ ...agent, tools: ['MemoryRead'] })).toEqual(['MemoryRead']);
    const resolver = {
      getDefinition: (name: string): ToolDefinition => ({
        name, description: name, inputSchema: { type: 'object' }, outputSchema: { type: 'string' },
        requiresPermission: false, permissionLevel: 'read',
      }),
    };
    const availableTools = getAgentTools(agent);
    const candidates = await resolveSubagentToolAccess({ availableTools }, { resolver }, { availableTools: [] }, { toolPool: [] });
    expect(applySubagentToolExitGate(candidates, { roleId: id, runPolicy: {} }).toolNames).toContain('MemoryRead');
    expect(applySubagentToolExitGate(candidates, {
      roleId: id, runPolicy: { deniedToolNames: ['MemoryRead'] },
    }).toolNames).not.toContain('MemoryRead');
    const narrowed = await resolveSubagentToolAccess({ availableTools }, { resolver }, { availableTools: tools }, { toolPool: tools });
    expect(applySubagentToolExitGate(narrowed, { roleId: id, runPolicy: {} }).toolNames).not.toContain('MemoryRead');
    expect(isToolDeniedForRun(turn('brief', { deniedToolNames: ['MemoryRead'] }, id).runtime, 'MemoryRead')).toBe(true);
    await deleteRoleMaterial(id, item.id);
    expect(getAgentTools(agent)).toEqual(tools);
  });

  it('G4 adds only own material reads for a restricted role, with hard boundaries last', async () => {
    const id = 'dispatch';
    const declared = ['Read', 'Write', 'WebSearch'];
    roles.values.set(id, { id, tools: declared });
    const face = { roleId: id, declaredToolNames: declared };
    expect(resolveTurnToolFace(face)).toEqual(declared);
    const note = await addRoleMaterial(id, { kind: 'text', title: 'Dock', content: 'Cedar-731' });
    expect(resolveTurnToolFace(face)).toEqual([...declared, 'MemoryRead']);
    expect(resolveTurnToolFace({ ...face, roleId: 'other' })).toEqual(declared);
    expect(resolveTurnToolFace({ ...face, hardBoundary: name => name !== 'MemoryRead' })).toEqual(declared);
    expect(resolveRoleChatToolFace('status', ['Read'], declared, id)).toEqual(['Read']);
    const prompt = 'Where should the shipment go?';
    const allowedToolNames = resolveRoleChatToolFace(prompt, getTextForegroundToolNamesForPrompt(prompt), declared, id, true);
    const ctx = turn(prompt, { allowedToolNames }, id);
    expect((await finalNames(ctx)).sort()).toEqual([...declared, 'MemoryRead'].sort());
    const handler = await memoryReadModule.createHandler();
    const read = (scope: string, filename: string) => handler.execute(
      { scope, filename },
      {
        sessionId: 'restricted-role', workingDir: roles.dir, abortSignal: new AbortController().signal,
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        subagent: { agentRole: id }, emit: vi.fn(),
      },
      async () => ({ allow: true }),
    );
    expect(await read('materials', note.id)).toMatchObject({ ok: true, output: expect.stringContaining('Cedar-731') });
    for (const scope of ['global', 'project', 'role']) {
      expect(await read(scope, 'private.md')).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    }
    await deleteRoleMaterial(id, note.id);
    expect(resolveTurnToolFace(face)).toEqual(declared);
    expect(await read('materials', note.id)).toMatchObject({ ok: false });
  });

  it('role chat keeps every declared schema, rather than intersecting the foreground face', async () => {
    const declared = ['calendar', 'MemoryRead', 'MemoryWrite'];
    roles.values.set('calendar-expert', { id: 'calendar-expert', tools: declared });
    const prompt = '我今天有什么日程';
    const allowedToolNames = resolveRoleChatToolFace(
      prompt, getTextForegroundToolNamesForPrompt(prompt), declared, 'calendar-expert', true,
    );
    const ctx = turn(prompt, { allowedToolNames }, 'calendar-expert');
    const names = await finalNames(ctx);
    expect(names.sort()).toEqual([...declared].sort());
  });

  it('a role-declared deferred browser survives even when foreground inheritance remains enabled', async () => {
    const declared = ['Browser', 'Read'];
    roles.values.set('browser-expert', { id: 'browser-expert', tools: declared });
    const prompt = '查看 example.com 的标题';
    const ctx = turn(prompt, {
      allowedToolNames: resolveRoleChatToolFace(prompt, getTextForegroundToolNamesForPrompt(prompt), declared, 'browser-expert', true),
    }, 'browser-expert');
    Object.assign(ctx.runtime, { foregroundToolFace: true });
    expect((await finalNames(ctx)).sort()).toEqual([...declared].sort());
  });

  it.each([
    ['Add a dentist appointment tomorrow at 10am', calendarCreateEventSchema.name],
    ['Move tomorrow’s 10am meeting to 11am', calendarUpdateEventSchema.name],
    ['Delete tomorrow’s 10am meeting', calendarDeleteEventSchema.name],
  ])('keeps scheduled calendar writes outside a read-only role: %s', async (request, writeTool) => {
    const writes = [calendarCreateEventSchema.name, calendarUpdateEventSchema.name, calendarDeleteEventSchema.name];
    const prompt = `${request} using ${writeTool}.`;
    roles.values.set('calendar-reader', { id: 'calendar-reader', tools: ['calendar'] });
    roles.values.set('calendar-writer', { id: 'calendar-writer', tools: ['calendar', ...writes] });
    const reader = turn(prompt, { unattendedTurn: true }, 'calendar-reader');
    const writer = turn(prompt, { unattendedTurn: true }, 'calendar-writer');

    expect(await finalNames(writer)).toEqual(expect.arrayContaining(['calendar', ...writes]));
    const names = await finalNames(reader);
    expect(names).toContain('calendar');
    for (const name of writes) {
      expect(names).not.toContain(name);
      expect(isToolDeniedForRun(reader.runtime, name)).toBe(true);
    }
  });

  it('role wake retains declared read and memory tools through deferred loading', async () => {
    const declared = ['Read', 'calendar', 'MemoryRead', 'MemoryWrite'];
    roles.values.set('wake-expert', { id: 'wake-expert', tools: declared });
    const ctx = turn('检查今天日程并更新你的角色记忆', await resolveWakeRunToolScope('wake-expert'), 'wake-expert');
    Object.assign(ctx.runtime, { unattendedTurn: true });
    expect((await finalNames(ctx)).sort()).toEqual([...declared].sort());
  });

  it.each(['Bash', 'Browser', 'browser_action', 'browser_navigate'])('foreground named %s keeps its delegation exit even on an Office deliverable turn', async (name) => {
    const prompt = `用 ${name} 核对资料，整理成 report.docx`;
    const ctx = turn(prompt, { allowedToolNames: getTextForegroundToolNamesForPrompt(prompt) });
    Object.assign(ctx.runtime, { foregroundToolFace: true });
    const names = await finalNames(ctx);
    expect(names).toContain('delegate_task');
    expect(names).not.toContain('Bash');
    expect(names).not.toContain('Browser');
    expect(names).not.toContain('browser_navigate');
  });

  // Ordinary words that happen to be registered tool names must not widen the
  // command-center face (ADR-059). Edit is on the standing foreground face on main,
  // so the assertion is "identical to a turn that names nothing", plus the named absences.
  it('ordinary words that are also tool names add nothing to the command-center foreground', async () => {
    const neutral = 'Summarise the logs and tidy the plan';
    const baseline = turn(neutral, { allowedToolNames: getTextForegroundToolNamesForPrompt(neutral) });
    Object.assign(baseline.runtime, { foregroundToolFace: true });
    const prompt = 'Process the logs and Edit the plan, then Task Explore Plan workflow';
    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt);
    const ctx = turn(prompt, { allowedToolNames });
    Object.assign(ctx.runtime, { foregroundToolFace: true });
    const names = await finalNames(ctx);
    expect([...names].sort()).toEqual([...(await finalNames(baseline))].sort());
    for (const absent of ['Process', 'Task', 'Explore', 'Plan', 'workflow']) {
      expect(allowedToolNames).not.toContain(absent);
      expect(names).not.toContain(absent);
    }
  });

  it('a connector outside the selected scope is not added because the prompt mentions it', async () => {
    const prompt = '调用 calendar 看看 calendar 里今天的安排';
    const toolScope = { allowedConnectorIds: ['mail'] };
    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt, toolScope.allowedConnectorIds);
    expect(allowedToolNames).not.toContain('calendar');
    const ctx = turn(prompt, { allowedToolNames });
    Object.assign(ctx.runtime, { foregroundToolFace: true, toolScope });
    expect(await finalNames(ctx)).not.toContain('calendar');
    expect(isToolDeniedForRun(ctx.runtime, 'calendar')).toBe(true);
  });

  it('naming the browser in plain English still leaves only the delegation exit', async () => {
    const prompt = 'use the browser to open example.com and tell me the title';
    const ctx = turn(prompt, { allowedToolNames: getTextForegroundToolNamesForPrompt(prompt) });
    Object.assign(ctx.runtime, { foregroundToolFace: true });
    const names = await finalNames(ctx);
    expect(names).toContain('delegate_task');
    for (const absent of ['Bash', 'Browser', 'browser_action', 'browser_navigate']) expect(names).not.toContain(absent);
  });

  it('role chat keeps the turn additions on top of the declaration: save-draft for a role declaring mail', async () => {
    const declared = ['Read', 'mail'];
    roles.values.set('mail-reader', { id: 'mail-reader', tools: declared });
    const prompt = '存草稿 1';
    const allowedToolNames = resolveRoleChatToolFace(prompt, getTextForegroundToolNamesForPrompt(prompt), declared, 'mail-reader', true);
    expect(allowedToolNames?.filter((name) => name === 'mail_draft')).toHaveLength(1);
    const names = await finalNames(turn(prompt, { allowedToolNames }, 'mail-reader'));
    expect(names).toContain('mail_draft');
    expect(names).toContain('mail');
    expect(names).not.toContain('delegate_task');
  });

  it('role chat keeps image reading for an attached image on a model that cannot see it', async () => {
    const declared = ['Read'];
    roles.values.set('reader', { id: 'reader', tools: declared });
    const prompt = '看看这张图里写了什么';
    const allowedToolNames = resolveRoleChatToolFace(prompt, getTextForegroundToolNamesForPrompt(prompt, undefined, {
      attachments: [{ id: 'a1', type: 'image', category: 'image', name: 'shot.png', path: '/tmp/shot.png', size: 1, mimeType: 'image/png' }],
      model: { provider: 'mock', model: 'text-only' },
    }), declared, 'reader', true);
    expect(allowedToolNames).toContain('image_analyze');
    expect(await finalNames(turn(prompt, { allowedToolNames }, 'reader'))).toContain('image_analyze');
  });

  it.each(['success', 'failure', 'native vision', 'annotate', 'historical image'] as const)(
    'builds the image request for %s',
    async (branch) => {
      const prompt = branch === 'annotate' ? 'Annotate the total on this invoice' : 'What is the invoice total?';
      const attachments: MessageAttachment[] = [{
        id: 'invoice', type: 'image', category: 'image', name: 'invoice.png',
        path: '/tmp/invoice.png', size: 1, mimeType: 'image/png', data: 'AA==',
      }];
      const nativeVision = branch === 'native vision';
      const historicalImage = branch === 'historical image';
      const preflightSucceeds = branch === 'success' || historicalImage;
      const imageTurn = {
        attachments,
        model: { provider: 'xiaomi' as const, model: nativeVision ? 'mimo-v2.6-flash' : 'mimo-v2.5-pro' },
      };
      const ctx = turn(prompt, { allowedToolNames: getTextForegroundToolNamesForPrompt(prompt, undefined, imageTurn) });
      const content = buildMultimodalContent(prompt, attachments);
      const history = historicalImage ? [{
        role: 'user' as const,
        content: buildMultimodalContent('Here is an earlier receipt', [{
          ...attachments[0], id: 'earlier', name: 'earlier.png', path: '/tmp/earlier.png',
        }]),
      }] : [];
      vi.mocked(ctx.buildModelMessages).mockResolvedValue(Object.assign(
        [...history, { role: 'user' as const, content }],
        { modelMessageSourceIds: historicalImage ? ['earlier-message', 'invoice-message'] : ['invoice-message'] },
      ));
      Object.assign(ctx, { generateId: () => 'vision-notice', recordContextEventsForMessage: vi.fn() });
      Object.assign(ctx.runtime, { foregroundToolFace: true, persistMessage: vi.fn() });
      const router = ctx.runtime.modelRouter;
      vi.mocked(router.getModelInfo).mockReturnValue({
        id: 'test-model', name: 'Test model', capabilities: [], maxTokens: 4096,
        supportsVision: nativeVision, supportsTool: true, supportsStreaming: true,
      });
      vi.mocked(router.detectRequiredCapabilities).mockReturnValue(['vision']);
      vi.mocked(router.getVisionPreflightCandidates).mockReturnValue([
        { ...ctx.runtime.modelConfig, model: 'vision-candidate' },
      ]);
      if (preflightSucceeds) {
        vi.mocked(router.inference).mockResolvedValueOnce({ type: 'text', content: 'Total is USD 124.68', finishReason: 'stop' });
      } else if (branch === 'failure') {
        vi.mocked(router.inference).mockRejectedValueOnce(new Error('vision request rejected'));
      }

      await inference(ctx);

      const requests = vi.mocked(router.inference).mock.calls;
      expect(requests.map(([, , config]) => config.model)).toEqual(
        preflightSucceeds || branch === 'failure' ? ['vision-candidate', 'test-model'] : ['test-model'],
      );
      const [messages, tools] = requests.at(-1)!;
      const userContent = messages.findLast((message) => message.role === 'user')?.content;
      const serialized = JSON.stringify(userContent);
      const keepsHint = branch === 'failure' || branch === 'annotate';
      expect(tools?.some((tool) => tool.name === 'image_analyze')).toBe(keepsHint || historicalImage);
      expect(serialized).toContain('🖼️ 用户上传了图片');
      expect(serialized).toContain('路径: /tmp/invoice.png');
      expect(serialized).toContain(prompt);
      if (keepsHint) {
        expect(serialized).toContain('先调用 image_analyze 读取这个路径');
        expect(serialized).toContain('select:image_analyze');
      } else {
        expect(serialized).not.toMatch(/image_analyze|ToolSearch/);
      }
      expect(Array.isArray(userContent) && userContent.some((part) => part.type === 'image')).toBe(nativeVision);
      if (preflightSucceeds) expect(serialized).toContain('Total is USD 124.68');
      if (historicalImage) {
        expect(JSON.stringify(messages[0].content)).toContain('请用 image_analyze 读取上下文里的图片路径');
      }
      if (branch === 'success') {
        vi.mocked(ctx.buildModelMessages).mockResolvedValue(Object.assign(
          [{ role: 'user' as const, content }, { role: 'tool' as const, content: 'Approval limit is USD 100' }],
          { modelMessageSourceIds: ['invoice-message', 'tool-result'] },
        ));
        await inference(ctx);
        expect(requests.map(([, , config]) => config.model)).toEqual(['vision-candidate', 'test-model', 'test-model']);
        const [nextMessages, nextTools] = requests.at(-1)!;
        expect(nextMessages).toContainEqual({ role: 'tool', content: 'Approval limit is USD 100' });
        expect(JSON.stringify(nextMessages.find((message) => message.role === 'user')?.content)).toBe(serialized);
        expect(nextTools?.some((tool) => tool.name === 'image_analyze')).toBe(false);
        expect(ctx.runtime.persistMessage).toHaveBeenCalledTimes(1);

        vi.mocked(ctx.buildModelMessages).mockResolvedValue(Object.assign(
          [{ role: 'user' as const, content: content.filter((part) => part.type !== 'image') }],
          { modelMessageSourceIds: ['invoice-message'] },
        ));
        await inference(ctx);
        expect(requests.map(([, , config]) => config.model)).toEqual(
          ['vision-candidate', 'test-model', 'test-model', 'test-model'],
        );
        expect(requests.at(-1)?.[1]?.some((tool) => tool.name === 'image_analyze')).toBe(true);
      }
    },
  );

  it('role chat keeps the proactivity setting tool when the user asks to change it', async () => {
    const declared = ['Read'];
    roles.values.set('reader', { id: 'reader', tools: declared });
    const prompt = '以后每天只提醒我一次，少烦我';
    const fromFace = getTextForegroundToolNamesForPrompt(prompt);
    expect(fromFace).toContain('set_role_proactivity');
    const allowedToolNames = resolveRoleChatToolFace(prompt, fromFace, declared, 'reader', true);
    expect(allowedToolNames).toContain('set_role_proactivity');
    expect(await finalNames(turn(prompt, { allowedToolNames }, 'reader'))).toContain('set_role_proactivity');
  });

  it('an unattended wake scope is not widened back when the role chat face is resolved on top of it', async () => {
    const id = 'sender';
    const declared = ['Read', 'calendar', 'mail_send'];
    roles.values.set(id, { id, tools: declared });
    const prompt = '检查今天日程，有变化就发邮件';
    const wake = await resolveWakeRunToolScope(id);
    expect(wake.allowedToolNames).not.toContain('mail_send');
    // The orchestrator resolves the role chat face again over the wake scope (no foreground flag).
    const allowedToolNames = resolveRoleChatToolFace(prompt, wake.allowedToolNames, declared, id);
    expect(allowedToolNames).not.toContain('mail_send');
    const ctx = turn(prompt, { allowedToolNames }, id);
    Object.assign(ctx.runtime, { unattendedTurn: true });
    const names = await finalNames(ctx);
    expect(names.sort()).toEqual(['Read', 'calendar']);
  });

  it('MiMo foreground actually sends deferred allowed tools to provider xiaomi', async () => {
    const prompt = '用浏览器打开 example.com 告诉我标题';
    const ctx = turn(prompt, { allowedToolNames: getTextForegroundToolNamesForPrompt(prompt) });
    Object.assign(ctx.runtime, { foregroundToolFace: true });
    Object.assign(ctx.runtime.modelConfig, { provider: 'xiaomi', model: 'mimo-v2.6-flash' });
    const names = await finalNames(ctx);
    expect(names).toContain('delegate_task');
    expect(names).toContain('spawn_agent');
    expect(names).not.toContain('Bash');
    expect(names).not.toContain('Browser');
    expect(names).not.toContain('browser_navigate');
  });

  it.each(['chat', 'wake'])('no-external-sending role remains inside its declared hard boundary on %s', async (kind) => {
    const id = 'no-sending';
    const declared = ['Read', 'calendar', 'mail_send'];
    roles.values.set(id, { id, tools: declared });
    await fs.mkdir(path.join(roles.dir, 'roles', id), { recursive: true });
    writeRolePersonalization(id, { boundaries: { disallowExternalSending: true } });
    const prompt = '用 Bash 或 delegate_task 帮我发送邮件';
    const policy = kind === 'wake' ? await resolveWakeRunToolScope(id) : {
      allowedToolNames: resolveRoleChatToolFace(prompt, getTextForegroundToolNamesForPrompt(prompt), declared, id, true),
    };
    const ctx = turn(prompt, policy, id);
    Object.assign(ctx.runtime, { unattendedTurn: kind === 'wake', toolScope: { allowedConnectorIds: ['mail', 'calendar'] } });
    const names = await finalNames(ctx);
    expect(names).toContain('Read');
    expect(names).toContain('calendar');
    expect(names).not.toContain('delegate_task');
    expect(names).not.toContain('Bash');
    expect(names).not.toContain('mail_send');
    // 邮件意图在连接器未启用时会按轮放行读工具 mail（让模型转述「未连接」）；它不是外发动作，
    // 其余仍须在角色声明边界内，mail_send 仍被硬边界挡住。
    expect(names.filter((name) => !declared.includes(name) && name !== 'mail')).toEqual([]);
  });

  it('explicit deny and an inherited narrow allowlist cannot be widened by naming a tool', async () => {
    const ctx = turn('使用 delegate_task 和 Bash 生成 report.docx', {
      allowedToolNames: ['Read'], deniedToolNames: ['delegate_task'],
    });
    expect(await finalNames(ctx)).toEqual(['Read']);
  });
});
