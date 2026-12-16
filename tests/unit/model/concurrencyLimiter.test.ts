// ============================================================================
// ConcurrencyLimiter Tests
// ============================================================================

import { afterEach, describe, it, expect, vi } from 'vitest';
import { streamText, generateText } from 'ai';
import {
  ConcurrencyLimiter,
  getEffectiveProviderConcurrency,
  getProviderConcurrencyKey,
  getProviderLimiter,
  setProviderConcurrencyOverrides,
} from '../../../src/host/model/concurrencyLimiter';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import { quickTask, resetQuickModel } from '../../../src/host/model/quickModel';
import type { ModelConfig } from '../../../src/shared/contract';

const { getConfigServiceMock } = vi.hoisted(() => ({
  getConfigServiceMock: vi.fn(() => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({
      models: {
        providers: { xiaomi: { enabled: true, baseUrl: 'https://test.local/v1' } },
        routing: {
          fast: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
          code: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
        },
      },
    }),
    getApiKey: () => 'test-key',
    getZhipuOfficialKey: () => undefined,
  })),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => getConfigServiceMock(),
}));

vi.mock('../../../src/host/model/providers/providerResolution', async (importActual) => {
  const actual = await importActual<typeof import('../../../src/host/model/providers/providerResolution')>();
  return {
    ...actual,
    resolveProviderBaseUrl: () => 'https://test.local/v1',
    resolveProviderApiKey: () => 'test-key',
  };
});

vi.mock('ai', async (importActual) => {
  const actual = await importActual<typeof import('ai')>();
  return { ...actual, streamText: vi.fn(), generateText: vi.fn() };
});

afterEach(() => {
  resetQuickModel();
  setProviderConcurrencyOverrides({});
  vi.unstubAllGlobals();
  vi.mocked(streamText).mockReset();
  vi.mocked(generateText).mockReset();
});

describe('ConcurrencyLimiter', () => {
  it('caps in-flight requests at maxConcurrent and queues the rest', async () => {
    const limiter = new ConcurrencyLimiter('test', 2, 0);

    // 抢占 2 个许可（达到上限）
    await limiter.acquire();
    await limiter.acquire();

    // 第 3 个应被排队，不立即 resolve
    let third = false;
    const p = limiter.acquire().then(() => { third = true; });
    await new Promise(r => setTimeout(r, 10));
    expect(third).toBe(false);

    // 释放一个 → 队列里的第 3 个被放行
    limiter.release();
    await p;
    expect(third).toBe(true);
  });

  it('降级后并发上限下降（onRateLimit）', async () => {
    const limiter = new ConcurrencyLimiter('test', 2, 0);
    limiter.onRateLimit(); // 2 → 1

    await limiter.acquire(); // 占满 1
    let second = false;
    const p = limiter.acquire().then(() => { second = true; });
    await new Promise(r => setTimeout(r, 10));
    expect(second).toBe(false); // 降级后上限=1，第 2 个排队

    limiter.release();
    await p;
    expect(second).toBe(true);
  });

  it('removes an aborted waiter without consuming the next released slot', async () => {
    const limiter = new ConcurrencyLimiter('test', 1, 0);
    await limiter.acquire();

    const controller = new AbortController();
    const queued = limiter.acquire(controller.signal);
    controller.abort();
    await expect(queued).rejects.toThrow('cancelled while waiting');

    limiter.release();
    await expect(limiter.acquire()).resolves.toBeUndefined();
    limiter.release();
  });

  it('prioritizes primary waiters ahead of earlier-queued background waiters', async () => {
    const limiter = new ConcurrencyLimiter('test', 1, 0);
    await limiter.acquire(undefined, 'primary');

    const order: string[] = [];
    const bg = limiter.acquire(undefined, 'background').then(() => { order.push('background'); });
    const primary = limiter.acquire(undefined, 'primary').then(() => { order.push('primary'); });

    limiter.release('primary');
    await new Promise((r) => setTimeout(r, 15));
    expect(order).toEqual(['primary']);

    limiter.release('primary');
    await Promise.all([primary, bg]);
    expect(order).toEqual(['primary', 'background']);
    limiter.release('background');
  });

  it('allows one background request to use an idle 3rd slot when maxConcurrent=3 has 2 active primaries', async () => {
    const limiter = new ConcurrencyLimiter('zhipu-like', 3, 0);
    await limiter.acquire(undefined, 'primary');
    await limiter.acquire(undefined, 'primary');

    let bg1Dispatched = false;
    let bg2Dispatched = false;
    const bg1 = limiter.acquire(undefined, 'background').then(() => { bg1Dispatched = true; });
    await new Promise((r) => setTimeout(r, 15));
    expect(bg1Dispatched).toBe(true);

    const bg2 = limiter.acquire(undefined, 'background').then(() => { bg2Dispatched = true; });
    await new Promise((r) => setTimeout(r, 15));
    expect(bg2Dispatched).toBe(false);

    limiter.release('background');
    await bg1;
    await bg2;
    expect(bg2Dispatched).toBe(true);

    limiter.release('background');
    limiter.release('primary');
    limiter.release('primary');
  });
});

