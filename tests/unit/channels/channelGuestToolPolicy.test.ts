import { describe, expect, it } from 'vitest';
import type { ToolDefinition } from '../../../src/shared/contract';
import '../../../src/host/tools/protocolRegistry';
import { getAllToolDefinitions } from '../../../src/host/tools/dispatch/toolDefinitions';
import {
  buildGuestChannelAccessNote,
  selectGuestChannelAllowedToolNames,
} from '../../../src/host/channels/channelGuestToolPolicy';

function tool(
  name: string,
  permissionLevel: ToolDefinition['permissionLevel'] = 'read',
  source?: ToolDefinition['source'],
): ToolDefinition {
  return {
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'string' },
    requiresPermission: permissionLevel !== 'read',
    permissionLevel,
    source,
  };
}

function lineStartingWith(note: string, prefix: string): string {
  return note.split('\n').find((line) => line.startsWith(prefix)) ?? '';
}

describe('guest channel tool policy', () => {
  it('keeps read-only conversation helpers and removes every forbidden capability family', () => {
    const visible = selectGuestChannelAllowedToolNames([
      tool('Read'),
      tool('Grep'),
      tool('AskUserQuestion'),
      tool('Bash', 'execute'),
      tool('BrowserNavigate'),
      tool('ComputerUse'),
      tool('Write', 'write'),
      tool('mcp__lark__send_message', 'read', 'mcp'),
      tool('CronCreate'),
      tool('delegate_task'),
      tool('spawn_agent'),
    ]);

    expect(visible).toEqual(['Read', 'Grep', 'AskUserQuestion']);
    expect(visible).not.toEqual(expect.arrayContaining([
      'Bash', 'BrowserNavigate', 'ComputerUse', 'Write', 'mcp__lark__send_message',
      'CronCreate', 'delegate_task', 'spawn_agent',
    ]));
  });
});

describe('guest channel access note', () => {
  it('describes exactly what the real guest allowlist can do: files and calendar yes, web lookup no', () => {
    const definitions = getAllToolDefinitions();
    const allowed = selectGuestChannelAllowedToolNames(definitions);
    // 真注册表，不是手搓名单：网络类工具确实存在，且确实不在访客名单里。
    expect(definitions.some((definition) => definition.name === 'WebSearch')).toBe(true);
    expect(allowed).toContain('Read');
    expect(allowed).not.toContain('WebSearch');
    expect(allowed.some((name) => /web|search_web|fetch|http|browser/i.test(name))).toBe(false);
    // 日历 / 提醒 / 邮件是 macOS 原生连接器，只在 darwin 注册（tools/modules/index.ts）：
    // 注册了就一定进访客名单、也一定被说明列出；Linux 上没注册就一个字都不能提。
    const registered = (name: string) => definitions.some((definition) => definition.name === name);
    expect(allowed.includes('calendar')).toBe(registered('calendar'));
    expect(allowed.includes('mail')).toBe(registered('mail'));
    expect(registered('calendar')).toBe(process.platform === 'darwin');

    const note = buildGuestChannelAccessNote(allowed, { senderId: '7654321', trustVia: 'allowlist' }, '帮我查一下今天的新闻', 'zh-CN');
    const available = lineStartingWith(note, 'Available to the guest here:');
    expect(note.split('\n')[0]).toBe('[Guest access]');
    expect(note).toContain('not on this channel\'s trusted list');
    expect(available).toContain('reading files on this computer');
    expect(available.includes('reading the calendar and reminders')).toBe(registered('calendar'));
    expect(available.includes('reading mail')).toBe(registered('mail'));
    expect(available).toContain('recalling saved memory and earlier conversations');
    expect(available).not.toMatch(/web|online|internet|brows|search/i);
    expect(lineStartingWith(note, 'Not available to guests:')).toContain('web search or browsing');
    expect(note).toContain('mention only the available abilities');
    expect(note).toContain('do not try any tool');
    expect(note).toContain('user ID 7654321');
    expect(note).toContain('Neo 设置 → 通道 → 编辑通道 → 白名单用户 ID');
    expect(note).not.toContain('Allowlisted user IDs');
    // 拒绝那句是对访客本人说的：「你的用户 ID」，不是「该发送者的用户 ID」（realrun 首轮实测措辞）。
    expect(note).toContain('speaking to them as "you"');
    expect(note).toContain('add your user ID 7654321');
    expect(note).not.toContain('the sender\'s user ID');
    expect(note).toContain('then send the request again');
  });

  it('names an ability only when one of its tools is on the allowlist the turn actually runs with', () => {
    const note = buildGuestChannelAccessNote(['read_pdf', 'Grep'], { senderId: '42', trustVia: 'allowlist' }, 'hello', 'zh-CN');
    const available = lineStartingWith(note, 'Available to the guest here:');
    expect(available).toBe('Available to the guest here: reading files on this computer.');

    const bare = buildGuestChannelAccessNote(['Grep'], { senderId: '42', trustVia: 'allowlist' }, 'hello', 'zh-CN');
    expect(lineStartingWith(bare, 'Available to the guest here:')).toBe('Available to the guest here: conversation only.');
  });

  // 真跑 v4：说明里中英两套界面名都给时，模型把「设置 → 通道 …」原样抄进了英文回复。
  // 界面名只给访客这条消息的语言；消息里没字可判时才看主人的界面语言。
  it('gives the screen names in the guest\'s own language only, so an English note carries no Chinese', () => {
    const guest = { senderId: '7654321', trustVia: 'allowlist' } as const;
    const en = buildGuestChannelAccessNote(['Read'], guest, 'Look up today\'s top AI news for me', 'zh-CN');
    expect(en).toContain('add your user ID 7654321 in Neo Settings → Channels → edit this channel → Allowlisted user IDs');
    expect(en).not.toMatch(/[\u3400-\u9fff]/);

    const zh = buildGuestChannelAccessNote(['Read'], guest, '帮我查一下今天的新闻', 'en-US');
    expect(zh).toContain('add your user ID 7654321 in Neo 设置 → 通道 → 编辑通道 → 白名单用户 ID');
    expect(zh).not.toContain('Allowlisted user IDs');

    expect(buildGuestChannelAccessNote(['Read'], guest, '👍', 'en-US')).toContain('Allowlisted user IDs');
    expect(buildGuestChannelAccessNote(['Read'], guest, '👍', 'zh-CN')).toContain('白名单用户 ID');
  });

  it('sends a Feishu/Lark guest to direct-message pairing instead of a settings field that channel does not have', () => {
    const guest = { senderId: 'ou_guest', trustVia: 'pairing' } as const;
    const zh = buildGuestChannelAccessNote(['Read'], guest, '帮我查一下今天的新闻', 'zh-CN');
    const en = buildGuestChannelAccessNote(['Read'], guest, 'Look up today\'s news', 'zh-CN');
    expect(zh).toContain('you can send this bot a direct message to get a pairing code');
    expect(zh).toContain('Neo 自动化 → 待过目');
    expect(en).toContain('Neo Automations → Review inbox');
    expect(en).not.toMatch(/[\u3400-\u9fff]/);
    for (const note of [zh, en]) {
      expect(note).not.toContain('ou_guest');
      expect(note).not.toMatch(/Allowlisted user IDs|白名单用户 ID/);
    }
  });
});
