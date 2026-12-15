import { describe, expect, it } from 'vitest';
import { getTextForegroundToolNamesForPrompt, getSessionCommandCenterTurnRulesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { getDeferredToolsToPreloadForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { TurnState } from '../../../src/host/agent/runtime/turnState';

describe('scheduled inventory foreground routing', () => {
  it.each([
    '设计师名下在跑什么', '我有哪些定时任务', '查看分析师的定时任务', '列出已暂停的自动化任务',
    "Use list_scheduled_tasks to show the Designer's scheduled tasks, including paused ones and their next run when scheduled.",
    'Which scheduled tasks do I have?', 'List my routines',
  ])('queries live inventory without exposing a draft for %s', prompt => {
    const face = getTextForegroundToolNamesForPrompt(prompt);
    const preload = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      messages: [{ id: 'u', role: 'user', content: prompt, timestamp: 1 }],
      turn: TurnState.forTest(),
    });
    for (const names of [face, preload]) {
      expect(names).toContain('list_scheduled_tasks');
      expect(names).not.toContain('schedule_task');
    }
    expect(getSessionCommandCenterTurnRulesForPrompt(prompt).join(' ')).toContain('call list_scheduled_tasks');
  });

  it.each([
    '项目名下有哪些文件', '看看自动化测试结果', '定时任务是什么', '什么是定时任务', '设计师名下在跑什么脚本',
    'show automation test results', 'What are scheduled tasks?', '怎么查看定时任务', 'delete my scheduled task', '查看定时任务日志', '每天早上9点汇总销售表', 'list my daily reminders'])(
    'does not route %s to inventory', prompt => {
      expect(getTextForegroundToolNamesForPrompt(prompt)).not.toContain('list_scheduled_tasks');
    });
});
