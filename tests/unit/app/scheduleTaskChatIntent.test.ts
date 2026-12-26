import { afterEach, describe, expect, it, vi } from 'vitest';
import { isScheduleTaskChatIntent } from '../../../src/host/app/scheduleTaskChatIntent';
import { getTextForegroundToolNamesForPrompt, getSessionCommandCenterTurnRulesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { getDeferredToolsToPreloadForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { ConnectorRegistry } from '../../../src/host/connectors/registry';

vi.mock('../../../src/host/services/core/configService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/configService')>();
  const config = Object.create(actual.getConfigService());
  config.getSettings = () => ({ connectors: { enabledNative: ['reminders'] } });
  return { ...actual, getConfigService: () => config };
});

const positives = [
  'Update reports/tracker.md every morning at 08:00',
  '每天早上 08:00 更新 reports/tracker.md',

  'create a scheduled task: every day at 9am turn yesterday’s sales sheet into a one-page summary',
  '每周五下午5点帮我把本周的会议纪要汇总成周报，建成定时任务',
  'schedule a one-time task for tomorrow 8am to export last month’s invoices',
  '每天早上9点汇总销售表', '每月1号自动生成报表', '每个工作日帮我导出报表',
  'automatically summarize sales every weekday', 'at 09:00 daily export invoices',
  'make this recurring', '创建自动化任务', '安排一次性任务：明天早上8点导出上个月的发票',
  '每天北京时间晚上 9 点提醒我整理周报',
  '每晚北京时间 9 点提醒我整理周报',
  '每早8点汇总行业新闻',
  '每晨7点半提醒我查看日程',
  '每小时检查一次价格变化',
  '每隔2小时提醒我喝水',
  '每两小时提醒我喝水',
  '每半小时检查一次服务器状态',
  '每隔半小时提醒我起身活动',
  '每周末上午10点整理一周笔记',
  '每个周末帮我备份照片',
  '每个月1号生成账单汇总',
  '每个星期五下午5点整理周报',
  '每礼拜一早上9点提醒开例会',
  '每个礼拜三发送项目同步',
  '每年1月1日提醒我续费会员',
  '定时提醒我提交周报',
  '定时汇总本周客户反馈',
  '定时备份桌面文档',
  '定时提醒我周一到周五早上9点交日报',
  '定时提醒我周一 到 周五早上9点交日报',
  'every night at 9pm Beijing time remind me to organize my weekly report',
  'every morning at 8am New York time summarize overnight updates',
  'every evening at 7pm remind me to review my notes',
  'every hour check service status',
  'hourly digest of team updates',
  'every weekend remind me to tidy up my downloads',
  'every Mon at 9am summarize open action items',
  'every Fri at 5pm remind me to send the weekly update',
  'every 2 hours remind me to stretch',
  'every 30 minutes check the status page',
  'every 3 days back up my notes',
  'every 2 weeks prepare the sprint summary',
  'every 6 months remind me to renew my domain',
];

function enableReadyReminders(): void {
  const native = new ConnectorRegistry('darwin');
  native.configure(['reminders']);
  // Registry platform and connector readiness are separate inputs. Simulate an
  // enabled, ready connector without depending on the CI host's native OS.
  const connector = native.get('reminders')!;
  vi.spyOn(connector, 'getCachedStatus').mockReturnValue({
    connected: true, readiness: 'ready', capabilities: connector.capabilities,
  });
  vi.spyOn(getConnectorRegistry(), 'get').mockImplementation((id) => native.get(id));
}

afterEach(() => vi.restoreAllMocks());

