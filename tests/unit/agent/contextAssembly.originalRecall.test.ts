import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { Message } from '../../../src/shared/contract';
import { MEMORY_OFF_DENYLIST } from '../../../src/host/agent/routingToolPolicy';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { reconcileHandoffTools } from '../../../src/host/agent/runtime/contextAssembly/handoffOriginalRecall';
import { getTextForegroundToolNamesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { getDeferredToolsToPreloadForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { CompressionPipeline } from '../../../src/host/context/compressionPipeline';
import { CompressionState } from '../../../src/host/context/compressionState';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { SessionFtsRepository } from '../../../src/host/services/core/repositories/SessionFtsRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { ToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import { episodicRecallModule } from '../../../src/host/tools/modules/lightMemory/episodicRecall';
import { toolSearchSchema } from '../../../src/host/tools/modules/search/toolSearch.schema';
import { getTextForegroundToolNames, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { registerProtocolTool, unregisterProtocolTool } from '../../../src/host/tools/protocolToolRegistration';

vi.unmock('better-sqlite3');

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  getContextHealth: vi.fn().mockReturnValue({ usagePercent: 95, currentTokens: 120_000, maxTokens: 128_000 }),
}));

vi.mock('../../../src/host/services', () => ({
  getDatabase: mocks.getDatabase,
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn().mockReturnValue('mock-key'),
    getSettings: vi.fn().mockReturnValue({}),
  }),
  getAuthService: () => ({}),
  getLangfuseService: () => ({ isEnabled: () => false }),
  getSessionManager: () => ({
    addMessage: vi.fn(),
    addMessageToSession: vi.fn(),
    getCurrentSessionId: vi.fn().mockReturnValue('test-session'),
  }),
  getSessionMetadataService: () => ({}),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn().mockReturnValue('mock-key'),
    getServiceApiKey: vi.fn().mockReturnValue(undefined),
    getSettings: vi.fn().mockReturnValue({}),
  }),
}));

vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({
    getAllToolMeta: vi.fn().mockReturnValue({}),
  }),
}));

vi.mock('../../../src/host/context/contextHealthService', () => ({
  getContextHealthService: () => ({
    get: mocks.getContextHealth,
    update: vi.fn(),
  }),
}));

vi.mock('../../../src/host/context/compactionAuditRecorder', () => ({
  recordCompactionAuditSnapshot: vi.fn(),
}));

vi.mock('../../../src/host/context/compactModel', () => ({
  getCompactModelInfo: vi.fn().mockReturnValue({ provider: 'zhipu', model: 'glm-5.3-flash' }),
  compactModelSummarize: vi.fn().mockResolvedValue('summary'),
  compactModelSummarizeWithMetadata: vi.fn().mockResolvedValue({
    summary: '# Context Handoff\n\n## Current State\nIn progress.\n\n## Files And Changes\nNone.\n\n## Commands And Evidence\nNone.\n\n## Errors And Resolutions\nNone.\n\n## User Preferences And Constraints\nNone.\n\n## Open Work\nVerify details.\n\n## Continue From Here\nResume.\n\n## Needs Re-read\nNone.',
    metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
  }),
}));

vi.mock('../../../src/host/telemetry/systemPromptCache', () => ({
  getSystemPromptCache: () => ({ store: vi.fn(), get: vi.fn(), clear: vi.fn() }),
}));

vi.mock('../../../src/host/lightMemory/indexLoader', () => ({
  listMemoryIndexTargets: vi.fn().mockReturnValue([]),
  loadMemoryIndex: vi.fn().mockResolvedValue(null),
  loadMemoryIndexForSession: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../src/host/lightMemory/failureJournal', () => ({
  buildFailureJournalBlock: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../src/host/lightMemory/skillLoader', () => ({
  loadRelevantSkills: vi.fn().mockResolvedValue([]),
  buildSkillInjectionBlock: vi.fn().mockReturnValue(''),
}));

vi.mock('../../../src/host/lightMemory/sessionMetadata', () => ({
  buildSessionMetadataBlock: vi.fn().mockReturnValue(''),
}));

