import { chatInputZh } from '../../../src/renderer/i18n/chatInput';
// ============================================================================
// savedRoutineRows 纯函数测试（N-ROLE-ROUTINE-RESTATE）：
// 保存成功定义 → what/when/result 三行；角色绑定判据；resultChannel 标签解析。
// ============================================================================
import { describe, expect, it } from 'vitest';
import type { ChannelAccount } from '@shared/contract/channel';
import type { CronJobDefinition } from '../../../src/shared/contract';
import {
  buildSavedRoutineRestateRows,
  resolveSavedRoutineChannelLabel,
} from '../../../src/renderer/components/features/cron/savedRoutineRows';
import {
  cronJobBoundRoleId,
  isRoleBoundCronJob,
} from '../../../src/shared/cronRoleBinding';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronJobInput, buildDraftFromJob, createDefaultCronJobDraft, formatActionSummary } from '../../../src/renderer/components/features/cron/types';

const labels = {
  what: '检查什么',
  when: '什么时候',
  notifyWhen: '什么变化值得通知',
  fallbackNotifyWhen: '任务完成或发现异常时通知',
  result: '结果送到哪里',
  fallbackWhat: '按任务描述执行并整理结果',
  reviewInbox: chatInputZh.scheduleConfirm.reviewInbox,
  savedWhenEvent: '有新消息到达时',
  savedRolePrefix: '由 {role} 执行：',
  savedStatusLabel: '状态',
  savedStatusPaused: '当前已停用，点启用后才会按时跑',
  archiveLabel: '产出归档到',
  archiveUnknown: '所选项目（名称暂时读不到）',
};

function agentJob(overrides: Partial<CronJobDefinition> = {}): CronJobDefinition {
  return {
    id: 'job-1',
    runsOn: 'local',
    name: '每日巡检',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action: { type: 'agent', agentType: 'default', prompt: '看一圈邮件并汇总重点', roleId: 'role-x' },
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const accounts: ChannelAccount[] = [
  { id: 'acc-1', type: 'feishu', name: '工作飞书' } as ChannelAccount,
  { id: 'acc-2', type: 'http-api', name: '备用通道' } as ChannelAccount,
];

const catalog = {
  accounts,
  conversationsByAccount: {
    'acc-1': { conversations: [{ id: 'chat-1', name: '项目群' }] },
    'acc-2': { conversations: [] },
  },
};

describe('isRoleBoundCronJob / cronJobBoundRoleId', () => {
  it('agent + roleId 是角色绑定；roleId 空白不算', () => {
    expect(isRoleBoundCronJob(agentJob())).toBe(true);
    expect(isRoleBoundCronJob(agentJob({ action: { type: 'agent', agentType: 'default', prompt: 'p' } }))).toBe(false);
    expect(isRoleBoundCronJob(agentJob({ action: { type: 'agent', agentType: 'default', prompt: 'p', roleId: '   ' } }))).toBe(false);
  });

  it('role-wake 是角色绑定（roleId 必填）；shell/tool 不是', () => {
    expect(isRoleBoundCronJob(agentJob({
      action: { type: 'role-wake', roleId: 'role-x' },
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'days' },
    }))).toBe(true);
    expect(isRoleBoundCronJob(agentJob({ action: { type: 'shell', command: 'echo ok' } }))).toBe(false);
  });

  it('cronJobBoundRoleId 取动作里的 roleId，非角色动作给空串', () => {
    expect(cronJobBoundRoleId(agentJob())).toBe('role-x');
    expect(cronJobBoundRoleId(agentJob({
      action: { type: 'role-wake', roleId: 'role-y' },
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'days' },
    }))).toBe('role-y');
    expect(cronJobBoundRoleId(agentJob({ action: { type: 'shell', command: 'echo ok' } }))).toBe('');
  });
});

