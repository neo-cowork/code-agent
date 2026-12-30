// A role's new-role suggestion travels inside its chat reply but belongs to the host.
// Everything a person, a saved message or a reconnecting window can read has to be free of it,
// however the provider splits the stream.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import { inference } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { RoleChatProposal } from '../../../src/host/services/roleAssets/roleChatProposal';
import { dismissWakeProposal, listWakeProposals, storeWakeProposalsFromWake } from '../../../src/host/services/roleAssets/roleWakeFindWork';
import type { AgentEvent } from '../../../src/shared/contract/agent';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { StreamCallback } from '../../../src/host/model/types';
import type { StreamSnapshot } from '../../../src/host/model/providers/sseStream';

const { persistedSnapshots } = vi.hoisted(() => ({ persistedSnapshots: [] as Array<{ content: string }> }));

vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/services/infra/logger')>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: () => 'mock-key',
    getSettings: () => ({ models: { providers: {} } }),
  }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({ startGenerationInSpan: vi.fn(), endGeneration: vi.fn() }),
  getSessionManager: () => ({ addMessageToSession: vi.fn(() => Promise.resolve()) }),
}));
vi.mock('../../../src/host/mcp/logCollector.js', () => ({ logCollector: { agent: vi.fn(), browser: vi.fn() } }));
vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getCoreToolDefinitions: vi.fn().mockReturnValue([]),
  getLoadedDeferredToolDefinitions: vi.fn().mockReturnValue([]),
  getAllToolDefinitions: vi.fn().mockReturnValue([]),
  withDesignCanvasTools: vi.fn((tools) => tools),
  withoutGenericMediaToolsInDesign: vi.fn((tools) => tools),
  withEventReplyTools: vi.fn((tools) => tools),
}));
vi.mock('../../../src/host/tools/workbenchToolScope', () => ({
  filterToolDefinitionsByWorkbenchScope: vi.fn((tools) => tools),
}));
vi.mock('../../../src/host/session/streamSnapshot', () => ({
  createSnapshotHandler: vi.fn(() => (snapshot: { content: string }) => { persistedSnapshots.push(snapshot); }),
}));
vi.mock('../../../src/host/context/tokenOptimizer', () => ({
  estimateModelMessageTokens: vi.fn().mockReturnValue(12),
  estimateTokens: vi.fn().mockReturnValue(5),
}));
vi.mock('../../../src/host/model/modelRouter', () => ({
  ContextLengthExceededError: class ContextLengthExceededError extends Error {},
}));
vi.mock('../../../src/host/prompts/builder', () => ({ needsArtifactTaskBrief: vi.fn(() => false) }));
vi.mock('../../../src/host/platform/windowBridge', () => ({ broadcastToRenderer: vi.fn() }));

const ROLE = '溯真';
const DAY_MS = 24 * 60 * 60 * 1000;
const TITLE = '安排专人跟进供应商';
const REASON = '连续三周都要跟进报价，值得交给专人。';
const block = (title: string, reason: string | undefined, name: string, responsibilities: string, initialRoutine: string) => (
  '```wake_proposals\n' + JSON.stringify([{ kind: 'create_role', title, reason, draft: { name, responsibilities, initialRoutine } }]) + '\n```'
);
const supplierBlock = (reason?: string) => block(TITLE, reason, '供应商联络员', '追踪报价和交期', '每周核对待回复的报价');
const BLOCK = supplierBlock(REASON);
const OTHER_TITLE = '设立访谈费用核对专员';
const OTHER_REASON = '访谈费用每周一都有新的一批，应该有人固定核对。';
const OTHER_BLOCK = block(OTHER_TITLE, OTHER_REASON, '访谈费用核对专员', '核对访谈费用的发票和报销', '每周一列出缺票和金额不符的条目');
const NOTHING_NEW = '这次没有新的内容要补充。';
/** The work itself. The case for a new role is in the block, and the host adds it. */
const ANSWER = '三家报价已经对过，两家涨价，一家还缺交期。';
const ANSWER_AND_REASON = `${ANSWER}\n\n${REASON}`;

