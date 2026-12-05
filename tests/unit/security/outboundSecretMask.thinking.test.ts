// ============================================================================
// OutboundSecretMask × thinking 字符串字段（N-FIX-OUTBOUND-MASK-THINKING-PLACEHOLDER-SHOWN）
// 回包方向：ModelResponse.thinking（非流式）与流式 reasoning 分片里的占位符还原成原值——
// 落库与展示用的都是用户原值。出云方向：还原后的 thinking 随历史回放（legacy 引擎的
// reasoning_content）前，规则形态的密钥换成占位符，裸值按本进程的反查表换回同一个占位符。
// 全部经生产入口 applyOutboundSecretMask（回执用例另读 getOutboundMaskRecords）。
// 已知原值反查作用于所有出云文本（正文 / 工具参数 / 各角色消息）：还原过的文本会随历史与
// 后续建议、归档判断的提示词再次出云，规则认不出模型裸写的值。
// ============================================================================
import { beforeEach, describe, expect, it, vi } from 'vitest';

const maskSettingsState = vi.hoisted(() => ({ settings: {} as Record<string, unknown> | undefined }));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => maskSettingsState.settings }),
}));

import { applyOutboundSecretMask } from '../../../src/host/security/outboundSecretMask';
import { getOutboundMaskRecords } from '../../../src/host/security/outboundSecretMaskRecorder';
import type { ModelMessage, StreamChunk } from '../../../src/host/model/types';

const PLACEHOLDER_RE = /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/;

function maskOn(): void {
  maskSettingsState.settings = { privacy: { outboundSecretMask: true } };
}

/** 开关开的空掩码会话（供还原断言用）。 */
function session(): NonNullable<ReturnType<typeof applyOutboundSecretMask>> {
  maskOn();
  const s = applyOutboundSecretMask([{ role: 'user', content: 'x' }]);
  if (!s) throw new Error('mask session missing');
  return s;
}

/**
 * 模拟「本进程回包还原后落库」：回放的 thinking 只有经过 restore() 才是本进程认得的来历
 * （生产里 response.thinking 原样入库，随历史回放）。
 */
function persisted(thinking: string): string {
  const out = session().restore({ type: 'thinking', content: '', thinking }).thinking;
  if (out === undefined) throw new Error('restore dropped thinking');
  return out;
}

/** 掩一段文本，返回掩后的文本与占位符。 */
function maskOne(text: string): { masked: string; placeholder: string } {
  maskOn();
  const s = applyOutboundSecretMask([{ role: 'user', content: text }]);
  if (!s) throw new Error('mask session missing (setting on)');
  const masked = s.messages[0].content;
  if (typeof masked !== 'string') throw new Error('content should stay a string');
  const found = masked.match(PLACEHOLDER_RE);
  if (!found) throw new Error(`no placeholder in: ${masked}`);
  return { masked, placeholder: found[0] };
}

/** 收集流回调下发内容的测试替身。 */
function collector(): { chunks: Array<string | StreamChunk>; onStream: (chunk: string | StreamChunk) => void } {
  const chunks: Array<string | StreamChunk> = [];
  return { chunks, onStream: (chunk) => { chunks.push(chunk); } };
}

function joinedText(chunks: Array<string | StreamChunk>): string {
  return chunks
    .filter((chunk): chunk is StreamChunk => typeof chunk !== 'string' && chunk.type === 'text')
    .map((chunk) => chunk.content ?? '')
    .join('');
}

function reasoningChunks(chunks: Array<string | StreamChunk>): string[] {
  return chunks
    .filter((chunk): chunk is StreamChunk => typeof chunk !== 'string' && chunk.type === 'reasoning')
    .map((chunk) => chunk.content ?? '');
}

function chunkTypes(chunks: Array<string | StreamChunk>): string[] {
  return chunks.map((chunk) => (typeof chunk === 'string' ? 'string' : chunk.type));
}

