// 故障注入：本地 HTTP 服务按智谱真实报文返回「额度用完」，走真实的候选排序、真实的 AI SDK 通道和重试。
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import type { ModelMessage } from '../../../src/host/agent/loopTypes';
import type { ModelConfig } from '../../../src/shared/contract/model';

const state = vi.hoisted(() => ({
  keys: {} as Record<string, string>,
  providers: {} as Record<string, { baseUrl?: string; enabled?: boolean; model?: string; models?: Record<string, { supportsVision?: boolean; enabled?: boolean }> }>,
  routing: {} as Record<string, { provider: string; model: string }>,
  visionProfile: undefined as { provider: string; model: string } | undefined,
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: (provider: string) => state.keys[provider],
    getSettings: () => ({
      ui: { language: 'zh' },
      models: {
        providers: state.providers,
        routing: state.routing,
        taskStrategy: { profiles: { vision: state.visionProfile } },
      },
    }),
  }),
}));
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ addMessageToSession: vi.fn().mockResolvedValue(undefined) }),
}));

import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import { resolveModelInfo } from '../../../src/host/model/modelInfo';
import { findCapableModels } from '../../../src/host/model/modelCapabilities';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { runWithQuotaWaitSuspendEligibility } from '../../../src/host/model/providers/quotaWaitSuspend';
import { runVisionPreflightCandidates, writeVisionPreflightFailedNotice } from '../../../src/host/agent/runtime/contextAssembly/visionPreflight';
import { DEFAULT_MODELS, MODEL_API_ENDPOINTS, VISION_DEFAULT_MODELS, ZHIPU_VISION_MODEL } from '../../../src/shared/constants';

const QUOTA_BODY = JSON.stringify({
  error: { code: '1308', message: '已达到 5 小时的使用上限。您的限额将在 2026-12-17 23:10:00 重置。' },
});
// 界面按本机时区显示恢复时间，CI 是 UTC
const reset = new Date('2026-12-17T23:10:00+08:00');
const pad = (n: number): string => String(n).padStart(2, '0');
const RESET_LOCAL = `${reset.getMonth() + 1}/${reset.getDate()} ${pad(reset.getHours())}:${pad(reset.getMinutes())}`;
const BUSY_BODY = JSON.stringify({ error: { code: '1305', message: '该模型当前访问量过大，请您稍后再试' } });