function buildCtx(roleChatProposal?: RoleChatProposal): ContextAssemblyCtx {
  return {
    runtime: {
      runId: 'run-1',
      roleChatProposal,
      enableToolDeferredLoading: false,
      stats: RunStatsState.forTest({ traceId: 'trace-1' } as never),
      turn: TurnState.forTest({ currentIterationSpanId: 'span-1', currentTurnId: 'turn-1', effortLevel: 'medium' }),
      sessionId: 'session-1',
      workingDirectory: '/tmp',
      modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'mock-key', temperature: 0, maxTokens: 4096 },
      modelRouter: {
        inference: vi.fn(),
        detectRequiredCapabilities: vi.fn().mockReturnValue([]),
        getModelInfo: vi.fn().mockReturnValue({ supportsVision: true, supportsTool: true, capabilities: ['general'] }),
        getFallbackConfig: vi.fn().mockReturnValue(null),
        getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
      },
      onEvent: vi.fn(),
      control: ControlState.forTest(),
      contextHealth: ContextHealthState.forTest(),
      messages: [],
      artifact: ArtifactState.forTest(),
    },
    compressionRecovery: { _autoCompactPaused: false, _summaryFailureStreak: 0, _summaryCooldownUntil: 0 },
    inferenceRecovery: {
      _artifactNonStreamingRetried: false,
      _artifactRepairCompactWriteRetried: false,
      _networkRetried: false,
      consecutiveStreamBreakRounds: 0,
    },
    taskProgress: { emitTaskProgress: vi.fn() },
    recordTokenUsage: vi.fn(),
    inference: vi.fn(),
    buildModelMessages: vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: '又要跟进报价了' },
    ]),
    checkAndAutoCompress: vi.fn(),
    generateId: vi.fn(() => 'id-1'),
    recordContextEventsForMessage: vi.fn(),
  } as never;
}

/** Streams the reply in pieces and takes a recovery snapshot after every one of them. */
async function run(ctx: ContextAssemblyCtx, response: ModelResponse, size: number) {
  const reply = response.content || response.contentParts?.map((part) => (part.type === 'text' ? part.text : '')).join('') || '';
  ctx.runtime.modelRouter.inference = vi.fn(async (
    _m: unknown, _t: unknown, _c: unknown, onStream?: StreamCallback, _signal?: AbortSignal,
    options?: { onSnapshot?: (snapshot: StreamSnapshot) => void },
  ) => {
    for (let at = 0; at < reply.length; at += size) {
      await onStream?.({ type: 'text', content: reply.slice(at, at + size) });
      options?.onSnapshot?.({
        content: reply.slice(0, at + size), reasoning: '', toolCalls: [], estimatedTokens: 0, timestamp: 1_000, isFinal: false,
      });
    }
    return response;
  }) as never;
  const result = await inference(ctx);
  const deltas = vi.mocked(ctx.runtime.onEvent).mock.calls
    .map(([event]: [AgentEvent]) => event)
    .filter((event) => event.type === 'message_delta')
    .map((event) => (event.data as { text: string }).text).join('');
  return { result, deltas, stopped: ctx.runtime.turn.lastStreamedContent };
}

