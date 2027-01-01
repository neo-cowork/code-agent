import { describe, expect, it, vi } from 'vitest';
import { stepShrinkLevels } from '../../../src/host/agent/runtime/contextAssembly/compression';
import type { ContextTranscriptEntry } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { CompressionPipeline, type PipelineConfig } from '../../../src/host/context/compressionPipeline';
import { CompressionState } from '../../../src/host/context/compressionState';
import { countContextTokens, type ContextShrinkOptions } from '../../../src/host/context/layers/contextShrinkLadder';
import { applyOverflowRecovery } from '../../../src/host/context/layers/overflowRecovery';
import type { ProjectableMessage } from '../../../src/host/context/projectionEngine';
import { estimateTokens } from '../../../src/host/context/tokenEstimator';
import { buildSpillNotice, readToolResultArchive } from '../../../src/host/utils/toolResultSpill';

const config: PipelineConfig = {
  maxTokens: 1_000_000,
  currentTurnIndex: 4,
  isMainThread: true,
  cacheHot: false,
  idleMinutes: 0,
  enableSnip: false,
  enableMicrocompact: false,
  enableContextCollapse: false,
};

const message = (id: string, role: string, content = id): ProjectableMessage => ({ id, role, content });
const toolCall = (id: string) => ({ id, name: 'Shell', arguments: { command: 'pwd' } });
const call = (id: string, ...calls: string[]) =>
  ({ ...message(id, 'assistant', ''), toolCalls: (calls.length ? calls : [id]).map(toolCall) });
const result = (id: string, toolCallId: string, content: string) =>
  ({ ...message(id, 'tool', content), toolCallId, toolName: 'Shell' });
const output = (tokens: number) => 'north region total\n'.repeat(Math.ceil(tokens / 4));

function history(): ProjectableMessage[] {
  return [
    message('system', 'system'),
    message('oldest', 'user', 'oldest '.repeat(500)),
    message('middle', 'user', 'middle '.repeat(500)),
    call('call', 'completed'),
    result('result', 'completed', output(6000)),
    message('reply', 'assistant', 'response '.repeat(500)),
    message('recent', 'user', 'recent '.repeat(500)),
    message('active', 'user'),
    call('active-call', 'new', 'pending'),
    result('fresh', 'new', output(3000)),
  ];
}

/** One long request: a round of two parallel calls, six single-call rounds, then a text reply. */
function longRequest(): ProjectableMessage[] {
  return [
    message('system', 'system'),
    message('ask', 'user'),
    call('wide', 'wide-1', 'wide-2'),
    result('wide-a', 'wide-1', output(3000)),
    result('wide-b', 'wide-2', output(3000)),
    ...[1, 2, 3, 4, 5, 6].flatMap((round) => [
      call(`call-${round}`), result(`result-${round}`, `call-${round}`, output(3000)),
    ]),
    message('reply', 'assistant'),
  ];
}

async function project(transcript: ProjectableMessage[], overrides: Partial<PipelineConfig> = {}) {
  const pipeline = new CompressionPipeline();
  const state = new CompressionState();
  const { apiView } = await pipeline.evaluate(transcript.map((item) => ({ ...item })), state, { ...config, ...overrides });
  return { pipeline, state, apiView };
}

type Projected = Awaited<ReturnType<typeof project>>;

/** Walks up from level 0 the way request assembly and stored compaction do. */
async function step({ pipeline, state, apiView }: Projected, options: ContextShrinkOptions, firstLevel = 0) {
  const shrunk = await stepShrinkLevels(pipeline, state, firstLevel, options, () => apiView as ContextTranscriptEntry[]);
  if (!shrunk) throw new Error('the walk stopped early');
  return shrunk;
}

function expectPairsIntact(messages: ProjectableMessage[]) {
  const calls = messages.flatMap((item) => (item.toolCalls as Array<{ id: string }> | undefined) ?? []).map(({ id }) => id);
  const results = messages.flatMap((item) => typeof item.toolCallId === 'string' ? [item.toolCallId] : []);
  expect(results.toSorted()).toEqual(calls.toSorted());
}

