import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelMessage } from '../../../src/host/model/types';
import type { ModelRouter } from '../../../src/host/model/modelRouter';
import { IntentClassifier } from '../../../src/host/routing/intentClassifier';
import { applyOutboundSecretMask, truncateForOutbound } from '../../../src/host/security/outboundSecretMask';
import { getOutboundMaskRecords } from '../../../src/host/security/outboundSecretMaskRecorder';

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const h = vi.hoisted(() => ({
  throwSettings: false,
  settings: {
    privacy: { outboundSecretMask: true as boolean },
    models: {
      default: '' as string,
      providers: {} as Record<string, { model?: string }>,
    },
  },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => {
      if (h.throwSettings) throw new Error('settings unavailable');
      return h.settings;
    },
    getApiKey: () => '',
  }),
}));

const TOKEN = 'ZQZQZQZQ01.ZQZQZQZQ02.ZQZQZQZQ03';
const CARD = '4111 1111 1111 1111';
const EMAIL = 'alice.chen@corp-mail.cn';

function legacyPrompt(message: string): string {
  return `分析以下用户查询，判断其意图类型和是否需要深度研究。

用户查询: "${message.slice(0, 500)}"

可选意图类型:
- simple_lookup: 简单查询（定义、是什么）
- factual_question: 事实问题（何时、多少、哪里）
- explanation: 解释说明（如何工作、原理）
- comparison: 对比研究（A vs B）
- analysis: 深度分析（研究、调查）
- current_events: 时事新闻（最新、近期）
- technical_deep_dive: 技术深挖（架构、源码）
- multi_faceted: 多面分析（涉及多领域）
- code_task: 代码任务（编写、修复）
- creative_task: 创意任务（设计、写作）

请用以下 JSON 格式回复：
{"intent": "意图类型", "confidence": 0.8, "needs_research": true, "depth": "quick|standard|deep", "reasoning": "简短理由"}`;
}

/** 把 value 放在第 500 字正好切开的位置，后面紧跟着 classifyByLLM 模板里的引号。 */
function messageSplitAt(value: string, offset: number): string {
  const head = value.slice(0, offset);
  const tail = value.slice(offset);
  const lead = '\n';
  const padLength = 500 - lead.length - head.length;
  if (padLength < 1) throw new Error(`offset ${offset} does not fit before char 500`);
  return `${'a'.repeat(padLength)}${lead}${head}${tail}`;
}

function withoutPlaceholders(text: string): string {
  return text.replace(/\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/g, '');
}

function assertNoWindows(sent: string, secret: string): void {
  const visible = withoutPlaceholders(sent);
  expect(visible).not.toContain('{{SECRET');
  for (let start = 0; start + 4 <= secret.length; start++) {
    expect(visible, `window ${secret.slice(start, start + 4)}`).not.toContain(secret.slice(start, start + 4));
  }
}

