// @vitest-environment jsdom
// N-CRON-RUN-COMPLETED-BUT-DENIED ④：被拒且无产出的完成运行在运行列表/详情/待过目
// 收件箱显示琥珀色「需处理」（不是绿色「成功」）；详情有一句话原因 + 立即重跑
// （接 triggerJob）；没有标记的旧执行记录仍显示「成功」。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionAutomationRecord } from '../../../src/shared/contract/sessionAutomation';
import type { CronJobExecution } from '../../../src/shared/contract/cron';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(), invokeDomain: vi.fn() },
}));
vi.mock('../../../src/renderer/services/cronClient', () => {
  const mocked = {
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    getRecentExecutions: vi.fn().mockResolvedValue([]),
    triggerJob: vi.fn(),
    grantLoginPassThrough: vi.fn().mockResolvedValue(null),
  };
  return { cronClient: mocked, default: mocked };
});
const listPendingReview = vi.fn<() => Promise<SessionAutomationRecord[]>>();
const listParkedApprovals = vi.fn().mockResolvedValue([]);
const countPendingReview = vi.fn().mockResolvedValue(undefined);
const markReviewed = vi.fn().mockResolvedValue(null);
const switchSession = vi.fn().mockResolvedValue(undefined);
vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    listPendingReview: () => listPendingReview(),
    listOutboundDrafts: async () => [],
    listParkedApprovals: () => listParkedApprovals(),
    countPendingReview: () => countPendingReview(),
    markReviewed: (id: string) => markReviewed(id),
    listAwaitingApprovalRuns: () => Promise.resolve([]),
  },
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { switchSession: typeof switchSession }) => unknown) =>
    selector({ switchSession }),
}));

import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import { AutomationReviewInbox } from '../../../src/renderer/components/features/cron/AutomationReviewInbox';
import { getLatestExecutionStatus } from '../../../src/renderer/components/features/cron/types';
import { languages } from '../../../src/renderer/i18n';

const NOW = new Date(2026, 10, 3, 9, 0).getTime();
const originalTriggerJob = useCronStore.getState().triggerJob;

const DENIED_MARKER = {
  count: 1,
  steps: [{ tool: 'bash', summary: 'echo hello > out.txt', reason: 'timeout' as const }],
};

function execution(overrides: Partial<CronJobExecution> = {}): CronJobExecution {
  return {
    id: 'exec-1',
    jobId: 'job-1',
    runsOn: 'local',
    status: 'completed',
    scheduledAt: NOW,
    startedAt: NOW,
    completedAt: NOW + 1_500,
    duration: 1_500,
    retryAttempt: 0,
    ...overrides,
  };
}

function makeRecord(over: Partial<SessionAutomationRecord>): SessionAutomationRecord {
  return {
    id: 'auto-1',
    sourceSessionId: 'src-1',
    type: 'cron',
    status: 'active',
    title: '清理任务',
    config: { pendingReview: { resultSessionId: 'result-1', at: NOW } },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  useCronStore.setState({ triggerJob: originalTriggerJob });
  listPendingReview.mockReset();
  listPendingReview.mockResolvedValue([]);
});

describe('incomplete cron runs', () => {
  it.each([
    ['zh', '未完成', '需处理', '完成', '请先选择工作文件夹。'],
    ['en', 'Incomplete', 'Needs attention', 'Done', 'Choose a working folder first.'],
  ] as const)('shows the amber status and plain reason (%s)', (language, incomplete, denied, done, reason) => {
    useAppStore.setState({ language });
    const copy = languages[language].cronCenter;
    const result = { digest: { notDone: true, summary: `urgency: fyi\n${reason}` } };
    const run = execution({ result });
    const warning = 'text-badge-warning bg-amber-500/10';
    expect(getLatestExecutionStatus(run, copy)).toEqual({ label: incomplete, className: warning });
    expect(getLatestExecutionStatus(execution({ result: { ...result, permissionDenied: DENIED_MARKER } }), copy))
      .toEqual({ label: denied, className: warning });
    expect(getLatestExecutionStatus(execution(), copy).label).toBe(done);
    render(<CronExecutionList executions={[run]} selectedExecutionId={null} onSelectExecution={() => undefined} />);
    expect(screen.getByText(incomplete).className).toContain('text-badge-warning');
    expect(screen.getByTestId('cron-execution-incomplete-reason').textContent).toBe(reason);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'corrupt'],
  ])('renders an incomplete row whose stored result is %s', (_label, result) => {
    const run = execution({ status: 'incomplete', error: 'cron_not_done', result });
    render(<>
      <CronExecutionList executions={[run]} selectedExecutionId={null} onSelectExecution={() => undefined} />
      <CronExecutionDetail execution={run} />
    </>);
    const badges = screen.getAllByText('未完成');
    expect(badges).toHaveLength(2);
    for (const badge of badges) expect(badge.className).toContain('text-badge-warning');
    expect(screen.queryByTestId('cron-execution-incomplete-reason')).toBeNull();
  });

  it('shows the incomplete badge and reason in the inbox', async () => {
    const reason = '还没有选择工作文件夹。';
    listPendingReview.mockResolvedValue([makeRecord({
      config: { pendingReview: {
        resultSessionId: 'result-1', at: NOW, digest: { notDone: true, artifactCount: 0, summaryLine: reason },
      } },
    })]);
    render(<AutomationReviewInbox />);
    const badge = await screen.findByTestId('automation-review-incomplete');
    expect(badge.textContent).toBe('未完成');
    expect(badge.className).toContain('text-badge-warning');
    expect(screen.getByTestId('automation-review-summary').textContent).toContain(reason);
  });
});

