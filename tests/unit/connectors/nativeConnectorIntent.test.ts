// Host tool exposure for native connectors must not inherit the stricter matcher used by the
// schedule confirm card precheck: foreground turns and scheduled runs (deferred preload) still
// need the Reminders tools for reminder reads/edits, including the built-in multi-source templates.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enabledNative: [] as string[] }));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ connectors: { enabledNative: mocks.enabledNative } }),
    getApiKey: () => undefined,
  }),
}));

import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { getNativeConnectorToolNamesForIntent } from '../../../src/host/connectors/nativeConnectorIntent';
import { buildCronAgentPrompt } from '../../../src/host/cron/cronAgentPrompt';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';

const REMINDER_TOOLS = ['reminders', 'reminders_create', 'reminders_update', 'reminders_delete'];

function enableReadyReminders(): void {
  mocks.enabledNative = ['reminders'];
  const registry = getConnectorRegistry();
  registry.configure([]);
  registry.register({
    id: 'reminders',
    label: 'reminders',
    capabilities: ['get_status'],
    getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: ['get_status'] }),
    async getStatus() { return this.getCachedStatus!(); },
    async execute() { return { data: null }; },
  });
}

function templateRunPrompt(id: string, locale: 'zh' | 'en'): string {
  const template = CRON_TEMPLATES.find((entry) => entry.id === id);
  if (!template) throw new Error(`template ${id} not found`);
  const { agentPrompt } = template.generate({}, locale);
  return buildCronAgentPrompt(agentPrompt, null, false, new Date('2026-12-16T01:00:00.000Z'), undefined, undefined, 'Asia/Shanghai');
}

describe('getNativeConnectorToolNamesForIntent keeps Reminders tools for reminder reads in schedule wording', () => {
  beforeEach(() => {
    enableReadyReminders();
  });

  it.each([
    '每天早上9点查看待办事项并整理成清单',
    '每天早上9点提醒我查看待办，现在先帮我看一下今天的待办',
  ])('exposes Reminders read and write tools for %s', (userText) => {
    expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual(expect.arrayContaining(REMINDER_TOOLS));
  });

  describe.each(['zh', 'en'] as const)('built-in template run prompts (%s)', (locale) => {
    it.each(['daily-lookahead', 'weekly-review'])('exposes Reminders tools when %s fires', (id) => {
      const userText = templateRunPrompt(id, locale);
      expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual(expect.arrayContaining(REMINDER_TOOLS));
    });
  });

  it('keeps the Reminders tools on the foreground allowlist for the mixed schedule + read-now sentence', async () => {
    const { getTextForegroundToolNamesForPrompt } = await import('../../../src/host/app/sessionCommandCenterBrain');
    const { isToolDeniedByRunPolicy } = await import('../../../src/host/tools/runToolPolicy');
    const allowedToolNames = getTextForegroundToolNamesForPrompt('每天早上9点提醒我查看待办，现在先帮我看一下今天的待办');
    for (const toolName of REMINDER_TOOLS) {
      expect(isToolDeniedByRunPolicy({ allowedToolNames }, toolName)).toBe(false);
    }
  });

  it('still withholds Reminders for a plain notification-style scheduled task', () => {
    expect(getNativeConnectorToolNamesForIntent({ userText: '每天早上10点提醒我喝水' })).toEqual([]);
  });
});

describe('private read continuation after a declined lookup', () => {
  beforeEach(enableReadyReminders);
  const priorMessages = [{ role: 'user' as const, content: 'Show my reminders' }];

  it.each(['OK, go ahead and read them.', '好的，继续查看吧'])('exposes only the read tool for %s', userText => {
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages })).toEqual(['reminders']);
  });

  it('keeps bare acknowledgements, unrelated topics and excluded connectors out', () => {
    const userText = 'OK, go ahead and read them.';
    expect(getNativeConnectorToolNamesForIntent({ userText: 'OK', priorMessages })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages, allowedConnectorIds: ['mail'] })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({
      userText, priorMessages: [...priorMessages, { role: 'user', content: 'Show my files' }],
    })).toEqual([]);
  });
});

function enableReadyCalendar(): void {
  mocks.enabledNative = ['calendar'];
  const registry = getConnectorRegistry();
  registry.configure([]);
  registry.register({
    id: 'calendar',
    label: 'calendar',
    capabilities: ['get_status'],
    getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: ['get_status'] }),
    async getStatus() { return this.getCachedStatus!(); },
    async execute() { return { data: null }; },
  });
}