describe('intent classifier truncated secret', () => {
  const chat = vi.fn(async (_request: unknown) => ({
    content: '{"intent":"explanation","confidence":0.8,"needs_research":false,"depth":"quick","reasoning":"test"}',
  }));

  beforeEach(() => {
    chat.mockClear();
    h.throwSettings = false;
    h.settings.privacy.outboundSecretMask = true;
    h.settings.models.default = '';
    h.settings.models.providers = {};
  });

  async function capturedMessages(message: string): Promise<ModelMessage[]> {
    const router = { chat } as unknown as ModelRouter;
    const classifier = new IntentClassifier(router, { llmFallbackThreshold: 1 });
    await classifier.classify(message);
    expect(chat).toHaveBeenCalled();
    const request = chat.mock.calls[0]?.[0] as { messages?: ModelMessage[] };
    const messages = request.messages;
    if (!messages) throw new Error('missing chat messages');
    return messages;
  }

  async function outboundAfterCallProvider(message: string): Promise<string> {
    const session = applyOutboundSecretMask(await capturedMessages(message));
    if (!session) throw new Error('mask session missing');
    const content = session.messages[0]?.content;
    if (typeof content !== 'string') throw new Error('missing outbound text');
    return content;
  }

  it('masks a Bearer token split at every offset before the quote', async () => {
    const value = `Bearer ${TOKEN}`;
    const tokenStart = value.length - TOKEN.length;
    for (let offset = 1; offset <= TOKEN.length; offset++) {
      chat.mockClear();
      const sent = await outboundAfterCallProvider(messageSplitAt(value, tokenStart + offset));
      assertNoWindows(sent, TOKEN);
    }
  });

  it('masks a card split at every offset from twelve digits onward', async () => {
    for (let offset = '4111 1111 1111'.length; offset <= CARD.length; offset++) {
      chat.mockClear();
      const sent = await outboundAfterCallProvider(messageSplitAt(CARD, offset));
      assertNoWindows(sent, CARD);
      expect(withoutPlaceholders(sent), `offset ${offset}`).not.toMatch(/\d(?:[ -]?\d){11}/);
    }
  });

  it('masks an email split at every offset from the end of local@ onward', async () => {
    for (let offset = EMAIL.indexOf('@') + 1; offset <= EMAIL.length; offset++) {
      chat.mockClear();
      const sent = await outboundAfterCallProvider(messageSplitAt(EMAIL, offset));
      assertNoWindows(sent, EMAIL);
      expect(withoutPlaceholders(sent), `offset ${offset}`).not.toContain('alice.chen');
    }
  });

  it('records the replacement from the full text before the cut', async () => {
    const receiptToken = 'ZQZQZQZQ91.ZQZQZQZQ92.ZQZQZQZQ93';
    const known = new Set(getOutboundMaskRecords().flatMap((record) => (
      record.replacements.map((replacement) => replacement.placeholder)
    )));
    const value = `Bearer ${receiptToken}`;
    await capturedMessages(messageSplitAt(value, value.indexOf(receiptToken) + 8));
    const added = getOutboundMaskRecords().flatMap((record) => (
      record.replacements.map((replacement) => replacement.placeholder)
    )).filter((placeholder) => !known.has(placeholder));
    expect(added.some((placeholder) => /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/.test(placeholder))).toBe(true);
  });

  it('keeps the prompt byte-identical to message.slice(0, 500) when masking is off', async () => {
    h.settings.privacy.outboundSecretMask = false;
    const message = `${'a'.repeat(520)}TAIL`;
    const router = { chat } as unknown as ModelRouter;
    const classifier = new IntentClassifier(router, { llmFallbackThreshold: 1 });
    await classifier.classify(message);
    const request = chat.mock.calls[0]?.[0] as { messages: Array<{ content: string }> };
    expect(request.messages[0]?.content).toBe(legacyPrompt(message));
  });

  it('returns the unmasked slice when settings cannot be read', () => {
    h.throwSettings = true;
    const text = `Bearer ${TOKEN}TAIL`;
    expect(truncateForOutbound(text, 12)).toBe(text.slice(0, 12));
  });

  it('does not nest an env-assignment placeholder when the masked cut is masked again', async () => {
    // env-secret 的值字符集含 `{` 不含 `}`。先掩后截再走 applyOutboundSecretMask 时，
    // `KEY={{SECRET_…}}` 会被套成 `KEY={{SECRET_…}}}}`，半截占位符写进反查表，
    // 下一轮同一密钥还原只剩字面占位符。
    const secret = 'sk-n3st9k4pLm2qW8xY';
    const beside = 'Lm2qW8xY91.Lm2qW8xY92.Lm2qW8xY93';
    const message = `OPENAI_API_KEY=${secret}\n${'a'.repeat(200)}`;
    const captured = await capturedMessages(message);
    const session = applyOutboundSecretMask(captured);
    if (!session) throw new Error('mask session missing');
    const sent = session.messages[0]?.content;
    if (typeof sent !== 'string') throw new Error('missing outbound text');
    expect(sent).toMatch(/OPENAI_API_KEY=\{\{SECRET_ENV_SECRET_[0-9a-f]{8}\}\}(?!\})/);
    expect(sent).not.toContain(secret);
    expect(sent).not.toContain('}}}}');
    const restoredCut = session.restore({ type: 'text', content: sent }).content;
    expect(restoredCut).toContain(`OPENAI_API_KEY=${secret}`);
    expect(restoredCut).not.toContain('{{SECRET');

    const follow = applyOutboundSecretMask([
      { role: 'user', content: `OPENAI_API_KEY=${secret}` },
    ]);
    if (!follow) throw new Error('follow-up mask session missing');
    const followText = follow.messages[0]?.content;
    if (typeof followText !== 'string') throw new Error('missing follow-up text');
    expect(followText).toMatch(/^OPENAI_API_KEY=\{\{SECRET_ENV_SECRET_[0-9a-f]{8}\}\}$/);
    expect(followText).not.toContain(secret);
    expect(followText).not.toContain('}}}}');
    expect(follow.restore({ type: 'text', content: followText }).content).toBe(`OPENAI_API_KEY=${secret}`);

    const premasked = truncateForOutbound(`OPENAI_API_KEY=${secret}`, 500);
    const combined = applyOutboundSecretMask([
      { role: 'user', content: `${premasked} Bearer ${beside}` },
    ]);
    if (!combined) throw new Error('combined mask session missing');
    const combinedText = combined.messages[0]?.content;
    if (typeof combinedText !== 'string') throw new Error('missing combined text');
    expect(combinedText).toMatch(/OPENAI_API_KEY=\{\{SECRET_ENV_SECRET_[0-9a-f]{8}\}\}(?!\})/);
    expect(combinedText).not.toContain(secret);
    expect(combinedText).not.toContain(beside);
    expect(combinedText).not.toContain('}}}}');
    expect(combined.restore({ type: 'text', content: combinedText }).content).toBe(
      `OPENAI_API_KEY=${secret} Bearer ${beside}`,
    );
  });
});
