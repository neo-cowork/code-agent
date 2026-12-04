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

const EXPLICIT_GUEST_TOOL_NAMES: readonly string[] = [];
const OWNER_DATA_TOOLS = [
  'mail', 'calendar', 'reminders', 'MemoryRead', 'memory_search', 'EpisodicRecall', 'History',
  'SessionManager', 'read_clipboard', 'Read', 'Glob', 'Grep', 'ListDirectory', 'Blob',
  'ReadDocument', 'read_pdf', 'read_docx', 'read_xlsx', 'local_speech_to_text', 'meeting_records',
  'tmeetMeetingList', 'tmeetMeetingSearch', 'tmeetRecordList', 'tmeetRecordRead',
  'feishuMinutesSearch', 'feishuMinutesRead', 'space_list', 'space_query',
  'task_status', 'task_output', 'task_list', 'task_get', 'plan_review', 'plan_read',
  'plan_recover_recent_work', 'read_tool_result_archive', 'Skill', 'lsp', 'diagnostics',
];

describe('guest channel tool policy', () => {
  it('matches the explicit list on the real registry and defaults new read-only tools to denied', () => {
    expect(selectGuestChannelAllowedToolNames(getAllToolDefinitions())).toEqual(EXPLICIT_GUEST_TOOL_NAMES);
    const visible = selectGuestChannelAllowedToolNames([
      tool('FutureReadOnlyTool'),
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

    expect(visible).toEqual([]);
  });

  it('excludes each named owner-data tool, including platform-specific tools', () => {
    expect(selectGuestChannelAllowedToolNames(OWNER_DATA_TOOLS.map((name) => tool(name)))).toEqual([]);
  });

  it('rejects guest allowlist entries in the registered owner-data tool families', () => {
    const ownerDataNames = new Set(OWNER_DATA_TOOLS.map((name) => name.toLowerCase()));
    const ownerDataTools = getAllToolDefinitions().filter(({ name }) => (
      ownerDataNames.has(name.toLowerCase()) || /^(tmeet|feishuMinutes|space_|task_|plan_)/i.test(name)
    ));

    expect(ownerDataTools.map(({ name }) => name)).toContain('Read');
    expect(selectGuestChannelAllowedToolNames(ownerDataTools), 'registered owner-data tools must never be available to guests').toEqual([]);
  });
});

describe('guest channel access note', () => {
  it('describes the real guest allowlist as conversation only', () => {
    const allowed = selectGuestChannelAllowedToolNames(getAllToolDefinitions());
    const note = buildGuestChannelAccessNote(allowed, { senderId: '7654321', trustVia: 'allowlist' }, '帮我查一下今天的新闻', 'zh-CN');
    const available = lineStartingWith(note, 'Available to the guest here:');
    expect(note.split('\n')[0]).toBe('[Guest access]');
    expect(note).toContain('not on this channel\'s trusted list');
    expect(available).toBe('Available to the guest here: conversation only.');
    expect(available).not.toMatch(/files|mail|calendar|earlier conversations|web|online|internet|brows|search/i);
    const unavailable = lineStartingWith(note, 'Not available to guests:');
    expect(unavailable).toContain('web search or browsing');
    expect(unavailable).toContain("reading this computer's files, mail, calendar, reminders, clipboard, saved memory or earlier conversations");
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

  it('only describes abilities backed by the explicit guest tool list', () => {
    const definitions = getAllToolDefinitions();
    const guest = { senderId: '42', trustVia: 'allowlist' } as const;
    const allowed = selectGuestChannelAllowedToolNames(definitions);
    const prefix = 'Available to the guest here:';
    const listed = lineStartingWith(buildGuestChannelAccessNote(allowed, guest, 'hello', 'en-US'), prefix);
    // Passing every registered name must not activate any ability missing from the guest list.
    const allTools = lineStartingWith(buildGuestChannelAccessNote(definitions.map(({ name }) => name), guest, 'hello', 'en-US'), prefix);
    expect(allTools).toBe(listed);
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
