import { describe, expect, it } from 'vitest';
import {
  findCronExecutionForSidebarSession,
  getSidebarCronRunStatusLabel,
} from '../../../src/renderer/components/features/sidebar/sidebarCronRunFolding';
import {
  getDisplaySessionTitle,
  splitCronSessionTitleParts,
  getSessionStatusPresentation,
  matchesSessionStatusFilter,
} from '../../../src/renderer/utils/sessionPresentation';
import { parseCronRunDigest } from '../../../src/shared/cronRunDigest';
import type { CronJobExecution } from '../../../src/shared/contract/cron';

describe('getSessionStatusPresentation', () => {
  describe('P1: live in-memory signals win first', () => {
    it('taskState error → error (even if DB says completed)', () => {
      expect(
        getSessionStatusPresentation({
          taskState: { status: 'error' } as any,
          sessionStatus: 'completed',
          messageCount: 5,
        }).kind,
      ).toBe('error');
    });

    it('backgroundTask running → background (even if DB says idle)', () => {
      expect(
        getSessionStatusPresentation({
          backgroundSession: { status: 'running' } as any,
          sessionStatus: 'idle',
        }).kind,
      ).toBe('background');
    });

    it('runtime paused → paused', () => {
      expect(
        getSessionStatusPresentation({
          runtime: { status: 'paused' } as any,
        }).kind,
      ).toBe('paused');
    });

    it('taskState running → live', () => {
      expect(
        getSessionStatusPresentation({
          taskState: { status: 'running' } as any,
        }).kind,
      ).toBe('live');
    });

    it('runtime running → live (even if DB says completed)', () => {
      expect(
        getSessionStatusPresentation({
          runtime: { status: 'running' } as any,
          sessionStatus: 'completed',
        }).kind,
      ).toBe('live');
    });
  });

  describe('P2: persisted DB status survives restart', () => {
    it('DB status running + no in-memory runtime → live (zombie / resumed)', () => {
      expect(
        getSessionStatusPresentation({
          sessionStatus: 'running',
          messageCount: 3,
        }).kind,
      ).toBe('live');
    });

    it('DB status completed → done without a sidebar badge', () => {
      const status = getSessionStatusPresentation({
        sessionStatus: 'completed',
        messageCount: 12,
      });

      expect(status.kind).toBe('done');
      expect(status.showBadge).toBe(false);
    });

    it('DB status error → error', () => {
      expect(
        getSessionStatusPresentation({
          sessionStatus: 'error',
          messageCount: 2,
        }).kind,
      ).toBe('error');
    });
  });

  describe('P3: messageCount fallback for sessions lacking explicit status', () => {
    it('idle DB status + has messages → done without an action badge', () => {
      const status = getSessionStatusPresentation({
        sessionStatus: 'idle',
        messageCount: 4,
      });

      expect(status.kind).toBe('done');
      expect(status.showBadge).toBe(false);
    });

    it('no sessionStatus + has messages → done without an action badge', () => {
      const status = getSessionStatusPresentation({
        messageCount: 2,
      });

      expect(status.kind).toBe('done');
      expect(status.showBadge).toBe(false);
    });

    it('no messages + no in-memory runtime → idle without an action badge', () => {
      const status = getSessionStatusPresentation({
        messageCount: 0,
      });

      expect(status.kind).toBe('idle');
      expect(status.showBadge).toBe(false);
    });

    it('idle DB status + zero messages → idle without an action badge', () => {
      const status = getSessionStatusPresentation({
        sessionStatus: 'idle',
        messageCount: 0,
      });

      expect(status.kind).toBe('idle');
      expect(status.showBadge).toBe(false);
    });

    it('prompt-only session → incomplete attention badge', () => {
      const status = getSessionStatusPresentation({
        sessionStatus: 'idle',
        messageCount: 1,
        turnCount: 1,
      });

      expect(status.kind).toBe('incomplete');
      expect(status.label).toBe('未完成');
      expect(status.showBadge).toBe(true);
    });

    it('pending approval → approval attention badge', () => {
      const status = getSessionStatusPresentation({
        hasPendingApproval: true,
        sessionStatus: 'running',
        messageCount: 3,
      });

      expect(status.kind).toBe('approval');
      expect(status.label).toBe('待确认');
      expect(status.showBadge).toBe(true);
    });

    it('needs input → approval bucket without changing stored session status', () => {
      const status = getSessionStatusPresentation({
        hasNeedsInput: true,
        sessionStatus: 'running',
        messageCount: 3,
      });

      expect(status.kind).toBe('approval');
      expect(status.label).toBe('待确认');
      expect(matchesSessionStatusFilter('approval', status.kind)).toBe(true);
    });
  });

  describe('regression: restored sessions no longer stuck on idle', () => {
    // Repro: on app restart, runtime/taskState/backgroundTask are all null
    // because they live in-memory. Before this fix, such sessions fell through
    // to 'idle' regardless of messageCount. Now they classify correctly.
    it('restored completed session → done, not idle', () => {
      expect(
        getSessionStatusPresentation({
          // No in-memory state
          backgroundSession: undefined,
          runtime: undefined,
          taskState: null,
          // DB remembers
          sessionStatus: 'completed',
          messageCount: 8,
        }).kind,
      ).toBe('done');
    });

    it('restored session with history but stale idle status → done', () => {
      // Some sessions have messageCount>0 but status='idle' because the status
      // write lagged the message writes. These must not regress to 'idle'.
      expect(
        getSessionStatusPresentation({
          sessionStatus: 'idle',
          messageCount: 5,
        }).kind,
      ).toBe('done');
    });

    it('restored session that was mid-run (DB running, no in-memory) → live', () => {
      expect(
        getSessionStatusPresentation({
          sessionStatus: 'running',
          messageCount: 3,
        }).kind,
      ).toBe('live');
    });
  });
});