vi.mock('../../../src/host/prompts/projectSystemPrompt', () => ({
  loadProjectSystemPrompt: vi.fn().mockReturnValue({ custom: null, append: null, fullReplace: null, sources: {} }),
}));

vi.mock('../../../src/host/prompts/spaceContextPrompt', () => ({
  buildSpaceContextPrompt: vi.fn().mockReturnValue(''),
}));

vi.mock('../../../src/host/context/repoMap', () => ({
  getRepoMap: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../src/host/plugins/pluginRegistry', () => ({
  getPluginRegistry: () => ({ getActivePlugins: () => [] }),
}));

vi.mock('../../../src/host/agent/activeAgentContext', () => ({
  buildActiveAgentContext: vi.fn().mockReturnValue(''),
  drainCompletionNotifications: vi.fn().mockReturnValue([]),
  resolveActiveAgentScopeFilter: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../src/host/agent/messageHandling/contextBuilder', () => ({
  injectWorkingDirectoryContext: vi.fn((prompt: string) => prompt),
  buildEnhancedSystemPrompt: vi.fn((prompt: string) => prompt),
  buildRuntimeModeBlock: vi.fn().mockReturnValue(''),
  buildGitStatusBlock: vi.fn().mockReturnValue(''),
}));

function buildMessage(id: string, role: Message['role'], content: string): Message {
  return {
    id,
    role,
    content,
    timestamp: 1_700_000_000_000 + Number(id) * 1000,
  };
}

