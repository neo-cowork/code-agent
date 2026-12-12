import { beforeEach, describe, expect, it, vi } from 'vitest';

// 专钉 pickCapacitySwap 的来源 / 可换守卫：查不到占用来源、或模型不在可换范围（OpenRouter 非 :free）时，
// 在守卫处直接返回 null——不探测，也不靠 try/catch 吞掉 TypeError；可换的模型照常探测并换。
const { fetchMock, debugMock, settings } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  debugMock: vi.fn(),
  settings: { models: { providers: {} as Record<string, unknown> } },
}));

vi.mock('../../../src/host/model/adapters/aiSdkFetch', () => ({ makeAiSdkFetch: () => fetchMock }));
vi.mock('../../../src/host/services', () => ({ getConfigService: () => ({ getSettings: () => settings }) }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: debugMock, info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { pickCapacitySwap } from '../../../src/host/model/modelCapacity';

const entry = () => ({ enabled: true, supportsTool: true, supportsVision: false });
const endpoints = (uptime: number) => ({ ok: true, json: async () => ({ data: { endpoints: [{ uptime_last_5m: uptime }] } }) });

let clock = Date.now();

describe('pickCapacitySwap source/eligibility guard', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    debugMock.mockReset();
    settings.models.providers = {};
    // 探测缓存 30 秒：每条用例把时钟往后拨，让上一条的缓存过期。
    clock += 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(clock);
  });

  it('host without a capacity source returns null at the guard: no probe, no swallowed error', async () => {
    settings.models.providers['custom-modelscope-free'] = {
      enabled: true, capacityAutoSwitch: true, baseUrl: 'https://api-inference.modelscope.cn/v1', models: { a: entry(), b: entry() },
    };
    expect(await pickCapacitySwap({ provider: 'custom-modelscope-free', adaptive: true, model: 'a' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(debugMock).not.toHaveBeenCalled();
  });

  it('OpenRouter paid model is rejected at the guard even when a :free sibling is idle', async () => {
    settings.models.providers.openrouter = {
      enabled: true, models: { 'google/gemini-paid': entry(), 'nvidia/nemotron-3-ultra:free': entry() },
    };
    fetchMock.mockImplementation(async (url: string) => endpoints(url.includes('gemini-paid') ? 5 : 99));
    expect(await pickCapacitySwap({ provider: 'openrouter', adaptive: true, model: 'google/gemini-paid' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(debugMock).not.toHaveBeenCalled();
  });

  it('eligible :free model passes the guard, is probed, and swaps to the idle :free sibling', async () => {
    settings.models.providers.openrouter = {
      enabled: true, models: { 'meta/muse-ember-1.1:free': entry(), 'nvidia/nemotron-3-ultra:free': entry() },
    };
    fetchMock.mockImplementation(async (url: string) => endpoints(url.includes('muse-ember') ? 10 : 99));
    const swap = await pickCapacitySwap({ provider: 'openrouter', adaptive: true, model: 'meta/muse-ember-1.1:free' });
    expect(swap).toMatchObject({ model: 'nvidia/nemotron-3-ultra:free', source: 'OpenRouter', from: { full: true } });
    expect(fetchMock.mock.calls.map((call: unknown[]) => String(call[0]))).toEqual([
      'https://openrouter.ai/api/v1/models/meta/muse-ember-1.1:free/endpoints',
      'https://openrouter.ai/api/v1/models/nvidia/nemotron-3-ultra:free/endpoints',
    ]);
  });
});
