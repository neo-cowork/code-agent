import { describe, expect, it } from 'vitest';
import { formatChannelSessionSource } from '../../../src/renderer/components/features/chat/chatViewSessionSource';
import { automationPresentationEn, automationPresentationZh } from '../../../src/renderer/i18n/automationPresentation';

describe.each([
  [automationPresentationZh, '飞书', '群聊', '私聊'],
  [automationPresentationEn, 'Feishu', 'Group chat', 'Direct chat'],
] as const)('channel header %s', (copy, platform, group, direct) => {
  const format = (fields: Record<string, unknown>) => formatChannelSessionSource({
    origin: { kind: 'channel', name: 'oc_old', metadata: {
      channelType: 'feishu', accountName: 'Neo', chatId: 'oc_group', chatType: 'group', ...fields,
    } },
  }, copy.automationPresentation);

  it('shows the Feishu group name', () => {
    expect(format({ chatName: 'Team' })).toBe(`${platform} · Neo · Team`);
  });
  it('hides missing and opaque names on reopen', () => {
    for (const chatName of [undefined, '', '  ', 'oc_group', ' oc_other ', 'ou_sender', '123456789']) {
      expect(format({ chatName })).toBe(`${platform} · Neo · ${group}`);
    }
    expect(format({ chatType: 'p2p', chatName: 'ou_user' })).toBe(`${platform} · Neo · ${direct}`);
    expect(format({ channelType: 'lark' })).toBe(`Lark · Neo · ${group}`);
  });
  it('keeps Telegram titles and hides numeric IDs', () => {
    expect(format({ channelType: 'telegram', chatName: 'Team' })).toBe('Telegram · Neo · Team');
    expect(format({ channelType: 'telegram', chatId: '-42', chatName: '-42' })).toBe(`Telegram · Neo · ${group}`);
  });
});