describe('resolveSavedRoutineChannelLabel', () => {
  it('未设置给空串（调用方落审核收件箱）', () => {
    expect(resolveSavedRoutineChannelLabel('', catalog)).toBe('');
  });

  it('目录命中账号且会话在目录：账号名 · 会话标题', () => {
    expect(resolveSavedRoutineChannelLabel('工作飞书:chat-1', catalog)).toBe('工作飞书 · 项目群');
  });

  it('会话不在目录（或账号没有会话目录）：只给账号名', () => {
    expect(resolveSavedRoutineChannelLabel('工作飞书:chat-404', catalog)).toBe('工作飞书');
    expect(resolveSavedRoutineChannelLabel('备用通道:chat-1', catalog)).toBe('备用通道');
  });

  it('账号已不在（unknown account）：给账号名一段，绝不透出原始 "<账号>:<会话id>" 串', () => {
    expect(resolveSavedRoutineChannelLabel('离职同事飞书:chat-1', catalog)).toBe('离职同事飞书');
  });

  it('accountKey 匹配账号 type 或名字（与表单字段同一口径）', () => {
    expect(resolveSavedRoutineChannelLabel('feishu:chat-1', catalog)).toBe('工作飞书 · 项目群');
  });
});

describe('buildSavedRoutineRestateRows', () => {
  it('agent+roleId：what 带角色前缀，when 是人话（非原始 cron 串），result 用解析标签', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({ resultChannel: '工作飞书:chat-1' }),
      roleDisplayName: '小星',
      channelLabel: '工作飞书 · 项目群',
      labels,
    });
    expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'result']);
    expect(rows[0].value).toBe('由 小星 执行：看一圈邮件并汇总重点');
    expect(rows[1].value).toBe('每天 09:00');
    expect(rows[1].value).not.toContain('*');
    expect(rows[2].value).toBe('工作飞书 · 项目群');
  });

  it('role-wake：无 prompt 时 what 回落到任务名，仍带角色前缀', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        name: '小星主动性',
        action: { type: 'role-wake', roleId: 'role-x' },
        scheduleType: 'every',
        schedule: { type: 'every', interval: 1, unit: 'days' },
      }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(rows[0].value).toBe('由 小星 执行：小星主动性');
    expect(rows[1].value).toBe('每 1 天');
    expect(rows[2].value).toBe(chatInputZh.scheduleConfirm.reviewInbox);
  });

  it('every / at / 复杂 cron 的人话 when（en 档按语言切换）', () => {
    const every = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        scheduleType: 'every',
        schedule: { type: 'every', interval: 2, unit: 'hours' },
      }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(every[1].value).toBe('每 2 小时');

    const at = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        scheduleType: 'at',
        schedule: { type: 'at', datetime: '2026-03-19T09:00:00' },
      }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(at[1].value).toMatch(/\d{2}\/\d{2} \d{2}:\d{2}/);

    const complex = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({ schedule: { type: 'cron', expression: '7 9-17/2 * * 1,3' } }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(complex[1].value).toBe('自定义时间 · 7 9-17/2 * * 1,3');

    const enRows = buildSavedRoutineRestateRows({
            job: agentJob(),
      roleDisplayName: 'Nova',
      channelLabel: '',
      labels: {
        ...labels,
        savedRolePrefix: 'Run by {role}: ',
        savedWhenEvent: 'When a new message arrives',
      },
      lang: 'en',
    });
    expect(enRows[0].value).toBe('Run by Nova: 看一圈邮件并汇总重点');
    expect(enRows[1].value).toBe('Daily at 09:00');
  });

  it('event 调度（channel 与 connector:mail 源）when 是固定句子，绝不空行', () => {
    const channelEvent = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        scheduleType: 'event',
        schedule: { type: 'event', source: 'channel', accountId: 'acc-1', eventName: 'message' },
      }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(channelEvent[1].value).toBe('有新消息到达时');
    expect(channelEvent[1].value).not.toBe('');

    const mailEvent = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        scheduleType: 'event',
        schedule: { type: 'event', source: 'connector', connector: 'mail', accountId: '我的邮箱', eventName: 'message' },
      }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(mailEvent[1].value).toBe('有新消息到达时');
  });

  it('行内容跟随保存的记录：record 的 goal 与调度是什么就显示什么', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        name: '记录里的名字',
        schedule: { type: 'cron', expression: '30 8 * * 1-5' },
      }),
      roleDisplayName: '小星',
      channelLabel: '备用通道',
      labels,
    });
    expect(rows[0].value).toBe('由 小星 执行：看一圈邮件并汇总重点');
    expect(rows[1].value).toBe('工作日 08:30');
    expect(rows[2].value).toBe('备用通道');
  });

  it('rework r1 回归：goal 超过 name 的 48 字截断时，what 显示完整 goal（跟记录的 prompt，不跟截断名）', () => {
    const goal = 'Read the competitor updates I follow and turn them into a one-page brief';
    expect(goal.length).toBeGreaterThan(48);
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        // 复刻 buildSimpleDraft 的 name 兜底：用户没起名时 name = goal 前 48 字（截在词中间）
        name: goal.slice(0, 48),
        action: { type: 'agent', agentType: 'default', prompt: goal, roleId: 'role-x' },
      }),
      roleDisplayName: 'Nova',
      channelLabel: '',
      labels: { ...labels, savedRolePrefix: 'Run by {role}: ' },
    });
    expect(rows[0].value).toBe(`Run by Nova: ${goal}`);
    expect(rows[0].value.endsWith('one-page brief')).toBe(true);
    // 48 字截断名「…and turn th」绝不能充当复述文本
    expect(rows[0].value).not.toBe(`Run by Nova: ${goal.slice(0, 48)}`);
  });

  it('agent 记录 prompt 空白时 what 回落到任务名（buildScheduleConfirmRows 既有口径）', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({
        name: '记录里的名字',
        action: { type: 'agent', agentType: 'default', prompt: '   ', roleId: 'role-x' },
      }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(rows[0].value).toBe('由 小星 执行：记录里的名字');
  });

  it('what 行只遮罩展示值，保存记录里的 prompt 保持原文', () => {
    const prompt = '备份笔记 --password=hunter2xyz';
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({ action: { type: 'agent', agentType: 'default', prompt, roleId: 'role-x' } }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(rows[0].value).toBe('由 小星 执行：备份笔记 --password=***REDACTED***');
    expect(rows[0].value).not.toContain('hunter2xyz');
    expect((agentJob({ action: { type: 'agent', agentType: 'default', prompt, roleId: 'role-x' } }).action as { prompt: string }).prompt)
      .toBe(prompt);
  });

  // N-ROLE-ROUTINE-RESTATE-FU1-FU1：copy-to-cloud 一律 enabled:false，用户读着
  // 「每天 09:00」会以为它会跑——停用副本必须出第四行「状态」讲清楚。
  it('停用副本追加第四行「状态」，启用任务保持恰好三行', () => {
    const disabled = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({ enabled: false }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(disabled.map((row) => row.key)).toEqual(['what', 'when', 'result', 'status']);
    expect(disabled[3]).toEqual({
      key: 'status',
      label: '状态',
      value: '当前已停用，点启用后才会按时跑',
    });

    const enabled = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob(),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(enabled.map((row) => row.key)).toEqual(['what', 'when', 'result']);
  });

  it('en 语言档：停用副本的第四行是英文停用提示', () => {
    const rows = buildSavedRoutineRestateRows({
            job: agentJob({ enabled: false }),
      roleDisplayName: 'Nova',
      channelLabel: '',
      labels: {
        ...labels,
        savedRolePrefix: 'Run by {role}: ',
        savedStatusLabel: 'Status',
        savedStatusPaused: 'Currently paused — it will only run on schedule after you turn it on.',
      },
      lang: 'en',
    });
    expect(rows).toHaveLength(4);
    expect(rows[3]).toEqual({
      key: 'status',
      label: 'Status',
      value: 'Currently paused — it will only run on schedule after you turn it on.',
    });
  });
});