describe('CronExecutionList 需处理徽章', () => {
  it('被拒且无产出的完成行显示琥珀「需处理」，不显示「成功」', () => {
    render(
      <CronExecutionList
        executions={[
          execution({ id: 'denied', result: { sessionId: 's', permissionDenied: DENIED_MARKER } }),
          execution({ id: 'legacy', result: { sessionId: 's' } }),
        ]}
        selectedExecutionId={null}
        onSelectExecution={() => undefined}
      />,
    );
    const badge = screen.getByTestId('cron-execution-permission-denied');
    expect(badge.textContent).toBe('需处理');
    expect(badge.className).toContain('text-badge-warning');
    // 旧行（同表）仍显示「成功」
    expect(screen.getByText('完成')).toBeTruthy();
    expect(screen.queryAllByTestId('cron-execution-permission-denied')).toHaveLength(1);
  });

  it.each([
    ['zh', '需处理', '有操作没有获批准（你当时拒绝了它），这次运行没有产出。'],
    ['en', 'Needs attention', 'An action was not approved (you declined it); this run produced nothing.'],
  ] as const)('denied-no-output row explains the badge without commands or tool names (%s)', (language, badge, sentence) => {
    useAppStore.setState({ language });
    const marker = { count: 1, steps: [{ tool: 'Bash', summary: 'python3 summarize-notes.py', reason: 'user' as const }] };
    const { container } = render(
      <CronExecutionList
        executions={[execution({ result: { permissionDenied: marker } })]}
        selectedExecutionId={null}
        onSelectExecution={() => undefined}
      />,
    );
    expect(screen.getByTestId('cron-execution-permission-denied').textContent).toBe(badge);
    expect(screen.getByTestId('cron-execution-permission-denied-reason').textContent).toBe(sentence);
    expect(container.textContent).not.toContain('Bash');
    expect(container.textContent).not.toContain('python3');
    expect(container.textContent).not.toContain('summarize-notes.py');
  });

  it.each(['zh', 'en'] as const)('approved-completed fixture has no attention badge or denial reason (%s)', (language) => {
    useAppStore.setState({ language });
    const approved = execution({ result: { sessionId: 'approved-session', finalAssistantText: 'Saved the meeting summary.' } });
    render(<>
      <CronExecutionList executions={[approved]} selectedExecutionId={null} onSelectExecution={() => undefined} />
      <CronExecutionDetail execution={approved} />
    </>);
    expect(screen.queryByTestId('cron-execution-permission-denied')).toBeNull();
    expect(screen.queryByTestId('cron-execution-permission-denied-reason')).toBeNull();
    expect(screen.queryByTestId('cron-exec-detail-permission-denied')).toBeNull();
    expect(screen.queryByTestId('cron-permission-denied-detail')).toBeNull();
    expect(screen.getAllByText(language === 'zh' ? '完成' : 'Done')).toHaveLength(2);
  });

  it('旧执行记录（无字段）不产生需处理徽章', () => {
    render(
      <CronExecutionList
        executions={[execution({ result: undefined })]}
        selectedExecutionId={null}
        onSelectExecution={() => undefined}
      />,
    );
    expect(screen.queryByTestId('cron-execution-permission-denied')).toBeNull();
    expect(screen.getByText('完成')).toBeTruthy();
  });
});