describe('calendar agenda questions after prior calendar use (N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT)', () => {
  beforeEach(enableReadyCalendar);

  const AGENDA_PROMPTS = [
    '大后天我有什么安排？',
    '明天忙不忙',
    'What do I have on Friday?',
    'Am I free tomorrow?',
  ];
  const CALENDAR_WRITE_TOOLS = ['calendar_create_event', 'calendar_update_event', 'calendar_delete_event'];

  const priorByUserIntent = [
    { role: 'user' as const, content: '看一下我日历里大后天的安排' },
    { role: 'assistant' as const, content: '大后天 10:00 有下周排期核对。' },
  ];
  const priorByAssistantToolCall = [
    { role: 'user' as const, content: '帮我看下这周情况' },
    { role: 'assistant' as const, content: '已查看。', toolCalls: [{ name: 'calendar' }] },
  ];
  const unrelatedTurn = [
    { role: 'user' as const, content: '帮我把这段英文翻成中文' },
    { role: 'assistant' as const, content: '好的，翻译如下。' },
  ];

  it.each(AGENDA_PROMPTS)('exposes only read tool calendar for %s after prior explicit calendar user turn', (userText) => {
    const tools = getNativeConnectorToolNamesForIntent({ userText, priorMessages: priorByUserIntent });
    expect(tools).toEqual(['calendar']);
    for (const writeTool of CALENDAR_WRITE_TOOLS) {
      expect(tools).not.toContain(writeTool);
    }
  });

  it.each(AGENDA_PROMPTS)('exposes only read tool calendar for %s after prior assistant calendar tool call and unrelated turns in between', (userText) => {
    const priorMessages = [...priorByAssistantToolCall, ...unrelatedTurn];
    const tools = getNativeConnectorToolNamesForIntent({ userText, priorMessages });
    expect(tools).toEqual(['calendar']);
    for (const writeTool of CALENDAR_WRITE_TOOLS) {
      expect(tools).not.toContain(writeTool);
    }
  });

  it.each(AGENDA_PROMPTS)('adds no tool for %s when chat never used calendar or prior calendar turn was rewound/meta', (userText) => {
    expect(getNativeConnectorToolNamesForIntent({ userText })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages: unrelatedTurn })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({
      userText,
      priorMessages: [
        { role: 'assistant', content: '已查看。', visibility: 'rewound', toolCalls: [{ name: 'calendar' }] },
        { role: 'user', content: '看一下我日历里大后天的安排', visibility: 'rewound' },
        { role: 'user', content: '看一下我日历里大后天的安排', isMeta: true },
        { role: 'user', content: '看一下我日历里大后天的安排', source: 'automation' },
      ],
    })).toEqual([]);
  });

  it.each([
    '大后天我的安排？', '我明天的安排', '下周三的安排', '这个周末的行程', '12月28日的安排',
    '明天和后天的安排', '周一到周五的会议', '今天的会议安排', '明天有什么安排吗', '明天忙不忙呀',
  ])('exposes only read tool calendar for the dated agenda phrase %s', (userText) => {
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages: priorByUserIntent })).toEqual(['calendar']);
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages: unrelatedTurn })).toEqual([]);
  });

  it('adds only the calendar read tool when another connector is named in the same turn', () => {
    const userText = '看看邮箱有没有新邮件，另外明天忙不忙';
    const withoutHistory = getNativeConnectorToolNamesForIntent({ userText });
    expect(withoutHistory).not.toContain('calendar');
    expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages: priorByUserIntent }))
      .toEqual([...withoutHistory, 'calendar']);
  });

  it.each(['安排明天的会议', '准备明天的会议', '总结一下昨天的会议', '明天的会议纪要', '那明天安排吧'])(
    'does not treat %s as a dated agenda phrase', (userText) => {
      expect(getNativeConnectorToolNamesForIntent({ userText, priorMessages: priorByUserIntent })).toEqual([]);
    },
  );

  it('never matches requests to arrange something and still respects allowedConnectorIds', () => {
    expect(getNativeConnectorToolNamesForIntent({
      userText: '帮我安排一下出差行李清单',
      priorMessages: priorByUserIntent,
    })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({
      userText: '帮我安排一下明天的出差行李清单',
      priorMessages: priorByAssistantToolCall,
    })).toEqual([]);
    expect(getNativeConnectorToolNamesForIntent({
      userText: '大后天我有什么安排？',
      priorMessages: priorByUserIntent,
      allowedConnectorIds: ['mail'],
    })).toEqual([]);
  });

  it('preserves not-enabled read-only behavior when calendar is disabled in settings', () => {
    mocks.enabledNative = [];
    expect(getNativeConnectorToolNamesForIntent({
      userText: '大后天我有什么安排？',
      priorMessages: priorByUserIntent,
    })).toEqual(['calendar']);
  });
});

it('keeps inherited calendar scope beyond a short acknowledgement despite a partial view', () => {
  enableReadyCalendar();
  const priorMessages = ['在日历加个会', '好吧'].map(content => ({ role:'user' as const, content }));
  const input = { userText: '改到下午4点', priorMessages, signals: { calendar:false, reminders:false, mail:false } };
  expect(getNativeConnectorToolNamesForIntent(input)).toContain('calendar_create_event');
  expect(getNativeConnectorToolNamesForIntent({...input, allowedConnectorIds:['mail']})).not.toContain('calendar_create_event');
  expect(getNativeConnectorToolNamesForIntent({...input, userText:'换个话题', signals: {...input.signals, newTopic:true}})).not.toContain('calendar_create_event');
});
