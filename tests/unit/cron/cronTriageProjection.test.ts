import { expect, it, vi } from 'vitest';
import { recordCronAutomationExecution } from '../../../src/host/cron/cronAutomationBridge';

const recordEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({ getBySourceRef: () => ({}), recordEvent }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getSession: () => null }),
}));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'zh' }));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));

it('projects the first report line from an older stored digest before clamping', async () => {
  const signing = 'Birch 协议请于今天 23:59 前签字回信。';
  const report = `${signing}\n\n日历未连接，请到能力中心连接。`;
  const summary = `urgency: must_today\noutcome 判定：邮件已读取，本次任务已完成。\n\n${report}`;
  await recordCronAutomationExecution({
    id: 'job', runsOn: 'local', name: '晨间分诊', enabled: true, createdAt: 0, updatedAt: 0,
    scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
    action: { type: 'agent', agentType: 'default', prompt: '晨间分诊' },
  }, {
    id: 'execution', jobId: 'job', sessionId: 'run', status: 'completed', scheduledAt: 1,
    completedAt: 2, retryAttempt: 0, result: { digest: { summary, artifacts: [] }, urgency: 'must_today' },
  }, job => job);
  expect(recordEvent.mock.calls[0][0].configPatch.pendingReview).toMatchObject({
    urgency: 'must_today', digest: { summaryLine: signing, summaryText: report },
  });
});