describe('a new-role suggestion inside a chat reply', () => {
  const previousDataDir = process.env.CODE_AGENT_DATA_DIR;
  let dataDir: string;

  beforeEach(async () => {
    persistedSnapshots.length = 0;
    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-reply-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });
  afterEach(async () => {
    vi.useRealTimers();
    delete process.env.CODE_AGENT_MODEL_ENGINE;
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it.each([1, 7, 4096])('stays out of deltas, snapshots, Stop partials and the reply with %i-character chunks', async (size) => {
    const { result, deltas, stopped } = await run(
      buildCtx(new RoleChatProposal('溯真', '')),
      { type: 'text', content: `${ANSWER}\n\n${BLOCK}`, finishReason: 'stop' },
      size,
    );

    expect(result.content).toBe(ANSWER_AND_REASON);
    expect(deltas).toBe(ANSWER_AND_REASON);
    expect(stopped.trim()).toBe(ANSWER);
    expect(persistedSnapshots.length).toBeGreaterThan(0);
    for (const { content } of persistedSnapshots) expect(content).not.toMatch(/wake_|create_role|供应商联络员/);
  });

  it('cleans a reply that also calls a tool, part by part', async () => {
    const toolCalls = [{ id: 'c1', name: 'Read', arguments: {} }];
    const { result } = await run(buildCtx(new RoleChatProposal('溯真', '')), {
      type: 'tool_use', content: `${ANSWER}\n${BLOCK}`, toolCalls, finishReason: 'tool_calls',
      contentParts: [{ type: 'text', text: `${ANSWER}\n${BLOCK}` }, { type: 'tool_call', toolCallId: 'c1' }],
    }, 9);

    expect(result.content).toBe(ANSWER_AND_REASON);
    expect(result.toolCalls).toEqual(toolCalls);
    expect(result.contentParts).toEqual([{ type: 'text', text: ANSWER_AND_REASON }, { type: 'tool_call', toolCallId: 'c1' }]);
  });

  it('cleans a block cut off by the output limit, and keeps a readable line when the block was the whole reply', async () => {
    const cut = await run(buildCtx(new RoleChatProposal('溯真', '')), {
      type: 'text', content: `${ANSWER}\n${BLOCK.slice(0, 60)}`, finishReason: 'length',
    }, 5);
    expect(cut.result.content).toBe(ANSWER);

    const bare = async (content: string) => (
      await run(buildCtx(new RoleChatProposal('溯真', '')), { type: 'text', content, finishReason: 'stop' }, 5)
    ).result.content;
    expect(await bare(BLOCK)).toBe(REASON);
    expect(await bare(supplierBlock())).toBe(TITLE);
  });

  it.each(['', '\n', '\n\n', '\n\n\n', ' \n'])('streams the same reason it saves when %j comes before the block', async (gap) => {
    const { result, deltas } = await run(
      buildCtx(new RoleChatProposal(ROLE, '')), { type: 'text', content: `${ANSWER}${gap}${BLOCK}`, finishReason: 'stop' }, 6,
    );
    expect(deltas).toBe(result.content);
    expect(result.content?.split(/\n\s*\n/).map((line) => line.trim())).toEqual([ANSWER, REASON]);
  });

  it('gives the reason once when the model also wrote it in the reply', async () => {
    const { result } = await run(
      buildCtx(new RoleChatProposal(ROLE, '')), { type: 'text', content: `${ANSWER_AND_REASON}\n\n${BLOCK}`, finishReason: 'stop' }, 6,
    );
    expect(result.content).toBe(ANSWER_AND_REASON);
  });

  it.each([
    ['a wake card', () => storeWakeProposalsFromWake({ roleId: ROLE, finalOutput: BLOCK })],
    ['a chat card', async () => {
      const earlier = new RoleChatProposal(ROLE, '');
      expect(await earlier.takeFrom(`${ANSWER}\n${BLOCK}`)).toBe(ANSWER_AND_REASON);
      await earlier.store();
    }],
  ])('does not repeat a suggestion or its reason once dismissed on %s, until seven days have passed', async (_origin, suggest) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await suggest();
    const dismissedAt = Date.now();
    expect(await dismissWakeProposal(ROLE, TITLE)).toEqual({ success: true });
    const again = async (content: string) => {
      persistedSnapshots.length = 0;
      const proposal = new RoleChatProposal(ROLE, '');
      const seen = await run(buildCtx(proposal), {
        type: 'text', content, contentParts: [{ type: 'text', text: content }],
        responsesOutput: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: content }] }],
        finishReason: 'stop',
      }, 7);
      await proposal.store();
      return { reply: seen.result.content, everything: JSON.stringify([seen, persistedSnapshots]) };
    };

    const suggestion = /专人|安排专人跟进供应商|供应商联络员|wake_proposals/;
    for (const at of [dismissedAt, dismissedAt + 7 * DAY_MS - 1]) {
      vi.setSystemTime(at);
      const bare = await again(BLOCK);
      expect(bare.reply).toBe(NOTHING_NEW);
      expect(bare.everything).not.toMatch(suggestion);
      // The work comes through whole, without the case for a role the user turned down.
      const answered = await again(`${ANSWER}\n${BLOCK}`);
      expect(answered.reply).toBe(ANSWER);
      expect(answered.everything).not.toMatch(suggestion);
      expect(await listWakeProposals(ROLE)).toEqual([]);
    }

    // Unrelated work is still offered, with its own reason.
    expect((await again(`${ANSWER}\n${OTHER_BLOCK}`)).reply).toBe(`${ANSWER}\n\n${OTHER_REASON}`);
    expect(await listWakeProposals(ROLE)).toMatchObject([{ title: OTHER_TITLE }]);

    vi.setSystemTime(dismissedAt + 7 * DAY_MS);
    expect((await again(`${ANSWER}\n${BLOCK}`)).reply).toBe(ANSWER_AND_REASON);
    expect(await listWakeProposals(ROLE)).toMatchObject([{ title: OTHER_TITLE }, { title: TITLE }]);
  });

  it('is not sent back to the model in the raw provider output or in reply parts', async () => {
    const compaction = { type: 'compaction', content: 'earlier turns' };
    const toolCalls = [{ id: 'c1', name: 'Read', arguments: {} }];
    const text = `${ANSWER}\n${BLOCK}`;
    const { result } = await run(buildCtx(new RoleChatProposal(ROLE, '')), {
      type: 'tool_use', content: text, toolCalls, finishReason: 'tool_calls',
      responsesOutput: [
        compaction,
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
        { type: 'function_call', call_id: 'c1', name: 'Read', arguments: '{}' },
      ],
    }, 9);
    expect(result).toMatchObject({ content: ANSWER_AND_REASON, toolCalls, responsesOutput: [compaction] });

    // Some providers fill only the parts. A tool step needs no sentence of its own.
    const parts = await run(buildCtx(new RoleChatProposal(ROLE, '')), {
      type: 'tool_use', toolCalls, finishReason: 'tool_calls',
      contentParts: [{ type: 'text', text: supplierBlock() }, { type: 'tool_call', toolCallId: 'c1' }],
    }, 9);
    expect(parts.result.content).toBe('');
    expect(parts.result.contentParts).toEqual([{ type: 'tool_call', toolCallId: 'c1' }]);
    expect(JSON.stringify(parts)).not.toMatch(/wake_proposals|供应商/);
  });

  it.each([
    ['inside the block, and goes on from there', 90, (rest: string) => rest],
    ['inside the block, and writes it again', 90, () => BLOCK],
    ['inside the opening fence, and goes on from there', 8, (rest: string) => rest],
    ['inside the opening fence, and writes it again', 8, () => BLOCK],
  ])('stays hidden when the stream breaks off %s', async (_name, at, resume) => {
    const proposal = new RoleChatProposal(ROLE, '');
    const ctx = buildCtx(proposal);
    const rest = resume(BLOCK.slice(at));
    ctx.runtime.modelRouter.inference = vi.fn(async (_m: unknown, _t: unknown, _c: unknown, onStream?: StreamCallback) => {
      await onStream?.({ type: 'text', content: `${ANSWER}\n${BLOCK.slice(0, at)}` });
      await onStream?.({ type: 'stream_break', error: 'reset' });
      for (const char of rest) await onStream?.({ type: 'text', content: char });
      return { type: 'text', content: rest, finishReason: 'stop' };
    }) as never;
    const result = await inference(ctx);
    await proposal.store();

    expect(result.content).toBe(REASON);
    const deltas = vi.mocked(ctx.runtime.onEvent).mock.calls
      .flatMap(([event]: [AgentEvent]) => (event.type === 'message_delta' ? [(event.data as { text: string }).text] : [])).join('');
    expect(deltas).toContain(ANSWER);
    expect(deltas).not.toMatch(/`|wake_|create_role|draft/);
    expect(await listWakeProposals(ROLE)).toMatchObject([{ title: TITLE }]);
  });

  it('keeps ordinary code whole when the stream breaks off at its fence', async () => {
    const ctx = buildCtx(new RoleChatProposal(ROLE, ''));
    ctx.runtime.modelRouter.inference = vi.fn(async (_m: unknown, _t: unknown, _c: unknown, onStream?: StreamCallback) => {
      await onStream?.({ type: 'text', content: '示例如下：\n```' });
      await onStream?.({ type: 'stream_break', error: 'reset' });
      await onStream?.({ type: 'text', content: 'js\n1\n```' });
      return { type: 'text', content: 'js\n1\n```', finishReason: 'stop' };
    }) as never;
    expect((await inference(ctx)).content).toBe('```js\n1\n```');
  });

  it.each([
    ['inside the block, then answers afresh', () => `${ANSWER}\n${BLOCK.slice(0, 90)}`, '重新核对完了，三家都能按期交货。'],
    ['inside the block, then answers with its own code', () => `${ANSWER}\n${BLOCK.slice(0, 90)}`, '改用脚本核对：\n```js\n1\n```\n结果一致。'],
    ['at a code fence, then answers afresh', () => '示例如下：\n```', '直接给结论：三家都能按期交货。'],
    ['at a code fence, then writes the code block again', () => '示例如下：\n```', '```js\n1\n```'],
  ])('keeps the whole new answer when the stream breaks off %s', async (_name, first, next) => {
    const ctx = buildCtx(new RoleChatProposal(ROLE, ''));
    ctx.runtime.modelRouter.inference = vi.fn(async (_m: unknown, _t: unknown, _c: unknown, onStream?: StreamCallback) => {
      await onStream?.({ type: 'text', content: first() });
      await onStream?.({ type: 'stream_break', error: 'reset' });
      await onStream?.({ type: 'text', content: next });
      return { type: 'text', content: next, finishReason: 'stop' };
    }) as never;
    expect((await inference(ctx)).content).toBe(next);
  });

  it('gives the reason once when two replies of a run carry the suggestion', async () => {
    const proposal = new RoleChatProposal(ROLE, '');
    expect(await proposal.takeFrom(`${ANSWER}\n${BLOCK}`, true)).toBe(ANSWER_AND_REASON);
    expect(await proposal.takeFrom(`以后每周一直接发我就行。\n${supplierBlock('报价跟进每周都有，专人盯更稳。')}`)).toBe('以后每周一直接发我就行。');
    await proposal.store();
    expect(await listWakeProposals(ROLE)).toMatchObject([{ title: TITLE }]);
  });

  it('keeps a usable suggestion when a later reply of the run carries an unusable one', async () => {
    const proposal = new RoleChatProposal(ROLE, '');
    await proposal.takeFrom(`${ANSWER}\n${BLOCK}`);
    await proposal.takeFrom('还在核对。\n```wake_proposals\n[{"title":"发邮件","prompt":"起草邮件"}]\n```');
    await proposal.takeFrom('核对完了。\n```wake_proposals\n[{"kind":');
    await proposal.store();
    expect(await listWakeProposals(ROLE)).toMatchObject([{ title: TITLE }]);
  });

  it('leaves the same text alone when the run cannot offer a role', async () => {
    const content = `${ANSWER}\n\n${BLOCK}`;
    const { result, deltas } = await run(buildCtx(), { type: 'text', content, finishReason: 'stop' }, 7);
    expect(result.content).toBe(content);
    expect(deltas).toBe(content);
  });
});
