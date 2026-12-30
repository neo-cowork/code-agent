// ============================================================================
// N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-REVOKED-MIDRUN-STALE-GRANT
// Agenda follow-ups in a chat that already used the calendar must expose only
// the read-only `calendar` tool and carry the <calendar_fresh_read> turn rule.
// Kept in a separate file because sessionCommandCenterBrain.test.ts is near
// the 1000-line ESLint max-lines limit.
// ============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';

const connectorMocks = vi.hoisted(() => ({ enabledNative: [] as string[] }));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ connectors: { enabledNative: connectorMocks.enabledNative } }),
    getApiKey: () => undefined,
  }),
}));

import { classifyAgendaTurn } from '../../../src/host/connectors/calendarAgendaIntent';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import {
  getSessionCommandCenterBrainContextForPrompt,
  getTextForegroundToolNamesForPrompt,
} from '../../../src/host/app/sessionCommandCenterBrain';
import { getTextForegroundToolNames } from '../../../src/host/tools/protocolRegistry';
import { getDeferredToolsToPreloadForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../src/shared/telemetryRecovery';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';

const AGENDA_PROMPTS = [
  '大后天我有什么安排？',
  '明天忙不忙',
  'What do I have on Friday?',
  'Am I free tomorrow?',
  // Whole-utterance dated noun phrases and trailing particles.
  '大后天的安排？',
  '明天的会议',
  '后天的行程',
  '那大后天的安排呢？',
  '大后天有什么安排呀',
];
const CALENDAR_WRITE_TOOLS = ['calendar_create_event', 'calendar_update_event', 'calendar_delete_event'];

function enableReadyCalendar(): void {
  connectorMocks.enabledNative = ['calendar'];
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

describe('calendar agenda fresh-read foreground allowlist and turn rule', () => {
  beforeEach(enableReadyCalendar);

  const priorByUserIntent = [
    { role: 'user' as const, content: '看一下我日历里大后天的安排' },
    { role: 'assistant' as const, content: '大后天 10:00 有下周排期核对。' },
  ];
  const priorByAssistantToolCall = [
    { role: 'user' as const, content: '帮我查一下排期' },
    { role: 'assistant' as const, content: '已查。', toolCalls: [{ name: 'calendar' }] },
  ];
  const unrelatedTurn = [
    { role: 'user' as const, content: '帮我写一段产品介绍' },
    { role: 'assistant' as const, content: '好的。' },
  ];

  it.each(AGENDA_PROMPTS)('preloads only calendar reads for the scaffolded request %s', (prompt) => {
    const blocks = getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent);
    const content = wrapWithTurnSystemContext(blocks, prompt);
    expect(content).toContain('<calendar_fresh_read>');
    const preloaded = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      foregroundToolFace: true,
      messages: [
        { id: 'first', role: 'user', content: '查看日历', timestamp: 1 },
        { id: 'now', role: 'user', content, timestamp: 2 },
      ],
      turn: TurnState.forTest(),
    });
    expect(preloaded.filter(name => name.startsWith('calendar'))).toEqual(['calendar']);

    // The same wrapper must not become an explicit connector target on the next turn.
    const next = getTextForegroundToolNamesForPrompt('再试一次', undefined, undefined, [{ role: 'user', content }]);
    expect(next.filter(name => name.startsWith('calendar'))).toEqual([]);
  });

  it.each(AGENDA_PROMPTS)('exposes read-only calendar tool and <calendar_fresh_read> rule for %s after prior calendar use (including with unrelated turn in between)', (prompt) => {
    const histories: ReadonlyArray<ReadonlyArray<{
      role: 'user' | 'assistant';
      content: string;
      toolCalls?: ReadonlyArray<{ name: string }>;
    }>> = [
      priorByUserIntent,
      [...priorByUserIntent, ...unrelatedTurn],
      priorByAssistantToolCall,
      [...priorByAssistantToolCall, ...unrelatedTurn],
    ];
    for (const priorMessages of histories) {
      const face = getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, priorMessages);
      expect(face).toContain('calendar');
      for (const writeTool of CALENDAR_WRITE_TOOLS) {
        expect(face).not.toContain(writeTool);
      }

      const preloaded = getDeferredToolsToPreloadForTurn({
        enableToolDeferredLoading: true,
        foregroundToolFace: true,
        messages: [
          ...priorMessages.map((msg, idx) => ({
            id: `m-${idx}`,
            timestamp: idx + 1,
            role: msg.role,
            content: msg.content,
            ...(msg.toolCalls
              ? { toolCalls: msg.toolCalls.map((call, ci) => ({ id: `tc-${idx}-${ci}`, name: call.name, arguments: {} })) }
              : {}),
          })),
          { id: 'u-now', role: 'user' as const, content: prompt, timestamp: 100 },
        ],
        turn: TurnState.forTest(),
      });
      expect(preloaded).toContain('calendar');
      for (const writeTool of CALENDAR_WRITE_TOOLS) {
        expect(preloaded).not.toContain(writeTool);
      }

      const context = getSessionCommandCenterBrainContextForPrompt(prompt, priorMessages).join('\n');
      expect(context).toContain('<calendar_fresh_read>');
      expect(context).toContain('list_events');
      expect(context).toContain('do not repeat earlier events');
    }
  });

  it('includes <calendar_fresh_read> rule for a repeated explicit calendar read question, but not for calendar writes', () => {
    for (const prompt of ['看一下我日历里大后天的安排', 'Check my calendar for Friday']) {
      const context = getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent).join('\n');
      expect(context, prompt).toContain('<calendar_fresh_read>');
    }
    const writeContext = getSessionCommandCenterBrainContextForPrompt('帮我建一个明天下午3点的日程', priorByUserIntent).join('\n');
    expect(writeContext).not.toContain('<calendar_fresh_read>');
  });

  it('strips the calendar rule from displayed user text even with a trailing note', () => {
    const prompt = AGENDA_PROMPTS[0];
    const rules = getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent)
      .filter((block) => block.startsWith('<calendar_fresh_read>'));
    expect(rules).toHaveLength(1);
    const content = `${wrapWithTurnSystemContext(rules, prompt)}\n附注`;
    expect(stripTelemetryRecoveryNoticeOrResidue(content)).toBe(`${prompt}\n\n附注`);
  });

  it.each(AGENDA_PROMPTS)('adds no tool and no <calendar_fresh_read> rule for %s when chat never used calendar', (prompt) => {
    expect(getTextForegroundToolNamesForPrompt(prompt)).toEqual(getTextForegroundToolNames());
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, unrelatedTurn))
      .toEqual(getTextForegroundToolNames());
    expect(getSessionCommandCenterBrainContextForPrompt(prompt).join('\n'))
      .not.toContain('<calendar_fresh_read>');
    expect(getSessionCommandCenterBrainContextForPrompt(prompt, unrelatedTurn).join('\n'))
      .not.toContain('<calendar_fresh_read>');
  });

  it.each([
    ['明天下午有空吗？有的话建一个3点的会', 'calendar_create_event'],
    ['明天有哪些会议？都取消', 'calendar_delete_event'],
    ['What meetings do I have on Friday? Move them to 3pm.', 'calendar_update_event'],
    ['What meetings do I have on Friday? Cancel the first one.', 'calendar_delete_event'],
    ['明天有哪些会议？把第一个删了', 'calendar_delete_event'],
    ['明天下午有空吗？有空就约同事开会', 'calendar_create_event'],
    ['明天下午有空吗有空就约同事开会', 'calendar_create_event'],
    ["Cancel tomorrow's appointment, am I free tomorrow?", 'calendar_delete_event'],
    ['把明天下午的会取消，看看我下午有空吗', 'calendar_delete_event'],
    ['约张三明天下午3点碰头看看我有空吗', 'calendar_create_event'],
  ])('preserves existing write follow-up tools for a mixed read/write request: %s', (prompt, writeTool) => {
    const face = getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, priorByUserIntent);
    expect(face).toContain(writeTool);
    expect(getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent).join('\n'))
      .not.toContain('<calendar_fresh_read>');
  });

  it.each(['安排明天下午3点的会议', '帮我约明天下午3点的会议', '预约明天下午3点的会议'])(
    'preserves creation on dated meeting requests ending in a noun: %s', (prompt) => {
      expect(getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, priorByUserIntent))
        .toContain('calendar_create_event');
      expect(getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent).join('\n'))
        .not.toContain('<calendar_fresh_read>');
    },
  );

  it.each([
    '好的，再看看明天下午有什么安排', '那下周三下午呢，我有空吗', '明天下午3点到5点我有空吗', '老板问我周五忙不忙',
    'OK, am I free on Friday?', 'On Friday, what do I have?', 'My boss is asking: am I free on Friday?',
  ])('keeps the read-only face and rule for a question with a lead-in: %s', (prompt) => {
    const face = getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, priorByUserIntent);
    expect(face.filter(name => name.startsWith('calendar'))).toEqual(['calendar']);
    expect(getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent).join('\n'))
      .toContain('<calendar_fresh_read>');
  });

  it('keeps a clock-time noun phrase on the existing follow-up carry', () => {
    const prompt = '明天下午3点的会议';
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, priorByUserIntent))
      .toContain('calendar_create_event');
    expect(getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent).join('\n'))
      .not.toContain('<calendar_fresh_read>');
  });

  it('does not turn a meeting summary into a calendar lookup', () => {
    const prompt = '总结一下昨天的会议';
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, priorByUserIntent))
      .not.toContain('calendar');
    expect(getSessionCommandCenterBrainContextForPrompt(prompt, priorByUserIntent).join('\n'))
      .not.toContain('<calendar_fresh_read>');
  });

  it('never matches arrange requests and honors allowedConnectorIds exclusion', () => {
    const arrangePrompt = '帮我安排一下出差行李清单';
    expect(getTextForegroundToolNamesForPrompt(arrangePrompt, undefined, undefined, priorByUserIntent))
      .toEqual(getTextForegroundToolNames());
    expect(getSessionCommandCenterBrainContextForPrompt(arrangePrompt, priorByUserIntent).join('\n'))
      .not.toContain('<calendar_fresh_read>');

    const excludedFace = getTextForegroundToolNamesForPrompt('大后天我有什么安排？', ['mail'], undefined, priorByUserIntent);
    expect(excludedFace).not.toContain('calendar');
  });
});

