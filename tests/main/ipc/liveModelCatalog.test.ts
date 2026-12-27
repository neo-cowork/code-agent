import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_MODEL_CATALOG_TIMEOUTS } from '../../../src/shared/constants';
import { IMAGE_PRICING_CNY } from '../../../src/shared/constants/pricing';
import { REALTIME_VOICE_PROVIDER_PROFILES } from '../../../src/shared/constants/realtimeVoiceProviders';
import { IMAGE_MODELS } from '../../../src/shared/constants/visualModels';
import { handleDiscoverModels } from '../../../src/host/ipc/provider.ipc';

const CACHE_FILE_NAME = 'live-model-catalog.json';

describe('live model catalog cache via handleDiscoverModels', () => {
  let tmpDir: string;
  let originalDataDir: string | undefined;
  let originalXiaomiKey: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-live-modelcat-'));
    originalDataDir = process.env.CODE_AGENT_DATA_DIR;
    originalXiaomiKey = process.env.XIAOMI_API_KEY;
    process.env.CODE_AGENT_DATA_DIR = tmpDir;
    delete process.env.XIAOMI_API_KEY;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalDataDir === undefined) {
      delete process.env.CODE_AGENT_DATA_DIR;
    } else {
      process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    }
    if (originalXiaomiKey === undefined) {
      delete process.env.XIAOMI_API_KEY;
    } else {
      process.env.XIAOMI_API_KEY = originalXiaomiKey;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('caches within 6h, survives a fresh module import on disk, and refetches after +6h', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T00:00:00.000Z'));

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        data: [{ id: 'mimo-v2.6-flash' }, { id: 'mimo-next-preview' }],
      }),
    );

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://live-cache.test/v1',
      apiKey: 'sk-live-cache-secret',
      liveCatalog: true,
    };

    const first = await handleDiscoverModels(payload);
    expect(first.success).toBe(true);
    expect(first.source).toBe('live');
    expect(first.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash', 'mimo-next-preview']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const second = await handleDiscoverModels(payload);
    expect(second.success).toBe(true);
    expect(second.source).toBe('cache');
    expect(second.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash', 'mimo-next-preview']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Fresh import with the same CODE_AGENT_DATA_DIR reads from disk with zero fetches
    vi.resetModules();
    const freshModule = await import('../../../src/host/ipc/provider.ipc');
    const third = await freshModule.handleDiscoverModels(payload);
    expect(third.success).toBe(true);
    expect(third.source).toBe('cache');
    expect(third.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash', 'mimo-next-preview']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Advance fake time by +6h -> refetches
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const fourth = await freshModule.handleDiscoverModels(payload);
    expect(fourth.success).toBe(true);
    expect(fourth.source).toBe('live');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // forceRefresh bypasses the 6h TTL immediately
    const forced = await freshModule.handleDiscoverModels({ ...payload, forceRefresh: true });
    expect(forced.success).toBe(true);
    expect(forced.source).toBe('live');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('invalidates cache on apiKey change and never writes raw keys to disk', async () => {
    const rawKeyA = 'sk-super-secret-key-alpha-999';
    const rawKeyB = 'sk-super-secret-key-beta-888';

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-old-key-model' }] }))
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));

    const first = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://stamp-key.test/v1',
      apiKey: rawKeyA,
      liveCatalog: true,
    });
    expect(first.source).toBe('live');
    expect(first.models.map((m) => m.id)).toEqual(['mimo-old-key-model']);

    const second = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://stamp-key.test/v1',
      apiKey: rawKeyB,
      liveCatalog: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(second.success).toBe(false);
    expect(second.models).toEqual([]);

    const cacheFile = path.join(tmpDir, CACHE_FILE_NAME);
    const rawContent = fs.readFileSync(cacheFile, 'utf8');
    expect(rawContent).not.toContain(rawKeyA);
    expect(rawContent).not.toContain(rawKeyB);
  });

  it('invalidates cache on baseUrl change without returning old-stamp list', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-url-a' }] }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-url-b' }] }));

    const first = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://endpoint-a.test/v1',
      apiKey: 'sk-same-key',
      liveCatalog: true,
    });
    expect(first.models.map((m) => m.id)).toEqual(['mimo-url-a']);

    const secondFailed = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://endpoint-b.test/v1',
      apiKey: 'sk-same-key',
      liveCatalog: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(secondFailed.success).toBe(false);
    expect(secondFailed.models).toEqual([]);

    const thirdRecovered = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://endpoint-b.test/v1',
      apiKey: 'sk-same-key',
      liveCatalog: true,
      forceRefresh: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(thirdRecovered.source).toBe('live');
    expect(thirdRecovered.models.map((m) => m.id)).toEqual(['mimo-url-b']);
  });

  it('invalidates cache on protocol change without returning old-stamp list', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-openai-proto' }] }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'claude-sonnet-4-6' }] }));

    const first = await handleDiscoverModels({
      provider: 'custom-relay',
      baseUrl: 'https://proto.test/v1',
      apiKey: 'sk-same-key',
      protocol: 'openai',
      liveCatalog: true,
    });
    expect(first.models.map((m) => m.id)).toEqual(['mimo-openai-proto']);

    const secondFailed = await handleDiscoverModels({
      provider: 'custom-relay',
      baseUrl: 'https://proto.test/v1',
      apiKey: 'sk-same-key',
      protocol: 'claude',
      liveCatalog: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(secondFailed.success).toBe(false);
    expect(secondFailed.models).toEqual([]);

    const thirdRecovered = await handleDiscoverModels({
      provider: 'custom-relay',
      baseUrl: 'https://proto.test/v1',
      apiKey: 'sk-same-key',
      protocol: 'claude',
      liveCatalog: true,
      forceRefresh: true,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(thirdRecovered.source).toBe('live');
    expect(thirdRecovered.models.map((m) => m.id)).toEqual(['claude-sonnet-4-6']);
  });

  it('keeps last list on failure, backs off 30s/60s/120s up to 15min, and resets on success', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T00:00:00.000Z'));

    let shouldFail = false;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (shouldFail) {
        return new Response('bad gateway', { status: 502 });
      }
      return Response.json({ data: [{ id: 'mimo-v2.6-flash' }] });
    });

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://backoff.test/v1',
      apiKey: 'sk-backoff-key',
      liveCatalog: true,
    };

    // Seed initial list
    const initial = await handleDiscoverModels(payload);
    expect(initial.source).toBe('live');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Expire 6h TTL and trigger consecutive failures
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    shouldFail = true;

    const expectedHoldsMs = [
      30_000,   // failure #1
      60_000,   // failure #2
      120_000,  // failure #3
      240_000,  // failure #4
      480_000,  // failure #5
      900_000,  // failure #6 -> capped at 15min
      900_000,  // failure #7 -> stays capped at 15min
    ];

    let expectedFetches = 1;
    for (const holdMs of expectedHoldsMs) {
      const failed = await handleDiscoverModels(payload);
      expectedFetches += 1;
      expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);
      expect(failed.success).toBe(true);
      expect(failed.source).toBe('cache');
      expect(failed.stale).toBe(true);
      expect(failed.error).toBeDefined();
      expect(failed.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);

      // Just before hold ends -> zero fetch
      vi.advanceTimersByTime(holdMs - 1);
      const held = await handleDiscoverModels(payload);
      expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);
      expect(held.success).toBe(true);
      expect(held.source).toBe('cache');
      expect(held.stale).toBe(true);

      // Reach hold boundary
      vi.advanceTimersByTime(1);
    }

    // Recovery succeeds and resets backoff
    shouldFail = false;
    const recovered = await handleDiscoverModels(payload);
    expectedFetches += 1;
    expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);
    expect(recovered.success).toBe(true);
    expect(recovered.source).toBe('live');
    expect(recovered.stale).toBeUndefined();

    // After +6h, a new failure starts back at 30s (not 15min)
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    shouldFail = true;
    const postResetFail = await handleDiscoverModels(payload);
    expectedFetches += 1;
    expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);
    expect(postResetFail.stale).toBe(true);

    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.FAILURE_BACKOFF_BASE_MS - 1);
    await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);

    vi.advanceTimersByTime(1);
    await handleDiscoverModels(payload);
    expectedFetches += 1;
    expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);

    // forceRefresh bypasses an active backoff hold
    await handleDiscoverModels({ ...payload, forceRefresh: true });
    expectedFetches += 1;
    expect(fetchSpy).toHaveBeenCalledTimes(expectedFetches);
  });

  it('keeps union on first shorter/empty listing, holds 5min, and replaces on second short listing', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T00:00:00.000Z'));

    const responses: string[][] = [
      ['mimo-a', 'mimo-b', 'mimo-c'], // initial
      ['mimo-a', 'mimo-d'],           // shorter (2 < 3): keep union [a,b,c,d]
      ['mimo-d'],                     // second short at >=5min: replace with [d]
      [],                             // after +6h empty (0 < 1): keep union [d]
      [],                             // second empty at >=5min: replace with []
    ];
    let idx = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const ids = responses[idx++] ?? [];
      return Response.json({ data: ids.map((id) => ({ id })) });
    });

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://shortlist.test/v1',
      apiKey: 'sk-shortlist-key',
      liveCatalog: true,
    };

    const first = await handleDiscoverModels(payload);
    expect(first.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-b', 'mimo-c']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Expire 6h TTL -> first shorter listing keeps old + new
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const firstShort = await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(firstShort.source).toBe('live');
    expect(firstShort.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-b', 'mimo-c', 'mimo-d']);

    // Before 5min -> zero fetches
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.SHORT_LISTING_RECHECK_MS - 1);
    const beforeRecheck = await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(beforeRecheck.source).toBe('cache');
    expect(beforeRecheck.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-b', 'mimo-c', 'mimo-d']);

    // At 5min -> recheck fetches and second short listing replaces
    vi.advanceTimersByTime(1);
    const secondShort = await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(secondShort.source).toBe('live');
    expect(secondShort.models.map((m) => m.id)).toEqual(['mimo-d']);

    // Expire 6h TTL -> empty listing keeps old list first
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const firstEmpty = await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(firstEmpty.models.map((m) => m.id)).toEqual(['mimo-d']);

    // Before 5min -> zero fetches
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.SHORT_LISTING_RECHECK_MS - 1);
    await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    // At 5min -> second empty listing replaces with []
    vi.advanceTimersByTime(1);
    const secondEmpty = await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(5);
    expect(secondEmpty.models).toEqual([]);
  });

  it('drops non-chat models, enriches catalog models with curated pricing, and keeps unknown models honest', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        data: [
          { id: 'mimo-v2-tts' },
          { id: 'qwen-image' },
          { id: 'qwen-image-max' },
          { id: 'cogview-3-flash' },
          { id: 'cogvideox-flash' },
          { id: 'dall-e-3' },
          { id: 'openai/dall-e-3' },
          { id: 'black-forest-labs/FLUX.1-dev' },
          { id: 'qwen3-asr-flash-realtime' },
          { id: 'text-embedding-v4' },
          { id: 'bge-m3' },
          { id: 'BAAI/bge-m3' },
          { id: 'whisper-1' },
          { id: 'bge-reranker-v2' },
          { id: 'speech-02' },
          { id: 'gpt-4o-audio-preview' },
          { id: 'mimo-v2.6-flash' },
          { id: 'hy4' },
          { id: 'hy4-vl-unknown' },
        ],
      }),
    );

    const result = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://enrich.test/v1',
      apiKey: 'sk-enrich-key',
      includeAllModels: true,
      liveCatalog: true,
    });

    expect(result.success).toBe(true);
    expect(result.source).toBe('live');

    const ids = result.models.map((m) => m.id);
    expect(ids).not.toContain('mimo-v2-tts');
    expect(ids).not.toContain('qwen-image');
    expect(ids).not.toContain('qwen-image-max');
    expect(ids).not.toContain('cogview-3-flash');
    expect(ids).not.toContain('cogvideox-flash');
    expect(ids).not.toContain('dall-e-3');
    expect(ids).not.toContain('openai/dall-e-3');
    expect(ids).not.toContain('black-forest-labs/FLUX.1-dev');
    expect(ids).not.toContain('qwen3-asr-flash-realtime');
    expect(ids).not.toContain('text-embedding-v4');
    expect(ids).not.toContain('bge-m3');
    expect(ids).not.toContain('BAAI/bge-m3');
    expect(ids).not.toContain('whisper-1');
    expect(ids).not.toContain('bge-reranker-v2');
    expect(ids).not.toContain('speech-02');
    expect(ids).not.toContain('gpt-4o-audio-preview');
    expect(ids).toEqual(['mimo-v2.6-flash', 'hy4', 'hy4-vl-unknown']);

    const catalogModel = result.models.find((m) => m.id === 'mimo-v2.6-flash');
    expect(catalogModel).toMatchObject({
      id: 'mimo-v2.6-flash',
      contextWindow: 1_048_576,
      supportsVision: true,
      pricing: { input: 0, output: 0 },
    });
    expect(catalogModel?.label).not.toBe('mimo-v2.6-flash');
    expect(catalogModel?.capabilities).toEqual(expect.arrayContaining(['general', 'code', 'vision']));

    const hy4Model = result.models.find((m) => m.id === 'hy4');
    expect(hy4Model).toMatchObject({
      id: 'hy4',
      label: 'hy4',
      capabilities: ['general'],
      supportsVision: false,
      pricing: null,
    });

    const unknownModel = result.models.find((m) => m.id === 'hy4-vl-unknown');
    expect(unknownModel).toMatchObject({
      id: 'hy4-vl-unknown',
      label: 'hy4-vl-unknown',
      capabilities: ['general'],
      supportsVision: false,
      pricing: null,
    });
  });

  it('excludes known speech transcription model gummy-realtime-v1 on live and cached reads for custom providers', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        data: [
          { id: 'gummy-realtime-v1' },
          { id: 'hy4' },
        ],
      }),
    );

    const payload = {
      provider: 'custom-voice-relay',
      baseUrl: 'https://custom-voice.test/v1',
      apiKey: 'sk-custom-voice-key',
      includeAllModels: true,
      liveCatalog: true,
    };

    const liveResult = await handleDiscoverModels(payload);
    expect(liveResult.success).toBe(true);
    expect(liveResult.source).toBe('live');
    expect(liveResult.models.map((m) => m.id)).toEqual(['hy4']);
    expect(liveResult.models[0]).toMatchObject({
      id: 'hy4',
      pricing: null,
      supportsVision: false,
    });

    const cachedResult = await handleDiscoverModels(payload);
    expect(cachedResult.success).toBe(true);
    expect(cachedResult.source).toBe('cache');
    expect(cachedResult.models.map((m) => m.id)).toEqual(['hy4']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  const openaiCalls = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini'];
  const qwenCalls = ['qwen3.5-omni-flash-realtime', 'qwen3-omni-flash-realtime'];

  it.each([
    {
      provider: 'custom-gemini',
      excluded: ['lyria-4', 'gemini-nano-banana-3', 'gemini-omni-1.1-flash', 'gemini-omni-1.2-flash']
        .flatMap(id => ['', ':batch', ':free', ':tee'].map(suffix => `~google/${id}${suffix}`)),
      chat: ['~google/gemini-flash-latest'],
    },
    {
      provider: 'custom-openrouter',
      excluded: [
        'google/lyria-4', 'google/lyria-3-pro-preview', 'google/gemini-nano-banana-3',
        'google/gemini-3.1-flash-lite-image', 'openai/gpt-5.4-image-2',
        'google/gemini-omni-1.1-flash', 'google/gemini-omni-1.2-flash', 'google/veo',
      ].flatMap(id => ['', ':batch', ':free', ':tee'].map(suffix => id + suffix)),
      chat: [
        'google/gemini-3.1-flash-lite', 'openai/gpt-5.4:free', 'openrouter/auto',
        'openrouter/auto-code', 'openrouter/auto-beta', 'qwen/qwen3.8-omni-flash',
        'qwen/qwen3.8-omni-flash:tee',
      ],
    },
    { provider: 'openai', excluded: openaiCalls, chat: ['gpt-5.5'] },
    {
      provider: 'custom-prefixed',
      excluded: [
        'openai:tts-1', 'azure:dall-e-3', 'vendor:text-embedding-3-small', 'openai:whisper-1',
        'gpt-5.4-image:batch', 'qwen3:embedding', 'llama3:tts', 'vendor/model:whisper', 'vendor1:rerank',
      ],
      chat: ['openai:gpt-5.5', 'qwen3:8b'],
    },
    { provider: 'qwen', excluded: qwenCalls, chat: ['qwen3.8-omni-flash', 'qwen-vl-max'] },
    { provider: 'custom-relay', excluded: [...openaiCalls, ...qwenCalls], chat: ['hy4'] },
    {
      provider: 'custom-registry',
      excluded: [
        ...Object.values(REALTIME_VOICE_PROVIDER_PROFILES).flatMap(profile => [
          ...profile.models.map(model => model.id), profile.transcriptionModel,
        ]),
        ...IMAGE_MODELS.map(model => model.id),
        ...Object.keys(IMAGE_PRICING_CNY).filter(id => id !== 'default'),
        'qwen-image-max', 'qwen-image-edit-max', 'qwen3-tts-flash',
        'qwen3-asr-flash-realtime', 'text-embedding-v4',
      ],
      chat: ['hy4'],
    },
  ])('filters realtime and other non-chat models for $provider on live and cached reads', async ({
    provider, excluded, chat,
  }) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ data: [...excluded, ...chat].map(id => ({ id })) }),
    );
    const payload = {
      provider,
      baseUrl: 'https://catalog.test/v1',
      apiKey: 'test-catalog',
      liveCatalog: true,
      ...(provider.startsWith('custom-') && provider !== 'custom-gemini' ? { includeAllModels: true } : {}),
    };
    const live = await handleDiscoverModels(payload);
    // Simulate a catalog written before the filter was tightened.
    const cachePath = path.join(tmpDir, CACHE_FILE_NAME);
    const disk = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    disk.entries[Object.keys(disk.entries)[0]].models.push(
      ...excluded.map(id => ({ id, label: id, capabilities: ['general'] })),
    );
    fs.writeFileSync(cachePath, JSON.stringify(disk));
    const cached = await handleDiscoverModels(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect([live.source, cached.source]).toEqual(['live', 'cache']);
    expect([live, cached].map(result => result.models.map(model => model.id))).toEqual([chat, chat]);
  });

  it('isolates includeAllModels cache entries and trims whitespace baseUrl consistently', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        data: [{ id: 'mimo-v2.6-flash' }, { id: 'hy4' }],
      }),
    );

    const filtered = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: '  https://trim-scope.test/v1  ',
      apiKey: 'sk-scope-key',
      liveCatalog: true,
    });
    expect(filtered.source).toBe('live');
    expect(filtered.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Same trimmed baseUrl hits cache
    const filteredCached = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://trim-scope.test/v1',
      apiKey: 'sk-scope-key',
      liveCatalog: true,
    });
    expect(filteredCached.source).toBe('cache');
    expect(filteredCached.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // includeAllModels: true must not reuse or overwrite the default filtered cache
    const allModels = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://trim-scope.test/v1',
      apiKey: 'sk-scope-key',
      includeAllModels: true,
      liveCatalog: true,
    });
    expect(allModels.source).toBe('live');
    expect(allModels.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash', 'hy4']);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Default filtered cache stays intact
    const filteredAgain = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://trim-scope.test/v1',
      apiKey: 'sk-scope-key',
      liveCatalog: true,
    });
    expect(filteredAgain.source).toBe('cache');
    expect(filteredAgain.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('prevents an older overlapping failure from overwriting a newer successful list', async () => {
    let resolveSlowFail!: (value: Response) => void;
    const slowFailPromise = new Promise<Response>((resolve) => {
      resolveSlowFail = resolve;
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => slowFailPromise)
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-v2.6-flash' }] }));

    const basePayload = {
      provider: 'xiaomi',
      baseUrl: 'https://overlap.test/v1',
      apiKey: 'sk-overlap-key',
      liveCatalog: true,
    };

    const slowReq = handleDiscoverModels(basePayload);
    const fastSuccess = await handleDiscoverModels({ ...basePayload, forceRefresh: true });
    expect(fastSuccess.success).toBe(true);
    expect(fastSuccess.source).toBe('live');
    expect(fastSuccess.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);

    resolveSlowFail(new Response('bad gateway', { status: 502 }));
    const slowResult = await slowReq;
    expect(slowResult.success).toBe(true);
    expect(slowResult.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);

    // Next normal read must still hit the fresh cached success with no backoff hold
    const after = await handleDiscoverModels(basePayload);
    expect(after.success).toBe(true);
    expect(after.source).toBe('cache');
    expect(after.stale).toBeUndefined();
    expect(after.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('prevents an older overlapping slow success from overwriting a newer forceRefresh list', async () => {
    let resolveSlowStale!: (value: Response) => void;
    const slowStalePromise = new Promise<Response>((resolve) => {
      resolveSlowStale = resolve;
    });

    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => slowStalePromise)
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-v2.6-flash' }] }));

    const basePayload = {
      provider: 'xiaomi',
      baseUrl: 'https://overlap-success.test/v1',
      apiKey: 'sk-overlap-success-key',
      liveCatalog: true,
    };

    const slowReq = handleDiscoverModels(basePayload);
    const fastFresh = await handleDiscoverModels({ ...basePayload, forceRefresh: true });
    expect(fastFresh.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);

    // Older slow response returns a larger list containing a retired model
    resolveSlowStale(
      Response.json({
        data: [{ id: 'mimo-v2.6-flash' }, { id: 'mimo-retired-old' }],
      }),
    );
    const slowResult = await slowReq;
    expect(slowResult.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);

    // Subsequent cached read must retain the newer list, not the stale slow response
    const cached = await handleDiscoverModels(basePayload);
    expect(cached.source).toBe('cache');
    expect(cached.models.map((m) => m.id)).toEqual(['mimo-v2.6-flash']);
  });

  it('returns built-in catalog with zero fetches when no apiKey is resolvable', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const result = await handleDiscoverModels({
      provider: 'xiaomi',
      liveCatalog: true,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.source).toBe('builtin');
    const flash = result.models.find((m) => m.id === 'mimo-v2.6-flash');
    expect(flash).toBeDefined();
    expect(flash?.pricing).toEqual({ input: 0, output: 0 });
  });

  it('snapshotOnly reads same-stamp cached snapshots (including expired) with zero fetches or disk writes and exposes no secrets', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T00:00:00.000Z'));

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        data: [{ id: 'mimo-snap-a' }, { id: 'mimo-snap-b' }],
      }),
    );

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://snapshot-only.test/v1',
      apiKey: 'sk-snapshot-secret-key',
      liveCatalog: true,
    };

    // Cold open: no disk file yet -> returns miss with zero network/writes
    const coldMiss = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(coldMiss.success).toBe(false);
    expect(coldMiss.models).toEqual([]);
    expect(coldMiss.source).toBe('cache');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(tmpDir, CACHE_FILE_NAME))).toBe(false);

    // Prime disk cache with a normal liveCatalog call
    const primed = await handleDiscoverModels(payload);
    expect(primed.success).toBe(true);
    expect(primed.source).toBe('live');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const cachePath = path.join(tmpDir, CACHE_FILE_NAME);
    const beforeSnapshotRaw = fs.readFileSync(cachePath, 'utf8');

    // Fresh snapshotOnly hit: returns cached models with stale unset, zero fetches, no disk mutation
    const freshSnap = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(freshSnap.success).toBe(true);
    expect(freshSnap.source).toBe('cache');
    expect(freshSnap.stale).toBeUndefined();
    expect(freshSnap.models.map((m) => m.id)).toEqual(['mimo-snap-a', 'mimo-snap-b']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(beforeSnapshotRaw);
    expect(JSON.stringify(freshSnap)).not.toContain('sk-snapshot-secret-key');
    expect(Object.keys(freshSnap)).not.toContain('stamp');

    // Expire past 6h TTL -> snapshotOnly still returns the last cached snapshot marked stale, zero fetches
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS + 1000);
    const expiredSnap = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(expiredSnap.success).toBe(true);
    expect(expiredSnap.source).toBe('cache');
    expect(expiredSnap.stale).toBe(true);
    expect(expiredSnap.models.map((m) => m.id)).toEqual(['mimo-snap-a', 'mimo-snap-b']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(beforeSnapshotRaw);

    // Different key/baseUrl/protocol stamp -> snapshotOnly misses without touching disk or network
    const differentKeySnap = await handleDiscoverModels({
      ...payload,
      apiKey: 'sk-other-secret-key',
      snapshotOnly: true,
    });
    expect(differentKeySnap.success).toBe(false);
    expect(differentKeySnap.models).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(beforeSnapshotRaw);

    // Without liveCatalog, snapshotOnly is ignored and existing discovery behavior is preserved
    fetchSpy.mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-direct' }] }));
    const nonLive = await handleDiscoverModels({
      provider: 'xiaomi',
      baseUrl: 'https://snapshot-only.test/v1',
      apiKey: 'sk-snapshot-secret-key',
      snapshotOnly: true,
    });
    expect(nonLive.success).toBe(true);
    expect(nonLive.source).toBeUndefined();
    expect(nonLive.models.map((m) => m.id)).toEqual(['mimo-direct']);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('marks unconfirmed shorter listings with pendingRecheck until the host recheck confirms them', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T01:00:00.000Z'));

    const responses = [
      ['mimo-keep', 'mimo-retiring'],
      ['mimo-keep'],
      ['mimo-keep'],
    ];
    let idx = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ data: (responses[idx++] ?? []).map((id) => ({ id })) }),
    );

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://recheck-flag.test/v1',
      apiKey: 'sk-recheck-flag-key',
      liveCatalog: true,
    };

    const initial = await handleDiscoverModels(payload);
    expect(initial.pendingRecheck).toBeUndefined();

    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const firstShort = await handleDiscoverModels(payload);
    expect(firstShort.pendingRecheck).toBe(true);
    expect(firstShort.confirmedRemovedIds).toBeUndefined();
    expect(firstShort.models.map((m) => m.id)).toEqual(['mimo-keep', 'mimo-retiring']);

    const cachedDuringRecheck = await handleDiscoverModels(payload);
    expect(cachedDuringRecheck.source).toBe('cache');
    expect(cachedDuringRecheck.pendingRecheck).toBe(true);
    expect(cachedDuringRecheck.confirmedRemovedIds).toBeUndefined();

    const snapshotDuringRecheck = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(snapshotDuringRecheck.pendingRecheck).toBe(true);
    expect(snapshotDuringRecheck.confirmedRemovedIds).toBeUndefined();

    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.SHORT_LISTING_RECHECK_MS);
    const confirmedShort = await handleDiscoverModels(payload);
    expect(confirmedShort.pendingRecheck).toBeUndefined();
    expect(confirmedShort.confirmedRemovedIds).toEqual(['mimo-retiring']);
    expect(confirmedShort.models.map((m) => m.id)).toEqual(['mimo-keep']);

    const cachedConfirmed = await handleDiscoverModels(payload);
    expect(cachedConfirmed.confirmedRemovedIds).toEqual(['mimo-retiring']);
  });

  it('persists confirmedRemovedIds across equal-length and growing replacements and cleans up on reappearance', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T02:00:00.000Z'));

    const responses = [
      ['mimo-a', 'mimo-b'],
      ['mimo-b', 'mimo-c'],
      ['mimo-c', 'mimo-d', 'mimo-e'],
      ['mimo-a', 'mimo-c', 'mimo-d', 'mimo-e'],
    ];
    let idx = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ data: (responses[idx++] ?? []).map((id) => ({ id })) }),
    );

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://replace-equal-grow.test/v1',
      apiKey: 'sk-replace-equal-grow',
      liveCatalog: true,
    };

    const primed = await handleDiscoverModels(payload);
    expect(primed.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-b']);
    expect(primed.confirmedRemovedIds).toBeUndefined();

    // Equal-length replacement [A, B] -> [B, C]: A is immediately recorded as confirmed removed
    const replacedEqual = await handleDiscoverModels({ ...payload, forceRefresh: true });
    expect(replacedEqual.source).toBe('live');
    expect(replacedEqual.models.map((m) => m.id)).toEqual(['mimo-b', 'mimo-c']);
    expect(replacedEqual.confirmedRemovedIds).toEqual(['mimo-a']);

    // Fresh cache and snapshotOnly both surface confirmedRemovedIds for a cold renderer reload
    const freshCache = await handleDiscoverModels(payload);
    expect(freshCache.source).toBe('cache');
    expect(freshCache.confirmedRemovedIds).toEqual(['mimo-a']);

    const freshSnapshot = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(freshSnapshot.source).toBe('cache');
    expect(freshSnapshot.confirmedRemovedIds).toEqual(['mimo-a']);

    // Expired snapshot must NOT claim confirmedRemovedIds (stale protection)
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS + 1000);
    const staleSnapshot = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(staleSnapshot.stale).toBe(true);
    expect(staleSnapshot.confirmedRemovedIds).toBeUndefined();

    // Growing replacement [B, C] -> [C, D, E]: B is also recorded as confirmed removed
    const replacedGrowing = await handleDiscoverModels(payload);
    expect(replacedGrowing.source).toBe('live');
    expect(replacedGrowing.models.map((m) => m.id)).toEqual(['mimo-c', 'mimo-d', 'mimo-e']);
    expect(replacedGrowing.confirmedRemovedIds).toEqual(['mimo-a', 'mimo-b']);

    // Reappearance of A clears A while keeping B removed
    const reappeared = await handleDiscoverModels({ ...payload, forceRefresh: true });
    expect(reappeared.source).toBe('live');
    expect(reappeared.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-c', 'mimo-d', 'mimo-e']);
    expect(reappeared.confirmedRemovedIds).toEqual(['mimo-b']);
  });

  it('preserves same-stamp confirmedRemovedIds across failed refreshes and restores them on recovery', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T03:00:00.000Z'));

    let step = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      step += 1;
      if (step === 1) return Response.json({ data: [{ id: 'mimo-a' }, { id: 'mimo-b' }] });
      if (step === 2) return Response.json({ data: [{ id: 'mimo-b' }] });
      if (step === 3) return Response.json({ data: [{ id: 'mimo-b' }] });
      if (step === 4) return new Response('upstream 500', { status: 500 });
      if (step === 5) return Response.json({ data: [{ id: 'mimo-b' }] });
      return Response.json({ data: [{ id: 'mimo-a' }, { id: 'mimo-b' }] });
    });

    const payload = {
      provider: 'xiaomi',
      baseUrl: 'https://fail-preserve-removed.test/v1',
      apiKey: 'sk-fail-preserve-removed',
      liveCatalog: true,
    };

    // 1. Prime [A, B]
    const primed = await handleDiscoverModels(payload);
    expect(primed.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-b']);

    // 2. Expire TTL -> initial shorter [B] holds union + pendingRecheck
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const firstShort = await handleDiscoverModels(payload);
    expect(firstShort.pendingRecheck).toBe(true);
    expect(firstShort.confirmedRemovedIds).toBeUndefined();

    // 3. Normal recheck confirms [B] and records A removed
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.SHORT_LISTING_RECHECK_MS);
    const confirmed = await handleDiscoverModels(payload);
    expect(confirmed.source).toBe('live');
    expect(confirmed.models.map((m) => m.id)).toEqual(['mimo-b']);
    expect(confirmed.confirmedRemovedIds).toEqual(['mimo-a']);

    // 4. Subsequent refresh fails -> stale cache suppresses confirmedRemovedIds while retaining history on disk
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const failed = await handleDiscoverModels(payload);
    expect(failed.success).toBe(true);
    expect(failed.source).toBe('cache');
    expect(failed.stale).toBe(true);
    expect(failed.confirmedRemovedIds).toBeUndefined();

    const heldSnap = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(heldSnap.stale).toBe(true);
    expect(heldSnap.confirmedRemovedIds).toBeUndefined();

    // 5. Recovery succeeds with [B] -> same-stamp confirmedRemovedIds=['mimo-a'] returns in live, cache, and snapshot
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.FAILURE_BACKOFF_BASE_MS + 1000);
    const recovered = await handleDiscoverModels(payload);
    expect(recovered.source).toBe('live');
    expect(recovered.stale).toBeUndefined();
    expect(recovered.models.map((m) => m.id)).toEqual(['mimo-b']);
    expect(recovered.confirmedRemovedIds).toEqual(['mimo-a']);

    const recoveredCache = await handleDiscoverModels(payload);
    expect(recoveredCache.source).toBe('cache');
    expect(recoveredCache.confirmedRemovedIds).toEqual(['mimo-a']);

    const recoveredSnap = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(recoveredSnap.source).toBe('cache');
    expect(recoveredSnap.stale).toBeUndefined();
    expect(recoveredSnap.confirmedRemovedIds).toEqual(['mimo-a']);

    // Changed connection stamp must NOT inherit prior connection's confirmedRemovedIds
    const otherConnSnap = await handleDiscoverModels({
      ...payload,
      apiKey: 'sk-different-connection',
      snapshotOnly: true,
    });
    expect(otherConnSnap.success).toBe(false);
    expect(otherConnSnap.confirmedRemovedIds).toBeUndefined();

    // 6. Reappearance of A clears confirmedRemovedIds
    const reappeared = await handleDiscoverModels({ ...payload, forceRefresh: true });
    expect(reappeared.models.map((m) => m.id)).toEqual(['mimo-a', 'mimo-b']);
    expect(reappeared.confirmedRemovedIds).toBeUndefined();
  });

  it.each([
    '<html>Sign in</html>',
    'null',
    '{"items":[]}',
    '{"data":{}}',
    '{"error":{"message":"denied"},"data":[]}',
    '{"models":[{"name":"models/ "}]}',
    '{"data":[{"id":"mimo-b"},{}]}',
  ])('never confirms retirement from malformed HTTP 200: %s', async (body) => {
    vi.useFakeTimers();
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => Response.json({ data: [{ id: 'mimo-a' }, { id: 'mimo-b' }] }))
      .mockImplementation(async () => new Response(body));
    const payload = { provider: 'xiaomi', baseUrl: 'https://invalid-list.test/v1', apiKey: 'fixture', liveCatalog: true };
    const initial = await handleDiscoverModels(payload);
    expect(initial.models.map(m => m.id)).toEqual(['mimo-a', 'mimo-b']);
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.PERSISTENCE_TTL_MS);
    const first = await handleDiscoverModels(payload);
    vi.advanceTimersByTime(LIVE_MODEL_CATALOG_TIMEOUTS.SHORT_LISTING_RECHECK_MS);
    const second = await handleDiscoverModels({ ...payload, forceRefresh: true });
    const snapshot = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    for (const result of [second, first, snapshot]) {
      expect(result.models).toEqual(initial.models);
      expect(result).toMatchObject({ source: 'cache', stale: true, error: { code: 'INVALID_MODEL_LIST' } });
      expect(result.pendingRecheck).toBeUndefined();
      expect(result.confirmedRemovedIds).toBeUndefined();
    }

    const cold = await handleDiscoverModels({ ...payload, baseUrl: 'https://cold.test/v1' });
    expect(cold).toMatchObject({ success: false, models: [], error: { code: 'INVALID_MODEL_LIST' } });
    expect(await handleDiscoverModels({ ...payload, liveCatalog: false })).toMatchObject({ success: true });
  });
});
