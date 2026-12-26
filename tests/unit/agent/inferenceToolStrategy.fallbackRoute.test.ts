import { describe, expect, it, vi } from 'vitest';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import { buildModelDecisionWithToolStrategy } from '../../../src/host/agent/runtime/contextAssembly/inferenceToolStrategy';
import { AgentEventSchema } from '../../../src/shared/contract/agentEventSchemas';
import type { ModelDecisionEventData, ModelFallbackInfo } from '../../../src/shared/contract/modelDecision';

vi.mock('../../../src/host/services', () => ({ getConfigService: vi.fn() }));

const baseDecision: ModelDecisionEventData = {
  requestedProvider: 'xiaomi',
  requestedModel: 'neohorse-1.5-flash-preview',
  resolvedProvider: 'xiaomi',
  resolvedModel: 'neohorse-1.5-flash-preview',
  role: null,
  reason: 'user-selected',
  billingMode: 'plan',
  fallbackFrom: null,
  strategySummary: '用户指定模型，未做自动切换。',
};

function buildFallbackDecision(
  fallback: ModelFallbackInfo,
  actual: { provider: string; model: string } = {
    provider: fallback.to.provider,
    model: fallback.to.model ?? '',
  },
): ModelDecisionEventData {
  const response: ModelResponse = {
    type: 'text',
    content: 'ok',
    actualProvider: actual.provider,
    actualModel: actual.model,
    fallback,
  };
  const decision = buildModelDecisionWithToolStrategy({
    ...baseDecision,
    requestedProvider: fallback.from.provider,
    requestedModel: fallback.from.model ?? baseDecision.requestedModel,
  }, [], undefined, response);
  if (!decision) throw new Error('host builder returned no decision');
  return decision;
}

describe('fallback route decision contract', () => {
  it.each([
    {
      label: 'availability fallback from a custom source',
      fallback: {
        from: { provider: 'custom-provider', model: 'relay-text' },
        to: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
        reason: 'Relay API error: 503 service unavailable',
        category: 'provider_unavailable',
      },
      reason: 'fallback-availability',
      kind: 'availability',
    },
    {
      label: 'reasoning',
      fallback: {
        from: { provider: 'xiaomi', model: 'text' },
        to: { provider: 'custom-provider-2', model: 'reasoning-model' },
        reason: 'reasoning',
        category: 'capability',
      },
      reason: 'capability-fallback',
      kind: 'capability',
    },
    {
      label: 'vision',
      fallback: {
        from: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
        to: { provider: 'custom-provider-2', model: 'relay-text' },
        reason: 'vision',
        category: 'capability',
      },
      reason: 'capability-vision',
      kind: 'capability',
    },
  ] as const)('$label → $reason carries structured endpoints without raw IDs in strategySummary', ({ fallback, reason, kind }) => {
    const decision = buildFallbackDecision(fallback);

    expect(decision).toMatchObject({
      requestedProvider: fallback.from.provider,
      requestedModel: fallback.from.model,
      resolvedProvider: fallback.to.provider,
      resolvedModel: fallback.to.model,
      reason,
      fallbackFrom: `${fallback.from.provider}/${fallback.from.model}`,
      fallbackRoute: { from: fallback.from, to: fallback.to },
      fallbackKind: kind,
    });
    expect(decision.fallbackCapability).toBe(kind === 'capability' ? fallback.reason : undefined);
    expect(decision.speedPolicy).toBe(kind === 'availability' ? 'fallback-recovery' : baseDecision.speedPolicy);
    expect(decision.strategySummary).toBe(baseDecision.strategySummary);
    expect(decision.strategySummary ?? '').not.toMatch(/custom-/i);
    expect(decision.strategySummary ?? '').not.toContain('原模型');

    const parsed = AgentEventSchema.parse({ type: 'model_decision', data: decision });
    expect(parsed).toMatchObject({
      data: { fallbackRoute: { from: fallback.from, to: fallback.to } },
    });
  });

  it('uses the actual response endpoint as the structured fallback target', () => {
    const fallback: ModelFallbackInfo = {
      from: { provider: 'custom-provider', model: 'relay-text' },
      to: { provider: 'custom-provider-2', model: 'candidate-text' },
      reason: 'Relay API error: 503 service unavailable',
      category: 'provider_unavailable',
    };
    const decision = buildFallbackDecision(fallback, { provider: 'custom-provider-2', model: 'relay-text' });

    expect(decision.fallbackRoute).toEqual({
      from: { provider: 'custom-provider', model: 'relay-text' },
      to: { provider: 'custom-provider-2', model: 'relay-text' },
    });
    expect(decision.resolvedModel).toBe('relay-text');
    expect(decision.strategySummary ?? '').not.toMatch(/custom-/i);
  });
});