describe('agenda turns are recognised by their words, not by a list of sentence shapes', () => {
  beforeEach(enableReadyCalendar);

  const calendarRead = [
    { role: 'user' as const, content: '看一下我日历里大后天的安排' },
    { role: 'assistant' as const, content: '大后天 10:00 有下周排期核对。', toolCalls: [{ name: 'calendar' }] },
  ];
  type History = NonNullable<Parameters<typeof getTextForegroundToolNamesForPrompt>[3]>;
  const calendarTools = (prompt: string, history: History = calendarRead) =>
    getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, history).filter(name => name.startsWith('calendar'));
  const hasRule = (prompt: string, history: History = calendarRead) =>
    getSessionCommandCenterBrainContextForPrompt(prompt, history).join('\n').includes('<calendar_fresh_read>');

  const QUESTIONS = [
    '后天有安排没有', '明天几点开会', '周末有啥事吗', '看看我大后天都有啥', '大后天日子排得满吗', '列一下明天的会议',
    '明天上午有几个会议', '再说一遍大后天的安排', '下个星期的安排', '十二月二十九日有什么安排', '我的安排变了吗',
    '明天上午的会取消了吗', '我这周哪天有空', '周五有 meeting 吗',
    "Tomorrow's meetings?", 'My schedule for Friday', "What's on for tomorrow?", 'Do I have time tomorrow morning?',
    'When is my first meeting tomorrow?', 'What does my day look like tomorrow?', 'How many meetings do I have next week?',
  ];

  it.each(QUESTIONS)('re-reads the calendar, read-only, for %s', (prompt) => {
    expect(calendarTools(prompt)).toEqual(['calendar']);
    expect(hasRule(prompt)).toBe(true);
    // The same words in a chat that never used the calendar change nothing.
    expect(calendarTools(prompt, [])).toEqual([]);
    expect(hasRule(prompt, [])).toBe(false);
  });

  it.each(['明天下午我有空吗', '明天上午有几个会议', '周五下午3点我忙吗'])(
    'never takes write tools away because of an unknown word next to: %s', (question) => {
      expect(calendarTools(question)).toEqual(['calendar']);
      const prompt = `老板和客户想知道${question}`;
      expect(calendarTools(prompt)).toEqual(['calendar', ...CALENDAR_WRITE_TOOLS]);
      expect(hasRule(prompt)).toBe(true);
    },
  );

  it.each(['那明天呢？', '周五呢', 'What about Friday?', 'And tomorrow?'])(
    'lets a bare day repeat the previous request only: %s', (prompt) => {
      const thanks = [{ role: 'user' as const, content: '好的' }, { role: 'assistant' as const, content: '嗯。' }];
      for (const history of [calendarRead, [...calendarRead, ...thanks], [...calendarRead, { role: 'user' as const, content: '后天呢' }]]) {
        expect(calendarTools(prompt, history)).toEqual(['calendar']);
        expect(hasRule(prompt, history)).toBe(true);
      }
      const afterWrite = [...calendarRead, { role: 'user' as const, content: '帮我建一个周四下午的日程' }];
      const afterOther = [...calendarRead, { role: 'user' as const, content: '上海今天天气怎么样' }];
      expect(calendarTools(prompt, afterWrite)).not.toEqual(['calendar']);
      expect(calendarTools(prompt, afterOther)).toEqual([]);
      expect(hasRule(prompt, afterWrite) || hasRule(prompt, afterOther)).toBe(false);
    },
  );

  it.each([
    '帮我把明天的会议改到后天', '把周五的安排都删了', '明天下午2点到3点有空吗，有的话占一下', '大后天有几个会？把最后一个取消',
    '明天下午有会吗，没有的话帮我排一个', 'Is Friday at 3pm free? If so, book it', 'What do I have on Friday? Cancel everything',
  ])('keeps the write tools and adds no rule when the turn also asks for a change: %s', (prompt) => {
    expect(calendarTools(prompt)).toEqual(['calendar', ...CALENDAR_WRITE_TOOLS]);
    expect(hasRule(prompt)).toBe(false);
  });

  it.each(['明天下午3点开会？', '周五下午开会行吗', '周五下午开会吗', '明天下午可以开会吗'])(
    'keeps the write tools when the turn may propose a time: %s', (prompt) => {
      expect(calendarTools(prompt)).toEqual(['calendar', ...CALENDAR_WRITE_TOOLS]);
    },
  );

  it.each(['明天下午的会议', '今晚的会', '12月29日的会议'])(
    'keeps the write tools when the turn may answer "which one should I cancel?": %s', (prompt) => {
      expect(calendarTools(prompt)).toEqual(['calendar', ...CALENDAR_WRITE_TOOLS]);
    },
  );

  it.each([
    '明天北京天气怎么样', '今天的新闻有哪些', '昨天的会议有什么结论', '明天会议的PPT怎么写', '大后天是几号', '明天会下雨吗',
    '帮我写一份明天的演讲稿', '这个会议纪要写得怎么样', '时间管理有什么方法', '每天早上8点告诉我当天有什么安排',
    'Is it free?', 'Is that available?', '满了吗', '还有时间吗', '最近在忙什么', '今天是周几', 'What are events?',
    '明天有个客户会议', '昨天的会议有什么结论', '看一下昨天会议的录音', '明天有什么好看的电影',
    "What's the weather tomorrow?", "Summarize yesterday's meeting", 'Is there a free version?', "Draft an agenda for tomorrow's kickoff",
  ])('leaves other requests alone: %s', (prompt) => {
    expect(calendarTools(prompt)).toEqual([]);
    expect(hasRule(prompt)).toBe(false);
  });

  it.each([
    '大后天我有什么约会？', '大后天有哪些约会', '大后天有啥预约', '大后天排了什么活动？', '大后天有什么新的安排？', '大后天有没有新的安排',
    "What's on my plate on Friday?", 'Is my schedule full on Friday?', 'Is my afternoon clear tomorrow?', 'Is my week open next week?',
    '大后天有什么重要的会议？', 'Any important meetings on Friday?', '大后天我有几个会要开？', 'Do I have an early meeting tomorrow?',
  ])('an extra or unknown word does not hide a dated agenda question: %s', (prompt) => {
    expect(calendarTools(prompt)).toEqual(['calendar']);
    expect(hasRule(prompt)).toBe(true);
    expect(calendarTools(prompt, [])).toEqual([]);
    expect(hasRule(prompt, [])).toBe(false);
  });

  it('recognises every generated day × question × agenda word, with or without a describing word', () => {
    const missed: string[] = [];
    for (const day of ['大后天', '下周三', '周五晚上', '12月29日', '3天后', '本周']) {
      for (const ask of ['有什么', '有哪些', '有没有', '有啥', '有几个', '排了什么', '都有些什么']) {
        for (const extra of ['', '新的', '重要的', '客户']) {
          for (const noun of ['安排', '会议', '活动', '约会', '预约', '计划', '行程']) {
            const prompt = `${day}我${ask}${extra}${noun}？`;
            if (!classifyAgendaTurn(prompt)) missed.push(prompt);
          }
        }
      }
    }
    expect(missed).toEqual([]);
  });

  it.each(['把日历里的会议提前半小时', '日历里那个会往后挪挪', 'Push the calendar event back a bit', '看一下我日历里大后天的安排'])(
    'a bare day never takes away write tools the previous request had: %s', (previous) => {
      const history = [...calendarRead, { role: 'user' as const, content: previous }, { role: 'assistant' as const, content: '哪天？' }];
      for (const prompt of ['明天下午？', '周五下午呢', '那12月29日呢？']) {
        expect(calendarTools(prompt, history)).toEqual(['calendar', ...CALENDAR_WRITE_TOOLS]);
      }
    },
  );

  it('never narrows a turn that adds a change request to the question', () => {
    const narrowed: string[] = [];
    for (const question of ['看看明天下午的会议', '明天下午有空吗', '周五下午的安排', "What's on for tomorrow afternoon", 'Am I free tomorrow at 3pm']) {
      for (const change of ['更新到周五', '更新一下', '变到周五', '重新安排', '安排', '帮我安排', '要开会', '到周五', '取消了吧', '预约', 'do it', 'have it on Friday', 'clear my afternoon', '3点会议', '下午4点', '周五', '周五的会议', 'new meeting at 3pm', 'Friday']) {
        for (const turn of [`${question}，${change}`, `${question}？${change}`, `${question}，然后${change}`, `${question}。${change}，谢谢`]) {
          if (classifyAgendaTurn(turn) === 'only') narrowed.push(turn);
        }
      }
    }
    expect(narrowed).toEqual([]);
    expect(calendarTools('看看明天下午的会议，更新到周五')).toEqual(['calendar', ...CALENDAR_WRITE_TOOLS]);
  });

  it('finds the question at the end of a long paste without narrowing the turn', () => {
    const prompt = `${'会议记录：客户提到预算和排期。'.repeat(400)}\n看完告诉我，明天我有空吗？`;
    expect(calendarTools(prompt)).toEqual(['calendar']);
    expect(hasRule(prompt)).toBe(true);
  });
});
