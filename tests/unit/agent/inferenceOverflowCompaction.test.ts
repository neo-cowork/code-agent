// Provider overflow through the real ContextAssembly, inference and compression pipeline.
// Only the provider, the summary model and prompt side inputs are stubbed.

import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { compactModelSummarizeWithMetadata } from '../../../src/host/context/compactModel';
import { compactMessagesWithSummary } from '../../../src/host/context/compactionService';
import {
  createCheckpointTemplate,
  ensureCheckpointStore,
  replaceSectionBody,
  resolveCheckpointStorePaths,
  writeCheckpointFile,
} from '../../../src/host/context/checkpoint';
import { countContextTokens } from '../../../src/host/context/layers/contextShrinkLadder';
import { estimateTokens } from '../../../src/host/context/tokenEstimator';
import { CompressionPipeline } from '../../../src/host/context/compressionPipeline';
import { CompressionState } from '../../../src/host/context/compressionState';
import { onRendererPush } from '../../../src/host/platform/windowBridge';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { ContextLengthExceededError } from '../../../src/host/model/types';
import type { ModelMessage } from '../../../src/host/agent/loopTypes';

const health = vi.hoisted(() => ({ usagePercent: 12, currentTokens: 15_000, maxTokens: 128_000 }));
const checkpointWrites = vi.hoisted(() => ({ trigger: vi.fn() }));

const HANDOFF = '# Context Handoff\n\n## Current State\nIn progress.\n\n## Files And Changes\nNone.\n\n## Commands And Evidence\nNone.\n\n## Errors And Resolutions\nNone.\n\n## User Preferences And Constraints\nNone.\n\n## Open Work\nFinish the report.\n\n## Continue From Here\nResume.\n\n## Needs Re-read\nNone.';

vi.mock('../../../src/host/services', () => ({
  getDatabase: vi.fn(),
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn().mockReturnValue('mock-key'),
    getSettings: () => DEFAULT_SETTINGS,
  }),
  getAuthService: () => ({}),
  getLangfuseService: () => ({
    isEnabled: () => false, startGenerationInSpan: vi.fn(), startGeneration: vi.fn(), endGeneration: vi.fn(),
  }),
  getSessionManager: () => ({
    addMessage: vi.fn(),
    addMessageToSession: vi.fn(),
    getCurrentSessionId: vi.fn().mockReturnValue('test-session'),
  }),
  getSessionMetadataService: () => ({}),
  getBudgetService: () => ({ recordUsage: vi.fn() }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn().mockReturnValue('mock-key'),
    getServiceApiKey: vi.fn().mockReturnValue(undefined),
    getSettings: () => DEFAULT_SETTINGS,
  }),
}));

vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({ getAllToolMeta: vi.fn().mockReturnValue({}) }),
}));

vi.mock('../../../src/host/context/contextHealthService', () => ({
  getContextHealthService: () => ({
    get: () => health,
    update: vi.fn(),
  }),
}));

vi.mock('../../../src/host/context/compactionAuditRecorder', () => ({
  recordCompactionAuditSnapshot: vi.fn(),
}));

vi.mock('../../../src/host/context/compactionService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/context/compactionService')>();
  return { ...actual, compactMessagesWithSummary: vi.fn(actual.compactMessagesWithSummary) };
});

vi.mock('../../../src/host/context/compactModel', () => ({
  getCompactModelInfo: vi.fn().mockReturnValue({ provider: 'zhipu', model: 'glm-5.3-flash' }),
  compactModelSummarize: vi.fn().mockResolvedValue('summary'),
  compactModelSummarizeWithMetadata: vi.fn(),
}));