describe('context shrink levels', () => {
  it.each([
    // The newest 10, 6 and 3 messages reach back to result-2, result-4 and call-6.
    { level: 0, preserveRecentCount: 10, cap: 2000, minSpanSize: 3, collapsed: ['wide'], rounds: [1, 2, 3, 4, 5, 6] },
    { level: 1, preserveRecentCount: 6, cap: 800, minSpanSize: 2, collapsed: ['wide', 'call-1', 'call-2', 'call-3'], rounds: [4, 5, 6] },
    { level: 2, preserveRecentCount: 3, cap: 400, minSpanSize: 2, collapsed: ['wide', 'call-1', 'call-2', 'call-3', 'call-4', 'call-5'], rounds: [6] },
  ])('applies the three values of level $level', async ({ level, preserveRecentCount, cap, minSpanSize, collapsed, rounds }) => {
    const { apiView, state } = await project(longRequest());
    const view = await applyOverflowRecovery(state, level, apiView, { targetTokens: 1_000_000 });

    expect(view.apiView.filter((item) => item.content.startsWith('[collapsed: ')).map((item) => item.id)).toEqual(collapsed);
    const tools = view.apiView.filter((item) => item.role === 'tool');
    expect(tools.map((item) => item.id)).toEqual(rounds.map((round) => `result-${round}`));
    for (const tool of tools) {
      expect(estimateTokens(tool.content)).toBeLessThanOrEqual(cap);
      expect(estimateTokens(tool.content)).toBeGreaterThan(cap / 2);
    }
    expectPairsIntact(view.apiView);
    expect(view.apiView.slice(0, 2)).toEqual(apiView.slice(0, 2));
    expect(state.getCommitsByLayer('overflow-recovery').map((commit) => commit.metadata))
      .toEqual([{ level, preserveRecentCount, maxTokensPerResult: cap, minSpanSize }]);
  });

  it('recounts postTokens after every level and goes on only while it is over the target', async () => {
    const sizes: number[] = [];
    for (const level of [0, 1, 2]) {
      const { pipeline, state, apiView } = await project(longRequest());
      const view = await pipeline.handleOverflow(state, level, apiView, { targetTokens: 1_000_000 });
      sizes.push(countContextTokens(view.apiView, { targetTokens: 0 }));
    }
    expect(sizes[1]).toBeLessThan(sizes[0]);
    expect(sizes[2]).toBeLessThan(sizes[1]);

    // The same comparison decides for a local estimate and for a provider rejection.
    for (const providerRejected of [false, true]) {
      for (const [targetTokens, firstLevel, levels] of [
        [sizes[0], 0, [0]], [sizes[0] - 1, 0, [0, 1]], [sizes[1], 0, [0, 1]], [sizes[1] - 1, 0, [0, 1, 2]],
        // A second rejection starts one level higher and still checks each level.
        [sizes[1], 1, [1]], [sizes[1] - 1, 1, [1, 2]],
      ] as const) {
        const projected = await project(longRequest());
        const shrunk = await step(projected, { targetTokens, providerRejected }, firstLevel);
        expect(shrunk.levels).toEqual(levels);
        expect(shrunk.overTarget).toBe(false);
        expect(shrunk.postTokens).toBe(countContextTokens(shrunk.apiView, { targetTokens }));
        expect(shrunk.postTokens).toBeLessThanOrEqual(targetTokens);
        expect(projected.state.getCommitsByLayer('overflow-recovery').map((commit) => commit.metadata?.level)).toEqual(levels);
      }
    }
  });

  it('compares the history each level is given, and stops when there is none', async () => {
    const { pipeline, state, apiView } = await project(longRequest());
    // Stored compaction hands over a shorter history at level 1.
    const historyAt = vi.fn((level: number) => (level === 0 ? apiView : apiView.slice(-3)) as ContextTranscriptEntry[]);
    const targetTokens = countContextTokens(apiView.slice(-3), { targetTokens: 0 });
    await expect(stepShrinkLevels(pipeline, state, 0, { targetTokens }, historyAt)).resolves.toMatchObject({ levels: [0, 1] });
    expect(historyAt.mock.calls).toEqual([[0], [1]]);

    await expect(stepShrinkLevels(pipeline, state, 0, { targetTokens: 1 }, (level) =>
      level === 0 ? apiView as ContextTranscriptEntry[] : undefined)).resolves.toBeUndefined();
  });

  it('caps an old observation first and preserves its call and the fresh pair', async () => {
    const { pipeline, state, apiView } = await project(history());
    const after = await pipeline.handleOverflow(state, 0, apiView, { targetTokens: 1 });

    const shortened = after.apiView.find((item) => item.id === 'result');
    expect(shortened).toMatchObject({ toolCallId: 'completed', content: expect.stringContaining('north region') });
    expect(estimateTokens(shortened?.content ?? '')).toBeLessThanOrEqual(2000);
    expect(after.apiView.filter((item) => item.id !== 'result')).toEqual(apiView.filter((item) => item.id !== 'result'));
  });

  it.each([0, 1, 2])('keeps parallel results with their calls at level %i when a system note splits them', async (level) => {
    const transcript = longRequest();
    transcript.splice(4, 0, message('note', 'system', 'files changed on disk'));
    const { apiView, state } = await project(transcript);
    const view = await applyOverflowRecovery(state, level, apiView, { targetTokens: 1_000_000 });

    expectPairsIntact(view.apiView);
    expect(view.apiView.map(({ id }) => id)).toEqual(expect.arrayContaining(['wide', 'wide-a', 'note', 'wide-b']));
  });

  it('compacts older rounds, then drops the oldest history outside the last three messages', async () => {
    const projected = await project(history());
    const { pipeline, state, apiView } = projected;
    const compacted = await pipeline.handleOverflow(state, 1, apiView, { targetTokens: 1 });
    // The last six messages start inside the middle round, so only level 2 may shorten it.
    expect(compacted.apiView.map((item) => item.id)).toEqual(apiView.map((item) => item.id));

    const dropped = await step(projected, { targetTokens: 1 });
    expect(dropped.levels).toEqual([0, 1, 2]);
    expect(dropped.overTarget).toBe(true);
    expect(dropped.apiView).toEqual([apiView[0], ...apiView.slice(-3)]);
    expect(apiView).toHaveLength(history().length);

    const roomy = history();
    roomy.splice(6, 0, message('later', 'user'), message('later-reply', 'assistant'));
    const next = await project(roomy);
    const excerpted = await next.pipeline.handleOverflow(next.state, 1, next.apiView, { targetTokens: 1 });
    expect(excerpted.apiView.map((item) => item.id))
      .toEqual(['system', 'oldest', 'middle', 'later', 'later-reply', 'recent', 'active', 'active-call', 'fresh']);
    expect(excerpted.apiView[2].content).toContain('[Earlier turn excerpt] middle');
  });

  it('protects evidence, user interventions, and cross-turn exchanges even when no level can fit', async () => {
    const transcript = history();
    transcript[4] = { ...transcript[4], preserveObservation: true, evidenceKind: 'file_read' };
    transcript.splice(2, 0, call('cross-call', 'cross'));
    transcript.splice(4, 0, result('cross-result', 'cross', output(3000)));
    const projected = await project(transcript, {
      protectedToolResultPredicate: (item) => item.preserveObservation === true,
    });
    const shrunk = await step(projected, { targetTokens: 5, protectedMessageIds: new Set(['recent']) });

    expect(shrunk.levels).toEqual([0, 1, 2]);
    expect(shrunk.overTarget).toBe(true);
    const required = new Set(['system', 'cross-call', 'middle', 'cross-result', 'call', 'result',
      'recent', 'active', 'active-call', 'fresh']);
    expect(shrunk.apiView.filter((item) => required.has(item.id)))
      .toEqual(transcript.filter((item) => required.has(item.id)));
  });

  it('removes completed exchanges in a long active request while preserving pending calls', async () => {
    const transcript = longRequest();
    transcript.push(call('active-call', 'new', 'pending'), result('fresh', 'new', output(300)));
    const projected = await project(transcript);
    const { apiView } = projected;
    const shrunk = await step(projected, { targetTokens: 450 });

    expect(shrunk.overTarget).toBe(false);
    expect(shrunk.apiView).toEqual([...apiView.slice(0, 2), ...apiView.slice(-3)]);
    expect(shrunk.retainedRounds).toBe(1);
  });

  it('keeps the archive pointer and the head of a result written as one long line', async () => {
    const notice = buildSpillNotice('~/tool-results/report.txt');
    const transcript = longRequest();
    transcript[12] = { ...transcript[12], content: output(5000) + notice };
    transcript[14] = { ...transcript[14], content: 'x1 '.repeat(4000) };
    const { state, apiView } = await project(transcript);
    const { apiView: view } = await applyOverflowRecovery(state, 1, apiView, { targetTokens: 1_000_000 });

    const archived = view.find((item) => item.id === transcript[12].id)?.content ?? '';
    expect(archived.endsWith(notice)).toBe(true);
    expect(estimateTokens(archived)).toBeLessThanOrEqual(800);
    const oneLine = view.find((item) => item.id === transcript[14].id)?.content ?? '';
    expect(oneLine.startsWith('x1 x1')).toBe(true);
    expect(estimateTokens(oneLine)).toBeGreaterThan(400);
  });

  it.each([
    // Ordinary requests already archive anything above 2,000 tokens, so level 0 only ever meets archived output.
    { level: 0, cap: 2000, text: output(2600), start: 'north region' },
    { level: 1, cap: 800, text: 'x1 '.repeat(600), start: 'x1 x1' },
    { level: 2, cap: 400, text: 'x1 '.repeat(600), start: 'x1 x1' },
  ])('counts the archive notice against the cap of level $level', async ({ level, cap, text, start }) => {
    const spillSessionId = `ladder-cap-${level}`;
    expect(estimateTokens(text)).toBeGreaterThanOrEqual(1200);
    // The table is among the last three messages, so no level collapses it. A later call makes it an old result.
    const transcript = [
      ...longRequest(),
      call('proof-call', 'proof'), { ...result('proof', 'proof', text), preserveObservation: true, evidenceKind: 'file_read' },
      call('table-call', 'table'), result('table', 'table', text),
      call('open', 'done'), result('fresh', 'done', text),
    ];
    const { state, apiView } = await project(transcript, {
      maxTokens: 128_000, spillSessionId, protectedToolResultPredicate: (item) => item.preserveObservation === true,
    });
    const { apiView: view } = await applyOverflowRecovery(state, level, apiView, { targetTokens: 1_000_000, spillSessionId });

    const table = view.find((item) => item.id === 'table')?.content ?? '';
    expect(estimateTokens(table)).toBeLessThanOrEqual(cap);
    expect(table.startsWith(start)).toBe(true);
    const ref = state.getCommitsByLayer('tool-result-budget')
      .find((commit) => commit.targetMessageIds[0] === 'table')?.metadata?.archiveRef as never;
    expect(table).toContain(buildSpillNotice(ref));
    expect(readToolResultArchive(ref, { sessionId: spillSessionId })?.content).toBe(text);

    // Evidence and the latest results stay whole. Every other result fits the cap.
    for (const tool of view.filter((item) => item.role === 'tool')) {
      if (['proof', 'fresh'].includes(tool.id)) expect(tool.content).toBe(apiView.find((item) => item.id === tool.id)?.content);
      else expect(estimateTokens(tool.content)).toBeLessThanOrEqual(cap);
    }
    expect(view.map((item) => item.id)).toEqual(expect.arrayContaining(
      ['proof-call', 'proof', 'table-call', 'table', 'open', 'fresh'],
    ));
    expectPairsIntact(view);
  });

  it('counts only the newest rounds that are still complete', async () => {
    const { pipeline, state, apiView } = await project(history());
    const at = async (level: number) =>
      (await pipeline.handleOverflow(state, level, apiView, { targetTokens: 1 })).retainedRounds;
    // Four rounds: oldest, middle, recent, active. The last level drops oldest, middle and recent.
    expect(await at(0)).toBe(4);
    expect(await at(1)).toBe(4);
    expect(await at(2)).toBe(1);
  });
});
