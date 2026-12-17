import { describe, expect, it } from 'vitest';
import {
  normalizeClaudeUsage,
  normalizeOpenAIUsage,
  normalizeGeminiUsage,
  normalizeAiSdkUsage,
} from '../../src/host/model/providers/wrappers/usageNormalization';

// 归一化口径：inputTokens = 非缓存输入（不含 cacheRead / cacheCreation）

describe('normalizeClaudeUsage', () => {
  it('maps cache_read/cache_creation and keeps input_tokens as-is (Anthropic already excludes cache)', () => {
    const usage = normalizeClaudeUsage({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 9000,
      cache_creation_input_tokens: 300,
    });
    expect(usage).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 9000,
      cacheCreationTokens: 300,
    });
  });

  it('omits cache fields when absent or zero', () => {
    const usage = normalizeClaudeUsage({ input_tokens: 10, output_tokens: 5 });
    expect(usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it('sums compaction+message iterations for billing while setting contextUsage to the final message iteration', () => {
    const usage = normalizeClaudeUsage({
      input_tokens: 18_000,
      output_tokens: 600,
      cache_read_input_tokens: 2_000,
      iterations: [
        { type: 'compaction', input_tokens: 155_000, output_tokens: 1_500, cache_read_input_tokens: 10_000 },
        { type: 'message', input_tokens: 18_000, output_tokens: 600, cache_read_input_tokens: 2_000 },
      ],
    });
    expect(usage).toEqual({
      inputTokens: 173_000,
      outputTokens: 2_100,
      cacheReadTokens: 12_000,
      contextUsage: {
        inputTokens: 18_000,
        cacheReadTokens: 2_000,
      },
    });
  });

  it('falls back to top-level input_tokens when iterations contain fallback_message or only non-executor types', () => {
    expect(
      normalizeClaudeUsage({
        input_tokens: 4_321,
        output_tokens: 65,
        cache_read_input_tokens: 1_200,
        iterations: [{ type: 'fallback_message', input_tokens: 900, output_tokens: 65 }],
      }),
    ).toEqual({
      inputTokens: 4_321,
      outputTokens: 65,
      cacheReadTokens: 1_200,
    });
    expect(
      normalizeClaudeUsage({
        input_tokens: 2_468,
        output_tokens: 42,
        iterations: [{ type: 'advisor_message', input_tokens: 700, output_tokens: 20 }],
      }),
    ).toEqual({
      inputTokens: 2_468,
      outputTokens: 42,
    });
  });
});

describe('normalizeOpenAIUsage', () => {
  it('DeepSeek shape: prompt_cache_hit_tokens split out of prompt_tokens', () => {
    const usage = normalizeOpenAIUsage({
      prompt_tokens: 10_000,
      completion_tokens: 200,
      prompt_cache_hit_tokens: 8_000,
      // prompt_cache_miss_tokens 不在 OpenAIUsageShape 里：normalizeOpenAIUsage 只认
      // prompt_tokens - prompt_cache_hit_tokens，miss 字段从未被读取，故不传。
    });
    expect(usage).toEqual({
      inputTokens: 2_000,
      outputTokens: 200,
      cacheReadTokens: 8_000,
    });
  });

  it('OpenAI/Zhipu shape: prompt_tokens_details.cached_tokens split out of prompt_tokens', () => {
    const usage = normalizeOpenAIUsage({
      prompt_tokens: 5_000,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 4_000 },
    });
    expect(usage).toEqual({
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 4_000,
    });
  });

  it('GPT-5.6+ shape: cache_write_tokens split out of prompt_tokens', () => {
    expect(normalizeOpenAIUsage({
      prompt_tokens: 15_000,
      completion_tokens: 100,
      prompt_tokens_details: { cached_tokens: 12_000, cache_write_tokens: 2_900 },
    })).toEqual({ inputTokens: 100, outputTokens: 100, cacheReadTokens: 12_000, cacheCreationTokens: 2_900 });
  });

  it('Moonshot shape: top-level cached_tokens split out of prompt_tokens', () => {
    const usage = normalizeOpenAIUsage({
      prompt_tokens: 3_000,
      completion_tokens: 50,
      cached_tokens: 2_500,
    });
    expect(usage).toEqual({
      inputTokens: 500,
      outputTokens: 50,
      cacheReadTokens: 2_500,
    });
  });

  it('no cache fields → plain mapping, no cache keys', () => {
    const usage = normalizeOpenAIUsage({ prompt_tokens: 10, completion_tokens: 5 });
    expect(usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it('clamps: cached larger than prompt_tokens never yields negative inputTokens', () => {
    const usage = normalizeOpenAIUsage({
      prompt_tokens: 100,
      completion_tokens: 1,
      prompt_cache_hit_tokens: 150,
    });
    expect(usage.inputTokens).toBe(0);
    expect(usage.cacheReadTokens).toBe(150);
  });
});

describe('normalizeAiSdkUsage', () => {
  it('uses inputTokenDetails when present (AI SDK v6 total includes cache)', () => {
    const usage = normalizeAiSdkUsage({
      inputTokens: 10_000,
      outputTokens: 100,
      inputTokenDetails: { noCacheTokens: 1_000, cacheReadTokens: 8_500, cacheWriteTokens: 500 },
    });
    expect(usage).toEqual({
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 8_500,
      cacheCreationTokens: 500,
    });
  });

  it('derives noCache input by subtraction when details lack noCacheTokens', () => {
    const usage = normalizeAiSdkUsage({
      inputTokens: 10_000,
      outputTokens: 100,
      inputTokenDetails: { cacheReadTokens: 9_000 },
    });
    expect(usage).toEqual({ inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 9_000 });
  });

  it('no details → plain mapping', () => {
    const usage = normalizeAiSdkUsage({ inputTokens: 10, outputTokens: 5 });
    expect(usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it('extracts anthropic iterations from providerMetadata to sum billing cache/input while separating post-compaction contextUsage', () => {
    const usage = normalizeAiSdkUsage(
      {
        inputTokens: 175_000,
        outputTokens: 2_100,
        inputTokenDetails: { noCacheTokens: 173_000, cacheReadTokens: 2_000, cacheWriteTokens: 0 },
      },
      {
        anthropic: {
          iterations: [
            { type: 'compaction', inputTokens: 155_000, outputTokens: 1_500, cacheReadInputTokens: 10_000 },
            { type: 'message', inputTokens: 18_000, outputTokens: 600, cacheReadInputTokens: 2_000 },
          ],
        },
      },
    );
    expect(usage).toEqual({
      inputTokens: 173_000,
      outputTokens: 2_100,
      cacheReadTokens: 12_000,
      contextUsage: {
        inputTokens: 18_000,
        cacheReadTokens: 2_000,
      },
    });
  });
});

describe('normalizeGeminiUsage', () => {
  it('splits cachedContentTokenCount out of promptTokenCount', () => {
    const usage = normalizeGeminiUsage({
      promptTokenCount: 7_000,
      candidatesTokenCount: 300,
      cachedContentTokenCount: 6_000,
    });
    expect(usage).toEqual({
      inputTokens: 1_000,
      outputTokens: 300,
      cacheReadTokens: 6_000,
    });
  });

  it('no cache field → plain mapping', () => {
    const usage = normalizeGeminiUsage({ promptTokenCount: 10, candidatesTokenCount: 5 });
    expect(usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });
});