describe('matchesSessionStatusFilter', () => {
  it('keeps all sessions in the all filter', () => {
    expect(matchesSessionStatusFilter('all', 'done')).toBe(true);
    expect(matchesSessionStatusFilter('all', 'approval')).toBe(true);
  });

  it('groups actionable sessions under unfinished', () => {
    for (const kind of ['approval', 'background', 'live', 'paused', 'error', 'incomplete'] as const) {
      expect(matchesSessionStatusFilter('unfinished', kind)).toBe(true);
    }

    expect(matchesSessionStatusFilter('unfinished', 'done')).toBe(false);
    expect(matchesSessionStatusFilter('unfinished', 'idle')).toBe(false);
  });

  it('separates approval, running, and attention filters', () => {
    expect(matchesSessionStatusFilter('approval', 'approval')).toBe(true);
    expect(matchesSessionStatusFilter('approval', 'live')).toBe(false);

    expect(matchesSessionStatusFilter('running', 'background')).toBe(true);
    expect(matchesSessionStatusFilter('running', 'live')).toBe(true);
    expect(matchesSessionStatusFilter('running', 'paused')).toBe(false);

    expect(matchesSessionStatusFilter('attention', 'paused')).toBe(true);
    expect(matchesSessionStatusFilter('attention', 'error')).toBe(true);
    expect(matchesSessionStatusFilter('attention', 'incomplete')).toBe(true);
    expect(matchesSessionStatusFilter('attention', 'approval')).toBe(false);
  });

  it('filters pending review sessions from review evidence instead of runtime status', () => {
    expect(matchesSessionStatusFilter('review', 'done', { hasPendingReview: true })).toBe(true);
    expect(matchesSessionStatusFilter('review', 'approval', { hasPendingReview: true })).toBe(true);
    expect(matchesSessionStatusFilter('review', 'approval', { hasPendingReview: false })).toBe(false);
    expect(matchesSessionStatusFilter('review', 'done')).toBe(false);
  });

  it('filters delivery-signal sessions from recovery evidence instead of runtime status', () => {
    expect(matchesSessionStatusFilter('artifact', 'done', { hasDeliverySignals: true })).toBe(true);
    expect(matchesSessionStatusFilter('artifact', 'approval', { hasDeliverySignals: true })).toBe(true);
    expect(matchesSessionStatusFilter('artifact', 'approval', { hasDeliverySignals: false })).toBe(false);
    expect(matchesSessionStatusFilter('artifact', 'done')).toBe(false);
  });
});


