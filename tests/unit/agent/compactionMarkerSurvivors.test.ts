// An auto compaction keeps pinned plain text, and a latest user instruction its span crossed,
// verbatim after the marker. The durable transcript is append-only, so the marker itself has
// to name those survivors: a reload projects covered rows out by ID.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getContextInterventionState } from '../../../src/host/context/contextInterventionState';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { CompressionPipeline } from '../../../src/host/context/compressionPipeline';
import { CompressionState } from '../../../src/host/context/compressionState';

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

const survivorsSession = () => `session-marker-survivors-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe('ContextAssembly auto compaction names its survivors on the persisted marker', () => {
  afterEach(() => {
    mocks.getDatabase.mockReset();
  });

  async function compress(history: Message[], pin?: string) {
    // checkAndAutoCompress splices ctx.messages in place; the transcript keeps every row.
    const stored = history.slice();
    const sessionId = survivorsSession();
    if (pin) getContextInterventionState().applyIntervention(sessionId, undefined, pin, 'pin', true);
    const persistMessage = vi.fn();
    const ctx = buildRuntimeContext(history, { sessionId, persistMessage });
    await new ContextAssembly(ctx as never).checkAndAutoCompress();
    const marker = persistMessage.mock.calls.at(-1)?.[0] as Message;
    const ids = (messages: Message[]) => messages.map(message => message.id === marker.id ? 'marker' : message.id);
    // Append-only transcript after a reload: every original row, then the marker written last.
    const transcript = [...stored, marker];
    return { marker, live: ids(ctx.messages), storedOrder: ids(transcript), reloaded: ids(projectInferenceHistory(transcript)), history: stored };
  }

  it('lists pinned plain text so a reload keeps it after the marker, as the live history has it', async () => {
    const { marker, live, storedOrder, reloaded, history } = await compress(buildLongHistory(), '2');

    expect(marker.role).toBe('system');
    expect(marker.compaction).toMatchObject({
      source: 'auto_threshold', compactedMessageCount: 28, survivorMessageIds: ['2'], preservedMessageIds: ['28', '29'],
    });
    expect(marker.compaction?.compactedMessageIds).toContain('2');
    expect(storedOrder.slice(-3)).toEqual(['28', '29', 'marker']);
    expect(live).toEqual(['marker', '2', '28', '29']);
    expect(reloaded).toEqual(live);
    expect(history.map(message => message.id)).toContain('2');
  });

  it('lists a latest user instruction the span crossed, so a reload does not drop it', async () => {
    // One instruction driving many rounds: the split has to cross it to find a compactable span.
    const history = Array.from({ length: 10 }, (_, index) =>
      buildMessage(String(index), index === 0 ? 'user' : 'assistant', 'old context '.repeat(90)));
    const { marker, live, reloaded } = await compress(history);

    expect(marker.compaction?.compactedMessageIds).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    expect(marker.compaction?.survivorMessageIds).toEqual(['0']);
    expect(live).toEqual(['marker', '0', '9']);
    expect(reloaded).toEqual(live);
  });

  it('names no survivors when nothing is pinned and the latest instruction sits in the preserved tail', async () => {
    const { marker, live, reloaded } = await compress(buildLongHistory());

    expect(marker.compaction).toMatchObject({ compactedMessageCount: 28, survivorMessageIds: [] });
    expect(live).toEqual(['marker', '28', '29']);
    expect(reloaded).toEqual(live);
  });
});