// N-CRON-MORNING-TRIAGE-REST1：保存前确认卡（notifyWhenRow + create 输入形状 +
// 无角色前缀）。同一份 builder，不另立措辞。
describe('buildSavedRoutineRestateRows · 预保存确认卡（notifyWhenRow）', () => {
  function roleLessInput(overrides: Partial<CronJobDefinition> = {}): CronJobDefinition {
    return agentJob({
      action: { type: 'agent', agentType: 'default', prompt: '盯竞品并汇总' },
      ...overrides,
    });
  }

  it('notifyWhenRow：四行 what/when/notifyWhen/result，无角色前缀，notifyWhen 走兜底文案', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: roleLessInput(),
      channelLabel: '',
      labels,
      notifyWhenRow: true,
    });
    expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'notifyWhen', 'result']);
    expect(rows[0].value).toBe('盯竞品并汇总');
    expect(rows[0].value).not.toContain('执行：');
    expect(rows[1].value).toBe('每天 09:00');
    expect(rows[2]).toEqual({ key: 'notifyWhen', label: '什么变化值得通知', value: '任务完成或发现异常时通知' });
  });

  it('notifyWhenRow：设了 urgencyCriteria 时 notifyWhen 行陈述判据原文', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: roleLessInput({
        action: {
          type: 'agent', agentType: 'default', prompt: '盯竞品并汇总',
          urgencyCriteria: '只有老板发来的邮件算今天必须处理',
        },
      }),
      channelLabel: '',
      labels,
      notifyWhenRow: true,
    });
    expect(rows[2].value).toBe('只有老板发来的邮件算今天必须处理');
  });

  it('notifyWhenRow：action.notifyWhen 优先于 urgencyCriteria', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: roleLessInput({
        action: {
          type: 'agent', agentType: 'default', prompt: '盯竞品并汇总',
          notifyWhen: '发现新版本发布才通知', urgencyCriteria: '只有老板发来的邮件算今天必须处理',
        },
      }),
      channelLabel: '',
      labels,
      notifyWhenRow: true,
    });
    expect(rows[2].value).toBe('发现新版本发布才通知');
  });

  it('notifyWhenRow：非 agent 动作不出 notifyWhen 行（通知判据只挂在 agent 执行链上）', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({ action: { type: 'shell', command: 'echo ok' } }),
      channelLabel: '',
      labels,
      notifyWhenRow: true,
    });
    expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'result']);
  });

  it('不开 notifyWhenRow 照旧三行（保存后复述视图形状不变）', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: agentJob({ action: { type: 'agent', agentType: 'default', prompt: 'p', urgencyCriteria: '判据' } }),
      roleDisplayName: '小星',
      channelLabel: '',
      labels,
    });
    expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'result']);
  });

  it('接受 buildCronJobInput 产出的 create 输入形状（id/createdAt/updatedAt 缺席）', () => {
    const draft = {
      ...createDefaultCronJobDraft(),
      name: '盯竞品',
      actionType: 'agent' as const,
      agentType: 'default',
      agentPrompt: '盯竞品并汇总',
      scheduleType: 'cron' as const,
      cronExpression: '0 9 * * *',
    };
    const input = buildCronJobInput(draft);
    expect('id' in input).toBe(false);
    const rows = buildSavedRoutineRestateRows({ job: input, lang: 'zh', channelLabel: '', labels, notifyWhenRow: true });
    expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'notifyWhen', 'result']);
    expect(rows[1].value).toBe('每天 09:00');
  });
});

