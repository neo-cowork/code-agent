import { describe, expect, it } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import {
  buildTurnQualitySummary,
  recordTurnMemoryBlock,
  recordTurnMemoryDisabled,
} from '../../../src/host/agent/runtime/turnQuality';

function runtime(overrides: Partial<RuntimeContext> = {}): RuntimeContext {
  return {
    memoryMode: 'auto',
    suppressedMemoryEntryIds: [],
    modelConfig: {
      provider: 'openai',
      model: 'gpt-4.1',
    },
    turn: TurnState.forTest({ effortLevel: 'high' }),
    contextHealth: ContextHealthState.forTest({ droppedPromptBlocks: [] } as never),
    stats: RunStatsState.forTest({ pendingRuntimeDiagnostics: [] } as never),
    turnQualityState: {},
    ...overrides,
  } as unknown as RuntimeContext;
}

describe('turnQuality', () => {
  it.each([
    ['reasoning', 'capability-fallback', 'capability', 'reasoning', 14],
    ['vision', 'capability-vision', 'capability', 'vision', 14],
    ['legacy with kind', 'fallback-availability', 'capability', 'reasoning', 14],
    ['kind only', 'fallback-availability', 'capability', undefined, 14],
    ['capability only', 'fallback-availability', undefined, 'reasoning', 14],
    ['availability', 'fallback-availability', 'availability', undefined, 8],
    ['legacy without kind', 'fallback-availability', undefined, undefined, 8],
  ] as const)('%s (%s, %s, %s) → strategy %i', (_name, reason, fallbackKind, fallbackCapability, score) => {
    const ctx = runtime({
      stats: RunStatsState.forTest({ turnModelDecision: {
        requestedProvider: 'openai', requestedModel: 'source',
        resolvedProvider: 'openai', resolvedModel: 'target',
        role: null, billingMode: 'plan', fallbackFrom: 'openai/source',
        reason, fallbackKind, fallbackCapability,
      } }),
    });
    const { breakdown } = buildTurnQualitySummary(ctx).score;
    expect(breakdown.find((item) => item.dimension === 'strategy')?.score).toBe(score);
  });

  it('records memory-off turns and strategy metadata', () => {
    const ctx = runtime({ memoryMode: 'off' });

    recordTurnMemoryDisabled(ctx, 'session_memory_off');
    const summary = buildTurnQualitySummary(ctx);

    expect(summary.memory.mode).toBe('off');
    expect(summary.memory.offReason).toBe('session_memory_off');
    expect(summary.strategy).toMatchObject({
      provider: 'openai',
      model: 'gpt-4.1',
      requestedProvider: 'openai',
      requestedModel: 'gpt-4.1',
      effortLevel: 'high',
    });
    expect(summary.score.score).toBeGreaterThan(0);
    expect(summary.agentScorecard?.score.grade).toBeDefined();
  });

  it('keeps visible memory block evidence lightweight', () => {
    const ctx = runtime({ suppressedMemoryEntryIds: ['mem-hidden'] });

    recordTurnMemoryBlock(ctx, {
      blockType: 'memory_hint',
      trigger: 'default_memory_hint',
      source: 'light-memory-tool-hint',
      injected: true,
      chars: 88,
      count: 1,
    });
    const summary = buildTurnQualitySummary(ctx, {
      type: 'text',
      content: 'done',
      actualProvider: 'openai',
      actualModel: 'gpt-4.1-mini',
    });

    expect(summary.memory.mode).toBe('auto');
    expect(summary.memory.suppressedEntryIds).toEqual(['mem-hidden']);
    expect(summary.memory.blocks[0]).toMatchObject({
      blockType: 'memory_hint',
      injected: true,
      count: 1,
    });
    expect(summary.strategy.model).toBe('gpt-4.1-mini');
  });

  it('surfaces task strategy decision in scorecard metadata', () => {
    const ctx = runtime({
      stats: RunStatsState.forTest({ turnModelDecision: {
        requestedProvider: 'openai',
        requestedModel: 'gpt-4.1',
        resolvedProvider: 'deepseek',
        resolvedModel: 'deepseek-v4-pro',
        role: null,
        reason: 'strategy-deep',
        billingMode: 'payg',
        fallbackFrom: null,
        strategyProfile: 'deep',
        strategyRuleId: 'research-deep',
        strategyReason: '复杂研究使用深度任务模型',
        taskComplexity: {
          level: 'complex',
          score: 85,
          signals: ['complex_keyword'],
        },
      } } as never),
      agentId: 'coder',
      agentName: 'Coder',
      turn: TurnState.forTest({ effortLevel: 'high', toolsUsedInTurn: ['Read', 'Edit'] }),
    });

    const summary = buildTurnQualitySummary(ctx, {
      type: 'text',
      content: 'done',
      actualProvider: 'deepseek',
      actualModel: 'deepseek-v4-pro',
    });

    expect(summary.strategy).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      profile: 'deep',
      ruleId: 'research-deep',
      reason: '复杂研究使用深度任务模型',
    });
    expect(summary.score.breakdown.some((item) => item.dimension === 'strategy')).toBe(true);
    expect(summary.agentScorecard).toMatchObject({
      agentId: 'coder',
      agentName: 'Coder',
      toolsUsed: 2,
      strategyProfile: 'deep',
    });
  });

  it('(a) 只注入常驻 user-directives 的轮次不算命中记忆', () => {
    const ctx = runtime();

    recordTurnMemoryBlock(ctx, {
      blockType: 'user-directives',
      trigger: 'session_start',
      source: 'directive-memory-packer',
      injected: true,
      chars: 200,
      count: 1,
      items: [
        { entryId: 'dir-1', title: 'Always give the conclusion first', kind: 'directive', scope: 'global', status: 'active' },
      ],
    });
    const summary = buildTurnQualitySummary(ctx);

    const memory = summary.score.breakdown.find((item) => item.dimension === 'memory');
    expect(memory).toMatchObject({ score: 12, max: 20, reasons: ['未命中可见记忆'] });
    expect(summary.agentScorecard?.memoryUsed).toBe(0);
  });

  it('(b) user-directives + 2 条 user-memory 只计 user-memory 条目', () => {
    const ctx = runtime();

    recordTurnMemoryBlock(ctx, {
      blockType: 'user-directives',
      trigger: 'session_start',
      source: 'directive-memory-packer',
      injected: true,
      chars: 200,
      count: 1,
      items: [
        { entryId: 'dir-1', title: 'Always give the conclusion first', kind: 'directive', scope: 'global', status: 'active' },
      ],
    });
    recordTurnMemoryBlock(ctx, {
      blockType: 'user-memory',
      trigger: 'session_start',
      source: 'memory-packer',
      injected: true,
      chars: 300,
      count: 2,
      items: [
        { entryId: 'mem-1', title: '周报结构', kind: 'user', scope: 'global', status: 'active' },
        { entryId: 'mem-2', title: '受众是团队', kind: 'user', scope: 'global', status: 'active' },
      ],
    });
    const summary = buildTurnQualitySummary(ctx);

    const memory = summary.score.breakdown.find((item) => item.dimension === 'memory');
    expect(memory).toMatchObject({ score: 20, max: 20, reasons: ['注入 2 条可见记忆'] });
    expect(summary.agentScorecard?.memoryUsed).toBe(2);
  });

  it('capabilities 透出 requestedAgentId（显式选择降级时 ≠ agentId，供徽标判定）', () => {
    const ctx = runtime({
      agentId: 'default',
      agentName: 'default',
      requestedAgentId: '__ghost__',
    });

    const summary = buildTurnQualitySummary(ctx);

    expect(summary.capabilities?.agentId).toBe('default');
    expect(summary.capabilities?.requestedAgentId).toBe('__ghost__');
  });

  it('无显式请求时 capabilities.requestedAgentId 不出现', () => {
    const ctx = runtime({ agentId: 'coder', agentName: 'Coder' });

    const summary = buildTurnQualitySummary(ctx);

    expect(summary.capabilities?.requestedAgentId).toBeUndefined();
  });
});