type Hit = { vendor: string; model: string; images: number };
const hits: Hit[] = [];
let zhipuReply = { status: 429, body: QUOTA_BODY };
let xiaomiReply: { status: number; body: string } | undefined;
let server: http.Server;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw) as { model: string; messages: Array<{ content: unknown }> };
      const vendor = req.url?.includes('/zhipu/') ? 'zhipu' : 'xiaomi';
      const images = body.messages.flatMap((m) => Array.isArray(m.content) ? m.content : [])
        .filter((part: { type?: string }) => part.type === 'image_url').length;
      hits.push({ vendor, model: body.model, images });
      const reply = vendor === 'zhipu' ? zhipuReply : xiaomiReply;
      res.writeHead(reply?.status ?? 200, { 'content-type': 'application/json' });
      res.end(reply?.body ?? JSON.stringify({
        id: 'x', object: 'chat.completion', created: 1, model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '小票合计 60.50 元' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));

beforeEach(() => {
  hits.length = 0;
  zhipuReply = { status: 429, body: QUOTA_BODY };
  xiaomiReply = undefined;
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.keys = { zhipu: 'test-key', xiaomi: 'test-key' };
  state.providers = { zhipu: { baseUrl: `${base}/zhipu/v4` }, xiaomi: { baseUrl: `${base}/xiaomi/v1` } };
  state.routing = { vision: { provider: 'xiaomi', model: DEFAULT_MODELS.vision } };
  state.visionProfile = { provider: 'xiaomi', model: DEFAULT_MODELS.vision };
});

const MAIN: ModelConfig = { provider: 'zhipu', model: 'glm-5.3', apiKey: 'test-key', adaptive: true } as ModelConfig;
const RECEIPT: ModelMessage = {
  role: 'user',
  content: [
    { type: 'text', text: '这张小票合计多少钱？' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
  ],
};

function candidates(main = MAIN): ModelConfig[] {
  return new ModelRouter().getVisionPreflightCandidates({ ...main, baseUrl: state.providers[main.provider]?.baseUrl });
}

async function readImage(main = MAIN) {
  const onEvent = vi.fn();
  const ctx = {
    runtime: { onEvent, control: {}, messages: [], sessionId: 's', modelConfig: main, persistMessage: vi.fn().mockResolvedValue(undefined) },
    generateId: () => 'id',
    recordContextEventsForMessage: vi.fn(),
  } as unknown as ContextAssemblyCtx;
  // 主循环把推理包在「允许挂起」里，这里照样包上：看图这一步不许因此停靠。
  const result = await runWithQuotaWaitSuspendEligibility(true, () => runVisionPreflightCandidates(
    ctx, [RECEIPT], candidates(main), '这张小票合计多少钱？',
    (_ctx, messages, tools, config, onStream, signal, options) =>
      inferenceViaAiSdk(messages as never, tools, config, onStream, signal, options) as never,
  ));
  // 主循环在整轮切换也没成之后写失败说明；工具循环里每一步都会再来一次
  for (let step = 0; step < 3 && !result.succeeded; step += 1) {
    await writeVisionPreflightFailedNotice(ctx, result.attempts, '这张小票合计多少钱？', 'm1');
  }
  const notices = (ctx.runtime.messages as unknown as Array<{ role: string; content: string }>)
    .filter((m) => m.role === 'system').map((m) => m.content);
  const shown = onEvent.mock.calls.map(([event]) => event as { type: string; data: { role: string; content: string } })
    .filter((event) => event.type === 'message' && event.data.role === 'system').map((event) => event.data.content);
  return { result, notices, shown };
}

describe('看图这一步智谱额度用完', () => {
  it('只打一次智谱就换小米，图送到了，答出图里内容，并告诉用户换了谁', async () => {
    const { result, notices, shown } = await readImage();
    expect(result.succeeded).toBe(true);
    expect(JSON.stringify(result.modelMessages)).toContain('60.50');
    // glm-4.6v-flash 是免费型号，不占套餐额度，仍会试；同一型号绝不原地重试。
    expect(hits.filter((h) => h.vendor === 'zhipu' && h.model === VISION_DEFAULT_MODELS.zhipu)).toHaveLength(1);
    expect(hits.some((h) => h.model === 'glm-4.6v' || h.model === 'glm-5v-turbo')).toBe(false);
    expect(hits.at(-1)).toEqual({ vendor: 'xiaomi', model: DEFAULT_MODELS.vision, images: 1 });
    expect(notices).toHaveLength(1);
    expect(shown).toEqual(notices); // 当场推给界面，不用重开会话才看到
    expect(notices[0]).toMatch(new RegExp(`^GLM-5\\.4 额度用完了（${RESET_LOCAL} 恢复），这次改用 MiMo .*Flash 读取图片`));
  }, 30_000);

  it('全都不行时说清谁用完了、何时恢复', async () => {
    xiaomiReply = { status: 401, body: '{"error":{"message":"invalid api key"}}' };
    const { result, notices } = await readImage();
    expect(result.succeeded).toBe(false);
    expect(result.attempts[0]).toMatchObject({ provider: 'zhipu', category: 'quota', resetAt: '2026-12-17T15:10:00.000Z' });
    expect(notices.filter((notice) => notice.startsWith('这张图片没读成'))).toHaveLength(1); // 一轮只说一次
    expect(notices.at(-1)).toMatch(new RegExp(`^这张图片没读成：GLM-5\\.4 额度用完了（${RESET_LOCAL} 恢复），MiMo .*暂时用不了。$`));
  }, 30_000);

  it('自定义连接没登记的型号也真的收到图，不会被换成占位文字', async () => {
    const { port } = server.address() as AddressInfo;
    // 域名必须是官方的才认得出是哪家：在网络出口把它转到本地服务，不出网
    const rewrite = axios.interceptors.request.use((request) => {
      request.url = request.url?.replace('https://open.bigmodel.cn/api/coding/', `http://127.0.0.1:${port}/zhipu/`);
      if (!request.url?.startsWith('http://127.0.0.1:')) throw new Error(`unexpected outbound ${request.url}`);
      request.httpsAgent = undefined;
      return request;
    });
    try {
      zhipuReply = { status: 200, body: undefined as never };
      state.providers['custom-glm-coding'] = { baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', models: { 'glm-5.3': {} } };
      state.keys = { 'custom-glm-coding': 'test-key' };
      const { result } = await readImage({ ...MAIN, provider: 'custom-glm-coding' } as unknown as ModelConfig);
      expect(result.succeeded).toBe(true);
      expect(hits).toEqual([{ vendor: 'zhipu', model: VISION_DEFAULT_MODELS.zhipu, images: 1 }]);
    } finally { axios.interceptors.request.eject(rewrite); }
  }, 30_000);

  it('临时太忙（1305）不算额度用完', async () => {
    zhipuReply = { status: 429, body: BUSY_BODY };
    const { result, notices } = await readImage();
    expect(result.succeeded).toBe(true);
    expect(result.attempts[0]?.category).toBe('rate_limit');
    expect(notices[0]).toMatch(/^GLM-5\.4 暂时用不了，这次改用 MiMo /);
  }, 60_000);
});

describe('看图候选顺序', () => {
  it.each([MODEL_API_ENDPOINTS.zhipuOfficial.replace('/api/', '/api/coding/'), MODEL_API_ENDPOINTS.zhipu, ''])(
    'GLM-5.3 Flash accepts Base64 and takes priority when selected (%s)',
    (baseUrl) => {
      const picked = { provider: 'zhipu', model: 'glm-5.3-flash' };
      state.providers.zhipu = { baseUrl };
      state.routing.vision = picked;
      expect(resolveModelInfo(picked.provider, picked.model)).toMatchObject({
        supportsVision: true,
        visionCapabilities: { supportsBase64: true },
      });
      expect(findCapableModels('vision')).toContainEqual(picked);
      expect(candidates()[0]).toMatchObject({ ...picked, baseUrl, adaptive: false });
    },
  );

  it('does not infer supportsVision=true or select an unregistered main model on a custom relay as a vision candidate', () => {
    state.keys = { openai: 'k', xiaomi: 'k' };
    state.providers.openai = {
      baseUrl: 'https://custom-relay.example.com/v1',
      model: 'unregistered-text-only-model',
    };
    delete state.routing.vision;
    state.visionProfile = undefined;
    expect(resolveModelInfo('openai', 'unregistered-text-only-model')).toBeNull();
    const list = candidates({
      provider: 'openai',
      model: 'unregistered-text-only-model',
      apiKey: 'k',
      baseUrl: 'https://custom-relay.example.com/v1',
    } as ModelConfig);
    expect(list.some((c) => c.model === 'unregistered-text-only-model')).toBe(false);
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((c) => resolveModelInfo(c.provider, c.model)?.supportsVision === true)).toBe(true);
  });

  it.each([
    [undefined, ZHIPU_VISION_MODEL],
    ['', ZHIPU_VISION_MODEL],
    [MODEL_API_ENDPOINTS.zhipu, ZHIPU_VISION_MODEL],
    [MODEL_API_ENDPOINTS.zhipuCoding, ZHIPU_VISION_MODEL],
    [MODEL_API_ENDPOINTS.zhipuOfficial, VISION_DEFAULT_MODELS.zhipu],
    [MODEL_API_ENDPOINTS.zhipuOfficial.replace('/api/', '/api/coding/'), VISION_DEFAULT_MODELS.zhipu],
  ])('智谱地址是 %s 时先用 %s：0ki 中转拒绝 glm-5.4', (baseUrl, expected) => {
    state.providers.zhipu = { baseUrl };
    const list = candidates();
    expect(list.find((c) => c.provider === 'zhipu')).toMatchObject({ provider: 'zhipu', model: expected });
    expect(list[0]).toMatchObject(expected === ZHIPU_VISION_MODEL
      ? { provider: 'xiaomi', model: DEFAULT_MODELS.vision }
      : { provider: 'zhipu', model: expected });
    // 主模型是别家、智谱只当备用时也一样
    expect(candidates({ ...MAIN, provider: 'deepseek', model: 'deepseek-v4-pro' } as ModelConfig)
      .find((c) => c.provider === 'zhipu')?.model).toBe(expected);
    // 预处理都没成、主循环整轮切换时也一样
    expect(new ModelRouter().getFallbackConfig('vision', { ...MAIN, baseUrl })?.model).toBe(expected);
  });

  it('同一家先用最新的看图型号，再轮到旧型号；候选不带自动降级', () => {
    const list = candidates();
    expect(list[0]).toMatchObject({ provider: 'zhipu', model: VISION_DEFAULT_MODELS.zhipu, adaptive: false });
    expect(list.findIndex((c) => c.model === 'glm-4.6v')).toBeGreaterThan(0);
  });

  it('主模型那家没有在售看图型号时，新型号仍排在旧套餐前面', () => {
    state.keys = { claude: 'k', openai: 'k', xiaomi: 'k' };
    const list = candidates({ ...MAIN, provider: 'perplexity', model: 'sonar' } as ModelConfig);
    expect(list.slice(0, 3).map((c) => c.model)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol', 'claude-fable-5-2']);
    expect(list.findIndex((c) => c.provider === 'xiaomi')).toBeGreaterThan(2);
  });

  it('智谱套餐接成自定义连接时，同样先用智谱最新的看图型号，其次才是别家', () => {
    state.providers['custom-glm-coding'] = { baseUrl: MODEL_API_ENDPOINTS.zhipuOfficial.replace('/api/', '/api/coding/'), models: { 'glm-5.3': { supportsVision: false } } };
    state.keys = { 'custom-glm-coding': 'k', xiaomi: 'k' };
    const custom = { ...MAIN, provider: 'custom-glm-coding' } as unknown as ModelConfig;
    expect(candidates(custom).slice(0, 2).map((c) => `${c.provider}/${c.model}`))
      .toEqual([`custom-glm-coding/${VISION_DEFAULT_MODELS.zhipu}`, `xiaomi/${DEFAULT_MODELS.vision}`]);
    // 主模型是别家时，这份套餐也能当备用
    expect(candidates({ ...MAIN, provider: 'deepseek', model: 'deepseek-v4-pro' } as ModelConfig)
      .some((c) => c.provider === 'custom-glm-coding' && c.model === VISION_DEFAULT_MODELS.zhipu)).toBe(true);
  });

  it('自定义连接里标了能看图的型号也会轮到；关掉的连接和中转站不猜型号', () => {
    state.providers['custom-relay'] = { baseUrl: 'https://relay.example.com/v1', models: { 'eye-1': { supportsVision: true }, 'text-1': { supportsVision: false } } };
    state.providers['custom-off'] = { enabled: false, baseUrl: MODEL_API_ENDPOINTS.zhipuOfficial, models: { 'eye-2': { supportsVision: true } } };
    state.keys = { 'custom-relay': 'k', 'custom-off': 'k' };
    expect(candidates().map((c) => `${c.provider}/${c.model}`).filter((id) => id.startsWith('custom-'))).toEqual(['custom-relay/eye-1']);
  });

  it('用户在设置里选过的视觉模型排第一，出厂默认不算选过', () => {
    expect(candidates()[0]?.provider).toBe('zhipu');
    state.routing = { vision: { provider: 'zhipu', model: 'glm-4.6v' } }; // 旧版本落盘的出厂默认
    expect(candidates()[0]?.model).toBe(VISION_DEFAULT_MODELS.zhipu);
    state.visionProfile = { provider: 'zhipu', model: 'glm-4.6v' };
    expect(candidates()[0]?.model).toBe('glm-4.6v');
    state.visionProfile = { provider: 'xiaomi', model: 'mimo-v2.6-pro' };
    expect(candidates()[0]).toMatchObject({ provider: 'xiaomi', model: 'mimo-v2.6-pro' });
  });
});