describe('saved Morning triage read-only wording', () => {
  it.each([
    ['zh', '上一个句子。', '不要调用 mail_send 或 mail_draft，也不要调用 calendar_create_event、calendar_update_event、calendar_delete_event，以及任何会新建、修改或删除日程的工具；草稿只写在这份晨报里，不要发出去。',
      '这次运行只读不写：不要替我发信，不要把草稿存进邮箱，也不要新建、改动或删除任何日程；草稿只写在这份晨报里。', '最后单独一行。'],
    ['en', 'Previous sentence. ', 'Do not call mail_send or mail_draft, do not call calendar_create_event, calendar_update_event, calendar_delete_event, or any tool that would create, modify, or delete calendar events; drafts live only in this morning brief and must not be sent out.',
      'This run is read-only: do not send anything from my mailbox, do not save drafts there, and do not create, change, or delete any calendar event; drafts live only in this morning brief.', ' Next sentence.'],
  ] as const)('%s: only the exact old sentence changes in the editor, detail and both cards', (lang, before, oldSentence, newSentence, after) => {
    const editedSentence = oldSentence.replace('mail_send', 'mail_send!');
    for (const [input, expected] of [[oldSentence, newSentence], [editedSentence, editedSentence]]) {
      const prompt = `${before}${input}${after}`;
      const display = `${before}${expected}${after}`;
      const action = Object.freeze({ type: 'agent' as const, agentType: 'default', prompt, roleId: 'role-x' });
      const job = Object.freeze(agentJob({ action }));
      const draft = buildDraftFromJob(job);
      expect.soft(formatActionSummary(job, lang), 'detail summary').toBe(display);
      expect.soft(draft.agentPrompt, 'editor draft').toBe(display);
      const scheduleOnly = buildCronJobInput({ ...draft, cronExpression: '30 10 * * *' }, undefined, true);
      expect.soft(scheduleOnly.action, 'schedule-only edit preserves the approval fingerprint').toMatchObject({ prompt });
      expect.soft(scheduleOnly.schedule).toMatchObject({ expression: '30 10 * * *' });
      const changedInstructions = `${display}\n${after}`;
      const changed = buildCronJobInput({ ...draft, agentPrompt: changedInstructions }, undefined, true);
      expect.soft(changed.action, 'an explicit instruction edit is persisted').toMatchObject({ prompt: changedInstructions.trim() });
      expect.soft(buildCronJobInput(draft).action, 'a new copy uses the displayed instructions').toMatchObject({ prompt: display });
      for (const notifyWhenRow of [false, true]) {
        const rows = buildSavedRoutineRestateRows({ job, lang, labels, channelLabel: '', notifyWhenRow });
        expect.soft(rows[0].value, notifyWhenRow ? 'pending restatement' : 'saved restatement').toBe(display);
      }
      expect(job.action).toBe(action);
      expect(action.prompt).toBe(prompt);
    }
  });
});

