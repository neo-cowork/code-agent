// ============================================================================
// 晨间分诊模板 → 完成通知门（N-FIX-CRON-MORNING-TRIAGE-REALRUN-REALRUN）
// action 取模板真生成的那份（generate + buildCronJobInput，与推荐卡/从模板创建同一条路），
// 沿 cronAgentAction 成功尾段的生产接线 cronAgentRunHasAlert → cronNotifyQuietRound →
// buildCronAgentActionResult → notifyCronAgentExecution 数完成通知：can_wait/fyi 的
// 早晨安静（notifySuppressed），must_today 与缺头照常通知一次；清空判据回到每轮都通知。
// ============================================================================
import { afterEach, describe, expect, it, vi } from 'vitest';

const notifyState = vi.hoisted(() => ({ notifyTaskComplete: vi.fn() }));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: notifyState.notifyTaskComplete },
}));

import {
  CronFailureNoticeGate,
  cronNotifyQuietRound,
  notifyCronAgentExecution,
} from '../../../src/host/cron/cronFailurePolicy';
import { buildCronAgentActionResult, cronAgentRunHasAlert } from '../../../src/host/cron/cronNormalizers';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronJobInput, type CronJobDraft } from '../../../src/renderer/components/features/cron/types';
import { EXTERNAL_WATCH } from '../../../src/shared/constants/feishu';
import type { AgentAction, CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';

const JOB_ID = 'job-morning-triage';
const SESSION_ID = 'sess-morning-triage';

interface TemplateJob {
  definition: CronJobDefinition;
  action: AgentAction;
}

function morningTriageJob(
  language: 'zh' | 'en',
  values: Record<string, string> = {},
  edit: Partial<CronJobDraft> = {},
): TemplateJob {
  const template = CRON_TEMPLATES.find((tpl) => tpl.id === 'morning-triage');
  if (!template) throw new Error('morning-triage template not found');
  const input = buildCronJobInput({ ...template.generate(values, language), ...edit });
  if (input.action.type !== 'agent') throw new Error('morning-triage must build an agent action');
  return {
    definition: { ...input, id: JOB_ID, createdAt: 1, updatedAt: 1 } as CronJobDefinition,
    action: input.action,
  };
}

/** 一轮成功运行：与 executeCronAgentAction 成功尾段同序判门，结果交给完成通知出口。 */
function runCompleted(job: TemplateJob, finalAssistantText: string): ReturnType<typeof buildCronAgentActionResult> {
  const { definition, action } = job;
  const isExternalWatch = Boolean((action.context as Record<string, unknown> | undefined)?.[EXTERNAL_WATCH.CONTEXT_KEY]);
  const hasAlert = cronAgentRunHasAlert(action, { isExternalWatch, finalAssistantText });
  const quietWatchRound = isExternalWatch && !hasAlert;
  const notifyQuietRound = cronNotifyQuietRound(action, hasAlert, definition.id);
  const result = buildCronAgentActionResult(action, undefined, SESSION_ID, finalAssistantText, quietWatchRound, notifyQuietRound);
  const execution = {
    id: 'exec-morning-triage',
    jobId: definition.id,
    status: 'completed',
    scheduledAt: 0,
    startedAt: 0,
    completedAt: 1,
    duration: 1,
    retryAttempt: 0,
    sessionId: SESSION_ID,
    result,
  } as CronJobExecution;
  notifyCronAgentExecution(definition, execution, new CronFailureNoticeGate());
  return result;
}

function summaryRun(summaryLines: string[]): string {
  return ['今早的晨间分诊整理好了。', '<cron_summary>', ...summaryLines, '</cron_summary>'].join('\n');
}

const CAN_WAIT_RUN = summaryRun([
  'urgency: can_wait',
  '昨夜只有 1 封未读邮件：同事约下周三一起吃午饭，本周内回复即可，今天没有必须你本人处理的事。',
]);
const FYI_RUN = summaryRun([
  'urgency: fyi',
  '昨夜只有一封部门周报通知，仅供了解，不需要你回复或到场。',
]);
const MUST_TODAY_RUN = summaryRun([
  'urgency: must_today',
  '客户要求你今天 11:00 前本人到场签合同，只有你能签；另有一封午饭邀约可以稍后回复。',
]);
const NO_HEADER_RUN = summaryRun([
  '昨夜只有 1 封未读邮件：同事约下周三一起吃午饭，本周内回复即可。',
]);

const TEMPLATE_VARIANTS = [
  ['zh', {}],
  ['en', {}],
  ['zh', { roleId: 'assistant-lin' }],
] as const;

afterEach(() => {
  notifyState.notifyTaskComplete.mockClear();
  vi.restoreAllMocks();
});

describe.each(TEMPLATE_VARIANTS)('晨间分诊模板（%s %j）建出的任务：完成通知门', (language, values) => {
  it('模板 action 带缺省紧急判据、不带 notifyWhen，也不是外部监听任务', () => {
    const { action } = morningTriageJob(language, { ...values });
    expect(action.urgencyCriteria?.trim()).toBeTruthy();
    expect(action.notifyWhen).toBeUndefined();
    expect((action.context as Record<string, unknown> | undefined)?.[EXTERNAL_WATCH.CONTEXT_KEY]).toBeUndefined();
  });

  it.each([
    ['can_wait', CAN_WAIT_RUN],
    ['fyi', FYI_RUN],
  ] as const)('%s 早晨：结果打 notifySuppressed，完成通知 0 次，留一行可归因日志', (urgency, text) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = runCompleted(morningTriageJob(language, { ...values }), text);
    expect(result.urgency).toBe(urgency);
    expect(result.notifySuppressed).toBe(true);
    expect(notifyState.notifyTaskComplete).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(`[CronService] notify suppressed: urgency can_wait/fyi job=${JOB_ID}`);
  });

  it.each([
    ['must_today', MUST_TODAY_RUN, 'must_today', true],
    ['缺 urgency 头', NO_HEADER_RUN, 'fyi', false],
  ] as const)('%s：不打 notifySuppressed，完成通知 1 次', (_label, text, urgency, urgent) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = runCompleted(morningTriageJob(language, { ...values }), text);
    expect(result.urgency).toBe(urgency);
    expect(result).not.toHaveProperty('notifySuppressed');
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(notifyState.notifyTaskComplete.mock.calls[0]?.[0]).toMatchObject({ sessionId: SESSION_ID, jobId: JOB_ID, succeeded: true });
    expect(notifyState.notifyTaskComplete.mock.calls[0]?.[1]).toEqual({ force: true, urgent });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('晨间分诊：用户清空紧急判据', () => {
  it('回到每轮都通知：can_wait 早晨也发完成通知，结果不带 notifySuppressed', () => {
    const job = morningTriageJob('zh', {}, { agentUrgencyCriteria: '' });
    expect(job.action.urgencyCriteria).toBeUndefined();
    const result = runCompleted(job, CAN_WAIT_RUN);
    expect(result.urgency).toBe('can_wait');
    expect(result).not.toHaveProperty('notifySuppressed');
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
  });
});