describe('outboundSecretMask thinking：回包还原、回放再掩码', () => {
  beforeEach(maskOn);

  // 假值：27 位含数字的令牌、非保留域名的邮箱。
  const TOKEN = 'hT7xQ2mVb9Lc4Rd6Ws8Yp3Zn5K';
  const EMAIL = 'ops@acme-corp.io';
  const BEARER_PH = /\{\{SECRET_BEARER_TOKEN_[0-9a-f]{8}\}\}/;
  const EMAIL_PH = /\{\{SECRET_EMAIL_[0-9a-f]{8}\}\}/;

  /** 掩一句带令牌 + 邮箱的用户原话，返回厂商视角的两个占位符。 */
  function maskSecrets(): { bearer: string; email: string } {
    const masked = applyOutboundSecretMask([
      { role: 'user', content: `curl -H 'Authorization: Bearer ${TOKEN}' and contact ${EMAIL}` },
    ])!.messages[0].content as string;
    expect(masked).not.toContain(TOKEN);
    expect(masked).not.toContain(EMAIL);
    const bearer = masked.match(BEARER_PH)?.[0];
    const email = masked.match(EMAIL_PH)?.[0];
    if (!bearer || !email) throw new Error(`placeholders missing in: ${masked}`);
    return { bearer, email };
  }

  it('5a 非流式：thinking 里的占位符还原成原值；responsesOutput 同引用、字节不变', async () => {
    const { bearer, email } = maskSecrets();
    const responsesOutput = [{ type: 'reasoning', summary: [{ type: 'summary_text', text: `Bearer ${bearer}` }] }];
    const before = JSON.stringify(responsesOutput);
    const restored = session().restore({
      type: 'thinking',
      content: '',
      thinking: `The header is Authorization: Bearer ${bearer}; the contact is ${email}.`,
      responsesOutput,
    });
    expect(restored.thinking).toBe(`The header is Authorization: Bearer ${TOKEN}; the contact is ${EMAIL}.`);
    expect(restored.responsesOutput).toBe(responsesOutput);
    expect(JSON.stringify(restored.responsesOutput)).toBe(before);
  });

  it("5b 流式：Bearer {{SECRET_BEA + RER_TOKEN_<hex>}} ok 缓冲后整值还原，不下发 {{SECRET_", async () => {
    const { bearer } = maskSecrets();
    expect(bearer.slice(0, 12)).toBe('{{SECRET_BEA');
    expect(bearer.slice(12)).toMatch(/^RER_TOKEN_[0-9a-f]{8}\}\}$/);
    const sink = collector();
    const wrapped = applyOutboundSecretMask([{ role: 'user', content: 'x' }], sink.onStream)!;
    await wrapped.onStream?.({ type: 'reasoning', content: `Bearer ${bearer.slice(0, 12)}` });
    // 第一片只发安全前缀，疑似占位符的尾巴扣住
    expect(reasoningChunks(sink.chunks)).toEqual(['Bearer ']);
    await wrapped.onStream?.({ type: 'reasoning', content: `${bearer.slice(12)} ok` });
    await wrapped.onStream?.({ type: 'complete', finishReason: 'stop' });
    expect(reasoningChunks(sink.chunks).join('')).toBe(`Bearer ${TOKEN} ok`);
    expect(chunkTypes(sink.chunks)).toEqual(['reasoning', 'reasoning', 'complete']);
    expect(JSON.stringify(sink.chunks)).not.toContain('{{SECRET_');
  });

  it('5b 流式：占位符劈成 3 个 reasoning 分片同样整值还原', async () => {
    const { bearer } = maskSecrets();
    const sink = collector();
    const wrapped = applyOutboundSecretMask([{ role: 'user', content: 'x' }], sink.onStream)!;
    const third = Math.ceil(bearer.length / 3);
    for (const piece of [bearer.slice(0, third), bearer.slice(third, 2 * third), bearer.slice(2 * third)]) {
      await wrapped.onStream?.({ type: 'reasoning', content: piece });
    }
    await wrapped.onStream?.({ type: 'complete', finishReason: 'stop' });
    expect(reasoningChunks(sink.chunks).join('')).toBe(TOKEN);
    expect(JSON.stringify(sink.chunks)).not.toContain('{{SECRET_');
  });

  it('5b 流式：疑似未完占位符的 reasoning 尾巴在下一条 text 前冲刷，收尾的尾巴在 complete 冲刷', async () => {
    const sink = collector();
    const wrapped = applyOutboundSecretMask([{ role: 'user', content: 'x' }], sink.onStream)!;
    await wrapped.onStream?.({ type: 'reasoning', content: 'step 1 done, header {{SEC' });
    await wrapped.onStream?.({ type: 'text', content: 'the answer' });
    await wrapped.onStream?.({ type: 'reasoning', content: 'step 2 {{SECRET_X' });
    await wrapped.onStream?.({ type: 'complete', finishReason: 'stop' });
    // reasoning 尾巴先于 text 下发（思考在前）；complete 前的尾巴原样冲刷
    expect(chunkTypes(sink.chunks)).toEqual(['reasoning', 'reasoning', 'text', 'reasoning', 'reasoning', 'complete']);
    expect(reasoningChunks(sink.chunks)).toEqual(['step 1 done, header ', '{{SEC', 'step 2 ', '{{SECRET_X']);
    expect(joinedText(sink.chunks)).toBe('the answer');
  });

  it.each(['tool_call_start', 'tool_call_delta', 'error', 'stream_break'] as const)(
    '5b 流式：reasoning 尾巴在 %s 之前冲刷',
    async (type) => {
      const sink = collector();
      const wrapped = applyOutboundSecretMask([{ role: 'user', content: 'x' }], sink.onStream)!;
      await wrapped.onStream?.({ type: 'reasoning', content: 'tail {{SEC' });
      const chunk: StreamChunk = type === 'tool_call_start'
        ? { type, toolCall: { index: 0, id: 'c1', name: 'bash' } }
        : type === 'tool_call_delta'
          ? { type, toolCall: { index: 0, argumentsDelta: '{"a":1}' } }
          : { type, error: 'boom' };
      await wrapped.onStream?.(chunk);
      expect(chunkTypes(sink.chunks)).toEqual(['reasoning', 'reasoning', type]);
      expect(reasoningChunks(sink.chunks)).toEqual(['tail ', '{{SEC']);
    },
  );

  it('5b 流式：usage / token_estimate / reconnecting 直通且不冲刷尾巴，续接后同一通道接着拼', async () => {
    const { bearer } = maskSecrets();
    const sink = collector();
    const wrapped = applyOutboundSecretMask([{ role: 'user', content: 'x' }], sink.onStream)!;
    await wrapped.onStream?.({ type: 'reasoning', content: `Bearer ${bearer.slice(0, 12)}` });
    await wrapped.onStream?.({ type: 'token_estimate', inputTokens: 0, outputTokens: 3 });
    await wrapped.onStream?.({ type: 'reconnecting', attempt: 1, maxReconnects: 2, segment: 'b1' });
    await wrapped.onStream?.({ type: 'usage', inputTokens: 10, outputTokens: 5 });
    expect(chunkTypes(sink.chunks)).toEqual(['reasoning', 'token_estimate', 'reconnecting', 'usage']);
    expect(reasoningChunks(sink.chunks)).toEqual(['Bearer ']);
    await wrapped.onStream?.({ type: 'reasoning', content: bearer.slice(12) });
    await wrapped.onStream?.({ type: 'complete', finishReason: 'stop' });
    expect(reasoningChunks(sink.chunks).join('')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(sink.chunks)).not.toContain('{{SECRET_');
  });

  it('出云方向：thinking 里的密钥换成占位符、入参不被改；没有可掩内容的 thinking 保持同引用', async () => {
    const { bearer } = maskSecrets();
    const messages: ModelMessage[] = [
      { role: 'assistant', content: '', thinking: persisted('Plain reasoning about a 401.') },
      { role: 'assistant', content: '', thinking: persisted(`Authorization: Bearer ${TOKEN}`), toolCallText: 'token here' },
    ];
    const snapshot = JSON.stringify(messages);
    const masked = applyOutboundSecretMask(messages)!.messages;
    expect(masked[0]).toBe(messages[0]);
    expect(masked[1].thinking).toBe(`Authorization: Bearer ${bearer}`);
    expect(JSON.stringify(messages)).toBe(snapshot);
  });

  it('5c 往返：还原后的 thinking（含裸值）再次出云时换回同一个占位符，不含原值', async () => {
    const first = applyOutboundSecretMask([
      { role: 'user', content: `curl -H 'Authorization: Bearer ${TOKEN}' and contact ${EMAIL}` },
    ])!;
    const bearer = (first.messages[0].content as string).match(BEARER_PH)![0];
    const email = (first.messages[0].content as string).match(EMAIL_PH)![0];
    // 厂商回包的 thinking 只见过占位符 → restore() 还原成用户原值（随后落库）
    const restored = first.restore({
      type: 'thinking',
      content: '',
      thinking: `The token is ${bearer} and the contact is ${email}; also Authorization: Bearer ${bearer}`,
    });
    expect(restored.thinking).toBe(
      `The token is ${TOKEN} and the contact is ${EMAIL}; also Authorization: Bearer ${TOKEN}`,
    );
    // 下一轮：还原后的 thinking 作为历史 assistant 消息（带 tool calls）回放
    const history: ModelMessage[] = [
      { role: 'user', content: `curl -H 'Authorization: Bearer ${TOKEN}' and contact ${EMAIL}` },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c1', name: 'bash', arguments: '{"cmd":"curl -I https://api.acme-corp.io/v1/items"}' }],
        thinking: restored.thinking,
      },
    ];
    const snapshot = JSON.stringify(history);
    const again = applyOutboundSecretMask(history)!.messages;
    expect(JSON.stringify(history)).toBe(snapshot);
    const replay = again[1].thinking as string;
    // 裸值与带 Bearer 前缀的值换回的都是第一轮厂商收到的那个占位符
    expect(replay).toBe(`The token is ${bearer} and the contact is ${email}; also Authorization: Bearer ${bearer}`);
    expect(replay).not.toContain(TOKEN);
    expect(replay).not.toContain(EMAIL);
    expect(JSON.stringify(again)).not.toContain(TOKEN);
    expect(JSON.stringify(again)).not.toContain(EMAIL);
  });

  it('KEY=值 形态的 thinking 换回的是单层占位符，不会被规则再掩成嵌套占位符', async () => {
    // env-secret 规则的值字符集含 `{` 不含 `}`：`KEY={{SECRET_…}}` 再过一遍规则会变成
    // `KEY={{SECRET_…}}}}` 并把半截占位符记成原值——所以 thinking 先跑规则、后反查。
    const user = applyOutboundSecretMask([{ role: 'user', content: `MY_API_KEY=${TOKEN}` }])!.messages[0].content as string;
    const env = user.match(/\{\{SECRET_ENV_SECRET_[0-9a-f]{8}\}\}/)![0];
    expect(user).toBe(`MY_API_KEY=${env}`);
    const restored = session().restore({
      type: 'thinking',
      content: '',
      thinking: `env line MY_API_KEY=${env}" / bare token ${TOKEN} / header Authorization: Bearer ${TOKEN}`,
    });
    expect(restored.thinking).toBe(`env line MY_API_KEY=${TOKEN}" / bare token ${TOKEN} / header Authorization: Bearer ${TOKEN}`);
    const replay = applyOutboundSecretMask([
      { role: 'assistant', content: '', thinking: restored.thinking },
    ])!.messages[0].thinking as string;
    const bearer = applyOutboundSecretMask([{ role: 'user', content: `Authorization: Bearer ${TOKEN}` }])!.messages[0].content as string;
    const bearerPh = bearer.match(BEARER_PH)![0];
    const placeholders = replay.match(/\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/g)!;
    expect(replay).toBe(`env line MY_API_KEY=${placeholders[0]}" / bare token ${placeholders[1]} / header Authorization: Bearer ${placeholders[2]}`);
    // 规则形态的两处换回各自规则的占位符；裸值换回它在映射里的占位符
    expect(placeholders[0]).toBe(env);
    expect(placeholders[2]).toBe(bearerPh);
    expect([env, bearerPh]).toContain(placeholders[1]);
    expect(replay).not.toContain(TOKEN);
    expect(replay).not.toContain('}}}}');
    // 回包方向能原样还原（映射里没有被塞进半截占位符）
    expect(session().restore({ type: 'thinking', content: '', thinking: replay }).thinking).toBe(restored.thinking);
  });

  it('反查按值长降序：短值是长值的一部分时，长值整段换成自己的占位符', async () => {
    const long = maskOne('key sk-Abc123defGHI789xyz'); // 值 Abc123defGHI789xyz（18 位）
    const short = maskOne('MY_TOKEN=123defGHI789xyz'); // 值 123defGHI789xyz（15 位，长值的尾段）
    const out = applyOutboundSecretMask([
      { role: 'assistant', content: '', thinking: persisted('the key value is Abc123defGHI789xyz here') },
    ])!.messages[0].thinking as string;
    expect(out).toBe(`the key value is ${long.placeholder} here`);
    expect(out).not.toContain('Abc123defGHI789xyz');
    expect(out).not.toContain(short.placeholder);
  });

  it('过短的原值不做子串反查：?token=1 的值不会把推理里的普通字符换成占位符', async () => {
    const masked = applyOutboundSecretMask([{ role: 'user', content: 'go https://example.com/api?token=1 now' }])!
      .messages[0].content as string;
    expect(masked).toMatch(/^go https:\/\/example\.com\/api\?token=\{\{SECRET_URL_QUERY_TOKEN_[0-9a-f]{8}\}\} now$/);
    const out = applyOutboundSecretMask([
      { role: 'assistant', content: '', thinking: persisted('HTTP 401 means the token is wrong; retry 1 time.') },
    ])!.messages[0];
    expect(out.thinking).toBe('HTTP 401 means the token is wrong; retry 1 time.');
  });

  it('映射为空（进程重启后）：重启前落库的 thinking 来历不明，出云时置空，规则认不认得都不外发', async () => {
    // 全新模块实例 = 全新的进程随机 key、空的占位符映射、空的「本进程还原过」登记
    vi.resetModules();
    const fresh = await import('../../../src/host/security/outboundSecretMask');
    const history: ModelMessage[] = [
      { role: 'assistant', content: '', thinking: `Authorization: Bearer ${TOKEN} for ${EMAIL}` },
      // 没有规则形态上下文的裸值：规则与（空的）反查表都认不出它
      { role: 'assistant', content: '', thinking: `the literal ${TOKEN} is what the server saw` },
    ];
    const snapshot = JSON.stringify(history);
    const out = fresh.applyOutboundSecretMask(history)!.messages;
    // reasoning_content 字段仍在（空串合法），内容不外发
    expect(out[0].thinking).toBe('');
    expect(out[1].thinking).toBe('');
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(JSON.stringify(out)).not.toContain(EMAIL);
    expect(JSON.stringify(history)).toBe(snapshot);
  });

  it('本进程还原过的 thinking 才回放：裸写的值换回同一个占位符；同一串文本换个进程就置空', async () => {
    vi.resetModules();
    const fresh = await import('../../../src/host/security/outboundSecretMask');
    const first = fresh.applyOutboundSecretMask([{ role: 'user', content: `Authorization: Bearer ${TOKEN}` }])!;
    const bearer = (first.messages[0].content as string).match(BEARER_PH)![0];
    const restored = first.restore({ type: 'thinking', content: '', thinking: `the literal ${bearer} is what the server saw` });
    expect(restored.thinking).toBe(`the literal ${TOKEN} is what the server saw`);
    const replay = fresh.applyOutboundSecretMask([{ role: 'assistant', content: '', thinking: restored.thinking }])!.messages[0];
    expect(replay.thinking).toBe(`the literal ${bearer} is what the server saw`);
    // 「重启」：同一串落库文本，新进程里没人认得它的来历
    vi.resetModules();
    const restarted = await import('../../../src/host/security/outboundSecretMask');
    const after = restarted.applyOutboundSecretMask([{ role: 'assistant', content: '', thinking: restored.thinking }])!.messages[0];
    expect(after.thinking).toBe('');
  });
});

