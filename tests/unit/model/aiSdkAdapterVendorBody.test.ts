/**
 * Regression test for the 2026-06-11 mimo dogfood bug: xiaomi/moonshot vendor
 * `transformRequestBody` was defined but never applied (createOpenAICompatible
 * ignores the non-standard field and makeAiSdkFetch didn't consume it), so
 * mimo's thinking:{type:'disabled'} was never sent → thinking defaulted ON →
 * runaway reasoning (313s, 0 content, finish=length) on contract-sized prompts.
 *
 * This locks the vendor-quirk CONTENT. The wiring (fetch applies the transform)
 * is covered end-to-end by the live acceptance run.
 */

import { describe, it, expect } from 'vitest';
import { buildVendorCompatSettings } from '../../../src/host/model/adapters/aiSdkAdapter';
import { convertToOpenAIMessages, convertToTextOnlyMessages } from '../../../src/host/model/providers/shared';
import type { ModelMessage } from '../../../src/host/model/types';
import type { ModelConfig } from '../../../src/shared/contract/model';

const xiaomi = (over: Partial<ModelConfig> = {}): ModelConfig =>
  ({ provider: 'xiaomi', model: 'mimo-v2.5-pro', apiKey: 'k', ...over }) as ModelConfig;

const deepseek = (over: Partial<ModelConfig> = {}): ModelConfig =>
  ({ provider: 'deepseek', model: 'deepseek-reasoner', apiKey: 'k', ...over }) as ModelConfig;

describe('buildVendorCompatSettings — deepseek reasoning_effort（QE-01：默认引擎此前无此映射）', () => {
  it('config.reasoningEffort 存在 → 注入 body.reasoning_effort', () => {
    const settings = buildVendorCompatSettings(deepseek({ reasoningEffort: 'low' } as Partial<ModelConfig>));
    expect(settings.transformRequestBody).toBeTypeOf('function');
    const body = settings.transformRequestBody!({ model: 'deepseek-reasoner', messages: [] });
    expect(body.reasoning_effort).toBe('low');
  });

  it('无 reasoningEffort 时不注入 reasoning_effort，但仍按矩阵补历史 reasoning_content', () => {
    const settings = buildVendorCompatSettings(deepseek());
    const body = settings.transformRequestBody!({
      model: 'deepseek-reasoner',
      messages: [{ role: 'assistant', content: 'history' }],
    });
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body.messages).toEqual([{ role: 'assistant', content: 'history', reasoning_content: '' }]);
  });
});

describe('buildVendorCompatSettings — ADR-068 刀 2 B1 续接 prefix 注入（prefix-param 档 deepseek）', () => {
  it('末条 assistant（B1 续接请求独有形状）→ 注入 prefix:true，且 reasoning_content 补齐覆盖 prefix 消息', () => {
    const settings = buildVendorCompatSettings(deepseek());
    const body = settings.transformRequestBody!({
      model: 'deepseek-chat',
      messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: 'partial' },
      ],
    });
    expect(body.prefix).toBe(true);
    // DeepSeek 要求所有 assistant 消息回传 reasoning_content——prefix 消息不例外
    expect(body.messages).toEqual([
      { role: 'user', content: 'x' },
      { role: 'assistant', content: 'partial', reasoning_content: '' },
    ]);
  });

  it('末条 user（正常请求）→ 不注入 prefix（双保险：参数不泄漏进正常请求）', () => {
    const settings = buildVendorCompatSettings(deepseek());
    const body = settings.transformRequestBody!({
      messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: 'h' },
        { role: 'user', content: 'y' },
      ],
    });
    expect(body).not.toHaveProperty('prefix');
    // 历史补齐照常（档位行为不受 prefix 检测影响）
    expect((body.messages as unknown[])[1]).toMatchObject({ reasoning_content: '' });
  });

  it('trailing-assistant 档（openrouter）与 unknown 档（xiaomi）无 prefix 参数注入——该档只拼消息', () => {
    // openrouter 走 @openrouter/ai-sdk-provider，不经 buildVendorCompatSettings 的 transform
    expect(buildVendorCompatSettings({ provider: 'openrouter', model: 'x' } as ModelConfig).transformRequestBody)
      .toBeUndefined();
    // xiaomi（unknown 档）transform 只管 thinking/采样：末条 assistant 也不注入 prefix
    const body = buildVendorCompatSettings(xiaomi()).transformRequestBody!({
      messages: [{ role: 'assistant', content: 'partial' }],
    });
    expect(body).not.toHaveProperty('prefix');
  });
});