function buildRuntimeContext(
  messages: Message[],
  overrides: Record<string, unknown> = {},
) {
  const sessionId = `session-original-recall-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    sessionId,
    agentId: undefined as string | undefined,
    messages,
    hookMessageBuffer: { add: vi.fn(), flush: vi.fn().mockReturnValue(''), size: 0 },
    onEvent: vi.fn(),
    modelConfig: {
      provider: 'xiaomi',
      model: 'neohorse-1.5-flash-preview',
      apiKey: 'mock-key',
      maxTokens: 4096,
    },
    toolRegistry: { getDeferredToolsSummary: vi.fn().mockReturnValue('') },
    workingDirectory: process.cwd(),
    isDefaultWorkingDirectory: true,
    enableToolDeferredLoading: true,
    memoryMode: 'auto' as 'auto' | 'off',
    deniedToolNames: undefined as string[] | undefined,
    allowedToolNames: undefined as string[] | undefined,
    foregroundToolFace: false,
    turn: TurnState.forTest({ isSimpleTaskMode: false }),
    turnQualityState: {},
    artifact: new ArtifactState(),
    compressionPipeline: new CompressionPipeline(),
    contextHealth: ContextHealthState.forTest({
      persistentSystemContext: [],
      compressionState: new CompressionState(),
    } as never),
    messageHistoryCompressor: {
      shouldProactivelyCompress: vi.fn().mockReturnValue(false),
    },
    MAX_CONSECUTIVE_COMPACTS: 2,
    autoCompressor: {
      shouldTriggerByTokens: vi.fn().mockReturnValue(true),
      getConfig: vi.fn().mockReturnValue({ enabled: true, warningThreshold: 0.75, preserveRecentCount: 1 }),
      shouldWrapUp: vi.fn().mockReturnValue(false),
      getCompactionCount: vi.fn().mockReturnValue(0),
      getStats: vi.fn().mockReturnValue({ compressionCount: 0, totalSavedTokens: 0 }),
      recordCompaction: vi.fn(),
    },
    systemPrompt: 'Base system prompt.',
    hookManager: undefined,
    ...overrides,
  };
}

function buildLongHistory(firstUserContent = 'old context '.repeat(90)): Message[] {
  return Array.from({ length: 30 }, (_, index) =>
    buildMessage(
      String(index),
      index % 2 === 0 ? 'user' : 'assistant',
      index === 0 ? firstUserContent : 'old context '.repeat(90),
    ));
}

describe('ContextAssembly original-recall handoff delivery', () => {
  beforeEach(() => {
    resetProtocolRegistry();
  });

  afterEach(() => {
    mocks.getDatabase.mockReset();
    resetProtocolRegistry();
  });

  it('requires current-session search on delivered auto-handoff when recall is loadable, while keeping stored handoff clean', async () => {
    const ctx = buildRuntimeContext(buildLongHistory());
    const assembly = new ContextAssembly(ctx as never);

    await assembly.checkAndAutoCompress();

    const storedHandoff = ctx.messages.find((m) => m.content.startsWith('[Context Handoff]'));
    expect(storedHandoff).toBeDefined();
    expect(storedHandoff!.compaction?.source).toBe('auto_threshold');
    expect(storedHandoff!.content).not.toContain('MUST search');

    const delivered = await assembly.buildModelMessages();
    const deliveredHandoff = delivered.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );
    expect(deliveredHandoff).toBeDefined();
    expect(String(deliveredHandoff!.content)).toContain('MUST search');
    expect(String(deliveredHandoff!.content)).toContain('exact path, error, number or command');
    expect(String(deliveredHandoff!.content)).toContain('Otherwise load it first via ToolSearch');
    expect(String(deliveredHandoff!.content)).toContain('select:EpisodicRecall');
    expect(String(deliveredHandoff!.content)).toContain('session_scope="current"');
  });

  it.each([true, false])('projects a transient answer rule only after a successful lookup (%s)', async success => {
    const ctx = buildRuntimeContext(buildLongHistory(), { goalMode: { allowsSwarm: () => false } });
    const assembly = new ContextAssembly(ctx as never);
    await assembly.checkAndAutoCompress();
    ctx.messages.push(
      buildMessage('90', 'user', 'What did I paste?'),
      { ...buildMessage('91', 'assistant', ''), toolCalls: [{ id: 'r', name: 'EpisodicRecall', arguments: { query: 'incident', session_scope: 'current' } }] },
      { ...buildMessage('92', 'tool', 'result'), toolResults: [{ toolCallId: 'r', success, output: '{"total":0,"snippets":[]}' }] },
    );
    const hasNote = async () => (await assembly.buildModelMessages()).some(m =>
      m.role === 'system' && String(m.content).includes('I searched this chat and could not find the requested text.'));
    expect(await hasNote()).toBe(success);
    ctx.messages.push(buildMessage('93', 'user', 'Next question'));
    expect(await hasNote()).toBe(false);
  });

  it('replaces stored guidance for preloaded recall and removes it on fallback', async () => {
    const ctx = buildRuntimeContext(buildLongHistory(), { goalMode: { allowsSwarm: () => false } });
    const assembly = new ContextAssembly(ctx as never);
    await assembly.checkAndAutoCompress();
    const stored = ctx.messages.find(m => m.compaction?.source === 'auto_threshold')!;
    const legacy = ' If the summary lacks an exact path, error, number or command you need, you MUST search this session’s original messages before answering: use ToolSearch with query="select:EpisodicRecall", then call EpisodicRecall with session_scope="current" and relevant keywords.';
    stored.content = stored.content.replace('already done.', 'already done.' + legacy);
    expect(stored.content).toContain(legacy);
    const run = await assembly.buildModelMessages();
    const handoff = run.find(m => String(m.content).startsWith('[Context Handoff]'))!;
    expect(handoff.content).toContain('Call EpisodicRecall directly');
    expect(handoff.content).toContain('Search a distinctive name alone first');
    expect(handoff.content).toContain('always before saying something is absent');
    expect(handoff.content).toContain('say you searched and did not find it');
    expect(handoff.content).toContain('Never infer what was never sent');
    expect(handoff.content).toContain('repeat only the answer in the language of the question');
    expect(handoff.content).not.toContain('ToolSearch');
    reconcileHandoffTools(run, [], true);
    expect(handoff.content).not.toContain('summary is lossy');
    handoff.content = stored.content;
    reconcileHandoffTools(run, [], true);
    expect(handoff.content).not.toContain(legacy);
  });

  it.each([
    ['memoryMode off', { memoryMode: 'off' }],
    ['MEMORY_OFF_DENYLIST', { deniedToolNames: [...MEMORY_OFF_DENYLIST] }],
    ['ToolSearch denied', { deniedToolNames: ['ToolSearch'] }],
    ['EpisodicRecall denied', { deniedToolNames: ['EpisodicRecall'] }],
    ['ordinary text foreground allowlist', { allowedToolNames: getTextForegroundToolNames(), foregroundToolFace: true }],
    ['allowlist with only ToolSearch', { allowedToolNames: ['ToolSearch'] }],
    ['allowlist with only EpisodicRecall', { allowedToolNames: ['EpisodicRecall'] }],
  ] as const)('omits recall guidance when %s through the real tool-policy path', async (_, overrides) => {
    const ctx = buildRuntimeContext(buildLongHistory(), { ...overrides });
    const assembly = new ContextAssembly(ctx as never);

    await assembly.checkAndAutoCompress();
    const delivered = await assembly.buildModelMessages();
    const deliveredHandoff = delivered.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );

    expect(deliveredHandoff).toBeDefined();
    expect(String(deliveredHandoff!.content)).not.toContain('MUST search');
    expect(String(deliveredHandoff!.content)).not.toContain('select:EpisodicRecall');
    expect(String(deliveredHandoff!.content)).not.toContain('session_scope="current"');
  });

  it('omits recall guidance when either ToolSearch or EpisodicRecall is absent from the protocol registry', async () => {
    const ctx = buildRuntimeContext(buildLongHistory());
    const assembly = new ContextAssembly(ctx as never);
    await assembly.checkAndAutoCompress();

    unregisterProtocolTool('ToolSearch');
    const withoutToolSearch = await assembly.buildModelMessages();
    const handoffNoSearch = withoutToolSearch.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );
    expect(String(handoffNoSearch!.content)).not.toContain('MUST search');

    registerProtocolTool(toolSearchSchema, async () => ({
      schema: toolSearchSchema,
      createHandler: async () => ({ schema: toolSearchSchema, execute: async () => ({ ok: true, output: '' }) }),
    }));
    unregisterProtocolTool('EpisodicRecall');
    const withoutRecall = await assembly.buildModelMessages();
    const handoffNoRecall = withoutRecall.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );
    expect(String(handoffNoRecall!.content)).not.toContain('MUST search');
  });

  it('re-evaluates stored handoff on later runs when memory turns off or tool face narrows to text foreground', async () => {
    const ctx = buildRuntimeContext(buildLongHistory());
    const assembly = new ContextAssembly(ctx as never);

    await assembly.checkAndAutoCompress();
    const run1 = await assembly.buildModelMessages();
    const handoffRun1 = run1.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );
    expect(String(handoffRun1!.content)).toContain('select:EpisodicRecall');

    // A capability fallback can clear the actual outgoing tool table.
    reconcileHandoffTools(run1, [], true);
    expect(String(handoffRun1!.content)).not.toContain('select:EpisodicRecall');

    // Later run: memory turns off
    ctx.memoryMode = 'off';
    const run2 = await assembly.buildModelMessages();
    const handoffRun2 = run2.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );
    expect(String(handoffRun2!.content)).not.toContain('select:EpisodicRecall');

    // Later run: memory back on, but tool face switches to ordinary text foreground
    ctx.memoryMode = 'auto';
    ctx.allowedToolNames = getTextForegroundToolNames();
    ctx.foregroundToolFace = true;
    const run3 = await assembly.buildModelMessages();
    const handoffRun3 = run3.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
    );
    expect(String(handoffRun3!.content)).not.toContain('select:EpisodicRecall');
  });

  it.each([true, false])('loads direct current-session recall for ordinary compacted chat (hit=%s)', async hit => {
    const ctx = buildRuntimeContext(buildLongHistory('Export failed with code TEST-371'));
    const assembly = new ContextAssembly(ctx as never);
    const prompt = 'Quote the error I pasted earlier.';
    const face = () => getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, ctx.messages);
    expect(face()).not.toContain('EpisodicRecall');
    await assembly.checkAndAutoCompress();
    ctx.messages.push(buildMessage('90', 'user', prompt));
    ctx.foregroundToolFace = true;
    ctx.allowedToolNames = face();
    expect(ctx.allowedToolNames).toContain('EpisodicRecall');
    expect(ctx.allowedToolNames).not.toContain('ToolSearch');
    expect(getDeferredToolsToPreloadForTurn(ctx as never)).toContain('EpisodicRecall');
    const messages = await assembly.buildModelMessages();
    const handoff = messages.find(m => String(m.content).startsWith('[Context Handoff]'))!;
    expect(handoff.content).toContain('Call EpisodicRecall directly');
    expect(handoff.content).not.toContain('ToolSearch');
    ctx.messages.push(
      { ...buildMessage('91', 'assistant', ''), toolCalls: [{ id: 'lookup', name: 'EpisodicRecall', arguments: { query: 'Export', session_scope: 'current' } }] },
      { ...buildMessage('92', 'tool', ''), toolResults: [{ toolCallId: 'lookup', success: true,
        output: JSON.stringify({ total: hit ? 1 : 0, snippets: hit ? [{ snippet: 'Export failed with code TEST-371' }] : [] }) }] },
    );
    const next = await assembly.buildModelMessages();
    expect(next.some(m => String(m.content).includes('Use only the original quote if found'))).toBe(true);
    expect(next.some(m => String(m.content).includes('I searched this chat and could not find the requested text.'))).toBe(true);
    ctx.deniedToolNames = ['EpisodicRecall'];
    expect(getDeferredToolsToPreloadForTurn(ctx as never)).not.toContain('EpisodicRecall');
    expect(JSON.stringify(await assembly.buildModelMessages())).not.toContain('Call EpisodicRecall directly');
    ctx.deniedToolNames = undefined;
    ctx.memoryMode = 'off';
    expect(JSON.stringify(await assembly.buildModelMessages())).not.toContain('Call EpisodicRecall directly');
  });

  it('loads deferred EpisodicRecall after auto-handoff and retrieves durable current-session rows via FTS', async () => {
    const ctx = buildRuntimeContext(buildLongHistory('ERR_EXPORT_7731 in release/bridge/checklist.md'));
    const db = new Database(':memory:');
    const logger = createLogger('original-recall-test');
    try {
      applySchema(db, logger);
      applySessionsMigrations(db, logger);
      db.prepare(
        "INSERT INTO sessions(id,title,model_provider,model_name,created_at,updated_at) VALUES(?,'test','test','test',1,1)",
      ).run(ctx.sessionId);
      db.prepare(
        "INSERT INTO messages(id,session_id,role,content,timestamp,tool_results) VALUES('0',?,'user',?,1,?)",
      ).run(ctx.sessionId, ctx.messages[0].content, JSON.stringify([{ output: 'lockedpid' }]));
      mocks.getDatabase.mockReturnValue(Object.assign(new SessionFtsRepository(db), { isReady: true }));

      const assembly = new ContextAssembly(ctx as never);
      await assembly.checkAndAutoCompress();
      expect(ctx.messages.some((m) => m.id === '0')).toBe(false);

      const delivered = await assembly.buildModelMessages();
      const deliveredHandoff = delivered.find(
        (m) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('[Context Handoff]'),
      );
      expect(String(deliveredHandoff!.content)).toContain('select:EpisodicRecall');

      const searchService = new ToolSearchService();
      const loaded = await searchService.searchTools('select:EpisodicRecall', { sessionId: ctx.sessionId });
      expect(loaded.loadedTools).toContain('EpisodicRecall');

      const handler = await episodicRecallModule.createHandler();
      const lookup = (query: string) => handler.execute(
        { query, session_scope: 'current' },
        { sessionId: ctx.sessionId, logger, abortSignal: new AbortController().signal } as never,
        async () => ({ allow: true }),
      );
      expect(await lookup('ERR_EXPORT_7731')).toMatchObject({
        ok: true,
        output: { snippets: [{ snippet: expect.stringContaining('ERR_EXPORT_7731') }] },
      });
      expect(await lookup('lockedpid')).toMatchObject({ ok: true, output: { total: 0 } });
    } finally {
      db.close();
    }
  });
});