// ---------------------------------------------------------------------------
// 已知原值反查：还原过的文本不只出现在 assistant 消息里——正文、工具参数、后续建议 /
// 归档判断这类带着对话原文的提示词都会把它再发一遍
// ---------------------------------------------------------------------------

describe('outboundSecretMask 已知原值反查：正文 / 工具参数 / 非 assistant 文本', () => {
  const TOKEN = 'hT7xQ2mVb9Lc4Rd6Ws8Yp3Zn5K';
  const BEARER_PH = /\{\{SECRET_BEARER_TOKEN_[0-9a-f]{8}\}\}/;
  const QTOKEN_PH = /\{\{SECRET_URL_QUERY_TOKEN_[0-9a-f]{8}\}\}/;

  beforeEach(maskOn);

  /** 掩一句带 Bearer 令牌的用户原话，返回厂商视角的占位符。 */
  function maskToken(): string {
    const masked = applyOutboundSecretMask([{ role: 'user', content: `Authorization: Bearer ${TOKEN}` }])!
      .messages[0].content as string;
    const bearer = masked.match(BEARER_PH)?.[0];
    if (!bearer) throw new Error(`placeholder missing in: ${masked}`);
    return bearer;
  }

  it('还原后落库的 assistant content 里模型裸写的令牌，回放时换回同一个占位符', () => {
    const bearer = maskToken();
    const replay = applyOutboundSecretMask([
      { role: 'user', content: `Authorization: Bearer ${TOKEN}` },
      { role: 'assistant', content: `The check that matters: whether the literal \`${TOKEN}\` is what the server saw.` },
      { role: 'user', content: 'Now write the check-list as three bullets.' },
    ])!.messages;
    expect(replay[1].content).toBe(`The check that matters: whether the literal \`${bearer}\` is what the server saw.`);
    expect(replay[2].content).toBe('Now write the check-list as three bullets.');
    expect(JSON.stringify(replay)).not.toContain(TOKEN);
  });

  it('content 数组的 text 部件与 toolCallText 同样反查；thinking 类型的部件不动', () => {
    const bearer = maskToken();
    const thinkingPart = { type: 'thinking' as const, thinking: `bare ${TOKEN}` };
    const out = applyOutboundSecretMask([{
      role: 'assistant',
      content: [{ type: 'text', text: `the token ${TOKEN}` }, thinkingPart],
      toolCallText: `Ran: echo ${TOKEN}`,
    }])!.messages[0];
    const parts = out.content as Array<{ type: string; text?: string; thinking?: string }>;
    expect(parts[0].text).toBe(`the token ${bearer}`);
    expect(parts[1]).toBe(thinkingPart);
    expect(out.toolCallText).toBe(`Ran: echo ${bearer}`);
  });

  it('工具参数（JSON 文本）里以 JSON 转义形态出现的原值也换回占位符，参数仍是合法 JSON', () => {
    // 值里带反斜杠：JSON 文本现场写作两个反斜杠
    const masked = applyOutboundSecretMask([{ role: 'user', content: 'go https://example.com/api?token=ab\\cdef12345 now' }])!
      .messages[0].content as string;
    const placeholder = masked.match(QTOKEN_PH)![0];
    expect(masked).toBe(`go https://example.com/api?token=${placeholder} now`);
    const args = JSON.stringify({ note: 'the value is ab\\cdef12345' });
    const out = applyOutboundSecretMask([
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'write', arguments: args }] },
    ])!.messages[0].toolCalls![0].arguments;
    expect(out).toBe(JSON.stringify({ note: `the value is ${placeholder}` }));
    expect(out).not.toContain('cdef12345');
  });

  it('非 assistant 文本（后续建议 / 归档判断这类带着对话原文的提示词）里的原值同样换回占位符', () => {
    const bearer = maskToken();
    const prompt = `对话：\n用户: Authorization: Bearer ${TOKEN}\n助手: The literal token is ${TOKEN}.`;
    const out = applyOutboundSecretMask([{ role: 'user', content: prompt }])!.messages[0].content as string;
    expect(out).toBe(`对话：\n用户: Authorization: Bearer ${bearer}\n助手: The literal token is ${bearer}.`);
  });

  it('同一份历史里，前面消息刚掩出来的原值，后面消息就能反查（重启后的首个请求 / 中途打开开关）', async () => {
    vi.resetModules();
    const fresh = await import('../../../src/host/security/outboundSecretMask');
    const out = fresh.applyOutboundSecretMask([
      { role: 'user', content: `Authorization: Bearer ${TOKEN}` },
      { role: 'assistant', content: `literal ${TOKEN}`, thinking: `token ${TOKEN}` },
      { role: 'tool', toolCallId: 'c1', content: `server saw ${TOKEN}` },
    ])!.messages;
    const bearer = (out[0].content as string).match(BEARER_PH)![0];
    expect(out[0].content).toBe(`Authorization: Bearer ${bearer}`);
    expect(out[1].content).toBe(`literal ${bearer}`);
    // 重启后的首个请求：history 里的 thinking 来历不明，置空（其余文本照常反查）
    expect(out[1].thinking).toBe('');
    expect(out[2].content).toBe(`server saw ${bearer}`);
  });

  it('弱值不做反查：纯单词 / 纯标识符 / 纯数字在别处出现时原样（规则形态的位置仍被掩）', () => {
    const word = applyOutboundSecretMask([{ role: 'user', content: 'MY_PASSWORD=password' }])!.messages[0].content as string;
    const identifier = applyOutboundSecretMask([{ role: 'user', content: 'go https://example.com/api?token=some_value now' }])!.messages[0].content as string;
    const digits = applyOutboundSecretMask([{ role: 'user', content: 'go https://example.com/api?token=12345678 now' }])!.messages[0].content as string;
    expect(word).toMatch(/^MY_PASSWORD=\{\{SECRET_ENV_SECRET_[0-9a-f]{8}\}\}$/);
    expect(identifier).toMatch(/\?token=\{\{SECRET_URL_QUERY_TOKEN_[0-9a-f]{8}\}\} now$/);
    expect(digits).toMatch(/\?token=\{\{SECRET_URL_QUERY_TOKEN_[0-9a-f]{8}\}\} now$/);
    const out = applyOutboundSecretMask([{
      role: 'assistant',
      content: 'Reset your password in settings; set some_value here; order 12345678 shipped. Also MY_PASSWORD=password here.',
    }])!.messages[0].content as string;
    expect(out).toBe(`Reset your password in settings; set some_value here; order 12345678 shipped. Also ${word} here.`);
    expect(word).not.toContain('=password');
  });

  it('只靠反查发生替换的请求也进掩码回执（kind + placeholder，不含原值）', () => {
    const bearer = maskToken();
    applyOutboundSecretMask(
      [{ role: 'user', content: `助手: The literal token is ${TOKEN}.` }],
      undefined,
      { provider: 'xiaomi', model: 'm' },
    );
    // 回执是最近 20 次请求的环形缓冲：只看最新一条
    const records = getOutboundMaskRecords();
    const latest = records[records.length - 1];
    expect(latest.provider).toBe('xiaomi');
    expect(latest.model).toBe('m');
    expect(latest.replacements).toEqual([{ kind: 'BEARER_TOKEN', placeholder: bearer }]);
    expect(JSON.stringify(records)).not.toContain(TOKEN);
  });
});
