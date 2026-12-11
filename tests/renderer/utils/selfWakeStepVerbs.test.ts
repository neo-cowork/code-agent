// ============================================================================
// N-FIX-COMMAND-CENTER-SURFACE-NO-SELFWAKE-TOOLS：时间线上看得出设了唤醒。
// 修前三个自唤醒工具四态都落「请求执行 / 正在执行 / 执行了工具操作 / …未成功」兜底；
// 这里走 humanizeToolStep / humanizeApprovedToolAction 公开入口，中英文逐态核对。
// ============================================================================
import { describe, expect, it } from 'vitest';
import type { ToolStepStatus } from '@shared/contract';
import { humanizeApprovedToolAction, humanizeToolStep } from '../../../src/renderer/utils/humanizeToolStep';
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const STATUSES: ToolStepStatus[] = ['pending-approval', 'running', 'completed', 'failed'];
const AT = '2026-12-05T09:00:00-08:00';

describe.each([['zh', zh], ['en', en]] as const)('自唤醒步骤句（%s）', (language, t) => {
  const forms = t.toolStepHumanize.selfWake;
  const twoHours = t.toolStepHumanize.selfWakeDurationUnits.hour.other.replace('{n}', '2');
  const at = formatDateTime(Date.parse(AT), language);
  const cases = [
    { label: 'sleep_until 绝对时间', name: 'sleep_until', args: { until: AT, reason: 'r' }, expect: (s: ToolStepStatus) => forms[s].at.replace('{when}', at) },
    { label: 'sleep_until PT2H', name: 'sleep_until', args: { until: 'PT2H', reason: 'r' }, expect: (s: ToolStepStatus) => forms[s].in.replace('{when}', twoHours) },
    { label: 'sleep_until 认不出的时间', name: 'sleep_until', args: { until: 'soon', reason: 'r' }, expect: (s: ToolStepStatus) => forms[s].time },
    { label: 'wake_on', name: 'wake_on', args: { job_id: 'job-sales-export', reason: 'r' }, expect: (s: ToolStepStatus) => forms[s].job },
    { label: 'wake_on_event', name: 'wake_on_event', args: { event: '每日销售导出', reason: 'r' }, expect: (s: ToolStepStatus) => forms[s].event.replace('{event}', '每日销售导出') },
  ];

  it.each(cases.flatMap((c) => STATUSES.map((status) => ({ ...c, status }))))(
    '$label · $status',
    ({ name, args, status, expect: expected }) => {
      const sentence = humanizeToolStep(name, args, t, undefined, status);
      expect(sentence).toBe(expected(status));
      expect(sentence).not.toBe(t.toolStepHumanize.domainActions[status].tool.operate);
      for (const leak of ['PT2H', 'T09:00', 'job-sales-export', name]) expect(sentence).not.toContain(leak);
    },
  );

  it('「你已允许」回执的动作句也说设唤醒', () => {
    const action = humanizeApprovedToolAction('sleep_until', { until: 'PT2H', reason: 'r' }, t);
    expect(action).not.toContain(t.toolStepHumanize.domainActions['pending-approval'].tool.operate);
    expect(action).toContain(twoHours);
  });
});
