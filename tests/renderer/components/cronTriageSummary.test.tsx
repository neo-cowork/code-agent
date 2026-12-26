// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { CronReviewDigest } from '../../../src/renderer/components/features/cron/CronReviewDigest';
import { parseCronRunDigest, readCronDigestReason } from '../../../src/shared/cronRunDigest';
import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import { CronRunMessageFrame } from '../../../src/renderer/components/features/chat/MessageBubble/CronRunMessageFrame';
import type { CronRunDigest } from '../../../src/shared/cronRunDigest';

// Original result.digest.summary, before projection into the review inbox.
const original = `urgency: must_today
outcome 判定：邮箱已成功读取并完成汇总，日历与提醒事项为未连接（非读取失败），个人聊天按默认规则未读取，本次任务已完成。

今早（本轮）最要紧的一件事：Birch 协议需要你本人在今天 23:59 前签字回信，财务明天要凭签字放行订单，距截止只剩约 1 小时。

另有 3 件可等：本周周报草稿等你审批（还差 5 处内容补充）；12-12 的四封签字/合同邮件期限已过且仍未读，需确认是否已线下处理；一封下周午饭邀约只需回复去不去。2 件只需知道：一封推广邮件可忽略，以及更早的零散通知类未读可批量清理。

本次未能覆盖的来源：日历未连接，所以看不到今天的会议与改期变动；提醒事项未连接，看不到今天到期的待办 —— 两者都可以在 能力中心 > 连接器 打开后补上。未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）。

本次没有创建或修改任何文件。`;

afterEach(cleanup);

it('puts the signing request first in the collapsed historical preview', () => {
  const [, judgment, , signing] = original.split('\n');
  render(<CronReviewDigest digest={{ artifactCount: 0, summaryLine: judgment, summaryText: original }} />);
  const preview = screen.getByTestId('automation-review-summary');
  expect(preview.className).toContain('line-clamp-2');
  expect(preview.textContent?.split('\n')[0]).toBe(`· ${signing}`);
  fireEvent.click(screen.getByTestId('automation-review-summary-toggle'));
  expect(preview.textContent).toBe(`· ${original.slice(original.indexOf(signing))}`);
});

function renderRun(digest: CronRunDigest, source: string) {
  const execution = {
    id: 'execution', jobId: 'job', status: 'completed' as const, scheduledAt: 1, retryAttempt: 0,
    result: { agentType: 'default', prompt: '晨间分诊', sessionId: 'run', digest },
  };
  render(<>
    <CronExecutionList executions={[execution]} selectedExecutionId={null} onSelectExecution={() => undefined} />
    <CronExecutionDetail execution={execution} />
    <CronRunMessageFrame sessionId="run" source={source} renderSlice={(text) => text} />
  </>);
}

it('keeps the report in stored detail, new digests and tagged sessions', () => {
  const source = `<cron_summary>${original}</cron_summary>`;
  const report = original.split('\n\n').slice(1).join('\n\n');
  const digest = parseCronRunDigest(source);
  expect(readCronDigestReason(digest)).toBe(report);
  expect(digest.summary).toBe(`urgency: must_today\n${report}`);
  expect(digest.notDone).toBeUndefined();
  renderRun({ artifacts: [], summary: original }, source);
  expect(screen.getByTestId('cron-result-summary').textContent).toBe(report);
  expect(screen.getByTestId('cron-run-summary').textContent).toContain(report);
  expect(screen.getAllByText('完成')).toHaveLength(2);
  expect(screen.getByTestId('cron-run-summary').textContent).not.toContain('outcome');
});

it.each([
  '未读取：已连接的日历请求超时。',
  '日历没有读取成功，提醒事项未连接。',
  '邮箱已读取，提醒事项未连接，本次任务未完成。',
  '邮箱已读取，日历未能成功读取，提醒事项未连接。',
  '日历读取未成功，提醒事项未连接，邮箱已读取。',
  '日历没有完成汇总，提醒事项未连接。',
])('keeps the only failure reason and the incomplete verdict for %s', (reason) => {
  const summary = `urgency: fyi\r\n  OUTCOME判定 : ${reason}\r\noutcome: not_done`;
  const source = `[cron_summary]${summary}[/cron_summary]`;
  const digest = parseCronRunDigest(source);
  expect(digest.notDone).toBe(true);
  expect.soft(readCronDigestReason({ summary })).toBe(reason);
  expect(readCronDigestReason(digest)).toBe(reason);
  renderRun(digest, source);
  render(<CronReviewDigest digest={{ artifactCount: 0, summaryLine: summary, notDone: true }} />);
  expect(screen.getAllByText('未完成')).toHaveLength(2);
  for (const id of ['automation-review-summary', 'cron-execution-incomplete-reason', 'cron-result-summary', 'cron-run-summary']) {
    expect(screen.getByTestId(id).textContent).toContain(reason);
  }
  expect(document.body.textContent).not.toMatch(/outcome|not_done/i);
});