describe('buildVendorCompatSettings — xiaomi/mimo thinking control', () => {
  it('disables thinking by default (no reasoningEffort / no thinkingBudget)', () => {
    const settings = buildVendorCompatSettings(xiaomi());
    expect(settings.transformRequestBody).toBeTypeOf('function');
    const body = settings.transformRequestBody!({ model: 'mimo-v2.5-pro', messages: [] });
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('enables thinking when reasoningEffort is high', () => {
    const settings = buildVendorCompatSettings(xiaomi({ reasoningEffort: 'high' } as Partial<ModelConfig>));
    const body = settings.transformRequestBody!({ messages: [] });
    expect(body.thinking).toEqual({ type: 'enabled' });
  });

  it('enables thinking when thinkingBudget > 0', () => {
    const settings = buildVendorCompatSettings(xiaomi({ thinkingBudget: 2048 } as Partial<ModelConfig>));
    const body = settings.transformRequestBody!({ messages: [] });
    expect(body.thinking).toEqual({ type: 'enabled' });
  });

  it('renames max_tokens → max_completion_tokens (mimo API quirk) without clobbering an existing one', () => {
    const settings = buildVendorCompatSettings(xiaomi());
    const renamed = settings.transformRequestBody!({ messages: [], max_tokens: 8000 });
    expect(renamed.max_completion_tokens).toBe(8000);
    expect(renamed.max_tokens).toBeUndefined();

    const kept = settings.transformRequestBody!({ messages: [], max_tokens: 8000, max_completion_tokens: 4000 });
    expect(kept.max_completion_tokens).toBe(4000); // existing wins, not overwritten
  });

  it('applies mimo official sampling defaults but lets caller values win', () => {
    const settings = buildVendorCompatSettings(xiaomi());
    const dflt = settings.transformRequestBody!({ messages: [] });
    expect(dflt.temperature).toBe(1.0);
    expect(dflt.top_p).toBe(0.95);

    const caller = settings.transformRequestBody!({ messages: [], temperature: 0.3, top_p: 0.5 });
    expect(caller.temperature).toBe(0.3);
    expect(caller.top_p).toBe(0.5);
  });

  it('moonshot also exposes a sampling transform; plain openai-compatible providers do not', () => {
    expect(buildVendorCompatSettings({ provider: 'moonshot', model: 'kimi-k2.5' } as ModelConfig).transformRequestBody).toBeTypeOf('function');
    expect(buildVendorCompatSettings({ provider: 'longcat', model: 'x' } as ModelConfig).transformRequestBody).toBeUndefined();
  });

  it('注入 enable_search 的开关来自能力矩阵，不是 provider 名硬编码', () => {
    // 矩阵把百炼搜索声明在 qwen 的 default 档（不分模型），所以任意 qwen 模型都注入。
    for (const model of ['qwen-flash', 'qwen3-coder-plus']) {
      const settings = buildVendorCompatSettings({ provider: 'qwen', model } as ModelConfig);
      expect(settings.transformRequestBody?.({ messages: [] })).toMatchObject({ enable_search: true });
    }
    // 负例：矩阵未声明 search 的 openai-compatible provider 不能被顺带打开。
    expect(buildVendorCompatSettings({ provider: 'longcat', model: 'LongCat-2.0' } as ModelConfig).transformRequestBody)
      .toBeUndefined();
  });

  // 🔴 这条必须打【AI SDK 这条路】：qwen 是 chat-completions，默认引擎下走的是
  // buildVendorCompatSettings，不是 legacy 的 qwenProvider.buildRequestBody。
  // 只在 provider 类上验开关 = 验了一条用户走不到的路（本仓 08-13 连栽两次的形态）。
  it('逐轮联网搜索开关在 AI SDK 路径上真的关得掉 qwen 的 enable_search', () => {
    const cfg = { provider: 'qwen', model: 'qwen-flash' } as ModelConfig;
    const body = { messages: [] };

    // 正：显式开、以及缺省（undefined = 默认开）都要挂上
    expect(buildVendorCompatSettings(cfg, { searchEnabled: true }).transformRequestBody?.(body))
      .toMatchObject({ enable_search: true });
    expect(buildVendorCompatSettings(cfg, {}).transformRequestBody?.(body))
      .toMatchObject({ enable_search: true });

    // 负：这一轮关了联网，矩阵声明让位——连 transform 都不该存在
    expect(buildVendorCompatSettings(cfg, { searchEnabled: false }).transformRequestBody)
      .toBeUndefined();
  });
});

describe('buildVendorCompatSettings — glm-5.3 默认引擎低推理白名单', () => {
  const apply = (provider: string, model: string, body: Record<string, unknown>) => {
    const settings = buildVendorCompatSettings({ provider, model, apiKey: 'k' } as ModelConfig);
    return settings.transformRequestBody ? settings.transformRequestBody(body) : body;
  };

  it('zhipu + glm-5.3 注入 reasoning_effort:low，其余字段保留', () => {
    const input = { model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }], temperature: 0.2 };
    const body = apply('zhipu', 'glm-5.3', input);
    expect(body.reasoning_effort).toBe('low');
    expect(body.model).toBe('glm-5.3');
    expect(body.messages).toEqual(input.messages);
    expect(body.temperature).toBe(0.2);
  });

  it('custom-* + glm-5.3 同样注入 low（FB-2070）', () => {
    const input = { model: 'glm-5.3', messages: [] };
    const body = apply('custom-xxx', 'glm-5.3', input);
    expect(body.reasoning_effort).toBe('low');
    expect(body.model).toBe(input.model);
    expect(body.messages).toEqual(input.messages);
  });

  it('滑块已经写上的其它档位不转发，白名单一律改成 low', () => {
    const body = apply('zhipu', 'glm-5.3', { model: 'glm-5.3', messages: [], reasoning_effort: 'high' });
    expect(body.reasoning_effort).toBe('low');
  });

  it.each([
    ['zhipu', 'glm-5.3-flash'],
    ['zhipu', 'glm-5'],
    ['custom-tokenrhythm', 'chat-model'],
  ])('%s + %s 不注入 reasoning_effort，请求体与输入深相等', (provider, model) => {
    const input = { model, messages: [{ role: 'user', content: 'hi' }], temperature: 0.2 };
    const body = apply(provider, model, input);
    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).toEqual(input);
  });

  it('与 deepseek 的 effort / prefix / reasoning_content 组合：白名单模型仍是 low，prefix 照旧', () => {
    const settings = buildVendorCompatSettings(deepseek({ model: 'glm-5.3', reasoningEffort: 'high' }));
    const body = settings.transformRequestBody!({
      model: 'glm-5.3',
      messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: 'partial' },
      ],
    });
    expect(body.reasoning_effort).toBe('low');
    expect(body.prefix).toBe(true);
    expect(body.messages).toEqual([
      { role: 'user', content: 'x' },
      { role: 'assistant', content: 'partial', reasoning_content: '' },
    ]);
  });

  it('与 qwen enable_search 组合：搜索开关还在，白名单再补 low', () => {
    const body = buildVendorCompatSettings({ provider: 'qwen', model: 'glm-5.3' } as ModelConfig)
      .transformRequestBody?.({ messages: [] });
    expect(body).toMatchObject({ enable_search: true, reasoning_effort: 'low' });
  });
});