describe('buildSavedRoutineRestateRows · 归档项目行', () => {
  const withArchive = (id: string) => agentJob({
    action: { type: 'agent', agentType: 'default', prompt: '看一圈邮件并汇总重点', libraryProjectId: id },
  });

  it('有归档项目：result 之后出 archive 行，值是项目名而非 id', () => {
    const rows = buildSavedRoutineRestateRows({
      lang: 'zh',
      job: withArchive('proj-123'), channelLabel: '', labels, archiveProjectName: ' 季度复盘 ',
    });
    expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'result', 'archive']);
    expect(rows[3]).toEqual({ key: 'archive', label: '产出归档到', value: '季度复盘' });
  });

  it('名称读不到（缺省/空白）：落兜底文案，绝不透出 id；停用状态行仍排在最后', () => {
    for (const name of [undefined, '  ']) {
      const rows = buildSavedRoutineRestateRows({
        lang: 'zh',
        job: { ...withArchive('proj-123'), enabled: false }, channelLabel: '', labels, archiveProjectName: name,
      });
      expect(rows.map((row) => row.key)).toEqual(['what', 'when', 'result', 'archive', 'status']);
      expect(rows[3].value).toBe('所选项目（名称暂时读不到）');
      expect(JSON.stringify(rows)).not.toContain('proj-123');
    }
  });

  it('没有归档项目（缺省/空白 id/非 agent）：不出 archive 行', () => {
    for (const job of [
      agentJob(),
      withArchive('  '),
      agentJob({ action: { type: 'role-wake', roleId: 'role-x' }, scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' } }),
    ]) {
      const rows = buildSavedRoutineRestateRows({ lang: 'zh', job, channelLabel: '', labels, archiveProjectName: '不该出现' });
      expect(rows.map((row) => row.key)).not.toContain('archive');
    }
  });
});

