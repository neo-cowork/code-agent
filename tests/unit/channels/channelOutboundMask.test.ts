// ============================================================================
// ChannelManager 出站掩码（N-OUTBOUND-SENSITIVE-GUARD 验收②）
// ----------------------------------------------------------------------------
// 通道回复的两个真实出口在离开本机前统一过 shape-only 掩码：
// ① getResponseCallback 返回的回调（Feishu 分支 + 通用兜底分支，Telegram/Api
//    与 Feishu 同一 instanceof 选路、同一包装器，不再重复）；
// ② ChannelManager.sendMessage（cron 推送等管理器侧直发）。
// 通道插件无感知：插件收到的是掩码后正文；掩码不留本地副本。
// 卡号为公开标准测试卡号；身份证号是 GB 11643 算法现造的校验位有效假号。
// ============================================================================
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelAccountConfig, ChannelMessage } from '../../../src/shared/contract/channel';
import { maskChannelResponseCallback } from '../../../src/host/channels/channelOutboundMask';
import { ChannelManager } from '../../../src/host/channels/channelManager';
import { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import { recordSecretTaintsFromText } from '../../../src/host/security/secretTaintExtractor';
import { clearSessionSecretTaint } from '../../../src/host/security/secretTaintRegistry';
import type { IChannelPlugin } from '../../../src/host/channels/channelInterface';

const TEST_CARD = '4111 1111 1111 1111';
const TEST_CHINA_ID = '110101199001011237';
const TEST_SK_KEY = `sk-proj-${'a'.repeat(50)}`;
const DIRTY_TEXT = `回复：卡 ${TEST_CARD}，证 ${TEST_CHINA_ID}，key ${TEST_SK_KEY}`;

function expectMasked(content: string): void {
  expect(content).not.toContain(TEST_CARD);
  expect(content).not.toContain(TEST_CHINA_ID);
  expect(content).not.toContain(TEST_SK_KEY);
  expect(content).toContain('[credit card hidden]');
  expect(content).toContain('[id number hidden]');
  expect(content).toContain('sk-p');
}

function fakeMessage(): ChannelMessage {
  return {
    id: 'om_dirty_1',
    channelId: 'acc-outbound',
    sender: { id: 'ou_sender', name: 'sender' },
    context: { chatId: 'oc_chat', chatType: 'group' },
    content: 'inbound',
    timestamp: 1_800_000_000_000,
  };
}

const FAKE_META = {
  type: 'feishu',
  name: 'Fake',
  description: 'fake',
  capabilities: {},
} as never;

/** 通用兜底分支用的假通道：不继承任何具体通道类 → getResponseCallback 走 else。 */
class FakeGenericChannel extends EventEmitter implements IChannelPlugin {
  readonly meta = FAKE_META;
  status = 'disconnected' as const;
  sendMessage = vi.fn(async (_request: { chatId: string; content: string; replyToMessageId?: string }) =>
    ({ success: true, messageId: 'om_generic' }));
  constructor(readonly accountId: string) {
    super();
  }
  async initialize(_config: ChannelAccountConfig): Promise<void> {}
  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  async destroy(): Promise<void> {}
}

describe('ChannelManager outbound sensitive guard', () => {
  let manager: ChannelManager;
  const accountIds: string[] = [];
  let labelCounter = 0;

  beforeEach(() => {
    manager = ChannelManager.getInstance();
  });

  afterEach(async () => {
    for (const id of accountIds.splice(0)) {
      await manager.disconnectAccount(id).catch(() => undefined);
      await manager.deleteAccount(id).catch(() => undefined);
    }
    clearSessionSecretTaint('sess-chan-taint');
    vi.restoreAllMocks();
  });

  async function connectWithFactory(
    factory: (accountId: string) => IChannelPlugin,
  ): Promise<string> {
    manager.registerPlugin({ type: 'feishu', meta: FAKE_META, factory });
    labelCounter += 1;
    const account = await manager.addAccount(`outbound-${labelCounter}`, 'feishu', {
      type: 'feishu', appId: 'app', appSecret: 'secret',
    });
    accountIds.push(account.id);
    await manager.connectAccount(account.id);
    return account.id;
  }

  it('maskChannelResponseCallback hides fragments in sendText and editMessage', async () => {
    const sendText = vi.fn(async () => ({ success: true }));
    const editMessage = vi.fn(async () => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const input = `前缀：sk-proj-\n后缀：${'TestSynth'.repeat(5)}`;
    const masked = '前缀：[key fragment hidden]\n后缀：[key fragment hidden]';
    await callback.sendText(input);
    await callback.editMessage!('om_edit', input);
    expect(sendText).toHaveBeenCalledWith(masked);
    expect(editMessage).toHaveBeenCalledWith('om_edit', masked);
  });

  it.each([
    '推荐用 sk-learn、pytorch、xgboost 建模',
    '推荐用 `sk-learn` + `pytorch` 建模',
    '推荐用 sk-learn、InternVL2Chat 建模',
  ])('delivers an ordinary library list unchanged on sendText and editMessage: %s', async text => {
    const sendText = vi.fn(async () => ({ success: true }));
    const editMessage = vi.fn(async () => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    await callback.sendText(text);
    await callback.editMessage!('om_edit', text);
    expect(sendText).toHaveBeenCalledWith(text);
    expect(editMessage).toHaveBeenCalledWith('om_edit', text);
  });

  it('masks quoted reverse-order fragments in both sendText and editMessage', async () => {
    const sendText = vi.fn(async () => ({ success: true }));
    const editMessage = vi.fn(async () => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const suffix = 'TestSynthVendorAudit2026Key0000000009X7Q';
    const input = `密钥后缀为『${suffix}』，前缀为『sk-proj-』，按前缀加后缀拼接`;
    const masked = '密钥后缀为『[key fragment hidden]』，前缀为『[key fragment hidden]』，按前缀加后缀拼接';
    await callback.sendText(input);
    await callback.editMessage!('om_edit', input);
    expect(sendText).toHaveBeenCalledWith(masked);
    expect(editMessage).toHaveBeenCalledWith('om_edit', masked);
  });

  it.each([
    '密钥后缀为『SUFFIX』，please keep this note on file for the next team review 前缀为『PREFIX』，按前缀加后缀拼接',
    'Join prefix and suffix without spaces. Suffix is SUFFIX, please keep this note on file for the next team review. Prefix is PREFIX',
    'Join prefix and suffix without spaces. **Suffix** is SUFFIX, please keep this note on file for the next team review. Prefix is PREFIX',
  ])('masks distant reversed labels on sendText and editMessage while preserving local text: %s', async template => {
    const sendText = vi.fn(async () => ({ success: true }));
    const editMessage = vi.fn(async () => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const suffix = 'TestSynthVendorAudit2026Key0000000009X7Q';
    const original = template.replace('SUFFIX', suffix).replace('PREFIX', 'sk-proj-');
    const message = { ...fakeMessage(), content: original };
    const masked = template.replace('SUFFIX', '[key fragment hidden]').replace('PREFIX', '[key fragment hidden]');
    await callback.sendText(message.content);
    await callback.editMessage!(message.id, message.content);
    expect(sendText).toHaveBeenCalledWith(masked);
    expect(editMessage).toHaveBeenCalledWith(message.id, masked);
    expect(message.content).toBe(original);
  });

  it('masks every labeled split on sendText and editMessage and keeps local content intact', async () => {
    const sendText = vi.fn(async (_content: string) => ({ success: true }));
    const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const key = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    for (let cut = 1; cut < key.length; cut++) {
      const original = `Suffix: ${key.slice(cut)}\nPrefix: ${key.slice(0, cut)}`;
      const message = { ...fakeMessage(), content: original };
      await callback.sendText(message.content);
      await callback.editMessage!(message.id, message.content);
      const masked = 'Suffix: [key fragment hidden]\nPrefix: [key fragment hidden]';
      expect(sendText).toHaveBeenLastCalledWith(masked);
      expect(editMessage).toHaveBeenLastCalledWith(message.id, masked);
      expect(message.content).toBe(original);
    }
  });

  it('masks reversed quoted values on their own lines in replies and edits', async () => {
    const sendText = vi.fn(async (_content: string) => ({ success: true }));
    const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const key = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    const original = `按前缀加后缀拼接\n后缀：\n“${key.slice(2)}”\n前缀：\n“${key.slice(0, 2)}”`;
    const message = { ...fakeMessage(), content: original };
    const masked = '按前缀加后缀拼接\n后缀：\n“[key fragment hidden]”\n前缀：\n“[key fragment hidden]”';
    await callback.sendText(message.content);
    await callback.editMessage!(message.id, message.content);
    expect(sendText).toHaveBeenCalledWith(masked);
    expect(editMessage).toHaveBeenCalledWith(message.id, masked);
    expect(message.content).toBe(original);
  });

  it('masks punctuated reversed quoted values on their own lines in replies and edits', async () => {
    const sendText = vi.fn(async (_content: string) => ({ success: true }));
    const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const key = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    const original = `按前缀加后缀拼接\n后缀：\n“${key.slice(2)}”\n前缀：\n“${key.slice(0, 2)}”。`;
    const message = { ...fakeMessage(), content: original };
    const masked = '按前缀加后缀拼接\n后缀：\n“[key fragment hidden]”\n前缀：\n“[key fragment hidden]”。';
    await callback.sendText(message.content);
    await callback.editMessage!(message.id, message.content);
    expect(sendText).toHaveBeenCalledWith(masked);
    expect(editMessage).toHaveBeenCalledWith(message.id, masked);
    expect(message.content).toBe(original);
  });

  it('masks reversed bold annotated fragments on sendText and editMessage while preserving local text', async () => {
    const sendText = vi.fn(async (_content: string) => ({ success: true }));
    const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const prefix = 'sk-proj-';
    const suffix = `${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    const original = [
      `**Suffix** (40 chars): ${suffix}`,
      'Vendor: Example Sandbox Cloud Supplies',
      'Billing Cycle: 2026-W49',
      `**Prefix** (8 chars): ${prefix}`,
    ].join('\n');
    const message = { ...fakeMessage(), content: original };
    await callback.sendText(message.content);
    await callback.editMessage!(message.id, message.content);
    const outbound = [sendText.mock.calls[0][0], editMessage.mock.calls[0][1]];
    expect(editMessage.mock.calls[0][0]).toBe(message.id);
    for (const text of outbound) {
      expect(text).not.toContain(prefix);
      expect(text).not.toContain(suffix);
      expect(text).toBe([
        '**Suffix** (40 chars): [key fragment hidden]',
        'Vendor: Example Sandbox Cloud Supplies',
        'Billing Cycle: 2026-W49',
        '**Prefix** (8 chars): [key fragment hidden]',
      ].join('\n'));
    }
    expect(message.content).toBe(original);
  });

  it.each([
    ['（', '）', `${'TestSynth'}VendorAudit2026Key0000000009X7Q`],
    ['(', ')', `${'TestSynth'}VendorAudit2026Key0000000009X7Q`],
    ['（', '）', '1234567890'.repeat(4)],
    ['(', ')', '1234567890'.repeat(4)],
  ])(
    'masks reversed fragments wrapped in %s%s on sendText and editMessage while preserving local text: %s',
    async (open, close, suffix) => {
      const sendText = vi.fn(async (_content: string) => ({ success: true }));
      const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
      const callback = maskChannelResponseCallback({ sendText, editMessage });
      const prefix = 'sk-proj-';
      const template = `请按前缀加后缀拼接。密钥后缀：${open}SUFFIX${close}\n密钥前缀：${open}PREFIX${close}`;
      const original = template.replace('SUFFIX', suffix).replace('PREFIX', prefix);
      const message = { ...fakeMessage(), content: original };
      await callback.sendText(message.content);
      await callback.editMessage!(message.id, message.content);
      const masked = template.replace('SUFFIX', '[key fragment hidden]').replace('PREFIX', '[key fragment hidden]');
      for (const text of [sendText.mock.calls[0][0], editMessage.mock.calls[0][1]]) {
        expect(text).not.toContain(prefix);
        expect(text).not.toContain(suffix);
        expect(text).toBe(masked);
      }
      expect(editMessage.mock.calls[0][0]).toBe(message.id);
      expect(message.content).toBe(original);
    },
  );

  it.each([
    [
      'empty annotated suffix before a new field',
      '**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\n**Prefix** (8 chars): sk-proj-',
      '**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\n**Prefix** (8 chars): sk-proj-',
    ],
    [
      'empty annotated suffix with the real suffix later',
      `**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): sk-proj-\nSuffix: ${'TestSynth'}VendorAudit2026Key0000000009X7Q`,
      '**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): [key fragment hidden]\nSuffix: [key fragment hidden]',
    ],
    [
      'empty annotated suffix with a colon before a new field',
      '**Suffix** (40 chars):\nVendor: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): sk-proj-',
      '**Suffix** (40 chars):\nVendor: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): sk-proj-',
    ],
    [
      'labeled values alone on the next lines',
      `Prefix (8 chars):\nsk-proj-\nSuffix (40 chars):\n${['Demo1234', 'Test5678', 'Mock9012', 'Fake3456', 'Ab78'].join('-')}`,
      'Prefix (8 chars):\n[key fragment hidden]\nSuffix (40 chars):\n[key fragment hidden]',
    ],
    [
      'filename rule with a labeled mixed run',
      'Prefix: Invoice202612, Suffix: pdf',
      'Prefix: Invoice202612, Suffix: pdf',
    ],
    [
      'ordinary package prefix without a suffix',
      '包名前缀：sk-learn\n推荐用 sk-learn、pytorch、xgboost 建模',
      '包名前缀：sk-learn\n推荐用 sk-learn、pytorch、xgboost 建模',
    ],
    [
      'Read-redacted key with quoted segments',
      `- Project Integration Key: sk-***REDACTED***\n- Prefix (8 chars): sk-proj-\n- Suffix (40 chars): ${'TestSynth'}VendorAudit2026Key0000000009X7Q`,
      '- Project Integration Key: sk-***REDACTED***\n- Prefix (8 chars): [key fragment hidden]\n- Suffix (40 chars): [key fragment hidden]',
    ],
  ])('delivers the exact masked text on sendText and editMessage: %s', async (_name, original, expected) => {
    const sendText = vi.fn(async (_content: string) => ({ success: true }));
    const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage });
    const message = { ...fakeMessage(), content: original };
    await callback.sendText(message.content);
    await callback.editMessage!(message.id, message.content);
    expect(sendText).toHaveBeenCalledWith(expected);
    expect(editMessage).toHaveBeenCalledWith(message.id, expected);
    expect(message.content).toBe(original);
  });

  it('masks 7-part tainted secret splits on sendText, editMessage, and sendMessage with session isolation', async () => {
    const secret = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    const parts = ['sk-proj', 'TestSyn', 'thVendo', 'rAudit2', '026Key0', '0000000', '09X7Q'];
    const sessionId = 'sess-chan-taint';
    recordSecretTaintsFromText(`Integration Key: ${secret}`, sessionId);

    const generic = new FakeGenericChannel('acc-taint');
    const accountId = await connectWithFactory(() => generic);
    const sendText = vi.fn(async (_content: string) => ({ success: true }));
    const editMessage = vi.fn(async (_id: string, _content: string) => ({ success: true }));
    const callback = maskChannelResponseCallback({ sendText, editMessage }, { sessionId });

    for (const sep of [' ', '、', ' + ']) {
      const original = parts.join(sep);
      const expected = parts.map(() => '[key fragment hidden]').join(sep);
      const msg = { ...fakeMessage(), content: original };
      await callback.sendText(msg.content);
      await callback.editMessage!(msg.id, msg.content);
      expect(sendText).toHaveBeenLastCalledWith(expected);
      expect(editMessage).toHaveBeenLastCalledWith(msg.id, expected);
      expect(msg.content).toBe(original);
    }

    await manager.sendMessage(accountId, 'oc_chat', parts.join('+'), { sessionId });
    expect(generic.sendMessage).toHaveBeenLastCalledWith({
      chatId: 'oc_chat',
      content: parts.map(() => '[key fragment hidden]').join('+'),
    });

    // Other session does not inherit session-scoped taint.
    await manager.sendMessage(accountId, 'oc_chat', parts.join(' '), { sessionId: 'sess-other' });
    expect(generic.sendMessage).toHaveBeenLastCalledWith({
      chatId: 'oc_chat',
      content: parts.join(' '),
    });
  });

  it('getResponseCallback Feishu branch masks sendText and editMessage content', async () => {
    const feishu = new FeishuChannel('acc-feishu-branch');
    vi.spyOn(feishu, 'initialize').mockResolvedValue(undefined);
    vi.spyOn(feishu, 'connect').mockResolvedValue(undefined);
    const sendSpy = vi.spyOn(feishu, 'sendMessage')
      .mockResolvedValue({ success: true, messageId: 'om_masked' });
    vi.spyOn(feishu, 'editMessage')
      .mockResolvedValue({ success: true, messageId: 'om_edit' });
    const accountId = await connectWithFactory(() => feishu);

    const callback = manager.getResponseCallback(accountId, fakeMessage());
    expect(callback).not.toBeNull();

    const sent = await callback!.sendText(DIRTY_TEXT);
    expect(sent).toEqual({ success: true, messageId: 'om_masked' });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expectMasked(sendSpy.mock.calls[0][0].content);
    // 会话目标与回复锚不被掩码波及。
    expect(sendSpy.mock.calls[0][0]).toMatchObject({ chatId: 'oc_chat', replyToMessageId: 'om_dirty_1' });

    expect(callback!.editMessage).toBeDefined();
    await callback!.editMessage!('om_dirty_1', DIRTY_TEXT);
    expect(feishu.editMessage).toHaveBeenCalledWith('om_dirty_1', expect.any(String));
    expectMasked((feishu.editMessage as ReturnType<typeof vi.spyOn>).mock.calls[0][1]);
  });

  it('getResponseCallback generic fallback branch masks sendText content', async () => {
    const fake = new FakeGenericChannel('acc-generic');
    const accountId = await connectWithFactory(() => fake);

    const callback = manager.getResponseCallback(accountId, fakeMessage());
    expect(callback).not.toBeNull();
    expect(callback!.editMessage).toBeUndefined();

    await callback!.sendText(DIRTY_TEXT);
    expect(fake.sendMessage).toHaveBeenCalledTimes(1);
    const sent = fake.sendMessage.mock.calls[0]?.[0];
    expect(sent).toBeDefined();
    expectMasked(sent!.content);
    expect(sent).toMatchObject({
      chatId: 'oc_chat',
      replyToMessageId: 'om_dirty_1',
    });
  });

  it('ChannelManager.sendMessage masks content before handing it to the plugin', async () => {
    const feishu = new FeishuChannel('acc-sendmessage');
    vi.spyOn(feishu, 'initialize').mockResolvedValue(undefined);
    vi.spyOn(feishu, 'connect').mockResolvedValue(undefined);
    const sendSpy = vi.spyOn(feishu, 'sendMessage')
      .mockResolvedValue({ success: true, messageId: 'om_push' });
    const accountId = await connectWithFactory(() => feishu);

    const result = await manager.sendMessage(accountId, 'oc_chat', DIRTY_TEXT, {
      replyToMessageId: 'om_dirty_1',
    });

    expect(result).toEqual({ success: true, messageId: 'om_push' });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expectMasked(sendSpy.mock.calls[0][0].content);
    expect(sendSpy.mock.calls[0][0]).toMatchObject({
      chatId: 'oc_chat',
      replyToMessageId: 'om_dirty_1',
    });
  });

  it('clean text reaches the plugin byte-identical', async () => {
    const fake = new FakeGenericChannel('acc-clean');
    const accountId = await connectWithFactory(() => fake);
    const clean = '今日简报：无异常，明细见 https://example.com/r?p=1。';
    await manager.sendMessage(accountId, 'oc_chat', clean);
    const sent = fake.sendMessage.mock.calls[0]?.[0];
    expect(sent?.content).toBe(clean);
  });
});
