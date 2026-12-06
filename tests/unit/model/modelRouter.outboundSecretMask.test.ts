// ============================================================================
// ModelRouter × OutboundSecretMask 接线（N-PROMPT-SECRET-MASK ③）
// - 开关关：provider 收到原样消息（同引用 = 请求字节不变）、onStream 同引用。
// - 开关开：provider 只见占位符；回包占位符被还原给上层。
// - fail-closed：掩码抛错 → provider.inference 一次都没被调；错误带稳定 code 且指向
//   Settings > Privacy。
// - 流式：经 router 包装的 onStream 把劈开的占位符还原后下发。
// - 回放的 thinking：还原后落库的 thinking 随历史再次出云时换成占位符（N-FIX-OUTBOUND-MASK-THINKING-PLACEHOLDER-SHOWN）。
// ============================================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';

const settingsState = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
const moonshotInference = vi.hoisted(() => vi.fn());
const applyMaskMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/host/model/providers/moonshotProvider', () => ({
  MoonshotProvider: class MockMoonshotProvider {
    name = 'moonshot';
    inference = moonshotInference;
  },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getApiKey: vi.fn().mockReturnValue('mock-api-key'),
    getSettings: () => settingsState.settings,
  }),
}));

vi.mock('../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({
    getHealth: vi.fn().mockReturnValue(null),
    getObservationCount: vi.fn().mockReturnValue(0),
    recordSuccess: vi.fn(),
    recordFailure: vi.fn(),
  }),
  persistentProviderMarkKind: vi.fn(() => 'auth'),
}));

vi.mock('../../../src/host/model/inferenceCache', () => ({
  getInferenceCache: () => ({
    computeKey: vi.fn(() => 'key'),
    get: vi.fn(() => undefined),
    set: vi.fn(),
  }),
}));

vi.mock('../../../src/host/model/adaptiveRouter', async (importActual) => {
  const actual = await importActual<typeof import('../../../src/host/model/adaptiveRouter')>();
  return {
    ...actual,
    getAdaptiveRouter: () => ({
      estimateComplexity: vi.fn().mockReturnValue({ level: 'moderate', score: 50, signals: [] }),
      estimateComplexityWithJev: vi.fn(async () => ({ level: 'moderate', score: 50, signals: [] })),
      selectModel: vi.fn(),
      recordOutcome: vi.fn(),
      disableFreeModel: vi.fn(),
    }),
  };
});

// 默认透传真实现；fail-closed 用例按需让它抛（真模块的包装文案由模块单测钉住）。
vi.mock('../../../src/host/security/outboundSecretMask', async (importActual) => {
  const actual = await importActual<typeof import('../../../src/host/security/outboundSecretMask')>();
  return {
    applyOutboundSecretMask: (...args: Parameters<typeof actual.applyOutboundSecretMask>) =>
      (applyMaskMock(...args) ?? actual.applyOutboundSecretMask(...args)),
  };
});

import { ModelRouter } from '../../../src/host/model/modelRouter';
import type { ModelConfig } from '../../../src/shared/contract';
import type { ModelMessage, ModelResponse, StreamChunk, StreamCallback } from '../../../src/host/model/types';

const CONFIG: ModelConfig = { provider: 'moonshot', model: 'kimi-k2.5', apiKey: 'k' };
const PLACEHOLDER_RE = /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/;

function maskOn(): void {
  settingsState.settings = { privacy: { outboundSecretMask: true } };
}

function maskOff(): void {
  settingsState.settings = {};
}

