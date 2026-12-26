// 隐私防线页底部两张表（语音转写路径、凭证清单）跟随界面语言。
// 英文上屏字段不含中文标点；凭证示例按语言提供，同一条目覆盖相同类别。
import { describe, expect, it } from 'vitest';
import { listAuthInventoryItems } from '../../../src/shared/contract/authInventory';
import { listVoiceTranscriptionPaths } from '../../../src/shared/contract/voiceTranscription';
import {
  getAuthInventoryItemCopy,
  getVoiceTranscriptionPathCopy,
} from '../../../src/renderer/utils/privacyBoundaryCopy';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => strings(item, out));
  return out;
}

describe('语音转写路径文案', () => {
  it('四条路径的英文文案齐全，不含中文和中文标点', () => {
    const paths = listVoiceTranscriptionPaths();
    expect(paths.map((path) => path.id)).toEqual(['chat_voice', 'voice_paste', 'desktop_audio', 'channel_audio']);
    for (const path of paths) {
      const copy = getVoiceTranscriptionPathCopy(path, 'en');
      const texts = strings(copy);
      expect(texts.filter((text) => CJK.test(text)), path.id).toEqual([]);
      expect(texts.every((text) => text.trim().length > 0), path.id).toBe(true);
      expect(copy.providers, path.id).toHaveLength(path.providers.length);
    }
    expect(getVoiceTranscriptionPathCopy(paths[0], 'en').title).toBe('Chat voice input');
  });

  it('中文界面逐字沿用契约原文', () => {
    for (const path of listVoiceTranscriptionPaths()) {
      expect(getVoiceTranscriptionPathCopy(path, 'zh')).toEqual({
        title: path.title,
        trigger: path.trigger,
        providers: path.providers,
        cloud: path.cloud,
        temporaryStorage: path.temporaryStorage,
        logPolicy: path.logPolicy,
      });
    }
  });
});

describe('凭证清单文案', () => {
  it('每一条的英文文案齐全，不含中文和中文标点，示例类别数与契约一致', () => {
    const items = listAuthInventoryItems();
    expect(items).toHaveLength(6);
    for (const item of items) {
      const copy = getAuthInventoryItemCopy(item, 'en');
      const texts = strings(copy);
      expect(texts.filter((text) => CJK.test(text)), item.id).toEqual([]);
      expect(texts.every((text) => text.trim().length > 0), item.id).toBe(true);
      expect(copy.title, item.id).not.toBe(item.title);
      expect(copy.examples, item.id).toHaveLength(item.examples.length);
    }
  });

  it('中文保留契约说明并用易懂的方式列出每类示例', () => {
    for (const item of listAuthInventoryItems()) {
      const { examples, ...copy } = getAuthInventoryItemCopy(item, 'zh');
      expect(examples, item.id).toHaveLength(item.examples.length);
      expect(examples.every((example) => example.trim().length > 0), item.id).toBe(true);
      expect(copy).toEqual({
        title: item.title,
        storage: item.storage,
        display: item.display,
        diagnosticPolicy: item.diagnosticPolicy,
      });
    }
  });
  it('describes channel credentials in both languages without showing field names', () => {
    const channel = listAuthInventoryItems().find((item) => item.id === 'channel.token');
    expect(channel).toBeDefined();
    if (!channel) throw new Error('Missing channel credential entry');
    expect(getAuthInventoryItemCopy(channel, 'zh').examples).toEqual([
      'HTTP 接口密钥', '飞书应用密码', 'Telegram 机器人连接密钥',
    ]);
    expect(getAuthInventoryItemCopy(channel, 'en').examples).toEqual([
      'HTTP API key', 'Feishu app password', 'Telegram bot connection key',
    ]);
  });

});