it('cleans before truncation and preserves ordinary prose and artifacts', () => {
  const prose = 'The outcome is pending. 请复核 outcome 判定：是否签字？';
  const source = `<cron_summary> Outcome  判定 ：${'邮件已读取，'.repeat(180)}本次任务已完成。\n\n${prose}\nartifact: report.md</cron_summary>`;
  expect(parseCronRunDigest(source)).toEqual({ summary: prose, artifacts: ['report.md'] });
  expect(readCronDigestReason({ fullSummary: original, summary: '旧预览' })).toBe(original.split('\n\n').slice(1).join('\n\n'));
});

it.each(['按规则视为', '按规则算', '按规则算作', '按默认规则视为', '按照多来源规则算'])('drops %s完成 before the collapsed signing line', (verb) => {
  const signing = 'Birch 协议需要你本人在今天 23:59 前签字回信。';
  const report = `${signing}\n\n日历未连接，请前往能力中心连接。`;
  const summary = `outcome 判定：邮箱已读取，日历未连接，${verb}完成。\n\n${report}`;
  const source = `<cron_summary>${summary}</cron_summary>`;
  render(<CronReviewDigest digest={{ artifactCount: 0, summaryText: summary }} />);
  renderRun({ summary, artifacts: [] }, source);
  const preview = screen.getByTestId('automation-review-summary');
  expect(preview.className).toContain('line-clamp-2');
  expect(preview.textContent?.split('\n')[0]).toBe(`· ${signing}`);
  expect(screen.getByTestId('cron-result-summary').textContent).toBe(report);
  expect(screen.getByTestId('cron-run-summary').textContent).toContain(report);
  expect(screen.getByTestId('cron-run-summary').textContent).not.toMatch(/outcome|规则/);
  expect(parseCronRunDigest(source)).toEqual({ summary: report, artifacts: [] });
});

it('retains a timeout even if another source completed on the same line', () => {
  const reason = '未读取：已连接的日历请求超时';
  const summary = `outcome 判定：${reason}，邮件汇总已完成。\noutcome: not_done`;
  const source = `<cron_summary>${summary}</cron_summary>`;
  const digest = parseCronRunDigest(source);
  renderRun(digest, source);
  render(<CronReviewDigest digest={{ artifactCount: 0, summaryLine: summary, notDone: true }} />);
  expect(digest.notDone).toBe(true);
  expect(screen.getAllByText('未完成')).toHaveLength(2);
  expect(readCronDigestReason(digest)).toContain(reason);
  for (const id of ['automation-review-summary', 'cron-execution-incomplete-reason', 'cron-result-summary', 'cron-run-summary']) {
    expect(screen.getByTestId(id).textContent).toContain(reason);
  }
  expect(document.body.textContent).not.toMatch(/outcome|not_done/i);
});

it.each(['parsed', 'stored'])('keeps an interrupted read alongside a completed subtask (%s)', (kind) => {
  const reason = '已连接的日历读取时连接中断';
  const assessment = `outcome 判定：${reason}，邮件汇总任务已完成。`;
  const summary = `${assessment}\noutcome: not_done`;
  const source = `<cron_summary>${summary}</cron_summary>`;
  const digest: CronRunDigest = kind === 'parsed'
    ? parseCronRunDigest(source)
    : { summary: assessment, artifacts: [], notDone: true };
  renderRun(digest, source);
  render(<CronReviewDigest digest={{ artifactCount: 0, summaryLine: summary, notDone: true }} />);
  expect(digest.notDone).toBe(true);
  expect(screen.getAllByText('未完成')).toHaveLength(2);
  expect.soft(readCronDigestReason(digest) ?? '').toContain(reason);
  for (const id of ['automation-review-summary', 'cron-execution-incomplete-reason', 'cron-result-summary', 'cron-run-summary']) {
    const text = screen.queryByTestId(id)?.textContent ?? '';
    expect.soft(text, id).toContain(reason);
    expect.soft(text, id).not.toMatch(/outcome|not_done/i);
  }
});

it('removes a trailing source assessment without a final verdict word', () => {
  const report = '签 Birch 订货单，今天 5:30 前回信。\n日历和提醒事项尚未连接，请到能力中心连接。';
  const assessment = '邮箱已成功读取并完成汇总，其余来源为未连接或默认不读取。';
  const summary = `${report}\noutcome 判定：${assessment}`;
  const source = `<cron_summary>${summary}</cron_summary>`;
  renderRun({ artifacts: [], summary }, source);
  render(<CronReviewDigest digest={{ artifactCount: 0, summaryText: summary }} />);
  expect(screen.getByTestId('automation-review-summary').textContent).toBe(`· ${report}`);
  expect(screen.getByTestId('cron-result-summary').textContent).toBe(report);
  expect(screen.getByTestId('cron-run-summary').textContent).not.toContain(assessment);
  expect(parseCronRunDigest(source)).toEqual({ summary: report, artifacts: [] });
});