describe('scheduled-task exposure (never intercepts submission)', () => {
  it.each(positives)('foreground and preload both expose the registered tool: %s', (text) => {
    expect(isScheduleTaskChatIntent(text)).toBe(true);
    expect(getTextForegroundToolNamesForPrompt(text)).toContain('schedule_task');
    expect(getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true, messages: [{ id: 'u', role: 'user', content: text, timestamp: 1 }],
      turn: TurnState.forTest(),
    })).toContain('schedule_task');
  });

  it.each([
    'add automation tests to this repo',
    'remind me tomorrow 3pm to call Mr Wang',
    '帮我明天下午3点提醒联系王先生',
    '定时提醒我明天下午3点给客户打电话',
    '定时提醒我下周三下午3点给客户打电话',
    '定时提醒我这周五上午开会',
    '定时提醒我3月5号下午交材料',
    '定时提醒我2小时后吃药',
    '定时提醒我这个周末交报告',
    '定时提醒我下个周三下午3点给客户打电话',
    '定时提醒我明日开会',
    '定时提醒我后日下午交材料',
    '定时提醒我今夜检查门窗',
    '定时提醒我过两天交报告',
    '定时提醒我待会吃药',
    '定时提醒我等下喝水',
    '定时提醒我稍后回复邮件',
    '定时提醒我周三下午3点给客户打电话',
    '定时提醒我周末交报告',
    '请把段落每隔一行空开',
    'fix the backup error',
    'hello',
  ])('does not expose scheduling for %s', (text) => {
    expect(isScheduleTaskChatIntent(text)).toBe(false);
    expect(getTextForegroundToolNamesForPrompt(text)).not.toContain('schedule_task');
  });

  it('reminders suppression uses production foreground path and preserves one-shot reminders', () => {
    // Real native registry, platform-independent; no AppleScript is executed.
    enableReadyReminders();
    const recurring = getTextForegroundToolNamesForPrompt('every day at 9am remind me to summarize sales');
    expect(recurring).toContain('schedule_task');
    expect(recurring.filter((name) => name.startsWith('reminders'))).toEqual([]);
    expect(getTextForegroundToolNamesForPrompt('每天9点提醒我汇总销售表')).not.toContain('reminders_create');
    expect(getTextForegroundToolNamesForPrompt('remind me tomorrow 3pm to call Mr Wang')).toContain('reminders_create');
  });

  it.each([
    'show my weekly reminders',
    'list my daily reminders',
    'change my recurring reminder to Thursday',
    'delete my monthly reminder',
    '把每周例会的提醒改到周四',
    '查看每天的提醒事项',
    '删除每月缴费的提醒',
    '完成每周的待办',
  ])('preserves reminder management in foreground and preload: %s', (text) => {
    enableReadyReminders();
    const foreground = getTextForegroundToolNamesForPrompt(text);
    const preloaded = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true, messages: [{ id: 'u', role: 'user', content: text, timestamp: 1 }],
      turn: TurnState.forTest(),
    });
    for (const tools of [foreground, preloaded]) {
      expect(tools).toEqual(expect.arrayContaining(['reminders', 'reminders_update', 'reminders_delete']));
    }
  });

  it.each(['failed', 'unavailable'] as const)('still excludes a %s reminders connector', (readiness) => {
    enableReadyReminders();
    const connector = getConnectorRegistry().get('reminders')!;
    vi.mocked(connector.getCachedStatus!).mockReturnValue({
      connected: false, readiness, capabilities: connector.capabilities,
    });
    const text = 'show my weekly reminders';
    const preloaded = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true, messages: [{ id: 'u', role: 'user', content: text, timestamp: 1 }],
      turn: TurnState.forTest(),
    });
    for (const tools of [getTextForegroundToolNamesForPrompt(text), preloaded]) {
      expect(tools.filter((name) => name.startsWith('reminders'))).toEqual([]);
    }
  });

  it('keeps the ready-connector fixture usable on a Linux test host', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      enableReadyReminders();
      for (const text of ['show my weekly reminders', '把每周例会的提醒改到周四', '明天下午3点提醒我打电话']) {
        expect(getTextForegroundToolNamesForPrompt(text)).toEqual(
          expect.arrayContaining(['reminders', 'reminders_create', 'reminders_update', 'reminders_delete']),
        );
      }
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('loose exposure for how-to and failures only adds a per-turn model rule', () => {
    for (const text of ['how do I create a scheduled task in Neo?', 'the daily auto backup failed, check the log', 'delete my scheduled task']) {
      expect(getTextForegroundToolNamesForPrompt(text)).toContain('schedule_task');
      const rules = getSessionCommandCenterTurnRulesForPrompt(text).join('\n');
      expect(rules).toContain('不调用 schedule_task');
      expect(rules).toContain('用户确认前不创建任务');
    }
    expect(getSessionCommandCenterTurnRulesForPrompt('hello')).toEqual([]);
  });

  it.each([
    '每天北京时间晚上 9 点提醒我整理周报',
    '每晚北京时间 9 点提醒我整理周报',
    'every night at 9pm Beijing time remind me to organize my weekly report',
    'every 2 hours remind me to drink water',
    '每两小时提醒我喝水',
    '每半小时检查一次服务器状态',
    '定时提醒我提交周报',
    '定时提醒我周一到周五早上9点交日报',
    '定时提醒我周一 到 周五早上9点交日报',
  ])('withholds delegate_task and suppresses reminders on direct schedule creation: %s', (text) => {
    enableReadyReminders();
    const foreground = getTextForegroundToolNamesForPrompt(text);
    expect(foreground).toContain('schedule_task');
    expect(foreground).not.toContain('delegate_task');
    expect(foreground.filter((name) => name.startsWith('reminders'))).toEqual([]);
    expect(getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      messages: [{ id: 'u', role: 'user', content: text, timestamp: 1 }],
      turn: TurnState.forTest(),
    })).toContain('schedule_task');
  });

  it.each([
    '每晚9点提醒我完成周报',
    '每天提前10分钟提醒我开会',
    'every Fri at 5pm remind me to send the weekly update',
  ])('withholds delegate_task even when recurring creation text mentions 完成/提前/update: %s', (text) => {
    const foreground = getTextForegroundToolNamesForPrompt(text);
    expect(foreground).toContain('schedule_task');
    expect(foreground).not.toContain('delegate_task');
  });

  it.each([
    ['how-to en', 'how do I create a scheduled task in Neo?', false],
    ['how-to zh', '怎么创建每天执行的定时任务？', false],
    ['failure log en', 'the daily auto backup failed, check the log', false],
    ['failure log zh', '每天的自动备份失败了，帮我查一下日志', false],
    ['existing task delete', 'delete my scheduled task', false],
    ['reminder management zh', '查看每天的提醒事项', true],
    ['reminder management en', 'show my weekly reminders', true],
    ['one-shot reminder en', 'remind me tomorrow 3pm to call Mr Wang', true],
    ['one-shot reminder zh', '帮我明天下午3点提醒联系王先生', true],
    ['one-shot timed reminder zh', '定时提醒我明天下午3点给客户打电话', true],
    ['one-shot next-week timed reminder zh', '定时提醒我下周三下午3点给客户打电话', true],
    ['one-shot date timed reminder zh', '定时提醒我3月5号下午交材料', true],
    ['one-shot this-weekend timed reminder zh', '定时提醒我这个周末交报告', true],
    ['one-shot next-weekday timed reminder zh', '定时提醒我下个周三下午3点给客户打电话', true],
    ['one-shot tomorrow-variant timed reminder zh', '定时提醒我明日开会', true],
    ['one-shot day-after-tomorrow-variant timed reminder zh', '定时提醒我后日下午交材料', true],
    ['one-shot tonight-variant timed reminder zh', '定时提醒我今夜检查门窗', true],
    ['one-shot in-two-days timed reminder zh', '定时提醒我过两天交报告', true],
    ['one-shot soon timed reminder zh', '定时提醒我待会吃药', true],
    ['one-shot in-a-bit timed reminder zh', '定时提醒我等下喝水', true],
    ['one-shot later timed reminder zh', '定时提醒我稍后回复邮件', true],
    ['one-shot bare-weekday timed reminder zh', '定时提醒我周三下午3点给客户打电话', true],
    ['one-shot bare-weekend timed reminder zh', '定时提醒我周末交报告', true],
    ['daily news lookup zh', '帮我查一下每天的行业新闻，写一份今天的简报', false],
    ['hourly price summary zh', '总结一下每小时的价格变化', false],
    ['one-off auto generate zh', '帮我自动生成一份今天会议的纪要', false],
    ['one-off send weekly update en', 'send the weekly update', false],
    ['disable daily schedule zh', '关闭每天的周报定时任务', false],
    ['reschedule earlier zh', '把每周例会的提醒提前到周四', true],
    ['non-time interval spacing zh', '请把段落每隔一行空开', false],
    ['role proactivity', '每天最多提醒我一次', false],
    ['skill draft', '起草一个每天汇总日报的技能草稿', false],
    ['morning brief save draft', '存草稿 1，每天提醒我跟进', false],
    ['explicit Bash/script zh', '用 Bash 每天定时运行 backup.sh', false],
    ['explicit script/code en', 'write a python script to run daily in this repo', false],
    ['explicit role request', '让调研角色每天汇总行业动态', false],
    ['declined background in prompt', '每天北京时间晚上 9 点提醒我整理周报，别交给后台', false],
    ['noun modifier weekly notes', 'Weekly sync notes for q 403 review please', false],
  ])('preserves delegate_task for non-creation / special turn (%s): %s', (_label, text, expectReminders) => {
    enableReadyReminders();
    const foreground = getTextForegroundToolNamesForPrompt(text);
    expect(foreground).toContain('delegate_task');
    if (expectReminders) {
      expect(foreground.some((name) => name.startsWith('reminders'))).toBe(true);
    }
  });

  it('preserves delegate_task when an earlier user message declined background execution', () => {
    const foreground = getTextForegroundToolNamesForPrompt(
      '每晚北京时间 9 点提醒我整理周报',
      undefined,
      undefined,
      [{ role: 'user', content: '后面的事别交给后台' }],
    );
    expect(foreground).toContain('schedule_task');
    expect(foreground).toContain('delegate_task');
  });

  it('turn rule covers recurring reminders and named timezones without leaking forbidden scheduler identifiers', () => {
    const rules = getSessionCommandCenterTurnRulesForPrompt('每晚北京时间 9 点提醒我整理周报').join('\n');
    expect(rules).toContain('<schedule_task_draft>');
    expect(rules).toContain('周期提醒');
    expect(rules).toContain('北京时间');
    expect(rules).toContain('纽约时间');
    expect(rules).toContain('schedule_task');
    expect(rules).toContain('description 原样传入用户请求');
    expect(rules).toContain('用日常时间说法');
    for (const forbidden of ['TZ=Asia/Shanghai', 'cron', 'lane_key', 'submission_key', 'ToolSearch', 'Bash']) {
      expect(rules).not.toContain(forbidden);
    }
  });
});