describe('morning-triage restate summary', () => {
  it.each([
    ['zh', 'en', 'Review unread emails, chat messages, and calendar changes since last night, then group them by urgency.'],
    ['en', 'zh', '查看昨晚以来的未读邮件、即时消息和日历变动，按轻重缓急整理。'],
  ] as const)('localizes a saved %s prompt for the %s UI', (promptLanguage, lang, expected) => {
    const template = CRON_TEMPLATES.find(({ id }) => id === 'morning-triage')!;
    const draft = template.generate({ roleId: 'role-x' }, promptLanguage);
    const job = buildCronJobInput(draft);
    expect(job.action).toMatchObject({ prompt: draft.agentPrompt, roleId: 'role-x' });
    const rows = buildSavedRoutineRestateRows({ job, channelLabel: '', labels, lang });
    expect(rows.find(({ key }) => key === 'what')?.value).toBe(expected);
  });

  it('keeps a customized morning-triage goal visible', () => {
    const template = CRON_TEMPLATES.find(({ id }) => id === 'morning-triage')!;
    const draft = template.generate({}, 'en');
    const prompt = `${draft.agentPrompt} Also check the team inbox.`;
    const job = buildCronJobInput({ ...draft, agentPrompt: prompt });
    const rows = buildSavedRoutineRestateRows({ job, channelLabel: '', labels, lang: 'en' });
    expect(rows.find(({ key }) => key === 'what')?.value).toContain('Also check the team inbox.');
  });
});

describe('template summaries', () => {
  const values = {
    calendarId: 'team-calendar', baseAppToken: 'example-base', tableId: 'tblExample',
    task: 'Review questions', accountId: 'account', chatId: 'group', url: 'https://example.org',
  };

  for (const template of CRON_TEMPLATES) {
    it.each(['zh', 'en'] as const)(`${template.id} hides internal instructions (%s)`, (lang) => {
      const job = agentJob(buildCronJobInput(template.generate(values, lang)));
      const [what] = buildSavedRoutineRestateRows({ job, lang, labels, channelLabel: '' });
      expect(what.key).toBe('what');
      expect(what.value).not.toMatch(/<[^>]+>|\bIM\b|start_time|appTableRecord\.search|record_id/);
      expect(formatActionSummary(job, lang)).toBe(what.value);
    });
  }

  it.each(['feishu-calendar-conflict', 'feishu-table-change'])('%s follows the UI and preserves edits', (id) => {
    const template = CRON_TEMPLATES.find((item) => item.id === id)!;
    for (const lang of ['zh', 'en'] as const) {
      const draft = template.generate(values, lang === 'zh' ? 'en' : 'zh');
      const job = buildCronJobInput(draft);
      const [what] = buildSavedRoutineRestateRows({ job, lang, labels, channelLabel: '' });
      expect(what.value).toContain(lang === 'zh' ? '飞书' : 'Feishu');
      expect(what.value).not.toContain(values.baseAppToken);
      const prompt = draft.agentPrompt.replace('cron_snapshot', 'custom_snapshot');
      const edited = buildCronJobInput({ ...draft, agentPrompt: prompt });
      const [custom] = buildSavedRoutineRestateRows({ job: edited, lang, labels, channelLabel: '' });
      expect(custom.value).toBe(prompt);
    }
  });
});
