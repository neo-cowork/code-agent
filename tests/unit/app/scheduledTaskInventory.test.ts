import { describe, expect, it } from 'vitest';
import { getTextForegroundToolNamesForPrompt, getSessionCommandCenterTurnRulesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { getDeferredToolsToPreloadForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { isScheduleTaskChatIntent } from '../../../src/host/app/scheduleTaskChatIntent';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../src/shared/telemetryRecovery';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';

type Prior = { id: string; role: 'user' | 'assistant'; content: string; timestamp: number; visibility?: 'rewound' };

function scheduleTurn(prompt: string, prior: Prior[] = []) {
  const face = getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, prior);
  const preload = getDeferredToolsToPreloadForTurn({
    enableToolDeferredLoading: true,
    messages: [...prior, { id: 'u', role: 'user', content: prompt, timestamp: 1 }],
    turn: TurnState.forTest(),
  });
  const rules = getSessionCommandCenterTurnRulesForPrompt(prompt, prior).join('\n');
  return { face, preload, rules };
}

const said = (content: string, role: Prior['role'] = 'user', visibility?: Prior['visibility']): Prior =>
  ({ id: `${role}-${content}`, role, content, timestamp: 0, ...(visibility ? { visibility } : {}) });

describe('scheduled inventory foreground routing', () => {
  it.each([
    '设计师名下在跑什么', '我有哪些定时任务', '查看分析师的定时任务', '列出已暂停的自动化任务',
    "Use list_scheduled_tasks to show the Designer's scheduled tasks, including paused ones and their next run when scheduled.",
    'Which scheduled tasks do I have?', 'List my routines', 'list all my scheduled tasks',
    '设计师明天有哪些定时任务', '列出设计师每天早上运行的定时任务',
    '设计师的定时任务明天有哪些？', 'List my scheduled tasks for tomorrow',
    '定时任务清单', '帮我查一下定时任务，详细一点', '查看每天的定时任务',
    '我有哪些每周一的定时任务', '我今天有哪些定时任务', '给我一个定时任务清单',
    'Show my daily scheduled tasks', 'List my weekly routines',
    '列出设计师名下的定时任务，然后直接用这个清单工具把 Asset review 启用',
    '设计师有哪些定时任务？顺便把暂停的那个启用', '我有哪些定时任务，删掉不用的',
    'List my scheduled tasks and pause the morning one', '怎么查看我有哪些定时任务',
  ])('adds live inventory while preserving normal draft eligibility for %s', prompt => {
    const { face, preload, rules } = scheduleTurn(prompt);
    for (const names of [face, preload]) {
      expect(names).toContain('list_scheduled_tasks');
      expect.soft([...names].includes('schedule_task')).toBe(isScheduleTaskChatIntent(prompt));
    }
    expect(rules).toContain('call list_scheduled_tasks');
    expect.soft(rules.includes('<schedule_task_draft>')).toBe(isScheduleTaskChatIntent(prompt));
    expect.soft(rules).toContain('answer only from its result');
    expect.soft(rules).toContain("couldn't look it up");
    expect.soft(rules).toContain('use schedule_task');
    expect.soft(rules).not.toContain('open drafts or change tasks');
  });

  it.each([
    '帮我设一个定时任务，每天早上8点查一下天气',
    'Set up a scheduled task to show me the news every morning',
    '定时任务：每天早上8点查一下天气',
    '定时任务：每天早上查看有哪些邮件', '每天早上列出定时任务',
    '定时任务：每天早上9点告诉我有哪些会议',
    '我想要一个定时任务，每周五总结本周完成了哪些工作',
    '来个定时任务，每天早上告诉我有哪些新邮件',
    'Show unread emails every morning as a scheduled task',
    'Scheduled task: show me the news every morning',
    '帮我定个定时任务，每周五下午5点列出本周待办',
    '帮我安排一个定时任务，明天早上9点查看邮件',
    'Schedule a recurring task to find top news at 9am',
    'A scheduled task to show me the news daily',
    '帮我设一个定时任务：查一下天气',
    'Set up a scheduled task to show me the news',
  ])('keeps the creation draft and adds the read-only list beside it: %s', prompt => {
    const { face, preload, rules } = expectDraftAvailable(prompt);
    expect(face).toContain('list_scheduled_tasks');
    expect(preload).toContain('list_scheduled_tasks');
    expect(rules).toContain('use schedule_task');
  });

  it.each([
    '列出设计师名下的定时任务，然后直接用这个清单工具把 Asset review 启用',
    '定时任务是什么', '什么是定时任务', 'What are scheduled tasks?', '怎么查看定时任务',
    'delete my scheduled task', '查看定时任务日志', '每天早上9点汇总销售表', 'list my daily reminders',
    '帮我设一个定时任务，每天早上8点查一下天气', 'Set up a scheduled task to show me the news every morning',
  ])('exposes the read-only list wherever the draft rule points existing-task questions to it: %s', prompt => {
    const { face, preload, rules } = scheduleTurn(prompt);
    expect(rules).toContain('<schedule_task_draft>');
    expect(rules).toContain('查询已有任务使用只读清单工具');
    expect(face).toContain('list_scheduled_tasks');
    expect(preload).toContain('list_scheduled_tasks');
    expect(rules).toContain('call list_scheduled_tasks');
  });

  it.each([
    '定时任务：周末查看邮件', '来个定时任务，周末看看新闻',
    'Scheduled task: show me the news on weekends',
    '每周五下午总结这周做了哪些事，做成定时任务',
    '每天早上告诉我有哪些新邮件，做成定时任务',
    'Show unread emails every morning via a scheduled task',
    'Which stocks moved every morning? Make that a scheduled task',
  ])('preserves creation even when the inventory hint matches: %s', prompt => {
    expectDraftAvailable(prompt);
  });

  function expectDraftAvailable(prompt: string) {
    const { face, preload, rules } = scheduleTurn(prompt);
    expect.soft(face).toContain('schedule_task');
    expect.soft(preload).toContain('schedule_task');
    expect.soft(rules).toContain('<schedule_task_draft>');
    expect.soft(rules).not.toContain('open drafts or change tasks');
    expect.soft(rules).not.toContain('列出已有任务也不调用');
    return { face, preload, rules };
  }

  it('keeps direct schedule creation withholding delegate_task when payload contains 查一下', () => {
    const face = getTextForegroundToolNamesForPrompt('帮我设一个定时任务，每天早上8点查一下天气');
    expect(face).toContain('schedule_task');
    expect(face).toContain('list_scheduled_tasks');
    expect(face).not.toContain('delegate_task');
  });

  it.each(['我有哪些定时任务', '设计师名下在跑什么', 'List my routines'])(
    'strips the inventory rule as turn scaffolding when text follows the request: %s', prompt => {
      const rules = getSessionCommandCenterTurnRulesForPrompt(prompt);
      expect(rules.join('\n')).toContain('call list_scheduled_tasks');
      const recovered = stripTelemetryRecoveryNoticeOrResidue(`${wrapWithTurnSystemContext(rules, prompt)}\n附注`);
      expect(recovered).toBe(`${prompt}\n\n附注`);
    });

  it.each([
    [[said('设计师名下在跑什么'), said('设计师名下有两个定时任务', 'assistant')], '再查一次'],
    [[said('我有哪些定时任务'), said('三个', 'assistant')], '那分析师呢？'],
    [[said('设计师名下在跑什么'), said('两个', 'assistant'), said('再查一次'), said('一个', 'assistant')], 'And the analyst?'],
  ])('keeps the live list on follow-up turns after an inventory question: %#', (prior, prompt) => {
    const { face, preload, rules } = scheduleTurn(prompt, prior);
    expect(face).toContain('list_scheduled_tasks');
    expect(preload).toContain('list_scheduled_tasks');
    expect(rules).toContain('call list_scheduled_tasks');
  });

  it.each([
    [[said('帮我总结这份会议纪要'), said('好的', 'assistant')], '再查一次'],
    [[said('我有哪些定时任务', 'user', 'rewound'), said('帮我写封邮件')], '再查一次'],
    [[said('我有哪些定时任务'), said('三个', 'assistant'), said('帮我写封邮件'), said('写好了', 'assistant'), said('改短一点')], '再短一点'],
  ])('does not carry the list past unrelated or rewound turns: %#', (prior, prompt) => {
    const { face, preload, rules } = scheduleTurn(prompt, prior);
    expect(face).not.toContain('list_scheduled_tasks');
    expect(preload).not.toContain('list_scheduled_tasks');
    expect(rules).not.toContain('list_scheduled_tasks');
  });

  it.each([
    '项目名下有哪些文件', '看看自动化测试结果', '设计师名下在跑什么脚本', 'show automation test results',
    'Write a blog post about healthy morning routines', '帮我写一份项目计划任务分解'])(
    'does not route %s to inventory', prompt => {
      const { face, preload, rules } = scheduleTurn(prompt);
      expect(face).not.toContain('list_scheduled_tasks');
      expect(preload).not.toContain('list_scheduled_tasks');
      expect(rules).not.toContain('list_scheduled_tasks');
    });
});
