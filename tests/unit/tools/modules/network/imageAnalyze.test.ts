// ============================================================================
// image_analyze (native ToolModule) Tests — P1 Wave 4 D2c
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const { accessMock, statMock, readFileMock } = vi.hoisted(() => ({
  accessMock: vi.fn().mockResolvedValue(undefined),
  statMock: vi.fn().mockResolvedValue({ size: 1024 * 100 }),
  readFileMock: vi.fn().mockResolvedValue(Buffer.from('img-data')),
}));

vi.mock('fs/promises', () => ({
  default: {
    access: (...args: unknown[]) => accessMock(...args),
    stat: (...args: unknown[]) => statMock(...args),
    readFile: (...args: unknown[]) => readFileMock(...args),
  },
  access: (...args: unknown[]) => accessMock(...args),
  stat: (...args: unknown[]) => statMock(...args),
  readFile: (...args: unknown[]) => readFileMock(...args),
}));

const { globMock } = vi.hoisted(() => ({
  globMock: vi.fn(),
}));

vi.mock('glob', () => ({
  glob: (...args: unknown[]) => globMock(...args),
}));

const { getConfigServiceMock } = vi.hoisted(() => ({
  getConfigServiceMock: vi.fn(),
}));

vi.mock('../../../../../src/host/services', () => ({
  getConfigService: () => getConfigServiceMock(),
}));

import { ModelRouter } from '../../../../../src/host/model/modelRouter';
import { imageAnalyzeModule, executeImageAnalyze } from '../../../../../src/host/tools/modules/network/imageAnalyze';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: '/tmp/work',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

describe('image_analyze — schema', () => {
  it('declares correct name and category', () => {
    expect(imageAnalyzeModule.schema.name).toBe('image_analyze');
    expect(imageAnalyzeModule.schema.category).toBe('network');
    expect(imageAnalyzeModule.schema.permissionLevel).toBe('network');
    expect(imageAnalyzeModule.schema.readOnly).toBe(true);
  });

  it('has no required fields (mode determined by params)', () => {
    expect(imageAnalyzeModule.schema.inputSchema.required).toBeUndefined();
  });
});