describe('getProviderLimiter', () => {
  it('为声明了并发上限的 provider（zhipu）返回限流器', () => {
    expect(getProviderLimiter('zhipu')).toBeInstanceOf(ConcurrencyLimiter);
  });

  it('为声明了默认并发上限的 provider（xiaomi）返回限流器', () => {
    expect(getProviderLimiter('xiaomi')).toBeInstanceOf(ConcurrencyLimiter);
  });

  it('为未声明的 provider 返回 null', () => {
    expect(getProviderLimiter('unknown-provider')).toBeNull();
  });

  it('空 provider 返回 null', () => {
    expect(getProviderLimiter(undefined)).toBeNull();
    expect(getProviderLimiter(null)).toBeNull();
  });

  it('同一 provider 复用同一实例', () => {
    expect(getProviderLimiter('zhipu')).toBe(getProviderLimiter('zhipu'));
  });

  it('normalizes provider aliases before resolving overrides and limiter instances', () => {
    setProviderConcurrencyOverrides({
      anthropic: { maxConcurrent: 2, minIntervalMs: 0 },
    });

    expect(getProviderConcurrencyKey(' anthropic ')).toBe('claude');
    expect(getEffectiveProviderConcurrency('claude')).toBe(2);
    expect(getProviderLimiter('anthropic')).toBe(getProviderLimiter('claude'));
  });
});

describe('inferenceViaAiSdk shared concurrency gate (foreground + background-style requests)', () => {
  const config: ModelConfig = {
    provider: 'openai',
    model: 'gpt-5.4',
    temperature: 0.7,
  } as ModelConfig;

  async function measureForegroundAndBackgroundMaxInFlight(): Promise<number> {
    let activeInFlight = 0;
    let maxInFlight = 0;

    vi.mocked(streamText).mockImplementation((() => {
      activeInFlight++;
      maxInFlight = Math.max(maxInFlight, activeInFlight);
      return {
        stream: (async function* () {
          try {
            await new Promise((r) => setTimeout(r, 30));
            yield { type: 'text-delta', text: 'foreground-ok' };
            yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 10, outputTokens: 5 } };
          } finally {
            activeInFlight--;
          }
        })(),
      };
    }) as unknown as typeof streamText);

    vi.mocked(generateText).mockImplementation((async () => {
      activeInFlight++;
      maxInFlight = Math.max(maxInFlight, activeInFlight);
      try {
        await new Promise((r) => setTimeout(r, 30));
        return {
          text: 'background-ok',
          toolCalls: [],
          reasoningText: '',
          usage: { inputTokens: 12, outputTokens: 6 },
          finishReason: 'stop',
        };
      } finally {
        activeInFlight--;
      }
    }) as unknown as typeof generateText);

    const [fgRes, bgRes] = await Promise.all([
      inferenceViaAiSdk([{ role: 'user', content: 'fg' }], [], config, () => {}),
      inferenceViaAiSdk([{ role: 'user', content: 'bg' }], [], config, undefined),
    ]);

    expect(fgRes.content).toBe('foreground-ok');
    expect(bgRes.content).toBe('background-ok');
    return maxInFlight;
  }

  it('serializes foreground and background-style requests to max in-flight = 1 when provider cap is 1', async () => {
    setProviderConcurrencyOverrides({
      openai: { maxConcurrent: 1, minIntervalMs: 0 },
    });

    const maxInFlight = await measureForegroundAndBackgroundMaxInFlight();
    expect(maxInFlight).toBe(1);
  });

  it('allows foreground and background-style requests to overlap at max in-flight = 2 when no cap is set', async () => {
    setProviderConcurrencyOverrides({});

    const maxInFlight = await measureForegroundAndBackgroundMaxInFlight();
    expect(maxInFlight).toBe(2);
  });

  it('prevents hung background quickTask auxiliary calls from exhausting xiaomi slots and starving inferenceViaAiSdk', async () => {
    setProviderConcurrencyOverrides({
      xiaomi: { maxConcurrent: 6, minIntervalMs: 0 },
    });

    const controllers = Array.from({ length: 6 }, () => new AbortController());
    let quickFetchesInFlight = 0;
    let maxQuickFetchesInFlight = 0;

    vi.stubGlobal('fetch', vi.fn((_url: unknown, init?: RequestInit) => {
      quickFetchesInFlight++;
      maxQuickFetchesInFlight = Math.max(maxQuickFetchesInFlight, quickFetchesInFlight);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          quickFetchesInFlight--;
          reject(new Error('aborted'));
        }, { once: true });
      });
    }));

    vi.mocked(streamText).mockImplementation((() => ({
      stream: (async function* () {
        yield { type: 'text-delta', text: 'browser-continuation-ok' };
        yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 20, outputTokens: 8 } };
      })(),
    })) as unknown as typeof streamText);

    const hungSidecars = controllers.map((c, i) => quickTask(`sidecar-${i}`, 64, c.signal, { lane: 'background' }));
    await new Promise((r) => setTimeout(r, 15));

    const xiaomiConfig: ModelConfig = {
      provider: 'xiaomi',
      model: 'neohorse-1.5-flash-preview',
      temperature: 0.7,
    } as ModelConfig;

    let starvedError: Error | null = null;
    let primaryContent: string | undefined;
    try {
      const primaryRes = await Promise.race([
        inferenceViaAiSdk(
          [{ role: 'user', content: 'open board in browser' }],
          [],
          xiaomiConfig,
          () => {},
        ),
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('inferenceViaAiSdk starved behind hung quickTask sidecars')), 200);
        }),
      ]);
      primaryContent = primaryRes.content;
    } catch (err) {
      starvedError = err as Error;
    } finally {
      for (const c of controllers) c.abort();
      const settled = await Promise.all(hungSidecars);
      expect(settled.every((r) => !r.success)).toBe(true);
    }

    if (starvedError) throw starvedError;
    expect(primaryContent).toBe('browser-continuation-ok');
    expect(maxQuickFetchesInFlight).toBe(3);
  });
});