describe('ModelRouter × outboundSecretMask 接线', () => {
  beforeEach(() => {
    moonshotInference.mockReset();
    applyMaskMock.mockReset();
    maskOff();
  });

  it('开关关：provider 收到原样消息与 onStream（同引用，请求字节不变）', async () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 'be helpful' },
      { role: 'user', content: 'key sk-Abc123defGHI789xyz please' },
    ];
    const captured: unknown[] = [];
    moonshotInference.mockImplementation(async (msgs: ModelMessage[]) => {
      captured.push(msgs);
      return { type: 'text', content: 'ok' } satisfies ModelResponse;
    });
    const router = new ModelRouter();
    const result = await router.inference(messages, [], CONFIG);
    expect(result.content).toBe('ok');
    expect(captured).toHaveLength(1);
    expect(captured[0]).toBe(messages);
  });

  it('开关关：onStream 引用原样透传（无包装）', async () => {
    const onStream: StreamCallback = () => undefined;
    let capturedStream: StreamCallback | undefined;
    moonshotInference.mockImplementation(async (_msgs, _tools, _cfg, stream?: StreamCallback) => {
      capturedStream = stream;
      return { type: 'text', content: 'ok' } satisfies ModelResponse;
    });
    const router = new ModelRouter();
    await router.inference([{ role: 'user', content: 'hi' }], [], CONFIG, onStream);
    expect(capturedStream).toBe(onStream);
  });

  it('开关开：provider 只见占位符，上层拿到还原后的回包', async () => {
    maskOn();
    const secret = 'sk-Abc123defGHI789xyz';
    const value = 'Abc123defGHI789xyz';
    const messages: ModelMessage[] = [{ role: 'user', content: `here is ${secret} review it` }];
    moonshotInference.mockImplementation(async (msgs: ModelMessage[]) => {
      const text = msgs[0].content as string;
      expect(text).not.toContain(secret);
      const placeholder = text.match(PLACEHOLDER_RE)![0];
      return { type: 'text', content: `got ${placeholder} thanks` } satisfies ModelResponse;
    });
    const router = new ModelRouter();
    const result = await router.inference(messages, [], CONFIG);
    // 占位符只替换值（sk- 前缀留在请求里），回包里也只还原出值
    expect(result.content).toBe(`got ${value} thanks`);
  });

  it('fail-closed：掩码抛错 → provider 一次都没被调，错误可读且指向设置', async () => {
    maskOn();
    // 消息字段（content/toolCallText）在掩码前就被路径决策/缓存键读取，坏 getter 红的
    // 不是掩码；这里直接让掩码入口抛真模块同款错误，验证 router 不吞、不降级明文。
    applyMaskMock.mockImplementation(() => {
      throw new Error('Outbound secret masking failed; the request was not sent. You can turn off "Mask secrets before sending to the model vendor" in Settings > Privacy. (code: OUTBOUND_SECRET_MASK_FAILED)');
    });
    moonshotInference.mockResolvedValue({ type: 'text', content: 'ok' });
    const router = new ModelRouter();
    await expect(router.inference([{ role: 'user', content: 'sk-Abc123defGHI789xyz' }], [], CONFIG))
      .rejects.toThrow(/OUTBOUND_SECRET_MASK_FAILED/);
    await expect(router.inference([{ role: 'user', content: 'sk-Abc123defGHI789xyz' }], [], CONFIG))
      .rejects.toThrow(/Settings > Privacy/);
    expect(moonshotInference).not.toHaveBeenCalled();
    applyMaskMock.mockReset();
  });

  it('流式：劈成两半的占位符还原后下发，complete 收尾', async () => {
    maskOn();
    const value = 'Abc123defGHI789xyz';
    const messages: ModelMessage[] = [{ role: 'user', content: `key sk-${value}` }];
    moonshotInference.mockImplementation(async (msgs: ModelMessage[], _tools, _cfg, onStream?: StreamCallback) => {
      const placeholder = (msgs[0].content as string).match(PLACEHOLDER_RE)![0];
      const mid = Math.floor(placeholder.length / 2);
      await onStream?.({ type: 'text', content: `you typed ${placeholder.slice(0, mid)}` });
      await onStream?.({ type: 'text', content: `${placeholder.slice(mid)} right?` });
      await onStream?.({ type: 'complete', finishReason: 'stop' });
      return { type: 'text', content: `you typed ${value} right?` } satisfies ModelResponse;
    });
    const seen: StreamChunk[] = [];
    const onStream: StreamCallback = (chunk) => {
      if (typeof chunk !== 'string') seen.push(chunk);
    };
    const router = new ModelRouter();
    const result = await router.inference(messages, [], CONFIG, onStream);
    const text = seen
      .filter((chunk) => chunk.type === 'text')
      .map((chunk) => chunk.content ?? '')
      .join('');
    expect(text).toBe(`you typed ${value} right?`);
    expect(seen[seen.length - 1].type).toBe('complete');
    expect(result.content).toBe(`you typed ${value} right?`);
  });

  it('回放的 assistant 消息（thinking / content / tool calls）与工具结果：还原后落库的原值再次出云时，provider 只收到占位符', async () => {
    maskOn();
    const token = 'hT7xQ2mVb9Lc4Rd6Ws8Yp3Zn5K';
    const email = 'ops@acme-corp.io';
    const BEARER_PH = /\{\{SECRET_BEARER_TOKEN_[0-9a-f]{8}\}\}/;
    const EMAIL_PH = /\{\{SECRET_EMAIL_[0-9a-f]{8}\}\}/;
    const userText = `deploy curl -H 'Authorization: Bearer ${token}' contact ${email}`;
    const cmdWith = (bearer: string): string => `echo "checking ${bearer}" ; curl -I -H 'Authorization: Bearer ${bearer}' https://api.acme-corp.io/v1/items`;
    const replyWith = (bearer: string, mail: string) => ({
      content: `The literal token is ${bearer}; header Authorization: Bearer ${bearer} ends here.`,
      thinking: `The header is Authorization: Bearer ${bearer}; the token ${bearer} may be expired; contact ${mail}.`,
    });

    // 第一轮：厂商只见占位符；回包的 thinking / content / 工具参数（契约形态：参数是对象）带着占位符
    // （含规则形态之外的裸写）→ router 还原成用户原值交给上层（随后落库）
    let vendorBearer = '';
    let vendorEmail = '';
    moonshotInference.mockImplementation(async (msgs: ModelMessage[]) => {
      const text = msgs[0].content as string;
      expect(text).not.toContain(token);
      expect(text).not.toContain(email);
      vendorBearer = text.match(BEARER_PH)![0];
      vendorEmail = text.match(EMAIL_PH)![0];
      return {
        type: 'tool_use',
        ...replyWith(vendorBearer, vendorEmail),
        toolCalls: [{ id: 'c1', name: 'bash', arguments: { cmd: cmdWith(vendorBearer) } }],
      } satisfies ModelResponse;
    });
    const router = new ModelRouter();
    const first = await router.inference([{ role: 'user', content: userText }], [], CONFIG);
    const { content, thinking, toolCalls } = first;
    if (!content || !thinking || !toolCalls) throw new Error('第一轮回包缺少 content / thinking / toolCalls');
    expect(thinking).toBe(replyWith(token, email).thinking);
    expect(content).toBe(replyWith(token, email).content);
    expect(toolCalls[0].arguments).toEqual({ cmd: cmdWith(token) });

    // 第二轮：还原后的 assistant 消息（thinking + content + tool calls）与带着原值的工具结果随历史回放
    // （出云消息的工具参数是 JSON 字符串，与 buildModelMessages 的产物同形）
    const history: ModelMessage[] = [
      { role: 'user', content: userText },
      { role: 'assistant', content, thinking, toolCalls: [{ id: 'c1', name: 'bash', arguments: JSON.stringify(toolCalls[0].arguments) }] },
      { role: 'tool', toolCallId: 'c1', content: `HTTP/1.1 401 Unauthorized; the server saw ${token}` },
    ];
    const snapshot = JSON.stringify(history);
    let providerSaw: ModelMessage[] | undefined;
    moonshotInference.mockImplementation(async (msgs: ModelMessage[]) => {
      providerSaw = msgs;
      return { type: 'text', content: 'rotate the token' } satisfies ModelResponse;
    });
    const second = await router.inference(history, [], CONFIG);
    expect(second.content).toBe('rotate the token');
    const assistant = providerSaw![1];
    // 与第一轮厂商收到的占位符逐字节相同（裸值也换回了同一个占位符）
    expect(assistant.thinking).toBe(replyWith(vendorBearer, vendorEmail).thinking);
    expect(assistant.content).toBe(replyWith(vendorBearer, vendorEmail).content);
    expect(assistant.toolCalls![0].arguments).toBe(JSON.stringify({ cmd: cmdWith(vendorBearer) }));
    expect(providerSaw![2].content).toBe(`HTTP/1.1 401 Unauthorized; the server saw ${vendorBearer}`);
    expect(JSON.stringify(providerSaw)).not.toContain(token);
    expect(JSON.stringify(providerSaw)).not.toContain(email);
    // 入参（库里读出来的原值）不被改
    expect(JSON.stringify(history)).toBe(snapshot);
  });

  it('来历不明的回放 thinking（重启前落库 / 本进程没还原过）：provider 收到空 thinking，裸写的原值不外发', async () => {
    maskOn();
    const token = 'qW8eR3tY6uI1oP4aS7dF0gH2jK';
    let providerSaw: ModelMessage[] | undefined;
    moonshotInference.mockImplementation(async (msgs: ModelMessage[]) => {
      providerSaw = msgs;
      return { type: 'text', content: 'ok' } satisfies ModelResponse;
    });
    const history: ModelMessage[] = [
      { role: 'user', content: 'check the deploy' },
      {
        role: 'assistant',
        content: '',
        thinking: `the literal ${token} is what the server saw`,
        toolCalls: [{ id: 'c1', name: 'bash', arguments: '{"cmd":"echo hi"}' }],
      },
      { role: 'tool', toolCallId: 'c1', content: 'hi' },
    ];
    await new ModelRouter().inference(history, [], CONFIG);
    expect(providerSaw![1].thinking).toBe('');
    expect(JSON.stringify(providerSaw)).not.toContain(token);
  });
});