describe('CronExecutionDetail 需处理徽章与重跑', () => {
  it('状态 chip 换「需处理」，一句话点名命令与原因，附重跑按钮（接 triggerJob）', async () => {
    const triggerJob = vi.fn().mockResolvedValue(null);
    useCronStore.setState({ triggerJob });
    render(
      <CronExecutionDetail
        execution={execution({ result: { sessionId: 's', permissionDenied: DENIED_MARKER } })}
      />,
    );
    const chip = screen.getByTestId('cron-exec-detail-permission-denied');
    expect(chip.textContent).toBe('需处理');
    expect(chip.className).toContain('text-badge-warning');
    expect(screen.queryByText('完成')).toBeNull();
    expect(screen.getByTestId('cron-permission-denied-sentence').textContent)
      .toBe('「echo hello > out.txt」没有获批准（等批准超时，没有人处理），这次运行没有产出。');
    expect(screen.getByText('重新运行会再次请求批准')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cron-permission-denied-rerun'));
    await waitFor(() => {
      expect(triggerJob).toHaveBeenCalledWith('job-1');
    });
  });

  it('keeps the denial reason and retry action when settlement records cron_not_done', async () => {
    const triggerJob = vi.fn().mockResolvedValue(null);
    useCronStore.setState({ triggerJob });
    render(<CronExecutionDetail execution={execution({
      status: 'incomplete', error: 'cron_not_done',
      result: { sessionId: 's', permissionDenied: DENIED_MARKER, digest: { notDone: true } },
    })} />);
    expect(screen.getByTestId('cron-exec-detail-permission-denied').textContent).toBe('需处理');
    expect(screen.getByTestId('cron-permission-denied-sentence').textContent).toContain('等批准超时');
    fireEvent.click(screen.getByTestId('cron-permission-denied-rerun'));
    await waitFor(() => expect(triggerJob).toHaveBeenCalledWith('job-1'));
  });

  it('denied-no-output detail shows the same amber verdict and user-denial reason in English', () => {
    useAppStore.setState({ language: 'en' });
    render(<CronExecutionDetail execution={execution({ result: {
      permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'python3 summarize-notes.py', reason: 'user' }] },
    } })} />);
    const badge = screen.getByTestId('cron-exec-detail-permission-denied');
    expect(badge.textContent).toBe('Needs attention');
    expect(badge.className).toContain('text-badge-warning');
    expect(screen.getByTestId('cron-permission-denied-sentence').textContent)
      .toBe('“python3 summarize-notes.py” was not approved (you declined it); this run produced nothing.');
  });

  it('各 reason 的一句话映射（user / cancelled / other）', () => {
    const reasons = [
      ['user', '你当时拒绝了它'],
      ['cancelled', '运行被取消或重启，批准被作废'],
      ['other', '审批链路出问题，按安全默认拒绝了'],
    ] as const;
    for (const [reason, sentence] of reasons) {
      const { unmount } = render(
        <CronExecutionDetail
          execution={execution({
            id: `exec-${reason}`,
            result: { sessionId: 's', permissionDenied: { count: 1, steps: [{ tool: 'bash', summary: 'rm -rf build', reason }] } },
          })}
        />,
      );
      expect(screen.getByTestId('cron-permission-denied-sentence').textContent)
        .toBe(`「rm -rf build」没有获批准（${sentence}），这次运行没有产出。`);
      unmount();
    }
  });

  it('旧执行记录（无标记）仍是绿色「成功」且不渲染需处理区', () => {
    render(<CronExecutionDetail execution={execution({ result: { sessionId: 's' } })} />);
    expect(screen.getByText('完成')).toBeTruthy();
    expect(screen.queryByTestId('cron-permission-denied-detail')).toBeNull();
    expect(screen.queryByTestId('cron-exec-detail-permission-denied')).toBeNull();
  });
});

describe('AutomationReviewInbox 需处理徽章', () => {
  it('待过目记录带 permissionDenied → 琥珀「需处理」徽章；不带则无', async () => {
    listPendingReview.mockResolvedValue([
      makeRecord({ config: { pendingReview: { resultSessionId: 'result-1', at: NOW, permissionDenied: DENIED_MARKER } } }),
      makeRecord({ id: 'auto-2', config: { pendingReview: { resultSessionId: 'result-2', at: NOW } } }),
    ]);
    render(<AutomationReviewInbox />);
    await waitFor(() => {
      expect(screen.getAllByTestId('automation-review-item')).toHaveLength(2);
    });
    const badges = screen.getAllByTestId('automation-review-permission-denied');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe('需处理');
  });
});