// The background checkpoint writer would call its own model over the network.
vi.mock('../../../src/host/agent/checkpointWriterService', () => ({
  getCheckpointWriterService: () => ({
    trigger: checkpointWrites.trigger, maybeTriggerPeriodic: vi.fn(), waitForIdle: vi.fn().mockResolvedValue(true),
    getLastResult: vi.fn().mockReturnValue({ success: true }),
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

const FILLER = 'quarterly sales figures by region '.repeat(60);

/** Fifteen finished rounds of a report-writing chat plus the request being answered. */
function longChat(): Message[] {
  const history: Message[] = [];
  for (let round = 0; round < 15; round += 1) {
    history.push(
      { id: `ask-${round}`, role: 'user', content: `Ask ${round}: ${FILLER}`, timestamp: 1_700_000_000_000 + round * 2 },
      { id: `reply-${round}`, role: 'assistant', content: `Reply ${round}: ${FILLER}`, timestamp: 1_700_000_000_001 + round * 2 },
    );
  }
  history.push({ id: 'active', role: 'user', content: 'Finish the quarterly report', timestamp: 1_700_000_001_000 });
  return history;
}

function drive(messages = longChat()) {
  const provider = vi.fn();
  const runtime = {
    sessionId: `session-overflow-${Math.random().toString(36).slice(2, 8)}`,
    agentId: undefined,
    messages,
    persistMessage: vi.fn(),
    hookMessageBuffer: { add: vi.fn(), flush: vi.fn().mockReturnValue(''), size: 0 },
    onEvent: vi.fn(),
    modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'mock-key', temperature: 0, maxTokens: 1024 },
    modelRouter: {
      inference: provider,
      detectRequiredCapabilities: vi.fn().mockReturnValue([]),
      getModelInfo: vi.fn().mockReturnValue({ supportsVision: true, supportsTool: true, capabilities: ['general'] }),
      getFallbackConfig: vi.fn().mockReturnValue(null),
      getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
    },
    toolRegistry: { getDeferredToolsSummary: vi.fn().mockReturnValue('') },
    workingDirectory: process.cwd(),
    isDefaultWorkingDirectory: true,
    enableToolDeferredLoading: false,
    memoryMode: 'off',
    stats: RunStatsState.forTest({ traceId: 'trace-1' } as never),
    control: ControlState.forTest(),
    turn: TurnState.forTest({ isSimpleTaskMode: false, currentTurnId: 'turn-1', effortLevel: 'medium' }),
    turnQualityState: {},
    turnTrace: { record: vi.fn() },
    artifact: new ArtifactState(),
    compressionPipeline: new CompressionPipeline(),
    contextHealth: ContextHealthState.forTest({
      persistentSystemContext: [], compressionState: new CompressionState(),
    } as never),
    messageHistoryCompressor: { shouldProactivelyCompress: vi.fn().mockReturnValue(false) },
    autoCompressor: {
      // Local estimates see no pressure. Only the provider reports the overflow.
      shouldTriggerByTokens: vi.fn().mockReturnValue(false),
      getConfig: vi.fn().mockReturnValue({ enabled: true, warningThreshold: 0.75, preserveRecentCount: 20 }),
      shouldWrapUp: vi.fn().mockReturnValue(false),
      getCompactionCount: vi.fn().mockReturnValue(0),
      getStats: vi.fn().mockReturnValue({ compressionCount: 0, totalSavedTokens: 0 }),
      recordCompaction: vi.fn(),
    },
    systemPrompt: 'Base system prompt.',
    MAX_CONSECUTIVE_COMPACTS: 2,
    hookManager: undefined,
  };
  const assembly = new ContextAssembly(runtime as never);
  assembly.taskProgress = { emitTaskProgress: vi.fn() } as never;
  const requestSize = (call: number) => (provider.mock.calls[call][0] as ModelMessage[])
    .reduce((sum, message) => sum + JSON.stringify(message.content).length, 0);
  return { assembly, runtime, provider, messages, requestSize };
}

const overflow = () => new ContextLengthExceededError(140_000, 128_000, 'mock');
/** Levels applied to assembled requests, in order. Compacting the stored history resets the log. */
const appliedLevels = (runtime: ReturnType<typeof drive>['runtime']) => runtime.contextHealth.compressionState
  .getCommitsByLayer('overflow-recovery').map((commit) => commit.metadata?.level);
const preserveCounts = () => vi.mocked(compactMessagesWithSummary).mock.calls.map(([options]) => options.preserveRecentCount);

describe('stored history after a provider overflow', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.mocked(compactMessagesWithSummary).mockClear();
    vi.mocked(compactModelSummarizeWithMetadata).mockReset().mockResolvedValue({
      summary: HANDOFF,
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    } as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is compacted, so the next ordinary request is smaller than the one that overflowed', async () => {
    const { assembly, runtime, provider, messages, requestSize } = drive();
    provider.mockRejectedValueOnce(overflow()).mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(messages.some((message) => message.compaction)).toBe(true);
    expect(messages.map((message) => message.id)).not.toContain('ask-0');
    const shrinkCommits = () => runtime.contextHealth.compressionState.getCommitsByLayer('overflow-recovery').length;
    expect(shrinkCommits()).toBe(1);

    messages.push(
      { id: 'answer', role: 'assistant', content: 'done', timestamp: 1_700_000_002_000 },
      { id: 'follow-up', role: 'user', content: 'Now add a chart', timestamp: 1_700_000_002_001 },
    );
    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(requestSize(2)).toBeLessThan(requestSize(0) / 2);
    // The later request ran without the ladder. The smaller size comes from the stored history.
    expect(shrinkCommits()).toBe(1);
    expect(preserveCounts()).toEqual([10]);
  });

  it('uses the preserve count of each level and stops after the last one', async () => {
    const { assembly, provider } = drive();
    provider.mockRejectedValue(overflow());

    await expect(assembly.inference()).rejects.toMatchObject({
      code: 'CONTEXT_LENGTH_EXCEEDED', retainedRounds: expect.any(Number),
    });
    expect(provider).toHaveBeenCalledTimes(4);
    expect(preserveCounts()).toEqual([10, 6, 3]);
  });

  it('keeps shrinking the projection when the summary call fails', async () => {
    const { assembly, provider, messages, requestSize } = drive();
    vi.mocked(compactModelSummarizeWithMetadata).mockRejectedValue(new Error('summary model unavailable'));
    provider.mockRejectedValueOnce(overflow()).mockRejectedValueOnce(overflow())
      .mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(messages.some((message) => message.compaction)).toBe(false);
    expect(provider).toHaveBeenCalledTimes(3);
    expect(requestSize(2)).toBeLessThan(requestSize(1));
  });

  it('still runs while a proactive shrink target is pending', async () => {
    const { assembly, provider, messages } = drive();
    assembly.compressionRecoveryForTest.contextShrinkTarget = 1_000_000;
    provider.mockRejectedValueOnce(overflow()).mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(preserveCounts()).toEqual([10]);
    expect(messages.some((message) => message.compaction)).toBe(true);
    expect(assembly.compressionRecoveryForTest.contextShrinkTarget).toBeUndefined();
  });

  it('continues above the level a proactive shrink already reached', async () => {
    const { assembly, provider, messages } = drive();
    // One old round of parallel reads. Level 0 collapses it, which is enough for this target.
    const output = 'region,total\n'.repeat(400);
    messages.splice(2, 0,
      {
        id: 'reads', role: 'assistant', content: '', timestamp: 1_700_000_000_001,
        toolCalls: [{ id: 'north', name: 'Read', arguments: {} }, { id: 'south', name: 'Read', arguments: {} }],
      },
      {
        id: 'sheets', role: 'tool', content: '', timestamp: 1_700_000_000_001,
        toolResults: [{ toolCallId: 'north', success: true, output }, { toolCallId: 'south', success: true, output }],
      });
    const chatTokens = countContextTokens(messages as never, { targetTokens: 0 });
    assembly.compressionRecoveryForTest.contextShrinkTarget = chatTokens + estimateTokens(output);
    provider.mockRejectedValueOnce(overflow()).mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(JSON.stringify(provider.mock.calls[0][0])).toContain('[collapsed: 3 turns]');
    expect(preserveCounts()).toEqual([6]);
  });
});

describe('the recent messages each level promises to keep', () => {
  let checkpointRootDir: string;

  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    checkpointRootDir = mkdtempSync(path.join(tmpdir(), 'overflow-checkpoint-'));
    checkpointWrites.trigger.mockClear();
    vi.mocked(compactMessagesWithSummary).mockClear();
    vi.mocked(compactModelSummarizeWithMetadata).mockReset().mockResolvedValue({
      summary: HANDOFF,
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    } as never);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(checkpointRootDir, { recursive: true, force: true });
  });

  const LEVELS = [{ level: 0, count: 10 }, { level: 1, count: 6 }, { level: 2, count: 3 }];
  const say = (id: string, repeat = 1): Message => ({
    id, role: id.startsWith('ask') ? 'user' : 'assistant',
    content: `<${id}> ${FILLER.repeat(repeat)}`, timestamp: 1_700_000_000_000,
  });

  /** Rejects every request before the given level, then answers that level's retry. */
  async function recoverAt(level: number, messages: Message[]) {
    const driven = drive(messages);
    for (let rejection = 0; rejection <= level; rejection += 1) driven.provider.mockRejectedValueOnce(overflow());
    driven.provider.mockResolvedValue({ type: 'text', content: 'done' });
    await expect(driven.assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(driven.provider).toHaveBeenCalledTimes(level + 2);
    return { ...driven, request: JSON.stringify(driven.provider.mock.calls.at(-1)?.[0]) };
  }

  function expectKept(kept: Message[], { messages, request }: { messages: Message[]; request: string }) {
    expect(messages.slice(-kept.length)).toEqual(kept);
    for (const message of kept) expect(request).toContain(message.content.trimEnd());
  }

  it.each(LEVELS)('survive in a five-message history at level $level', async ({ level, count }) => {
    const history = [say('ask-1', 8), say('reply-1', 8), say('ask-2'), say('reply-2'), say('ask-3')];
    const recovered = await recoverAt(level, [...history]);

    expectKept(history.slice(-count), recovered);
    if (count < history.length) {
      expect(recovered.messages[0].compaction).toBeDefined();
      expect(recovered.messages.map(({ id }) => id)).not.toContain('ask-1');
    } else {
      expect(recovered.messages).toEqual(history);
      expect(checkpointWrites.trigger).not.toHaveBeenCalled();
      expect(compactModelSummarizeWithMetadata).not.toHaveBeenCalled();
    }
  });

  it.each(LEVELS)('survive while an older part of a long history is summarized at level $level', async ({ level, count }) => {
    const history = longChat();
    const recovered = await recoverAt(level, [...history]);

    expectKept(history.slice(-count), recovered);
    expect(recovered.messages[0].compaction).toBeDefined();
    expect(recovered.messages).toHaveLength(1 + count);
  });

  it.each(LEVELS)('survive a checkpoint rebuild when the last three are large, with the count of level $level', async ({ level, count }) => {
    const history = longChat().slice(0, -3).concat(say('ask-14', 25), say('reply-14', 25), say('ask-15'));
    expect(history.slice(-3).reduce((sum, message) => sum + estimateTokens(message.content), 0)).toBeGreaterThan(20_000);
    const { assembly, runtime, provider, messages } = drive([...history]);
    Object.assign(runtime, { checkpointRootDir });
    const paths = resolveCheckpointStorePaths({
      sessionId: runtime.sessionId, workingDirectory: runtime.workingDirectory, rootDir: checkpointRootDir,
    });
    await ensureCheckpointStore(paths);
    await writeCheckpointFile(paths.checkpointPath, replaceSectionBody(createCheckpointTemplate(), 1, '> "finish the report"'));
    provider.mockResolvedValue({ type: 'text', content: 'done' });

    // The call each rejected request makes before its retry.
    await assembly.checkAndAutoCompress({ providerConfirmedOverflow: true, shrink: { level, targetTokens: 100_000 } });
    await assembly.inference();
    expect(checkpointWrites.trigger).toHaveBeenCalledTimes(1);
    expect(messages[0].content).toContain('<checkpoint-rebuild>');
    expect(messages).toHaveLength(1 + count);
    expectKept(history.slice(-count), { messages, request: JSON.stringify(provider.mock.calls[0][0]) });
  });

  it('include the call of a result that sits on the edge', async () => {
    const history = longChat();
    const output = 'region,total';
    history.splice(-9, 0,
      { id: 'read', role: 'assistant', content: '', timestamp: 1_700_000_000_000, toolCalls: [{ id: 'north', name: 'Read', arguments: {} }] },
      { id: 'sheet', role: 'tool', content: '', timestamp: 1_700_000_000_000, toolResults: [{ toolCallId: 'north', success: true, output }] });
    expect(history.at(-10)?.id).toBe('sheet');
    const recovered = await recoverAt(0, [...history]);

    expect(recovered.messages.slice(-11)).toEqual(history.slice(-11));
    expect(recovered.messages[0].compaction).toBeDefined();
  });
});

describe('a proactive ladder that cannot reach its target', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.mocked(compactMessagesWithSummary).mockClear();
    vi.mocked(compactModelSummarizeWithMetadata).mockReset().mockResolvedValue({
      summary: HANDOFF,
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    } as never);
    // Local health reports 80% of a 128K window. The model itself still has room.
    Object.assign(health, { usagePercent: 80, currentTokens: 102_400 });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    Object.assign(health, { usagePercent: 12, currentTokens: 15_000 });
  });

  const NOTE = 'context-window-too-small';
  const notesIn = (request: unknown) => (request as ModelMessage[])
    .filter((message) => JSON.stringify(message.content).includes(NOTE)).length;

  /** One pasted report larger than the summary threshold, and the first tool call made for it. */
  function driveReport() {
    const driven = drive();
    const step = (id: string) => driven.messages.push(
      { id: `call-${id}`, role: 'assistant', content: '', timestamp: 1_700_000_003_000, toolCalls: [{ id, name: 'Read', arguments: {} }] },
      { id: `result-${id}`, role: 'tool', content: '', timestamp: 1_700_000_003_001, toolResults: [{ toolCallId: id, success: true, output: 'ok' }] },
    );
    driven.messages.length = 0;
    driven.messages.push({
      id: 'report', role: 'user', timestamp: 1_700_000_000_000,
      content: `Summarize this report: ${'quarterly sales figures by region '.repeat(20_000)}`,
    });
    step('first');
    // What the agent loop does before each step.
    const runStep = async () => {
      await driven.assembly.checkAndAutoCompress();
      return driven.assembly.inference();
    };
    const pausedSignals = () => driven.runtime.onEvent.mock.calls
      .filter(([event]) => event.type === 'context_compression_signal' && event.data.kind === 'paused').length;
    return { ...driven, step, runStep, pausedSignals };
  }

  it('is still sent, with one note that says how many rounds were kept', async () => {
    const { runStep, provider, messages, pausedSignals } = driveReport();
    expect(estimateTokens(messages[0].content)).toBeGreaterThan(96_000);
    provider.mockResolvedValue({ type: 'text', content: 'done' });

    await expect(runStep()).resolves.toMatchObject({ content: 'done' });
    expect(provider).toHaveBeenCalledTimes(1);
    const request = provider.mock.calls[0][0] as ModelMessage[];
    expect(notesIn(request)).toBe(1);
    expect(JSON.stringify(request)).toMatch(
      /<context-window-too-small>\\n(已自动降级保留最近 1 轮|Neo automatically trimmed this conversation to the most recent 1 round\.)/,
    );
    expect(pausedSignals()).toBe(1);
  });

  it('does not repeat the note or pay for summaries on later steps of the run', async () => {
    const { runStep, provider, step, messages, pausedSignals } = driveReport();
    provider.mockResolvedValue({ type: 'text', content: 'done' });
    await runStep();
    const paid = vi.mocked(compactMessagesWithSummary).mock.calls.length;

    for (const id of ['second', 'third', 'fourth']) {
      step(id);
      await expect(runStep()).resolves.toMatchObject({ content: 'done' });
    }
    expect(provider).toHaveBeenCalledTimes(4);
    expect(notesIn(provider.mock.calls[3][0])).toBe(1);
    expect(messages.filter((message) => message.content.includes(NOTE))).toHaveLength(1);
    expect(pausedSignals()).toBe(1);
    expect(vi.mocked(compactMessagesWithSummary).mock.calls).toHaveLength(paid);
  });

  it('ends with the card data only after the provider rejects the request and its smallest form', async () => {
    const { runStep, provider, step, pausedSignals } = driveReport();
    provider.mockResolvedValueOnce({ type: 'text', content: 'done' }).mockRejectedValue(overflow());
    await runStep();
    const paid = vi.mocked(compactMessagesWithSummary).mock.calls.length;

    step('second');
    await expect(runStep()).rejects.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', retainedRounds: 1 });
    // One accepted request, then the original of the second step. No level can fit the report, so the
    // levels are walked locally and only the last one is sent.
    expect(provider).toHaveBeenCalledTimes(1 + 2);
    expect(provider.mock.calls.map(([request]) => notesIn(request))).toEqual([1, 1, 1]);
    expect(pausedSignals()).toBe(1);
    expect(vi.mocked(compactMessagesWithSummary).mock.calls).toHaveLength(paid);
  });

  it('retries the last level once when the provider rejects the request that carried the note', async () => {
    const { runStep, provider, pausedSignals } = driveReport();
    provider.mockRejectedValue(overflow());

    await expect(runStep()).rejects.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', retainedRounds: 1 });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls.map(([request]) => notesIn(request))).toEqual([1, 1]);
    expect(pausedSignals()).toBe(1);
  });

  it('stops paying once a summary within the same overflow reaches the cap', async () => {
    // Twelve recent messages of about 10K tokens each stay over the threshold after a summary.
    const history = longChat().map((message, index) => index < 18 ? message
      : { ...message, content: `<${message.id}> ${FILLER.repeat(25)}` });
    const { assembly, runtime, provider, requestSize } = drive(history);
    assembly.compressionRecoveryForTest._consecutiveCompacts = 1;
    provider.mockRejectedValueOnce(overflow()).mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    // Level 0 is paid for and still over the target. Levels 1 and 2 only shrink the request.
    expect(preserveCounts()).toEqual([10]);
    expect(assembly.compressionRecoveryForTest._consecutiveCompacts).toBe(2);
    expect(appliedLevels(runtime)).toEqual([1, 2]);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(requestSize(1)).toBeLessThan(requestSize(0) / 2);
  });

  it('stops paying for summaries that keep falling short, on provider overflows too', async () => {
    const { assembly, provider } = drive();
    assembly.compressionRecoveryForTest._consecutiveCompacts = 2;
    provider.mockRejectedValueOnce(overflow()).mockRejectedValueOnce(overflow())
      .mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(preserveCounts()).toEqual([]);
  });
});