describe('cron title display language', () => {
  it.each(['[Schedule]', '[Cron]', '[sChEdUlE]', '[定时]'])('localizes %s without changing the name', (prefix) => {
    const raw = `${prefix} 每晨整理周会纪要`;
    expect(getDisplaySessionTitle(raw, 'zh')).toBe('[定时] 每晨整理周会纪要');
    expect(getDisplaySessionTitle(raw, 'en')).toBe('[Schedule] 每晨整理周会纪要');
  });
  it.each(['[Heartbeat]', '[HEARTBEAT]', '[心跳]'])('localizes %s', (prefix) => {
    expect(getDisplaySessionTitle(`${prefix} 巡检`, 'zh')).toBe('[心跳] 巡检');
    expect(getDisplaySessionTitle(`${prefix} 巡检`, 'en')).toBe('[Heartbeat] 巡检');
  });
  it('rename dialog display-title round trip remains recognized in both languages', () => {
    const saved = getDisplaySessionTitle('[Schedule] 周报', 'zh');
    expect(splitCronSessionTitleParts(saved)).toEqual({ prefix: '[定时]', name: '周报' });
    expect(getDisplaySessionTitle(saved, 'en')).toBe('[Schedule] 周报');
    expect(getDisplaySessionTitle(getDisplaySessionTitle(saved, 'en'), 'zh')).toBe(saved);
    expect(getDisplaySessionTitle('[Other] 周报', 'zh')).toBe('[Other] 周报');
  });
});

