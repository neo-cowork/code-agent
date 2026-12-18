import { assertHandoffBudget } from '../../../scripts/acceptance/handoffBudget';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { COMPACTION_SUMMARY } from '../../../src/shared/constants';
import * as manifest from '../../../src/host/context/survivorManifest';
import {
  compactMessagesWithSummary,
  createCompactionPlan,
  summarizeCompactionPlan,
} from '../../../src/host/context/compactionService';

const VALID_SUMMARY = [
  '# Context Handoff',
  '',
  '## Current State',
  'Active rollout review.',
  '',
  '## Files And Changes',
  'None.',
  '',
  '## Commands And Evidence',
  'None.',
  '',
  '## Errors And Resolutions',
  'None.',
  '',
  '## User Preferences And Constraints',
  'None.',
  '',
  '## Open Work',
  'Continue review.',
  '',
  '## Continue From Here',
  'Verify checklist.',
  '',
  '## Needs Re-read',
  'None.',
].join('\n');

const mocks = vi.hoisted(() => ({
  getCompactModelInfo: vi.fn(),
  summarizeWithMetadata: vi.fn(),
}));

vi.mock('../../../src/host/context/compactModel', () => ({
  getCompactModelInfo: mocks.getCompactModelInfo,
  compactModelSummarize: vi.fn(async () => VALID_SUMMARY),
  compactModelSummarizeWithMetadata: mocks.summarizeWithMetadata,
}));

vi.mock('../../../src/host/context/compactionAuditRecorder', () => ({
  recordCompactionAuditSnapshot: vi.fn(),
}));

function buildMessage(id: string, role: Message['role'], content: string): Message {
  return {
    id,
    role,
    content,
    timestamp: 1_700_000_000_000 + Number(id) * 1000,
  };
}

function buildMessages(count = 10, repeat = 100): Message[] {
  return Array.from({ length: count }, (_, index) =>
    buildMessage(String(index), index % 2 === 0 ? 'user' : 'assistant', `turn ${index} details `.repeat(repeat)));
}