describe('postTokens recounted after each level against the target', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.mocked(compactMessagesWithSummary).mockClear();
    vi.mocked(compactModelSummarizeWithMetadata).mockReset().mockResolvedValue({
      summary: HANDOFF,
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    } as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  const smallWindow = () => new ContextLengthExceededError(60_000, 32_000, 'mock');
  /** The last `count` messages before the active request are large. 16 repeats are about 4.8K tokens, 24 about 7.2K. */
  const withLargeTail = (count: number, repeat = 16) => longChat().map((message, index, all) =>
    index >= all.length - 1 - count && index < all.length - 1
      ? { ...message, content: `<${message.id}> ${FILLER.repeat(repeat)}` } : message);

  it.each([
    { name: 'stops at level 0 when that fits', large: 4, repeat: 16, counts: [10], level: 0 },
    { name: 'goes on to level 1', large: 8, repeat: 16, counts: [10, 6], level: 1 },
    { name: 'goes on to level 2', large: 14, repeat: 24, counts: [10, 6, 3], level: 2 },
  ])('$name after one provider rejection', async ({ large, repeat, counts, level }) => {
    const { assembly, runtime, provider, messages } = drive(withLargeTail(large, repeat));
    provider.mockRejectedValueOnce(smallWindow()).mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(preserveCounts()).toEqual(counts);
    expect(appliedLevels(runtime)).toEqual([level]);
    // One rejected request and one retry. A level that is known not to fit is never sent.
    expect(provider).toHaveBeenCalledTimes(2);
    expect(messages).toHaveLength(1 + counts.at(-1)!);
    const sent = (provider.mock.calls[1][0] as ModelMessage[]).filter((message) => message.role !== 'system');
    expect(sent.reduce((sum, message) => sum + estimateTokens(String(message.content)), 0)).toBeLessThan(32_000);
  });

  it('ends the turn when the provider rejects the level that fits the estimate and there is none left', async () => {
    const { assembly, runtime, provider } = drive(withLargeTail(14, 24));
    provider.mockRejectedValue(smallWindow());

    await expect(assembly.inference()).rejects.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', retainedRounds: 2 });
    expect(appliedLevels(runtime)).toEqual([2]);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: 'pays once when the summary was invalid', result: { validation: { ok: false } }, counts: [10] },
    { name: 'pays once when the summary saved too little', result: { netSavings: { netSavedTokens: 1, callCostTokens: 900 } }, counts: [10] },
    { name: 'tries the next level when nothing was paid', result: { netSavings: { netSavedTokens: 1, callCostTokens: 0 } }, counts: [10, 6] },
  ])('$name', async ({ result, counts }) => {
    vi.mocked(compactMessagesWithSummary).mockResolvedValueOnce({ success: false, reason: 'rejected', ...result } as never);
    const { assembly, runtime, provider } = drive(withLargeTail(8));
    provider.mockRejectedValueOnce(smallWindow()).mockResolvedValue({ type: 'text', content: 'done' });

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(preserveCounts()).toEqual(counts);
    // The request steps up for free until it fits, whatever happened to the stored history.
    expect(appliedLevels(runtime).at(-1)).toBeGreaterThan(0);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  describe('when the local estimate is over the threshold', () => {
    const driveOverThreshold = (large: number) => {
      const driven = drive(withLargeTail(large));
      // The configured threshold is 26K tokens. No provider is involved in the check.
      driven.runtime.autoCompressor.getConfig.mockReturnValue({
        enabled: true, warningThreshold: 0.75, preserveRecentCount: 10, triggerTokens: 26_000,
      });
      driven.runtime.autoCompressor.shouldTriggerByTokens.mockImplementation((tokens: number) => tokens >= 26_000);
      return driven;
    };

    it.each([
      { name: 'stops after the first level when it meets the target', large: 4, counts: [10] },
      { name: 'goes on to the next level in the same check when it does not', large: 8, counts: [10, 6] },
    ])('$name', async ({ large, counts }) => {
      const { assembly, runtime, provider, messages } = driveOverThreshold(large);
      await assembly.checkAndAutoCompress();
      expect(preserveCounts()).toEqual(counts);
      expect(messages).toHaveLength(1 + counts.at(-1)!);
      expect(provider).not.toHaveBeenCalled();

      // What is left fits, so the request goes out without the ladder.
      provider.mockResolvedValue({ type: 'text', content: 'done' });
      await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
      expect(appliedLevels(runtime)).toEqual([]);
      expect(assembly.compressionRecoveryForTest._autoCompactPaused).toBe(false);
    });

    it('never pays for more than two summaries in one check', async () => {
      const { assembly, runtime, provider } = driveOverThreshold(14);
      runtime.autoCompressor.getConfig.mockReturnValue({
        enabled: true, warningThreshold: 0.75, preserveRecentCount: 10, triggerTokens: 9_000,
      });
      runtime.autoCompressor.shouldTriggerByTokens.mockReturnValue(true);
      await assembly.checkAndAutoCompress();
      expect(preserveCounts()).toEqual([10, 6]);
      // Nothing pauses yet. The free levels of the next request come first.
      expect(assembly.compressionRecoveryForTest._autoCompactPaused).toBe(false);

      provider.mockResolvedValue({ type: 'text', content: 'done' });
      await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
      expect(appliedLevels(runtime)).toEqual([0, 1, 2]);
      expect(preserveCounts()).toEqual([10, 6]);
    });
  });
});

describe('postTokens counts what the request really carries', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.mocked(compactMessagesWithSummary).mockClear();
    vi.mocked(compactModelSummarizeWithMetadata).mockReset().mockResolvedValue({
      // A summary is rejected unless it names the files the history worked on.
      summary: HANDOFF.replace('## Files And Changes\nNone.', '## Files And Changes\nRead /work/sales.csv.'),
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    } as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  const RECEIPT = '[Read already shown';
  const OMITTED = '张较早的历史图片';
  const SHEET = Array.from({ length: 180 }, (_, line) => `${line + 1}\tregion-${line},total,${line * 37}`).join('\n');

  /** The agent reads one sheet of about 1.8K tokens four times while it answers. A changed sheet has a new digest. */
  function rereadingSheet(digestOf: (round: number) => string): Message[] {
    const history = longChat();
    // Large enough that summarizing it at level 1 pays off.
    history[29] = { ...history[29], content: `Reply 14: ${FILLER.repeat(4)}` };
    for (let round = 0; round < 4; round += 1) {
      const id = `read-${round}`;
      const digest = digestOf(round);
      history.push(
        {
          id: `call-${round}`, role: 'assistant', content: '', timestamp: 1_700_000_002_000 + round * 2,
          toolCalls: [{ id, name: 'Read', arguments: { file_path: '/work/sales.csv', offset: 1, limit: 2000 } }],
        },
        {
          id: `sheet-${round}`, role: 'tool', content: '', timestamp: 1_700_000_002_001 + round * 2,
          toolResults: [{
            toolCallId: id, success: true, output: `Read version digest: ${digest}\n${SHEET}`,
            metadata: { digest, shownRange: { startLine: 1, endLine: 180, totalLines: 180 } },
          }],
        });
    }
    return history;
  }

  /** The last four rounds before the active request each carry 40 screenshots of 560 by 560. */
  function screenshotChat(): Message[] {
    const header = Buffer.alloc(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    header.writeUInt32BE(560, 16);
    header.writeUInt32BE(560, 20);
    const data = header.toString('base64');
    return longChat().map((message) => message.role === 'user' && Number(message.id.split('-')[1]) >= 11 ? {
      ...message,
      attachments: Array.from({ length: 40 }, (_, index) => ({
        id: `${message.id}-shot-${index}`, type: 'image' as const, category: 'image' as const,
        name: `shot-${index}.png`, size: header.length, mimeType: 'image/png', data,
      })),
    } : message);
  }

  /** One rejection by a provider with the given window, then an answer. Also reports the level the retry was sent at. */
  async function recover(history: Message[], windowTokens: number) {
    const driven = drive(history);
    // At most 90 images fit in one request of this provider family.
    Object.assign(driven.runtime.modelConfig, { provider: 'claude', model: 'claude-sonnet' });
    let sentAtLevel: number | undefined;
    driven.provider
      .mockRejectedValueOnce(new ContextLengthExceededError(windowTokens * 2, windowTokens, 'claude'))
      .mockImplementation(async () => {
        sentAtLevel = driven.assembly['inferenceRecovery'].contextOverflow?.level;
        return { type: 'text', content: 'done' };
      });
    await expect(driven.assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(driven.provider).toHaveBeenCalledTimes(2);
    return { ...driven, sentAtLevel, request: JSON.stringify(driven.provider.mock.calls[1][0]) };
  }

  it.each([
    { name: 'repeated reads of one file', history: () => rereadingSheet(() => 'a1b2c3d4e5f60718'), windowTokens: 8_000, mark: RECEIPT },
    { name: 'images over the provider image budget', history: screenshotChat, windowTokens: 55_000, mark: OMITTED },
  ])('stays at level 0 when only the raw size of $name is over the target', async ({ history, windowTokens, mark }) => {
    const original = history();
    const { messages, runtime, request, sentAtLevel } = await recover(history(), windowTokens);

    expect(preserveCounts()).toEqual([10]);
    expect(messages).toHaveLength(1 + 10);
    expect(messages.slice(-10)).toEqual(original.slice(-10));
    expect(sentAtLevel).toBe(0);
    expect(appliedLevels(runtime)).toEqual([0]);
    expect(request).toContain(mark);
  });

  it.each([
    { name: 'reads of a file that changed every time', history: () => rereadingSheet((round) => `a1b2c3d4e5f6071${round}`), windowTokens: 8_000, counts: [10, 6], kept: 9 },
    { name: 'images within the budget', history: screenshotChat, windowTokens: 25_000, counts: [10, 6, 3], kept: 3 },
  ])('still steps up when $name are over the target too', async ({ history, windowTokens, counts, kept }) => {
    const { messages, runtime, sentAtLevel } = await recover(history(), windowTokens);

    expect(preserveCounts()).toEqual(counts);
    // The active request and every step after it stay in the stored history at any level.
    expect(messages).toHaveLength(1 + kept);
    expect(sentAtLevel).toBe(counts.length - 1);
    expect(appliedLevels(runtime)).toEqual([counts.length - 1]);
  });

  it.each([
    { name: 'reads', history: () => rereadingSheet(() => 'a1b2c3d4e5f60718'), targetTokens: 7_000, notices: 0 },
    { name: 'images', history: screenshotChat, targetTokens: 50_000, notices: 1 },
  ])('estimates $name without touching the stored messages or telling the user', async ({ history, targetTokens, notices }) => {
    const original = history();
    const { assembly, runtime, provider, messages } = drive(history());
    Object.assign(runtime.modelConfig, { provider: 'claude', model: 'claude-sonnet' });
    const pushed: unknown[] = [];
    const unsubscribe = onRendererPush((channel, data) => {
      if (channel === IPC_CHANNELS.AGENT_NOTICE) pushed.push(data);
    });
    try {
      await assembly.checkAndAutoCompress({ providerConfirmedOverflow: true, shrink: { level: 0, targetTokens } });
      // The notice is sent from a dynamic import, so give a wrong one time to arrive.
      await import('../../../src/host/platform/windowBridge');
      await new Promise((resolve) => { setImmediate(resolve); });
      expect(preserveCounts()).toEqual([10]);
      // The summary was written from the full history, and the ten kept messages are the originals.
      expect(vi.mocked(compactMessagesWithSummary).mock.calls[0][0].messages.slice(-10)).toEqual(original.slice(-10));
      expect(messages.slice(-10)).toEqual(original.slice(-10));
      expect(JSON.stringify([messages, runtime.persistMessage.mock.calls])).not.toMatch(/\[Read already shown|张较早的历史图片/);
      expect(pushed).toEqual([]);

      // The real request still tells the user about images it leaves out.
      provider.mockResolvedValue({ type: 'text', content: 'done' });
      await assembly.inference();
      await vi.waitFor(() => expect(pushed).toHaveLength(notices));
    } finally {
      unsubscribe();
    }
  });
});

describe('provider overflow through the default AI SDK engine', () => {
  let server: Server;
  let received: number[];
  let rejection: { status: number; message: string; aboveLength: number; code?: string };

  beforeEach(async () => {
    vi.mocked(compactMessagesWithSummary).mockClear();
    vi.mocked(compactModelSummarizeWithMetadata).mockReset().mockResolvedValue({
      summary: HANDOFF,
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    } as never);
    received = [];
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        // The adapter resends a rejected request without reasoning_effort. Count that as one attempt.
        const sent = JSON.parse(body);
        const length = JSON.stringify(sent.messages).length;
        if ('reasoning_effort' in sent) received.push(length);
        if (length > rejection.aboveLength) {
          response.writeHead(rejection.status, { 'content-type': 'application/json' })
            .end(JSON.stringify({ error: { message: rejection.message, code: rejection.code } }));
          return;
        }
        const chunk = (choice: unknown) => `data: ${JSON.stringify({
          id: 'reply', object: 'chat.completion.chunk', model: 'test-model', choices: [choice],
        })}\n\n`;
        response.writeHead(200, { 'content-type': 'text/event-stream' }).end(
          chunk({ index: 0, delta: { role: 'assistant', content: 'done' } })
          + chunk({ index: 0, delta: {}, finish_reason: 'stop' })
          + 'data: [DONE]\n\n',
        );
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  });

  function driveHttp() {
    const driven = drive();
    Object.assign(driven.runtime.modelConfig, {
      provider: 'xiaomi', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    });
    return driven;
  }

  it.each([
    'This model\'s maximum context length is 32000 tokens. However, you requested 43413 tokens.',
    'prompt is too long: 215000 tokens > 200000 maximum',
    'Your request exceeded model token limit: 262144 (requested: 300000)',
  ])('starts the ladder for "%s"', async (message) => {
    const { assembly, messages } = driveHttp();
    rejection = { status: 400, message, aboveLength: 50_000 };

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(received).toHaveLength(2);
    expect(received[0]).toBeGreaterThan(50_000);
    expect(received[1]).toBeLessThan(50_000);
    expect(preserveCounts()).toEqual([10]);
    expect(messages.some((entry) => entry.compaction)).toBe(true);
  });

  it('ends with the card data once every level was rejected', async () => {
    const { assembly } = driveHttp();
    rejection = {
      status: 400,
      message: 'This model\'s maximum context length is 32000 tokens. However, you requested 43413 tokens.',
      aboveLength: 0,
    };

    await expect(assembly.inference()).rejects.toMatchObject({
      code: 'CONTEXT_LENGTH_EXCEEDED', requestedTokens: 43_413, maxTokens: 32_000, retainedRounds: expect.any(Number),
    });
    expect(received).toHaveLength(4);
    expect(preserveCounts()).toEqual([10, 6, 3]);
  });

  // Some providers name the problem without saying how large the request or the window is.
  const WITHOUT_SIZES = [
    { message: 'Prompt is too long' },
    { message: 'Prompt is too long (request 20261226081354, attempt 3)' },
    { message: 'Invalid request', code: 'context_length_exceeded' },
    { message: 'This model\'s maximum context length is 32,000 tokens. Please shorten the messages.' },
    { message: 'Input is too long for requested model.' },
  ];

  it.each(WITHOUT_SIZES)('recovers from $message ($code) without sizes', async (wording) => {
    const { assembly, messages } = driveHttp();
    rejection = { status: 400, aboveLength: 50_000, ...wording };

    await expect(assembly.inference()).resolves.toMatchObject({ content: 'done' });
    expect(received).toHaveLength(2);
    expect(received[1]).toBeLessThan(50_000);
    expect(preserveCounts()).toEqual([10]);
    expect(messages.some((entry) => entry.compaction)).toBe(true);
  });

  it.each(WITHOUT_SIZES)('ends after every level on $message ($code) and invents no sizes', async (wording) => {
    const { assembly } = driveHttp();
    rejection = { status: 400, aboveLength: 0, ...wording };

    const error = await assembly.inference().then(() => undefined, (reason) => reason);
    expect(error).toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED', retainedRounds: expect.any(Number) });
    expect(error.requestedTokens).toBeUndefined();
    expect(error.maxTokens).toBeUndefined();
    expect(received).toHaveLength(4);
  });

  it.each([
    { status: 403, message: 'Key over its token limit: 100000 per day, used 100400' },
    { status: 401, message: 'Invalid API key', code: 'invalid_api_key' },
    { status: 400, message: 'Image exceeds 5 MB maximum: 6291456 bytes > 5242880 bytes', code: 'invalid_image' },
    { status: 400, message: 'max_tokens is too large: 200000', code: 'invalid_request_error' },
  ])('leaves a $status "$message" alone', async (other) => {
    const { assembly } = driveHttp();
    rejection = { aboveLength: 0, ...other };

    await expect(assembly.inference()).rejects.not.toMatchObject({ code: 'CONTEXT_LENGTH_EXCEEDED' });
    expect(preserveCounts()).toEqual([]);
  });
});