describe('cloud permission-denied runs in CronExecutionList and CronExecutionDetail', () => {
  const cloudSummary = 'Checked handoff items and prepared today\'s handoff digest.';

  it.each([
    {
      language: 'zh' as const,
      reason: 'user' as const,
      badge: '已拒绝',
      completedBadge: '完成',
      sentence: '有操作没有获批准（你当时拒绝了它），云端没有执行这一步。',
      forbiddenNoOutput: '没有产出',
    },
    {
      language: 'en' as const,
      reason: 'user' as const,
      badge: 'Declined',
      completedBadge: 'Done',
      sentence: 'An action was not approved (you declined it), so it did not run in the cloud.',
      forbiddenNoOutput: 'produced nothing',
    },
    {
      language: 'zh' as const,
      reason: 'timeout' as const,
      badge: '审批未通过',
      completedBadge: '完成',
      sentence: '有操作没有获批准（等批准超时，没有人处理），云端没有执行这一步。',
      forbiddenNoOutput: '没有产出',
    },
    {
      language: 'en' as const,
      reason: 'timeout' as const,
      badge: 'Not approved',
      completedBadge: 'Done',
      sentence: 'An action was not approved (nobody approved it in time), so it did not run in the cloud.',
      forbiddenNoOutput: 'produced nothing',
    },
  ])('renders amber $badge, cloud sentence, and cloud summary without produced-nothing text ($language / $reason)', ({
    language,
    reason,
    badge,
    completedBadge,
    sentence,
    forbiddenNoOutput,
  }) => {
    useAppStore.setState({ language });
    const cloudRun = execution({
      id: `cloud-${language}-${reason}`,
      runsOn: 'cloud',
      status: 'completed',
      result: {
        summary: cloudSummary,
        permissionDenied: {
          count: 1,
          steps: [{ tool: 'Bash', summary: 'Bash', reason }],
        },
      },
    });

    const { container } = render(<>
      <CronExecutionList executions={[cloudRun]} selectedExecutionId={cloudRun.id} onSelectExecution={() => undefined} />
      <CronExecutionDetail execution={cloudRun} runsOn="cloud" />
    </>);

    const listBadge = screen.getByTestId('cron-execution-permission-denied');
    const detailBadge = screen.getByTestId('cron-exec-detail-permission-denied');
    expect(listBadge.textContent).toBe(badge);
    expect(listBadge.className).toContain('text-badge-warning');
    expect(detailBadge.textContent).toBe(badge);
    expect(detailBadge.className).toContain('text-badge-warning');
    expect(screen.queryByText(completedBadge)).toBeNull();

    expect(screen.getByTestId('cron-execution-permission-denied-reason').textContent).toBe(sentence);
    expect(screen.getByTestId('cron-permission-denied-sentence').textContent).toBe(sentence);
    expect(screen.getByTestId('cron-result-summary').textContent).toContain(cloudSummary);
    expect(screen.getByTestId('cron-permission-denied-rerun')).toBeTruthy();
    expect(container.textContent).not.toContain(forbiddenNoOutput);
  });

  it.each([
    ['zh', '完成'],
    ['en', 'Done'],
  ] as const)('keeps normal cloud runs on the green completed badge (%s)', (language, completedBadge) => {
    useAppStore.setState({ language });
    const normalCloud = execution({
      id: `cloud-ok-${language}`,
      runsOn: 'cloud',
      status: 'completed',
      result: { summary: 'Handoff summary finished normally.' },
    });

    render(<>
      <CronExecutionList executions={[normalCloud]} selectedExecutionId={normalCloud.id} onSelectExecution={() => undefined} />
      <CronExecutionDetail execution={normalCloud} runsOn="cloud" />
    </>);

    const badges = screen.getAllByText(completedBadge);
    expect(badges).toHaveLength(2);
    for (const badge of badges) expect(badge.className).toContain('text-badge-success');
    expect(screen.queryByTestId('cron-execution-permission-denied')).toBeNull();
    expect(screen.queryByTestId('cron-exec-detail-permission-denied')).toBeNull();
    expect(screen.queryByTestId('cron-permission-denied-detail')).toBeNull();
  });

  it('replaces raw command and wire state in ZH cloud deny summary while preserving handoff result and stored record', () => {
    useAppStore.setState({ language: 'zh' });
    const rawSummary = '已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。';
    const resultObj = {
      summary: rawSummary,
      permissionDenied: {
        count: 1,
        steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' as const }],
      },
    };
    const deniedCloud = execution({
      id: 'cloud-zh-raw-deny',
      runsOn: 'cloud',
      status: 'completed',
      result: resultObj,
    });

    render(<CronExecutionDetail execution={deniedCloud} runsOn="cloud" />);

    const summaryEl = screen.getByTestId('cron-result-summary');
    expect(summaryEl.textContent).toContain('已整理今天的交接事项');
    expect(summaryEl.textContent).toContain('时间');
    expect(summaryEl.textContent).not.toContain('date -u');
    expect(summaryEl.textContent).not.toContain('user-denied');
    // Stored summary and structured marker stay untouched.
    expect(resultObj.summary).toBe(rawSummary);
    expect(resultObj.permissionDenied.steps[0].reason).toBe('user');
  });

  it('replaces raw command and wire state in EN cloud deny summary while preserving handoff result and stored record', () => {
    useAppStore.setState({ language: 'en' });
    const rawSummary = "Summarized today's handoff items; date -u was user-denied and did not run.";
    const resultObj = {
      summary: rawSummary,
      permissionDenied: {
        count: 1,
        steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' as const }],
      },
    };
    const deniedCloud = execution({
      id: 'cloud-en-raw-deny',
      runsOn: 'cloud',
      status: 'completed',
      result: resultObj,
    });

    render(<CronExecutionDetail execution={deniedCloud} runsOn="cloud" />);

    const summaryEl = screen.getByTestId('cron-result-summary');
    expect(summaryEl.textContent).toContain("Summarized today's handoff items");
    expect(summaryEl.textContent).toMatch(/timestamp/i);
    expect(summaryEl.textContent).not.toContain('date -u');
    expect(summaryEl.textContent).not.toContain('user-denied');
    expect(resultObj.summary).toBe(rawSummary);
    expect(resultObj.permissionDenied.steps[0].reason).toBe('user');
  });

  it.each([
    ['zh', '已通过 date -u 标注时间（09:00 UTC）；上传步骤执行 curl -X 时收到 user-denied，命令未运行。',
      '标注时间（09:00 UTC）', '上传步骤已被拒绝', '标注当前时间的步骤已被拒绝'],
    ['en', 'Stamped 09:00 UTC with date -u; Upload using curl -X was user-denied and did not run.',
      'Stamped 09:00 UTC', 'Upload was declined', 'timestamp step was declined'],
  ] as const)('keeps the successful timestamp when only the upload was declined (%s)', (language, summary, kept, declined, falseClaim) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toContain(kept);
    expect(text).toContain(declined);
    expect(text).not.toContain(falseClaim);
    expect(text).not.toMatch(/date -u|curl -X|user-denied/);
    expect(run.result).toMatchObject({ summary });
  });

  it.each([
    ['en', 'Processed 1,234 orders; date -u was user-denied.', 'Processed 1,234 orders'],
    ['en', 'Report: https://example.org/items?id=5&sort=asc; date -u was user-denied.',
      'Report: https://example.org/items?id=5&sort=asc'],
    ['en', 'Summarized 5 handoff items but date -u was user-denied and did not run.', 'Summarized 5 handoff items'],
    ['zh', '已整理 1,234 条记录，但执行 date -u 时收到 user-denied，命令未运行。', '已整理 1,234 条记录'],
  ] as const)('preserves the exact result next to a denied command: %s %s', (language, summary, expected) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toBe(language === 'zh'
      ? `${expected}；标注当前时间的步骤已被拒绝，因此未执行。`
      : `${expected}. The timestamp step was declined and did not run.`);
    expect(run.result).toMatchObject({ summary });
  });

  it('handles timeout and non-date raw commands without exposing raw commands or wire states', () => {
    useAppStore.setState({ language: 'zh' });
    const timeoutRun = execution({
      id: 'cloud-zh-timeout-cmd',
      runsOn: 'cloud',
      status: 'completed',
      result: {
        summary: '已整理今天的交接事项；执行 ls -la 时收到 approval-timeout，命令未运行。',
        permissionDenied: {
          count: 1,
          steps: [{ tool: 'Bash', summary: 'Bash', reason: 'timeout' as const }],
        },
      },
    });

    render(<CronExecutionDetail execution={timeoutRun} runsOn="cloud" />);
    const summaryEl = screen.getByTestId('cron-result-summary');
    expect(summaryEl.textContent).toContain('已整理今天的交接事项');
    expect(summaryEl.textContent).toContain('超时');
    expect(summaryEl.textContent).not.toContain('ls -la');
    expect(summaryEl.textContent).not.toContain('approval-timeout');
  });

  it.each([
    ['zh', '标注当前时间的步骤已被拒绝，因此未执行。'],
    ['en', 'The timestamp step was declined and did not run.'],
  ] as const)('describes bare exact ZH raw denial phrase in the selected language (%s) while keeping technical details intact', (language, expectedText) => {
    useAppStore.setState({ language });
    const rawSummary = '执行 date -u 时收到 user-denied';
    const deniedCloud = execution({
      id: `cloud-bare-${language}`,
      runsOn: 'cloud',
      status: 'completed',
      result: {
        summary: rawSummary,
        permissionDenied: {
          count: 1,
          steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' as const }],
        },
      },
    });

    render(<CronExecutionDetail execution={deniedCloud} runsOn="cloud" />);
    const summaryEl = screen.getByTestId('cron-result-summary');
    expect(summaryEl.textContent).toBe(expectedText);
    expect(summaryEl.textContent).not.toContain('date -u');
    expect(summaryEl.textContent).not.toContain('user-denied');

    // Original stored summary and structured marker remain available in folded technical details.
    const technical = screen.getByTestId('cron-result-technical');
    expect(technical.textContent).toContain(rawSummary);
    expect(technical.textContent).toContain('"permissionDenied"');
  });

  it('never infers denial from prose when no structured permissionDenied marker exists', () => {
    useAppStore.setState({ language: 'zh' });
    const proseOnly = '已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。';
    const normalRun = execution({
      id: 'cloud-zh-prose-only',
      runsOn: 'cloud',
      status: 'completed',
      result: { summary: proseOnly },
    });

    render(<CronExecutionDetail execution={normalRun} runsOn="cloud" />);
    expect(screen.getByText('完成').className).toContain('text-badge-success');
    expect(screen.queryByTestId('cron-exec-detail-permission-denied')).toBeNull();
    expect(screen.queryByTestId('cron-permission-denied-detail')).toBeNull();
    expect(screen.getByTestId('cron-result-summary').textContent).toBe(proseOnly);
  });

  it.each([
    ['zh', '已拒绝', '完成'],
    ['en', 'Declined', 'Done'],
  ] as const)('switches detail header badge from amber to green when selecting an approved run after a declined run in the same panel (%s)', (language, declinedBadge, completedBadge) => {
    useAppStore.setState({ language });
    const deniedCloud = execution({
      id: `cloud-denied-${language}`,
      runsOn: 'cloud',
      status: 'completed',
      result: {
        summary: language === 'zh'
          ? '已整理今天的交接事项；执行 date -u 时收到 user-denied，命令未运行。'
          : "Summarized today's handoff items; date -u was user-denied and did not run.",
        permissionDenied: {
          count: 1,
          steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' as const }],
        },
      },
    });
    const approvedCloud = execution({
      id: `cloud-approved-${language}`,
      runsOn: 'cloud',
      status: 'completed',
      result: {
        summary: language === 'zh'
          ? '已整理今天的交接事项，并已标注时间（2026-12-29T09:00:00Z）。'
          : "Summarized today's handoff items with timestamp 2026-12-29T09:00:00Z.",
      },
    });

    const { rerender } = render(<CronExecutionDetail execution={deniedCloud} runsOn="cloud" />);
    const deniedBadgeEl = screen.getByTestId('cron-exec-detail-permission-denied');
    expect(deniedBadgeEl.textContent).toBe(declinedBadge);
    expect(deniedBadgeEl.className).toContain('text-badge-warning');
    expect(deniedBadgeEl.className).toContain('bg-amber-500/10');

    rerender(<CronExecutionDetail execution={approvedCloud} runsOn="cloud" />);
    expect(screen.queryByTestId('cron-exec-detail-permission-denied')).toBeNull();
    expect(screen.queryByTestId('cron-permission-denied-detail')).toBeNull();
    const approvedBadgeEl = screen.getByText(completedBadge);
    expect(approvedBadgeEl.className).toContain('text-badge-success');
    expect(approvedBadgeEl.className).toContain('bg-emerald-500/10');
    expect(approvedBadgeEl.className).not.toContain('text-badge-warning');
    expect(approvedBadgeEl.className).not.toContain('bg-amber-500/10');
  });

  it.each([
    [
      'zh',
      '已整理今天的交接事项并执行 date -u 时收到 user-denied，命令未运行。',
      '已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。',
    ],
    [
      'zh',
      '已整理今天的交接事项然后执行 curl -X 时收到 user-denied，命令未运行。',
      '已整理今天的交接事项；需要批准的操作已被拒绝，因此未执行。',
    ],
    [
      'zh',
      '已整理今天的交接事项执行 date -u 时收到 user-denied，命令未运行。',
      '已整理今天的交接事项；标注当前时间的步骤已被拒绝，因此未执行。',
    ],
    [
      'en',
      'Saved the report and stamped the time with date -u: user-denied',
      'Saved the report. The timestamp step was declined and did not run.',
    ],
    [
      'en',
      'Saved the report and uploaded it with curl -X: user-denied',
      'Saved the report. The requested action was declined and did not run.',
    ],
  ] as const)('keeps completed work when joined to a denied command in the same clause (%s: %s)', (language, summary, expected) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toBe(expected);
    expect(text).not.toMatch(/date -u|curl -X|user-denied/);
    expect(run.result).toMatchObject({ summary });
  });

  function readVisibleText(root: HTMLElement): string {
    const parts: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent?.closest('[hidden]')) continue;
      parts.push(node.textContent ?? '');
    }
    return parts.join('');
  }

  it.each([
    [
      'zh',
      '上传经 allow-once 批准并生成 12 行报表；执行 date -u 时收到 user-denied。',
      '生成 12 行报表',
      '标注当前时间的步骤已被拒绝，因此未执行。',
      '上传经 单次授权 批准并生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。',
    ],
    [
      'en',
      'Upload ran with allow-once and generated a 12-row report; date -u was user-denied.',
      'generated a 12-row report',
      'The timestamp step was declined and did not run.',
      'Upload ran with one-time approval and generated a 12-row report. The timestamp step was declined and did not run.',
    ],
    [
      'zh',
      '已生成 12 行报表（completionStatus: succeeded）；执行 date -u 时收到 user-denied。',
      '已生成 12 行报表',
      '标注当前时间的步骤已被拒绝，因此未执行。',
      '已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。',
    ],
    [
      'en',
      'Generated 12 rows (completionStatus: succeeded); date -u was user-denied.',
      'Generated 12 rows',
      'The timestamp step was declined and did not run.',
      'Generated 12 rows. The timestamp step was declined and did not run.',
    ],
  ] as const)('replaces allow-once and strips completionStatus annotation without dropping the result clause (%s: %s)', (language, summary, keptResult, deniedSentence, expectedSummary) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    const { container } = render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    const reasonSentence = screen.getByTestId('cron-permission-denied-sentence').textContent;
    const visibleDetailText = readVisibleText(container);
    expect(text).toBe(expectedSummary);
    expect(text).toContain(keptResult);
    expect(text).toContain(deniedSentence);
    expect(text).not.toMatch(/allow[-_]once|completionStatus|完成状态|completion\s+status|\bsucceeded\b|date -u|user-denied/i);
    expect(reasonSentence).toBe(language === 'zh'
      ? '有操作没有获批准（你当时拒绝了它），云端没有执行这一步。'
      : 'An action was not approved (you declined it), so it did not run in the cloud.');
    expect(visibleDetailText).toContain(keptResult);
    expect(visibleDetailText).toContain(reasonSentence!);
    expect(visibleDetailText).not.toMatch(/completionStatus|完成状态|completion\s+status|\bsucceeded\b/i);
    expect(run.result).toMatchObject({ summary });
  });

  it.each([
    [
      'zh',
      '已生成 12 行报表，completionStatus=failed；执行 date -u 时收到 user-denied。',
      '已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。',
      /completionStatus|完成状态|failed|date -u|user-denied/i,
    ],
    [
      'zh',
      '已生成 12 行报表【completionStatus：unknown_state】；执行 date -u 时收到 user-denied。',
      '已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。',
      /completionStatus|完成状态|unknown_state|date -u|user-denied/i,
    ],
    [
      'en',
      'Generated 12 rows {"completionStatus": "partial_ok"}; date -u was user-denied.',
      'Generated 12 rows. The timestamp step was declined and did not run.',
      /completionStatus|completion\s+status|partial_ok|date -u|user-denied/i,
    ],
    [
      'en',
      'Generated 12 rows (upload ok, completionStatus: failed); date -u was user-denied.',
      'Generated 12 rows (upload ok). The timestamp step was declined and did not run.',
      /completionStatus|completion\s+status|failed|date -u|user-denied/i,
    ],
    [
      'en',
      'Generated 12 rows (notes: ()) (completionStatus: failed); date -u was user-denied.',
      'Generated 12 rows (notes: ()). The timestamp step was declined and did not run.',
      /completionStatus|completion\s+status|failed|date -u|user-denied/i,
    ],
  ] as const)('strips completionStatus annotation across values, separators, quotes, and brackets (%s: %s)', (language, summary, expectedSummary, forbidden) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    const { container } = render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toBe(expectedSummary);
    expect(readVisibleText(container)).not.toMatch(forbidden);
    expect(run.result).toMatchObject({ summary });
  });

  it.each([
    [
      'en',
      'The upload succeeded (completionStatus: succeeded); date -u was user-denied.',
      'The upload succeeded. The timestamp step was declined and did not run.',
    ],
    [
      'en',
      'The backup succeeded; date -u was user-denied.',
      'The backup succeeded. The timestamp step was declined and did not run.',
    ],
  ] as const)('keeps legitimate business text containing succeeded outside completionStatus annotation (%s: %s)', (language, summary, expectedSummary) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toBe(expectedSummary);
    expect(text).toContain('succeeded');
    expect(text).not.toMatch(/completionStatus|completion\s+status|date -u|user-denied/i);
    expect(run.result).toMatchObject({ summary });
  });

  it.each([
    [
      'zh',
      '已生成 12 行报表（decision: allow-once）；执行 date -u 时收到 user-denied。',
      '已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。',
    ],
    [
      'en',
      'Generated 12 rows (allow-once: true); date -u was user-denied.',
      'Generated 12 rows. The timestamp step was declined and did not run.',
    ],
    [
      'zh',
      '已生成 12 行报表（status: user-denied）。',
      '已生成 12 行报表。需要批准的操作已被拒绝，因此未执行。',
    ],
    [
      'en',
      'Generated 12 rows {"reason": "user-denied"}.',
      'Generated 12 rows. The requested action was declined and did not run.',
    ],
    [
      'en',
      'Generated 12 rows (permissionDenied: true).',
      'Generated 12 rows. The requested action was declined and did not run.',
    ],
    [
      'zh',
      '已生成 12 行报表（tool: `exec`）；执行 date -u 时收到 user-denied。',
      '已生成 12 行报表；标注当前时间的步骤已被拒绝，因此未执行。',
    ],
  ] as const)('strips sibling wire key/value annotations without half-translating them (%s: %s)', (language, summary, expectedSummary) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toBe(expectedSummary);
    expect(text).not.toMatch(/decision|allow[-_]once|user-denied|permissionDenied|tool:|单次授权|one-time approval/i);
    expect(run.result).toMatchObject({ summary });
  });

  it.each([
    [
      'en',
      'Saved the summary, but the `python3 chart.py` step was user-denied, so no chart is attached.',
      'Saved the summary, so no chart is attached. The requested action was declined and did not run.',
    ],
    [
      'zh',
      '尝试执行 date -u 时收到 user-denied。',
      '标注当前时间的步骤已被拒绝，因此未执行。',
    ],
    [
      'zh',
      '随后执行 ls -la 时收到 user-denied。',
      '需要批准的操作已被拒绝，因此未执行。',
    ],
  ] as const)('cleans step-was glue and ignores filler prefixes before denied commands (%s: %s)', (language, summary, expected) => {
    useAppStore.setState({ language });
    const run = execution({
      runsOn: 'cloud',
      result: {
        summary,
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }] },
      },
    });
    render(<CronExecutionDetail execution={run} runsOn="cloud" />);
    const text = screen.getByTestId('cron-result-summary').textContent;
    expect(text).toBe(expected);
    expect(text).not.toMatch(/the the command|python3 chart\.py|date -u|ls -la|user-denied/i);
  });
});