describe('scheduled run completed badge presentation', () => {
  const ownSucceededExecution: CronJobExecution = {
    id: 'exec-own',
    jobId: 'job-1',
    sessionId: 'sess-own',
    status: 'completed',
    scheduledAt: 1,
    startedAt: 1,
    completedAt: 2,
    retryAttempt: 0,
  };

  it.each([
    { originKind: 'cron' as const, sessionType: 'schedule' as const },
    { originKind: 'heartbeat' as const, sessionType: 'heartbeat' as const },
  ])('enables showBadge for persisted completed automated run (%j) whose own execution succeeded, in zh and en', (identity) => {
    const zhStatus = getSessionStatusPresentation({
      ...identity,
      sessionStatus: 'completed',
      messageCount: 4,
      cronExecution: ownSucceededExecution,
      language: 'zh',
    });
    expect(zhStatus.kind).toBe('done');
    expect(zhStatus.showBadge).toBe(true);
    expect(zhStatus.label).toBe('已完成');

    const enStatus = getSessionStatusPresentation({
      ...identity,
      sessionStatus: 'completed',
      messageCount: 4,
      cronExecution: ownSucceededExecution,
      language: 'en',
    });
    expect(enStatus.kind).toBe('done');
    expect(enStatus.showBadge).toBe(true);
    expect(enStatus.label).toBe('Completed');
  });

  it.each([
    { originKind: 'cron' as const, sessionType: 'schedule' as const },
    { originKind: 'heartbeat' as const, sessionType: 'heartbeat' as const },
  ])('keeps a persisted completed automated run (%j) neutral when its own execution was not resolved', (identity) => {
    for (const language of ['zh', 'en'] as const) {
      for (const cronExecution of [undefined, null]) {
        const status = getSessionStatusPresentation({
          ...identity,
          sessionStatus: 'completed',
          messageCount: 4,
          cronExecution,
          language,
        });
        expect(status.kind).toBe('done');
        expect(status.showBadge).toBe(false);
        expect(status.toneClassName).not.toContain('text-badge-success');
        expect(getSidebarCronRunStatusLabel({ status, cronExecution, language })).toBeUndefined();
      }
    }
  });

  it('hides the completed badge when a scheduled run fell back to idle or is an ordinary chat', () => {
    const overwrittenIdle = getSessionStatusPresentation({
      originKind: 'cron',
      sessionType: 'schedule',
      sessionStatus: 'idle',
      messageCount: 4,
    });
    expect(overwrittenIdle.kind).toBe('done');
    expect(overwrittenIdle.showBadge).toBe(false);

    const manualCompleted = getSessionStatusPresentation({
      originKind: 'manual',
      sessionType: 'chat',
      sessionStatus: 'completed',
      messageCount: 4,
    });
    expect(manualCompleted.kind).toBe('done');
    expect(manualCompleted.showBadge).toBe(false);
  });

  it('shows Incomplete for cron_not_done even when the persisted session status is error (FB-4605)', () => {
    const cronExecution: CronJobExecution = {
      ...ownSucceededExecution,
      runsOn: 'local',
      result: { digest: parseCronRunDigest('<cron_summary>\noutcome: not_done\n</cron_summary>') },
    };

    for (const [language, label] of [['zh', '未完成'], ['en', 'Incomplete']] as const) {
      // SidebarSessionItem resolves the terminal session first, then applies the run badge.
      const status = getSessionStatusPresentation({ sessionStatus: 'error', language });
      expect(getSidebarCronRunStatusLabel({ status, cronExecution, language })).toMatchObject({
        testId: 'sidebar-cron-run-incomplete',
        label,
      });
      expect(getSidebarCronRunStatusLabel({
        status, language, cronExecution: { ...cronExecution, status: 'incomplete', error: 'cron_not_done' },
      })).toMatchObject({ testId: 'sidebar-cron-run-incomplete', label });
    }
  });

  it('honors actual cronExecution verdict instead of marking denied, incomplete, skipped, or failed runs completed', () => {
    const baseExec: CronJobExecution = {
      id: 'exec-1',
      jobId: 'job-1',
      sessionId: 'sess-1',
      status: 'completed',
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 2,
      retryAttempt: 0,
    };

    const deniedZh = getSessionStatusPresentation({
      originKind: 'cron',
      sessionType: 'schedule',
      sessionStatus: 'completed',
      language: 'zh',
      cronExecution: {
        ...baseExec,
        result: {
          permissionDenied: {
            count: 1,
            steps: [{ tool: 'Bash', summary: 'Write report', reason: 'user' }],
          },
        },
      },
    });
    expect(deniedZh).toMatchObject({ kind: 'incomplete', label: '需处理', showBadge: true });
    expect(deniedZh.toneClassName).toContain('text-badge-warning');

    const deniedEn = getSessionStatusPresentation({
      originKind: 'cron',
      sessionType: 'schedule',
      sessionStatus: 'completed',
      language: 'en',
      cronExecution: {
        ...baseExec,
        result: {
          permissionDenied: {
            count: 1,
            steps: [{ tool: 'Bash', summary: 'Write report', reason: 'user' }],
          },
        },
      },
    });
    expect(deniedEn).toMatchObject({ kind: 'incomplete', label: 'Needs attention', showBadge: true });

    const incompleteEn = getSessionStatusPresentation({
      originKind: 'cron',
      sessionType: 'schedule',
      sessionStatus: 'completed',
      language: 'en',
      cronExecution: {
        ...baseExec,
        result: { digest: { notDone: true } },
      },
    });
    expect(incompleteEn).toMatchObject({ kind: 'incomplete', label: 'Incomplete', showBadge: true });
    expect(
      getSidebarCronRunStatusLabel({
        status: incompleteEn,
        cronExecution: { ...baseExec, result: { digest: { notDone: true } } },
        language: 'en',
      }),
    ).toEqual({
      testId: 'sidebar-cron-run-incomplete',
      label: 'Incomplete',
      className: 'text-badge-warning bg-amber-500/10',
    });

    const skippedZh = getSessionStatusPresentation({
      originKind: 'heartbeat',
      sessionType: 'heartbeat',
      sessionStatus: 'completed',
      language: 'zh',
      cronExecution: {
        ...baseExec,
        result: { status: 'skipped', skipReason: 'quiet_hours' },
      },
    });
    expect(skippedZh).toMatchObject({ kind: 'idle', label: '未运行', showBadge: true });

    const failedExec = { ...baseExec, status: 'failed' as const, error: 'boom' };
    const failedStatus = getSessionStatusPresentation({
      originKind: 'cron',
      sessionType: 'schedule',
      sessionStatus: 'completed',
      language: 'en',
      cronExecution: failedExec,
    });
    expect(failedStatus).toMatchObject({ kind: 'error', label: 'Error', showBadge: true });
    expect(
      getSidebarCronRunStatusLabel({ status: failedStatus, cronExecution: failedExec, language: 'en' }),
    ).toBeUndefined();

    const cancelledExec = { ...baseExec, status: 'cancelled' as const };
    const cancelledStatus = getSessionStatusPresentation({
      originKind: 'cron',
      sessionType: 'schedule',
      sessionStatus: 'completed',
      language: 'zh',
      cronExecution: cancelledExec,
    });
    expect(cancelledStatus).toMatchObject({ kind: 'idle', showBadge: false });
    expect(
      getSidebarCronRunStatusLabel({ status: cancelledStatus, cronExecution: cancelledExec, language: 'zh' }),
    ).toBeUndefined();
  });

  it("reads the run's own execution from executionsBySessionId and never borrows the job's latest run", () => {
    const latestOtherRun: CronJobExecution = {
      id: 'exec-latest',
      jobId: 'job-1',
      sessionId: 'sess-latest',
      status: 'completed',
      scheduledAt: 2,
      startedAt: 2,
      completedAt: 3,
      retryAttempt: 0,
    };
    const ownFailed: CronJobExecution = {
      id: 'exec-early',
      jobId: 'job-1',
      sessionId: 'sess-early',
      status: 'failed',
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 2,
      retryAttempt: 0,
      error: 'delivery failed',
    };
    const earlySession = {
      id: 'sess-early',
      type: 'schedule' as const,
      sourceRunId: 'exec-early',
      origin: { kind: 'cron' as const, id: 'job-1' },
    };

    // 冷缓存：内存里只有同任务最近一次（别的会话）。
    expect(findCronExecutionForSidebarSession(earlySession, { latestExecutions: { 'job-1': latestOtherRun } })).toBeUndefined();
    expect(
      findCronExecutionForSidebarSession(earlySession, {
        executionsBySessionId: { 'sess-early': ownFailed },
        latestExecutions: { 'job-1': latestOtherRun },
      }),
    ).toBe(ownFailed);
    expect(
      findCronExecutionForSidebarSession(earlySession, {
        executionsBySessionId: { 'sess-early': null },
        latestExecutions: { 'job-1': latestOtherRun },
      }),
    ).toBeUndefined();
    // 同一次运行在另一份缓存里还停在 running：先认已收尾的那份（两个方向都一样）。
    const staleRunning: CronJobExecution = { ...ownFailed, status: 'running', completedAt: undefined, error: undefined };
    expect(
      findCronExecutionForSidebarSession(earlySession, {
        executionsBySessionId: { 'sess-early': staleRunning },
        executionsByJobId: { 'job-1': [ownFailed] },
      }),
    ).toBe(ownFailed);
    expect(
      findCronExecutionForSidebarSession(earlySession, {
        executionsBySessionId: { 'sess-early': ownFailed },
        executionsByJobId: { 'job-1': [staleRunning] },
      }),
    ).toBe(ownFailed);
    expect(
      getSessionStatusPresentation({
        originKind: 'cron',
        sessionType: 'schedule',
        sessionStatus: 'completed',
        language: 'en',
        cronExecution: findCronExecutionForSidebarSession(earlySession, {
          executionsBySessionId: { 'sess-early': ownFailed },
          latestExecutions: { 'job-1': latestOtherRun },
        }),
      }),
    ).toMatchObject({ kind: 'error', label: 'Error', showBadge: true });
  });

  it('matches cronExecution across latest/recent/history and ignores unlinked running placeholders', () => {
    const settledBySourceRun: CronJobExecution = {
      id: 'exec-early-fail',
      jobId: 'job-1',
      status: 'failed',
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 2,
      retryAttempt: 0,
      error: 'early failure',
    };
    const runningPlaceholder: CronJobExecution = {
      id: 'exec-live',
      jobId: 'job-1',
      status: 'running',
      scheduledAt: 1,
      startedAt: 1,
      retryAttempt: 0,
    };

    expect(
      findCronExecutionForSidebarSession(
        {
          id: 'sess-early',
          type: 'schedule',
          sourceRunId: 'exec-early-fail',
          origin: { kind: 'cron', id: 'job-1' },
        },
        { latestExecutions: { 'job-1': settledBySourceRun } },
      ),
    ).toBe(settledBySourceRun);

    expect(
      findCronExecutionForSidebarSession(
        {
          id: 'sess-live',
          type: 'schedule',
          sourceRunId: 'exec-live',
          origin: { kind: 'cron', id: 'job-1' },
        },
        { latestExecutions: { 'job-1': runningPlaceholder } },
      ),
    ).toBeUndefined();
  });
});