describe('compactionService transcript window sizing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCompactModelInfo.mockReset();
    mocks.summarizeWithMetadata.mockReset();
    mocks.getCompactModelInfo.mockReturnValue(null);
    mocks.summarizeWithMetadata.mockResolvedValue({
      summary: VALID_SUMMARY,
      metadata: { provider: 'zhipu', model: 'glm-5.3-flash', useMainModel: false },
    });
  });

  it('keeps normal auto compaction at the winning flat budget', async () => {
    mocks.getCompactModelInfo.mockReturnValue({ provider: 'zhipu', model: 'glm-5.3-flash' });
    const result = await compactMessagesWithSummary({
      sessionId: 'normal-auto',
      messages: buildMessages(100, 120),
      source: 'auto_threshold',
      preserveRecentCount: 2,
      skipAudit: true,
    });
    expect(result.plan.transcriptMaxTokens).toBe(12_000);
    expect(mocks.summarizeWithMetadata).toHaveBeenCalledWith(expect.any(String), COMPACTION_SUMMARY.MAX_TOKENS);
  });

  it('rejects stale evaluation caps against the selected summary model', () => {
    const model = 'zhipu/glm-5.3-flash';
    expect(() => assertHandoffBudget(model, true, [32_000])).toThrow('expected 120000, got [32000]');
    expect(() => assertHandoffBudget(model, true, [120_000])).not.toThrow();
    expect(() => assertHandoffBudget(model, false, [12_000])).not.toThrow();
    expect(() => assertHandoffBudget('zhipu/glm-4-flash', true, [32_000])).not.toThrow();
  });

  it.each([
    ['zhipu', 'glm-5.3-flash', 120_000],
    ['zhipu', 'glm-4-flash', 32_000],
    ['xiaomi', 'neohorse-1.5-flash-preview', 120_000],
    ['xiaomi', 'mimo-v2.5-pro', 120_000],
    ['qwen', 'qwen-vl-max', 12_000],
    ['custom', 'unknown-summary-model', 12_000],
  ] as const)('sizes transcript budget for %s/%s -> %d', async (provider, model, expectedBudget) => {
    mocks.getCompactModelInfo.mockReturnValue({ provider, model });
    const spy = vi.spyOn(manifest, 'compactMessagesForSummary');
    try {
      const plan = createCompactionPlan({
        sessionId: `window-${model}`,
        source: 'auto_threshold',
        useSummaryWindow: true,
        preserveRecentCount: 1,
        messages: buildMessages(10, 100),
      });
      expect(plan).not.toBeNull();
      expect(plan!.transcriptMaxTokens).toBe(expectedBudget);
      expect(spy).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ maxTotalTokens: expectedBudget }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('preserves the 12,000 baseline when compact model metadata is absent', () => {
    mocks.getCompactModelInfo.mockReturnValue(null);
    const plan = createCompactionPlan({
      sessionId: 'window-null-model',
      source: 'auto_threshold',
      useSummaryWindow: true,
      preserveRecentCount: 1,
      messages: buildMessages(10, 100),
    });
    expect(plan).not.toBeNull();
    expect(plan!.transcriptMaxTokens).toBe(12_000);
  });

  it('caps the transcript budget by prompt and output headroom when framing shrinks remaining window below 12,000', async () => {
    // qwen-vl-max has a 32,768-token window (4,096 reserved for summary output).
    // When a repair attempt adds a large previous summary to prompt overhead,
    // remaining headroom (32,768 - promptOverhead - 4,096) drops strictly below 12,000.
    mocks.getCompactModelInfo.mockReturnValue({ provider: 'qwen', model: 'qwen-vl-max' });
    const spy = vi.spyOn(manifest, 'compactMessagesForSummary');
    try {
      const plan = createCompactionPlan({
        sessionId: 'window-headroom',
        source: 'auto_threshold',
        useSummaryWindow: true,
        preserveRecentCount: 1,
        systemPrompt: 'System context rule '.repeat(400),
        messages: buildMessages(20, 100),
      });
      expect(plan).not.toBeNull();
      expect(plan!.transcriptMaxTokens).toBe(12_000);

      mocks.summarizeWithMetadata
        .mockResolvedValueOnce({
          summary: 'oversized truncated draft '.repeat(3500),
          metadata: { provider: 'qwen', model: 'qwen-vl-max', useMainModel: false, truncated: true },
        })
        .mockResolvedValueOnce({
          summary: VALID_SUMMARY,
          metadata: { provider: 'qwen', model: 'qwen-vl-max', useMainModel: false },
        });

      const result = await summarizeCompactionPlan(plan!);
      expect(result.validation.ok).toBe(true);
      const budgets = spy.mock.calls
        .map(([, opts]) => opts?.maxTotalTokens)
        .filter((value): value is number => typeof value === 'number');
      expect(budgets[0]).toBe(12_000);
      expect(budgets[budgets.length - 1]).toBeLessThan(12_000);
      expect(budgets[budgets.length - 1]).toBeGreaterThanOrEqual(200);
      expect(budgets[budgets.length - 1]).toBeLessThan(32_768 - COMPACTION_SUMMARY.MAX_TOKENS);
    } finally {
      spy.mockRestore();
    }
  });

  it('re-budgets the repair retry when attempt 1 ran on a smaller-window model', async () => {
    mocks.getCompactModelInfo.mockReturnValue({ provider: 'xiaomi', model: 'mimo-v2.5-pro' });
    const spy = vi.spyOn(manifest, 'compactMessagesForSummary');
    try {
      const plan = createCompactionPlan({
        sessionId: 'window-repair-retry',
        source: 'auto_threshold',
        useSummaryWindow: true,
        preserveRecentCount: 1,
        messages: buildMessages(10, 100),
      });
      expect(plan).not.toBeNull();
      expect(plan!.transcriptMaxTokens).toBe(120_000);

      // Attempt 1 fell back to a smaller-window model (glm-4-flash, 128k -> 32,000) and returned a truncated summary.
      mocks.summarizeWithMetadata
        .mockResolvedValueOnce({
          summary: 'truncated summary',
          metadata: {
            provider: 'zhipu',
            model: 'glm-4-flash',
            useMainModel: true,
            fallbackReason: 'compact_context_length_exceeded',
            truncated: true,
          },
        })
        .mockResolvedValueOnce({
          summary: VALID_SUMMARY,
          metadata: {
            provider: 'zhipu',
            model: 'glm-4-flash',
            useMainModel: true,
          },
        });

      const result = await summarizeCompactionPlan(plan!);
      expect(result.validation.ok).toBe(true);
      expect(mocks.summarizeWithMetadata).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ maxTotalTokens: 32_000 }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('re-budgets and retries when the initial expanded prompt hits a context-length error with a smaller fallback model', async () => {
    mocks.getCompactModelInfo.mockReturnValue({ provider: 'xiaomi', model: 'mimo-v2.5-pro' });
    const spy = vi.spyOn(manifest, 'compactMessagesForSummary');
    try {
      const contextOverflow = Object.assign(new Error('maximum context length exceeded'), {
        code: 'CONTEXT_LENGTH_EXCEEDED',
      });
      mocks.summarizeWithMetadata
        .mockRejectedValueOnce(contextOverflow)
        .mockResolvedValueOnce({
          summary: VALID_SUMMARY,
          metadata: { provider: 'qwen', model: 'qwen-vl-max', useMainModel: true },
        });

      const result = await compactMessagesWithSummary({
        sessionId: 'window-overflow-retry',
        source: 'auto_threshold',
        useSummaryWindow: true,
        preserveRecentCount: 1,
        skipAudit: true,
        modelConfig: { provider: 'qwen', model: 'qwen-vl-max' },
        messages: buildMessages(30, 80),
      });

      expect(result.success).toBe(true);
      expect(mocks.summarizeWithMetadata).toHaveBeenCalledTimes(2);
      const budgets = spy.mock.calls
        .map(([, opts]) => opts?.maxTotalTokens)
        .filter((value): value is number => typeof value === 'number');
      expect(budgets[0]).toBe(120_000);
      expect(budgets[budgets.length - 1]).toBeLessThanOrEqual(12_000);
    } finally {
      spy.mockRestore();
    }
  });

  it('rebuilds the transcript via buildFallbackPrompt when compactModel switches to a smaller main model on context overflow', async () => {
    mocks.getCompactModelInfo.mockReturnValue({ provider: 'xiaomi', model: 'mimo-v2.5-pro' });
    const spy = vi.spyOn(manifest, 'compactMessagesForSummary');
    try {
      const plan = createCompactionPlan({
        sessionId: 'window-fallback-rebuild',
        source: 'auto_threshold',
        useSummaryWindow: true,
        preserveRecentCount: 1,
        messages: buildMessages(160, 120),
      });
      expect(plan).not.toBeNull();
      expect(plan!.transcriptMaxTokens).toBe(120_000);

      let initialPrompt = '';
      let fallbackPrompt = '';
      mocks.summarizeWithMetadata.mockImplementationOnce(async (
        prompt: string,
        _maxTokens: number,
        options?: { buildFallbackPrompt?: (model: { provider: string; model: string }) => string },
      ) => {
        initialPrompt = prompt;
        const rebuild = options?.buildFallbackPrompt;
        expect(rebuild).toBeTypeOf('function');
        fallbackPrompt = rebuild ? rebuild({ provider: 'zhipu', model: 'glm-4-flash' }) : '';
        return {
          summary: VALID_SUMMARY,
          metadata: {
            provider: 'zhipu',
            model: 'glm-4-flash',
            useMainModel: true,
            fallbackReason: 'compact_context_length_exceeded',
          },
        };
      });

      const result = await summarizeCompactionPlan(plan!);
      expect(result.validation.ok).toBe(true);
      expect(spy).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ maxTotalTokens: 120_000 }),
      );
      expect(spy).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ maxTotalTokens: 32_000 }),
      );
      expect(fallbackPrompt.length).toBeGreaterThan(0);
      expect(fallbackPrompt.length).toBeLessThan(initialPrompt.length);
    } finally {
      spy.mockRestore();
    }
  });
});