describe('buildVendorCompatSettings — neohorse-1.6-flash', () => {
  const model = 'neohorse-1.6-flash';

  it('keeps separate system messages as sent (the relay accepts them)', () => {
    const messages = [
      { role: 'system', content: 'root system prompt' },
      { role: 'system', content: 'surface state update' },
      { role: 'user', content: 'hello' },
    ];
    const body = buildVendorCompatSettings(xiaomi({ model })).transformRequestBody!({ model, messages });
    expect(body.messages).toBe(messages);
  });

  it('turns an explicit thinking Off into reasoning_effort none', () => {
    const body = buildVendorCompatSettings(xiaomi({ model, thinkingEnabled: false }))
      .transformRequestBody!({ model, messages: [], max_tokens: 768 });
    expect(body).toMatchObject({ reasoning_effort: 'none', thinking: { type: 'disabled' }, max_completion_tokens: 768 });
    expect(body).not.toHaveProperty('max_tokens');
  });
});

describe('buildVendorCompatSettings — neohorse-1.5-flash-preview singleSystemMessage wire collapsing', () => {
  it('collapses post-takeover multi-system chat-completions messages into a single leading system message', () => {
    const settings = buildVendorCompatSettings(xiaomi({
      model: 'neohorse-1.5-flash-preview',
      reasoningEffort: 'high',
    } as Partial<ModelConfig>));
    const nonSystemTail = [
      { role: 'user', content: 'open local vault page' },
      { role: 'user', content: 'delegated takeover order' },
      {
        role: 'assistant',
        content: '页面跳到了登录页，标题显示「需要登录」。按你的要求，我直接把浏览器交给你接管。',
        tool_calls: [{ id: 'call_wait', type: 'function', function: { name: 'Browser', arguments: '{"action":"wait_for_user"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_wait', content: 'The user says they finished.' },
      { role: 'user', content: '<system-reminder>\ndynamic tail\n</system-reminder>' },
    ];
    const body = settings.transformRequestBody!({
      model: 'neohorse-1.5-flash-preview',
      messages: [
        { role: 'system', content: 'root system prompt' },
        { role: 'system', content: 'surface state update' },
        { role: 'system', content: 'P2 checkpoint nudge' },
        ...nonSystemTail,
      ],
    });

    expect(body.messages).toEqual([
      {
        role: 'system',
        content: 'root system prompt\n\nsurface state update\n\nP2 checkpoint nudge',
      },
      ...nonSystemTail,
    ]);
  });

  it('collapses create-role system messages after the user turn on the AI SDK wire', () => {
    const model = 'neohorse-1.5-flash-preview';
    const settings = buildVendorCompatSettings(xiaomi({ model }));
    const request = '帮我建一个每天早上看日历、告诉我今天安排的专家';
    const body = settings.transformRequestBody!({
      model,
      messages: [
        { role: 'system', content: 'root prompt' },
        { role: 'user', content: request },
        { role: 'system', content: 'create-role skill block' },
        { role: 'system', content: 'strict-toolset notice' },
      ],
    });

    expect(body.messages).toEqual([
      { role: 'system', content: 'root prompt\n\ncreate-role skill block\n\nstrict-toolset notice' },
      { role: 'user', content: request },
    ]);
  });

  it('preserves multiple system messages for the same model on other providers', () => {
    for (const provider of ['openai', 'custom', 'custom-tokenrhythm', 'custom-relay-slot']) {
      const model = 'neohorse-1.5-flash-preview';
      const settings = buildVendorCompatSettings({ provider, model, apiKey: 'k' } as ModelConfig);
      const messages = [
        { role: 'system', content: 'root system prompt' },
        { role: 'system', content: 'recent conversations summary' },
        { role: 'user', content: 'hello' },
      ];
      const body = { model, messages };
      const result = settings.transformRequestBody ? settings.transformRequestBody(body) : body;
      expect(result.messages, provider).toBe(messages);
    }
  });

  it('leaves single-system neohorse requests and multi-system mimo-v2.5-pro requests unchanged', () => {
    const singleMessages = [
      { role: 'system', content: 'root system prompt' },
      { role: 'user', content: 'hello' },
    ];
    const neohorseBody = buildVendorCompatSettings(xiaomi({ model: 'neohorse-1.5-flash-preview' }))
      .transformRequestBody!({ messages: singleMessages });
    expect(neohorseBody.messages).toBe(singleMessages);

    const mimoMessages = [
      { role: 'system', content: 'root system prompt' },
      { role: 'system', content: 'extra system note' },
      { role: 'user', content: 'hello' },
    ];
    const mimoBody = buildVendorCompatSettings(xiaomi({ model: 'mimo-v2.5-pro' }))
      .transformRequestBody!({ messages: mimoMessages });
    expect(mimoBody.messages).toBe(mimoMessages);
  });

  it('collapses interleaved system messages on legacy OpenAI message converters when singleSystemMessage is enabled', () => {
    const history: ModelMessage[] = [
      { role: 'system', content: 'root system prompt' },
      { role: 'user', content: 'open vault' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_wait', name: 'Browser', arguments: '{"action":"wait_for_user"}' }],
      },
      { role: 'system', content: 'surface state update' },
      { role: 'tool', toolCallId: 'call_wait', content: 'done' },
      { role: 'system', content: 'P2 checkpoint nudge' },
      { role: 'system', content: 'dynamic tail', transient: true },
    ];

    const converted = convertToOpenAIMessages(history, { thinkingMode: true, singleSystemMessage: true });
    expect(converted.filter((m) => m.role === 'system')).toEqual([
      {
        role: 'system',
        content: 'root system prompt\n\nsurface state update\n\nP2 checkpoint nudge',
      },
    ]);
    expect(converted.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);

    const textOnly = convertToTextOnlyMessages(history, { singleSystemMessage: true });
    expect(textOnly.filter((m) => m.role === 'system')).toEqual([
      {
        role: 'system',
        content: 'root system prompt\n\nsurface state update\n\nP2 checkpoint nudge',
      },
    ]);
  });
});
