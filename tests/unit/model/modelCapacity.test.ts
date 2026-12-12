import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
const settings: { models: { providers: Record<string, unknown> } } = { models: { providers: {} } };

vi.mock('../../../src/host/model/adapters/aiSdkFetch', () => ({ makeAiSdkFetch: () => fetchMock }));
vi.mock('../../../src/host/services', () => ({ getConfigService: () => ({ getSettings: () => settings }) }));

import { pickCapacitySwap } from '../../../src/host/model/modelCapacity';

const entry = (vision = false) => ({ enabled: true, label: 'x', capabilities: ['chat', 'tool'], maxTokens: 16384, supportsTool: true, supportsVision: vision, supportsStreaming: true });
const json = (body: unknown) => ({ ok: true, json: async () => body });

let clock = Date.now();

describe('pickCapacitySwap', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    // 探测缓存 30 秒：每条用例把时钟往后拨，让上一条的缓存过期。
    clock += 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(clock);
  });

  it('AMD Token Factory: full model swaps to the least-loaded enabled model of the same provider', async () => {
    settings.models.providers['custom-amd-tokenfactory'] = {
      enabled: true, protocol: 'openai', baseUrl: 'https://developer.amd.com.cn/radeon/api/v1', model: 'DeepSeek-V4.1-Flash',
      models: { 'DeepSeek-V4.1-Flash': entry(), 'Qwen4-35B-A3B': entry(true), 'GLM-5.3-Flash': entry(), 'Hy4-flash': { ...entry(), enabled: false } },
    };
    fetchMock.mockResolvedValue(json({ models: {
      'DeepSeek-V4.1-Flash': { state: 'full', utilization: 93.4 },
      'Qwen4-35B-A3B': { state: 'idle', utilization: 37.1 },
      'GLM-5.3-Flash': { state: 'busy', utilization: 89.8 },
      'Hy4-flash': { state: 'idle', utilization: 5 },
    } }));
    const swap = await pickCapacitySwap({ provider: 'custom-amd-tokenfactory' as never, adaptive: true, model: 'DeepSeek-V4.1-Flash' });
    expect(swap).toMatchObject({ model: 'Qwen4-35B-A3B', from: { full: true }, to: { utilization: 37.1 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://developer.amd.com.cn/radeon/api/tokenfactory/load');

    // 不满载就不换；30 秒内复用同一份占用数据。
    fetchMock.mockClear();
    expect(await pickCapacitySwap({ provider: 'custom-amd-tokenfactory' as never, adaptive: true, model: 'GLM-5.3-Flash' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explicitly chosen model (adaptive off) is never swapped and not even probed', async () => {
    settings.models.providers['custom-amd-tokenfactory'] = {
      enabled: true, baseUrl: 'https://developer.amd.com.cn/radeon/api/v1', models: { a: entry(), b: entry() },
    };
    fetchMock.mockResolvedValue(json({ models: { a: { state: 'full', utilization: 99 }, b: { state: 'idle', utilization: 1 } } }));
    expect(await pickCapacitySwap({ provider: 'custom-amd-tokenfactory' as never, model: 'a' })).toBeNull();
    expect(await pickCapacitySwap({ provider: 'custom-amd-tokenfactory' as never, adaptive: false, model: 'a' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('provider toggle capacityAutoSwitch lets an explicitly chosen model swap too', async () => {
    settings.models.providers['custom-amd-tokenfactory'] = {
      enabled: true, baseUrl: 'https://developer.amd.com.cn/radeon/api/v1', capacityAutoSwitch: true, models: { a: entry(), b: entry() },
    };
    fetchMock.mockResolvedValue(json({ models: { a: { state: 'full', utilization: 99 }, b: { state: 'idle', utilization: 1 } } }));
    expect((await pickCapacitySwap({ provider: 'custom-amd-tokenfactory' as never, model: 'a' }))?.model).toBe('b');
  });

  it('probe failure or unknown host never swaps', async () => {
    fetchMock.mockRejectedValue(new Error('timeout'));
    expect(await pickCapacitySwap({ provider: 'custom-amd-tokenfactory' as never, adaptive: true, model: 'DeepSeek-V4.1-Flash' })).toBeNull();
    settings.models.providers['custom-modelscope-free'] = { enabled: true, baseUrl: 'https://api-inference.modelscope.cn/v1', models: { a: entry(), b: entry() } };
    expect(await pickCapacitySwap({ provider: 'custom-modelscope-free' as never, adaptive: true, model: 'a' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('OpenRouter: only :free models are probed and swapped between, by recent uptime', async () => {
    settings.models.providers.openrouter = {
      enabled: true,
      models: { 'meta/muse-ember-1.1:free': entry(), 'nvidia/nemotron-3-ultra:free': entry(), 'google/gemini-paid': entry() },
    };
    fetchMock.mockImplementation(async (url: string) => json({ data: { endpoints: url.includes('muse-ember')
      ? [{ uptime_last_5m: 20 }, { uptime_last_5m: 40 }]
      : [{ uptime_last_5m: 99 }] } }));
    const swap = await pickCapacitySwap({ provider: 'openrouter' as never, adaptive: true, model: 'meta/muse-ember-1.1:free' });
    expect(swap?.model).toBe('nvidia/nemotron-3-ultra:free');
    expect(fetchMock.mock.calls.map((c: unknown[]) => String(c[0])).some((u: string) => u.includes('gemini-paid'))).toBe(false);

    fetchMock.mockClear();
    expect(await pickCapacitySwap({ provider: 'openrouter' as never, adaptive: true, model: 'google/gemini-paid' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