describe('image_analyze — execute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accessMock.mockResolvedValue(undefined);
    statMock.mockResolvedValue({ size: 1024 * 100 });
    readFileMock.mockResolvedValue(Buffer.from('img-data'));
    getConfigServiceMock.mockReturnValue({ onSettingsUpdated: vi.fn(),
      getApiKey: vi.fn().mockReturnValue('test-zhipu-key'),
    });
  });

  it.each([[16384, 8192], [4096, 4096]])('image_analyze caps vision output for maxTokens=%i', async (maxTokens, expected) => {
    vi.spyOn(ModelRouter.prototype, 'getVisionPreflightCandidates').mockReturnValue([
      { provider: 'openai', model: 'vision-model', maxTokens },
    ]);
    const inference = vi.spyOn(ModelRouter.prototype, 'inference')
      .mockResolvedValue({ type: 'text', content: 'rows', finishReason: 'stop' });
    try {
      await executeImageAnalyze({ path: '/abs/a.png' }, makeCtx(), allowAll);
      expect(inference.mock.calls[0][2]?.maxTokens).toBe(expected);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('happy path single mode via zhipu', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '一只橘猫' } }] }),
    });

    const result = await executeImageAnalyze(
      { path: '/abs/cat.png', prompt: '描述图片' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('一只橘猫');
      expect(result.meta?.path).toBe('/abs/cat.png');
      expect(result.meta?.artifact).toMatchObject({
        kind: 'text',
        sourceTool: 'image_analyze',
        metadata: {
          imagePath: '/abs/cat.png',
          prompt: '描述图片',
          mediaKind: 'image',
        },
      });
      expect(result.meta?.mediaKind).toBe('image');
      expect(result.meta?.contentLength).toBe('一只橘猫'.length);
      expect(result.meta?.truncated).toBe(false);
    }
  });

  it('batch mode glob expansion + filter', async () => {
    globMock.mockResolvedValue(['/abs/img1.jpg', '/abs/img2.jpg', '/abs/img3.jpg']);

    let callCount = 0;
    global.fetch = vi.fn().mockImplementation(() => {
      callCount++;
      const yes = callCount % 2 === 0;
      return Promise.resolve({
        ok: true,
        json: async () => ({ choices: [{ message: { content: yes ? 'YES' : 'NO' } }] }),
      });
    });

    const result = await executeImageAnalyze(
      { paths: ['/abs/*.jpg'], filter: '有猫的图片' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.meta?.total).toBe(3);
      expect(result.meta?.matched).toBeGreaterThanOrEqual(1);
      expect(result.meta?.artifact).toMatchObject({
        kind: 'text',
        sourceTool: 'image_analyze',
        metadata: {
          filter: '有猫的图片',
          total: 3,
          mediaKind: 'image',
        },
      });
      expect(result.meta?.resultCount).toBe(result.meta?.matched);
      expect(result.meta?.contentLength).toBe(result.output.length);
    }
  });

  it('distinguishes failed batch analysis from a successful filter with zero matches', async () => {
    const request = { paths: ['/abs/one.jpg', '/abs/two.jpg'], filter: 'cat' };
    readFileMock.mockRejectedValueOnce(new Error('unreadable')).mockRejectedValueOnce(new Error('unreadable'));
    expect(await executeImageAnalyze(request, makeCtx(), allowAll)).toMatchObject({
      ok: false, error: 'IMAGE_ANALYSIS_BATCH_FAILED', meta: { total: 2, failed: 2 },
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'NO' } }] }),
    });
    expect(await executeImageAnalyze(request, makeCtx(), allowAll)).toMatchObject({
      ok: true, meta: { total: 2, failed: 0, matched: 0 },
    });
  });

  it('batch mode returns FS_ERROR when no matches', async () => {
    globMock.mockResolvedValue([]);
    const result = await executeImageAnalyze(
      { paths: ['/abs/nope/*.jpg'], filter: 'cat' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('FS_ERROR');
    }
  });

  it('falls back to openrouter when zhipu fails', async () => {
    getConfigServiceMock.mockReturnValue({ onSettingsUpdated: vi.fn(),
      getApiKey: vi.fn((p: string) => (p === 'openrouter' ? 'or-key' : 'zhipu-key')),
    });

    let callCount = 0;
    global.fetch = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({ ok: false, status: 500, text: async () => 'err' });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'gemini result' } }] }),
      });
    });

    const result = await executeImageAnalyze(
      { path: '/abs/p.png' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('gemini result');
    }
  });

  it('额度用完换下一个型号时告诉用户换了谁；全不行时说清原因，而不是「没有可用的视觉模型」', async () => {
    const quota = new Error('{"error":{"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-12-17 23:10:00 重置。"}}');
    getConfigServiceMock.mockReturnValue({ onSettingsUpdated: vi.fn(), getApiKey: () => undefined });
    vi.spyOn(ModelRouter.prototype, 'getVisionPreflightCandidates').mockReturnValue([
      { provider: 'zhipu', model: 'glm-5.4' }, { provider: 'zhipu', model: 'glm-4.6v' }, { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
    ] as never);
    const inference = vi.spyOn(ModelRouter.prototype, 'inference')
      .mockRejectedValueOnce(quota).mockResolvedValueOnce({ type: 'text', content: '合计 73.73' } as never);
    try {
      const emit = vi.fn();
      const result = await executeImageAnalyze({ path: '/abs/a.png' }, makeCtx({ emit } as never), allowAll);
      expect(result.ok && result.output).toContain('73.73');
      expect(emit.mock.calls.map(([event]) => (event as { message: string }).message).join()).toMatch(/GLM-5\.4 .*MiMo/);

      expect(inference).toHaveBeenCalledTimes(2); // 同一家的套餐额度用完，glm-4.6v 不再白试

      inference.mockRejectedValue(quota);
      const failed = await executeImageAnalyze({ path: '/abs/a.png' }, makeCtx(), allowAll);
      expect(failed.ok).toBe(false);
      expect(JSON.stringify(failed)).toContain('GLM-5.4');
      expect(JSON.stringify(failed)).not.toContain('没有可用的视觉模型');
    } finally { vi.restoreAllMocks(); }
  });

  it('disables per-candidate transient retries and short-circuits a provider after repeated 403 auth denials (NEO-032)', async () => {
    getConfigServiceMock.mockReturnValue({ onSettingsUpdated: vi.fn(), getApiKey: () => undefined });
    vi.spyOn(ModelRouter.prototype, 'getVisionPreflightCandidates').mockReturnValue([
      { provider: 'openai', model: 'gpt-6.3-astra' },
      { provider: 'openai', model: 'gpt-6.2-sol' },
      { provider: 'openai', model: 'gpt-4o' },
      { provider: 'openai', model: 'gpt-4o-mini' },
    ] as never);
    const inference = vi.spyOn(ModelRouter.prototype, 'inference')
      .mockRejectedValue(new Error('OpenAI API 错误 (403)'));
    try {
      const result = await executeImageAnalyze({ path: '/abs/a.png' }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      // 连续 2 次 403 即熔断同 provider 其余候选，不再白试剩余 2 个模型
      expect(inference).toHaveBeenCalledTimes(2);
      expect(inference.mock.calls[0]?.[5]).toMatchObject({
        disableProviderTransientRetry: true,
        requestTimeoutMs: expect.any(Number),
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects when canUseTool denies', async () => {
    const result = await executeImageAnalyze(
      { path: '/abs/p.png' },
      makeCtx(),
      async () => ({ allow: false, reason: 'no perm' }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('PERMISSION_DENIED');
    }
  });

  it('rejects pre-aborted signal', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const result = await executeImageAnalyze(
      { path: '/abs/p.png' },
      makeCtx({ abortSignal: ctrl.signal }),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('ABORTED');
    }
  });

  it('rejects when neither path nor (paths+filter) given', async () => {
    const result = await executeImageAnalyze({}, makeCtx(), allowAll);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
    }
  });

  it('rejects non-existent file', async () => {
    accessMock.mockRejectedValue(new Error('ENOENT'));
    const result = await executeImageAnalyze(
      { path: '/abs/missing.png' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('FS_ERROR');
    }
  });

  it('rejects unsupported format', async () => {
    const result = await executeImageAnalyze(
      { path: '/abs/file.svg' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('不支持的图片格式');
    }
  });

  it('rejects oversize image', async () => {
    statMock.mockResolvedValue({ size: 30 * 1024 * 1024 });
    const result = await executeImageAnalyze(
      { path: '/abs/p.png' },
      makeCtx(),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('INVALID_ARGS');
      expect(result.error).toContain('文件过大');
    }
  });

  it('emits onProgress', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
    });
    const onProgress = vi.fn();
    await executeImageAnalyze(
      { path: '/abs/p.png' },
      makeCtx(),
      allowAll,
      onProgress,
    );
    expect(onProgress).toHaveBeenCalledWith({ stage: 'starting', detail: 'image_analyze' });
    expect(onProgress).toHaveBeenCalledWith({ stage: 'completing', percent: 100 });
  });

  it('short-circuits repeat image_analyze calls in the same run without re-requesting approval when no vision model exists', async () => {
    getConfigServiceMock.mockReturnValue({
      onSettingsUpdated: vi.fn(),
      getApiKey: () => undefined,
    });
    vi.spyOn(ModelRouter.prototype, 'getVisionPreflightCandidates').mockReturnValue([]);
    const canUseTool = vi.fn(async () => ({ allow: true }));
    const ctx = makeCtx({ sessionId: 'no-vision-sess', runId: 'no-vision-run-1' } as Partial<ToolContext>);
    try {
      const first = await executeImageAnalyze({ path: '/abs/slide1.png' }, ctx, canUseTool as never);
      expect(first.ok).toBe(false);
      if (!first.ok) expect(first.error).toContain('Do not retry image_analyze');
      expect(canUseTool).toHaveBeenCalledTimes(1);

      const second = await executeImageAnalyze({ path: '/abs/slide2.png' }, ctx, canUseTool as never);
      expect(second.ok).toBe(false);
      if (!second.ok) expect(second.code).toBe('VISION_UNAVAILABLE');
      // Must NOT trigger another approval card on the second call in the same run.
      expect(canUseTool).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
