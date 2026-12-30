import { formatSessionTaskUserDenied } from '../../../src/shared/constants/sessionCommandCenter';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  buildGlobalTaskRecords,
  buildDurableSubagentViews,
  buildLedgerTaskRecords,
  buildWorkflowSubagentViews,
  buildWorkflowTaskRecord,
  useRunWorkbenchModel,
} from '../../../src/renderer/hooks/useRunWorkbenchModel';
import type { ScriptRunSnapshot } from '../../../src/shared/contract/scriptRun';
import { createScopedSwarmAgentId } from '../../../src/shared/contract/swarm';
import type { SwarmRunAgentRecord } from '../../../src/shared/contract/swarmTrace';
import type { SessionState } from '../../../src/renderer/stores/taskStore';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { formatBlockDetail, formatTaskStatus } from '../../../src/renderer/components/features/sidebar/sessionReplayFormatters';
import { languages } from '../../../src/renderer/i18n';
import { backgroundTaskFailureCopy } from '../../../src/renderer/utils/agentFailureCopy';
import { deriveTaskRailView } from '../../../src/renderer/utils/taskRailPresentation';
import { buildAgentRows } from '../../../src/renderer/utils/agentRows';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { buildSessionReplayContext } from '../../../src/renderer/utils/sessionReplayContext';

describe('buildGlobalTaskRecords', () => {
  it('does not mirror the current session into background tasks', () => {
    const tasks = buildGlobalTaskRecords({
      currentSessionId: 'session-current',
      language: 'zh',
      sessionStates: {
        'session-current': { status: 'running' },
        'other-123456': { status: 'running' },
        idle: { status: 'idle' },
      } satisfies Record<string, SessionState>,
    });

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: 'global:other-123456',
      scope: 'global',
      title: '会话 other-12',
      status: 'in_progress',
      ownerRunId: null,
      sourceThreadId: 'other-123456',
    });
  });

  it('resolves cross-session card titles from sessionStore sessions (DB title)', () => {
    const tasks = buildGlobalTaskRecords({
      currentSessionId: 'session-current',
      language: 'zh',
      sessionStates: {
        'other-123456': { status: 'running' },
      } satisfies Record<string, SessionState>,
      sessions: [
        { id: 'other-123456', title: '整理周报', status: 'running' },
      ],
    });

    expect(tasks).toHaveLength(1);
    expect(tasks[0].title).toBe('整理周报');
  });

  it('classifies status through the shared session status presentation mapping', () => {
    const tasks = buildGlobalTaskRecords({
      currentSessionId: 'session-current',
      language: 'zh',
      sessionStates: {
        'running-session': { status: 'running' },
        'failed-session': { status: 'error', error: 'boom' },
        'queued-session': { status: 'queued', queuePosition: 2 },
      } satisfies Record<string, SessionState>,
      sessions: [
        { id: 'running-session', title: '跑动中', status: 'running' },
        { id: 'failed-session', title: '失败了', status: 'error' },
        { id: 'queued-session', title: '排队中', status: 'queued' },
      ],
    });

    const byId = new Map(tasks.map((task) => [task.sourceThreadId, task]));

    // 与侧栏 getSessionStatusPresentation 同一文案映射：live → 执行中
    expect(byId.get('running-session')).toMatchObject({
      status: 'in_progress',
      steps: [{ title: '执行中', status: 'in_progress' }],
    });
    // error → 出错 + blocked
    expect(byId.get('failed-session')).toMatchObject({
      status: 'blocked',
      steps: [{ title: '出错', status: 'blocked' }],
      resumeHint: 'boom',
    });
    // queued 保留队列位置细节
    expect(byId.get('queued-session')).toMatchObject({
      status: 'in_progress',
      steps: [{ title: '队列 #2', status: 'in_progress' }],
    });
  });
});

describe('buildDurableSubagentViews', () => {
  it('uses only persisted ledger records for capsule status and output', () => {
    expect(buildDurableSubagentViews({
      language: 'zh',
      runId: 'run-1',
      selectedAgentId: null,
      agents: [{
        runId: 'run-1',
        agentId: 'agent-1',
        name: 'Reviewer',
        role: 'reviewer',
        status: 'completed',
        startTime: 1,
        endTime: 2,
        durationMs: 1,
        tokensIn: 1,
        tokensOut: 1,
        toolCalls: 0,
        costUsd: 0,
        error: null,
        failureCategory: null,
        filesChanged: [],
        dispatchedTask: 'review durable state',
        finalOutput: 'verified',
      }],
    })).toEqual([expect.objectContaining({
      id: 'agent-1',
      status: 'completed',
      inputSummary: 'review durable state',
      lastOutput: 'verified',
    })]);
  });

  it.each([
    ['zh', ['调研员 1', '调研员 2', '青禾']],
    ['en', ['Researcher 1', 'Researcher 2', '青禾']],
  ] as const)('names members without their role ids (%s)', (language, names) => {
    const agent = (name: string, position: number, dispatchedTask?: string) => ({
      agentId: createScopedSwarmAgentId({ sessionId: 's', runId: 'r', treeId: 'r' }, `agent_explore_${position}`),
      name, role: 'explore', status: 'cancelled', error: null, dispatchedTask,
    }) as SwarmRunAgentRecord;
    const views = buildDurableSubagentViews({
      language, runId: 'r', selectedAgentId: null, agents: [agent('explore', 0), agent('explore-2', 1), agent('青禾', 2, '写摘要')],
    });

    expect(views.map(view => view.role)).toEqual(names);
    expect(views.map(view => view.inputSummary)).toEqual(['', '', '写摘要']);
  });
});

describe('buildLedgerTaskRecords', () => {
  it('only projects retry context for incomplete deletes', () => {
    const task = makeLedgerTask({
      status: 'failed', completedAt: 200, updatedAt: 250, leftoverPaths: ['/tmp/report.csv'],
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'Files remain' },
    });
    const [row, failed, completed] = buildLedgerTaskRecords([
      task,
      { ...task, id: 'other', failure: { message: 'Connection refused' } },
      { ...task, id: 'done', status: 'completed', failure: undefined },
    ], 'session-1', 'en');
    expect(row).toMatchObject({
      outcomeKey: 'delete-incomplete', ledgerTaskId: task.id, sourceThreadId: task.sessionId,
      completedAt: 200, leftoverPaths: task.leftoverPaths,
    });
    for (const other of [failed, completed]) {
      expect(other).not.toHaveProperty('ledgerTaskId');
      expect(other).not.toHaveProperty('completedAt');
      expect(other).not.toHaveProperty('leftoverPaths');
    }
  });

  it.each(['zh', 'en'] as const)('localizes a declined task in the current UI language (%s)', (language) => {
    const task = makeLedgerTask({
      status: 'cancelled', source: 'session_command_center',
      summary: formatSessionTaskUserDenied(language === 'zh' ? 'en' : 'zh'),
    });
    const [row] = buildLedgerTaskRecords([task], 'session-1', language);
    expect(row.resumeHint).toBe(formatSessionTaskUserDenied(language));
  });

  it('projects a parked browser as user action in tasks and members, then displays claim or failure', () => {
    const task = makeLedgerTask({
      id: 'portal', source: 'session_command_center', sessionId: 'session-1', title: 'Check purchase orders',
      status: 'failed', failure: { reason: BACKGROUND_TASK_BROWSER_TAKEOVER, message: 'Waiting to sign in' },
    });
    const [record] = buildLedgerTaskRecords([task], 'session-1', 'en');
    expect(record).toMatchObject({ status: 'user_action', resumeHint: 'The browser is yours — finish there, then press Continue' });
    expect(record.failed).toBeUndefined();
    expect(record.failureNextStep).toBeUndefined();
    expect(buildAgentRows({ members: [], nodes: [], tasks: [task] })[0])
      .toMatchObject({ status: 'waiting', outcomeKey: 'waiting-user-action', stoppable: false });
    expect(buildLedgerTaskRecords([{ ...task, status: 'completed', failure: undefined }], 'session-1', 'en')[0].status).toBe('completed');
    expect(buildLedgerTaskRecords([{ ...task, failure: { message: 'Connection refused' } }], 'session-1', 'en')[0])
      .toMatchObject({ status: 'blocked', failed: true });
  });

  it('uses one localized helper title across the task overview and member bar', () => {
    const task = makeLedgerTask({
      id: 'helper', source: 'session_command_center', sessionId: 'session-1',
      title: 'Start local preview server', metadata: { shortName: '预览服务' },
    });
    const previousLanguage = useAppStore.getState().language;
    useAppStore.setState({ language: 'en' });
    try {
      const [overview] = buildLedgerTaskRecords([task], 'session-1', 'en');
      const [member] = buildAgentRows({ members: [], nodes: [], tasks: [task] });
      expect(member.displayName ?? member.name).toBe('Start local preview server');
      expect(deriveTaskRailView(overview, null, 'en').title).toBe(member.displayName ?? member.name);
    } finally {
      useAppStore.setState({ language: previousLanguage });
    }
  });

  it('counts a helper and its managed preview process as one background task', () => {
    const helper = makeLedgerTask({
      id: 'helper', source: 'session_command_center', sessionId: 'session-1', title: 'Start a preview',
      progress: { bashSteps: [{ callId: 'launch', command: 'npm run preview' }] },
    });
    const shell = makeLedgerTask({
      id: 'shell:preview', source: 'shell', sessionId: 'session-1', title: '本地预览服务',
      toolCallId: 'launch', status: 'running',
    });
    const records = buildLedgerTaskRecords([helper, shell], 'session-1', 'en');
    expect(records.map((record) => [record.id, deriveTaskRailView(record, null, 'en').title]))
      .toEqual([['background:shell:preview', 'Local preview server']]);
    const failedLaunch = buildLedgerTaskRecords([helper, { ...shell, status: 'failed' }], 'session-1', 'en');
    expect(failedLaunch.map((record) => record.id)).toEqual(['background:helper']);
    const hostFailedHelper = {
      ...helper, status: 'failed' as const,
      failure: { reason: 'approval_timeout', message: 'The helper was waiting for approval.' },
    };
    expect(buildLedgerTaskRecords([hostFailedHelper, shell], 'session-1', 'en').map((record) => record.id))
      .toEqual(['background:helper', 'background:shell:preview']);
    const helperWithLaterStep = { ...helper, progress: {
      ...helper.progress, lastToolStep: { tool: 'Bash', callId: 'verify-output', at: 2 },
    } };
    expect(buildLedgerTaskRecords([helperWithLaterStep, shell], 'session-1', 'en').map((record) => record.id))
      .toEqual(['background:helper', 'background:shell:preview']);
  });

  it('projects shell and PTY display titles in the UI language', () => {
    const description = '把缺失的报告移入归档';
    const english = 'Copy missing-report.txt into archive in background';
    const tasks = [
      makeLedgerTask({ id: 'shell:2', source: 'shell', sessionId: 'session-1', title: english, createdAt: 2 }),
      makeLedgerTask({ id: 'pty:1', source: 'pty', sessionId: 'session-1', title: english, createdAt: 1 }),
      makeLedgerTask({ id: 'shell:3', source: 'shell', sessionId: 'session-1', title: description, createdAt: 3 }),
    ];

    const records = buildLedgerTaskRecords(tasks, 'session-1', 'zh');
    expect(records.map((record) => record.displayTitle)).toEqual(['后台命令 2', '后台命令 1', description]);
    expect(records.map((record) => deriveTaskRailView(record, null, 'zh').title)).toEqual(['后台命令 2', '后台命令 1', description]);
    expect(records.map((record) => record.title)).toEqual([english, english, description]);
    const [englishRecord] = buildLedgerTaskRecords([tasks[2]], 'session-1', 'en');
    expect(deriveTaskRailView(englishRecord, null, 'en').title).toBe('Background command');
  });

  it.each([
    ['zh', 'shell', '命令未能成功完成', '失败：命令未能成功完成'],
    ['en', 'pty', 'The command did not finish successfully', 'Failed: The command did not finish successfully'],
  ] as const)('routes %s %s failure rows through localized copy', (language, source, reason, replayText) => {
    const raw = 'Process exited with code 1';
    const task = makeLedgerTask({
      id: `${source}:copy`, source, sessionId: 'session-1', status: 'failed',
      failure: { message: raw, exitCode: 1, reason: 'shell_command_failed', category: 'command_failed' },
      metadata: { recoveryPlan: { summary: '任务失败，退出码 1' } },
      summary: '/private/tasks/copy.log',
      outputRefs: [{ id: 'log', taskId: `${source}:copy`, type: 'log', path: '/private/tasks/copy.log', createdAt: 1 }],
    });
    const t = languages[language];
    expect(backgroundTaskFailureCopy(task, t)).toBe(reason);
    expect(backgroundTaskFailureCopy({ ...task, failure: { message: raw } }, t)).toBe(reason);
    const previousLanguage = useAppStore.getState().language;
    useAppStore.setState({ language });
    try {
      expect(buildAgentRows({ tasks: [task], nodes: [], members: [] })[0]?.failureReason).toBe(reason);
    } finally {
      useAppStore.setState({ language: previousLanguage });
    }
    expect(formatTaskStatus(task, t.sessionReplay)).toBe(replayText);
    expect(buildSessionReplayContext('session-1', {}, [task], t).backgroundTasks[0]?.outputRefs).toEqual([]);
    expect(formatBlockDetail({
      type: 'tool_result',
      timestamp: 1,
      content: 'Background task started.\n\n<task-id>copy</task-id>\n<output-file>/private/tasks/copy.log</output-file>',
    }, t.sessionReplay)).toBe(t.backgroundPanel.shellTaskStarted);
    const [record] = buildLedgerTaskRecords([task], 'session-1', language);
    expect(record.resumeHint).toBe(reason);
    expect(record.outputRefs).toEqual([expect.objectContaining({ id: 'log', label: t.taskStatusPanels.runWorkbench.viewLog })]);
    // 原文只留在点开才渲染的 failureDetail；默认可见的字段一个都不带
    expect(record.failureDetail).toBe(raw);
    expect(JSON.stringify({ ...record, failureDetail: undefined })).not.toMatch(/Process exited|退出码|copy\.log/);
  });

  it('projects only current-session agent engine ledger status and output refs for TaskPanel', () => {
    const tasks = buildLedgerTaskRecords([
      makeLedgerTask({
        id: 'agent:codex:run-1',
        sessionId: 'session-1',
        title: 'Codex CLI',
        status: 'stalled',
        progress: { label: 'Codex CLI slow start' },
        metadata: { logPath: '/tmp/code-agent/run-1.log' },
      }),
      makeLedgerTask({
        id: 'agent:claude:run-2',
        sessionId: 'session-1',
        title: 'Claude Code',
        status: 'completed',
        durationMs: 12_000,
        outputRefs: [
          {
            id: 'run-2:log',
            taskId: 'agent:claude:run-2',
            type: 'log',
            label: 'Claude Code log',
            path: '/tmp/code-agent/run-2.log',
            size: 0,
            createdAt: 120,
          },
          {
            id: 'run-2:final',
            taskId: 'agent:claude:run-2',
            type: 'text',
            label: 'Claude Code final message',
            path: '/tmp/code-agent/run-2.last.md',
            createdAt: 130,
          },
        ],
      }),
      makeLedgerTask({
        id: 'agent:codex:run-3',
        sessionId: 'session-1',
        title: 'Codex CLI',
        status: 'failed',
        failure: { message: 'Codex CLI exited with code 1', exitCode: 1, category: 'agent_engine' },
      }),
      makeLedgerTask({
        id: 'agent:codex:run-4',
        sessionId: 'session-1',
        title: 'Codex CLI cancelled',
        status: 'cancelled',
      }),
      makeLedgerTask({
        id: 'agent:other:run-5',
        sessionId: 'session-2',
        title: 'Other session run',
        status: 'completed',
      }),
    ], 'session-1', 'zh');

    expect(tasks[0]).toMatchObject({
      id: 'background:agent:codex:run-1',
      status: 'in_progress',
      resumeHint: 'Codex CLI slow start',
      outputRefs: [
        {
          type: 'log',
          label: '运行日志',
          pathOrUrl: '/tmp/code-agent/run-1.log',
        },
      ],
    });
    expect(tasks[0].steps.map((step) => step.title)).toEqual([
      '启动变慢：Codex CLI slow start',
      '运行日志：run-1.log',
    ]);

    expect(tasks[1]).toMatchObject({
      status: 'completed',
      resumeHint: undefined,
      outputRefs: [],
    });
    expect(tasks[1].steps.map((step) => step.title)).toEqual([
      '已完成',
      '12s',
    ]);

    // 中文界面里的英文原因不上行：类别文案兜底，原文留给「查看原始报错」
    expect(tasks[2]).toMatchObject({
      status: 'blocked',
      resumeHint: undefined,
      resumeHintCategory: 'unknown',
      failureDetail: 'Codex CLI exited with code 1',
    });
    expect(tasks[3]).toMatchObject({
      status: 'cancelled',
    });
    expect(tasks[3].steps.map((step) => step.title)).toEqual(['已取消']);
    expect(tasks).toHaveLength(4);
    expect(tasks.map((task) => task.title)).not.toContain('Other session run');
  });

  it('carries the ledger source through so the rail can localise model titles', () => {
    const [record] = buildLedgerTaskRecords([
      makeLedgerTask({ id: 'delegate:1', sessionId: 'session-1', title: 'Summarize the weekly report', source: 'delegate_task' }),
    ], 'session-1', 'zh');
    expect(record.source).toBe('delegate_task');
  });

  it('does not show ledger tasks without a current session', () => {
    expect(buildLedgerTaskRecords([
      makeLedgerTask({
        id: 'agent:codex:run-1',
        sessionId: 'session-1',
      }),
    ], null, 'zh')).toEqual([]);
  });

  it('uses durable recovery plan summaries as resume hints', () => {
    const tasks = buildLedgerTaskRecords([
      makeLedgerTask({
        id: 'shell:dev-server',
        sessionId: 'session-1',
        title: 'npm run dev',
        status: 'orphaned',
        failure: {
          message: 'Task process was not recovered after restart; log is available only',
          category: 'dead_log_only',
        },
        metadata: {
          recoveryPlan: {
            status: 'dead-log-only',
            summary: '应用重启后没有找到运行进程，保留日志，可打开日志后重跑。',
            recommendedActions: ['open_log', 'retry'],
          },
        },
        outputRefs: [{
          id: 'shell:dev-server:log',
          taskId: 'shell:dev-server',
          type: 'log',
          path: '/tmp/dev.log',
          createdAt: 10,
        }],
      }),
    ], 'session-1', 'zh');

    expect(tasks[0]).toMatchObject({
      status: 'blocked',
      resumeHint: '应用重启后没有找到运行进程，保留日志，可打开日志后重跑。',
    });
  });
});

describe('buildLedgerTaskRecords — non-shell step titles localized', () => {
  const ALL_STATUSES = [
    'queued',
    'running',
    'waiting_input',
    'stalled',
    'completed',
    'failed',
    'cancelled',
    'paused',
    'expired',
    'orphaned',
  ] as const satisfies readonly Task['status'][];

  function ledgerTasksFor(statuses: readonly Task['status'][], idPrefix: string): Task[] {
    return [
      ...statuses.map((status) => makeLedgerTask({
        id: `${idPrefix}:${status}`,
        sessionId: 'session-1',
        status,
      })),
      makeLedgerTask({
        id: `${idPrefix}:stalled-labelled`,
        sessionId: 'session-1',
        status: 'stalled',
        progress: { label: 'model warm-up' },
      }),
    ];
  }

  it('english step titles contain no CJK for every task status', () => {
    const tasks = ledgerTasksFor(ALL_STATUSES, 'agent:en');
    // buildLedgerTaskRecords slices the ledger at 8 rows; cover all statuses in two batches.
    const records = [
      ...buildLedgerTaskRecords(tasks.slice(0, 8), 'session-1', 'en'),
      ...buildLedgerTaskRecords(tasks.slice(8), 'session-1', 'en'),
    ];
    expect(records).toHaveLength(tasks.length);
    const titles = records.map((record) => record.steps[0]?.title ?? '');
    for (const title of titles) {
      expect(title).not.toMatch(/[一-鿿]/);
    }
    expect(titles).toEqual([
      'Queued',
      'Running',
      'Waiting for input',
      'Slow to start',
      'Completed',
      'Execution failed',
      'Cancelled',
      'Paused',
      'Expired',
      'Runtime process lost',
      'Slow to start: model warm-up',
    ]);
  });

  it('chinese step titles stay byte-identical for every task status', () => {
    const tasks = ledgerTasksFor(ALL_STATUSES, 'agent:zh');
    const records = [
      ...buildLedgerTaskRecords(tasks.slice(0, 8), 'session-1', 'zh'),
      ...buildLedgerTaskRecords(tasks.slice(8), 'session-1', 'zh'),
    ];
    expect(records).toHaveLength(tasks.length);
    expect(records.map((record) => record.steps[0]?.title)).toEqual([
      '排队中',
      '执行中',
      '等待输入',
      '启动变慢',
      '已完成',
      '执行失败',
      '已取消',
      '已暂停',
      '已过期',
      '运行进程已丢失',
      '启动变慢：model warm-up',
    ]);
  });
});

describe('buildWorkflowTaskRecord', () => {
  it('projects workflow snapshot into the TaskPanel task model', () => {
    const snapshot: ScriptRunSnapshot = {
      runId: 'wf-1',
      sessionId: 'session-1',
      status: 'running',
      goal: '整理产品闭环',
      scriptHash: 'h',
      phases: ['audit'],
      currentPhase: 'audit',
      logs: [],
      agents: [
        {
          id: 'wf-1-a1',
          label: 'Runtime',
          status: 'running',
          promptPreview: '审计 workflow',
          model: 'kimi-k2.5',
        },
        {
          id: 'wf-1-a2',
          label: 'UX',
          status: 'done',
          resultPreview: '发现状态口径分裂',
          cached: true,
        },
      ],
      runningCount: 1,
      doneCount: 1,
      errorCount: 0,
      startedAt: 100,
    };

    expect(buildWorkflowTaskRecord(snapshot, 'zh')).toMatchObject({
      id: 'workflow:wf-1',
      scope: 'session',
      title: 'Workflow: 整理产品闭环',
      status: 'in_progress',
      ownerRunId: 'wf-1',
      sourceThreadId: 'session-1',
      steps: [
        { title: '执行中：audit', status: 'in_progress' },
        { title: '1 执行中 · 1 已完成', status: 'in_progress' },
      ],
      outputRefs: [
        { type: 'replay', label: 'Workflow replay' },
      ],
    });

    const withFailedMember: ScriptRunSnapshot = {
      ...snapshot,
      agents: [...snapshot.agents, { id: 'wf-1-a3', label: 'Review', status: 'error' }],
      errorCount: 1,
    };
    expect(buildWorkflowTaskRecord(withFailedMember, 'en')?.steps.map(({ title }) => title)).toEqual([
      'Running: audit', '1 running · 1 done · 1 failed',
    ]);
    expect(buildWorkflowTaskRecord(withFailedMember, 'zh')?.steps.map(({ title }) => title)).toEqual([
      '执行中：audit', '1 执行中 · 1 已完成 · 1 执行失败',
    ]);
    const largeMixed: ScriptRunSnapshot = {
      ...snapshot,
      agents: [
        ...Array.from({ length: 12 }, (_, i) => ({ id: `wf-r-${i}`, label: `R${i}`, status: 'running' as const })),
        ...Array.from({ length: 9 }, (_, i) => ({ id: `wf-d-${i}`, label: `D${i}`, status: 'done' as const })),
        ...Array.from({ length: 3 }, (_, i) => ({ id: `wf-e-${i}`, label: `E${i}`, status: 'error' as const })),
      ],
      runningCount: 12,
      doneCount: 9,
      errorCount: 3,
    };
    expect(buildWorkflowTaskRecord(largeMixed, 'en')?.steps[1]?.title).toBe('12 running · 9 done · 3 failed');
    expect(buildWorkflowTaskRecord(largeMixed, 'zh')?.steps[1]?.title).toBe('12 执行中 · 9 已完成 · 3 执行失败');
    expect(buildWorkflowTaskRecord({ ...withFailedMember, currentPhase: undefined }, 'en')?.steps[0].title).toBe('Running');
    expect(buildWorkflowTaskRecord({ ...withFailedMember, currentPhase: undefined }, 'zh')?.steps[0].title).toBe('执行中');
    expect(buildWorkflowTaskRecord({ ...withFailedMember, status: 'completed' }, 'en')?.steps[0].title).toBe('Completed');
    expect(buildWorkflowTaskRecord({ ...withFailedMember, status: 'completed' }, 'zh')?.steps[0].title).toBe('已完成');

    expect(buildWorkflowSubagentViews(snapshot)).toMatchObject([
      {
        id: 'workflow:wf-1:wf-1-a1',
        parentRunId: 'wf-1',
        role: 'Runtime',
        model: 'kimi-k2.5',
        status: 'running',
        inputSummary: '审计 workflow',
      },
      {
        id: 'workflow:wf-1:wf-1-a2',
        parentRunId: 'wf-1',
        role: 'UX',
        status: 'completed',
        lastOutput: '发现状态口径分裂',
      },
    ]);
  });
});

function makeLedgerTask(overrides: Partial<Task>): Task {
  return {
    id: 'agent:task',
    kind: 'agent_engine',
    sessionId: 'session-1',
    runId: 'run-1',
    source: 'agent_engine',
    title: 'Agent Engine',
    summary: 'Agent engine run',
    status: 'running',
    createdAt: 100,
    updatedAt: 100,
    startedAt: 100,
    events: [],
    outputRefs: [],
    ...overrides,
  };
}

describe('buildLedgerTaskRecords — 失败原因语义化清洗（FB-746）', () => {
  it('raw JS 异常失败：行上不给原文，类别经 resumeHintCategory 交给渲染层兜底', () => {
    const records = buildLedgerTaskRecords([
      makeLedgerTask({
        id: 'agent:codex:crash-1',
        sessionId: 'session-1',
        title: '整理周报',
        status: 'failed',
        failure: {
          message: "TypeError: Cannot read properties of undefined (reading 'x')",
          category: 'agent_engine',
        },
      }),
    ], 'session-1', 'zh');

    expect(records).toHaveLength(1);
    expect(records[0].status).toBe('blocked');
    expect(records[0].resumeHint).toBeUndefined();
    expect(records[0].resumeHintCategory).toBe('unknown');
    // 默认可见的字段都不携带报错原文；原文只在点开才渲染的 failureDetail 里
    expect(records[0].failureDetail).toBe("TypeError: Cannot read properties of undefined (reading 'x')");
    expect(JSON.stringify({ ...records[0], failureDetail: undefined })).not.toContain('Cannot read properties');
  });

  it('机内租约文案同样清洗为空 + 类别兜底', () => {
    const [record] = buildLedgerTaskRecords([
      makeLedgerTask({
        id: 'agent:codex:lease-1',
        sessionId: 'session-1',
        title: '整理周报',
        status: 'failed',
        failure: { message: 'Durable Run run-77 has no live owner lease', category: 'agent_engine' },
      }),
    ], 'session-1', 'zh');
    expect(record.resumeHint).toBeUndefined();
    expect(record.resumeHintCategory).toBe('unknown');
    expect(record.failureDetail).toBe('Durable Run run-77 has no live owner lease');
    expect(JSON.stringify({ ...record, failureDetail: undefined })).not.toContain('owner lease');
  });

  it('人话失败原因原样保留，不误伤', () => {
    const [record] = buildLedgerTaskRecords([
      makeLedgerTask({
        id: 'agent:codex:prose-1',
        sessionId: 'session-1',
        title: '整理周报',
        status: 'failed',
        failure: { message: '目标网站拒绝了这次登录，需要重新授权后再试', category: 'agent_engine' },
      }),
    ], 'session-1', 'zh');
    expect(record.resumeHint).toBe('目标网站拒绝了这次登录，需要重新授权后再试');
    expect(record.resumeHintCategory).toBeUndefined();
  });

  // 助手自报 failed、宿主又已有更具体的判决（等不到批准）：右侧概览提示保留宿主那一句，
  // 不被「补上缺少的内容后再试」的通用句盖掉（用户要做的是去批准）。
  it.each([
    ['zh', '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。'],
    ['en', 'The background task could not finish: an action that needed your approval was never approved, so it stopped.'],
  ] as const)('助手自报失败但宿主已有更具体的判决：%s 概览提示保留宿主那一句', (language, sentence) => {
    const task = makeLedgerTask({
      id: 'task-1', source: 'session_command_center', sessionId: 'session-1', status: 'failed',
      title: '把报告复制到归档文件夹',
      failure: {
        message: sentence, reason: 'session_command_task_failed',
        outcome: { status: 'failed', reason: '没批准' }, verdict: 'approval_timeout',
      },
    });
    const [record] = buildLedgerTaskRecords([task], 'session-1', language);
    expect(record.status).toBe('blocked');
    expect(record.resumeHint).toBe(sentence);
    expect(record.resumeHintCategory).toBeUndefined();
    expect(record.resumeHint).not.toMatch(/补上缺少的内容|Add what is missing/);
    // 助手的 reason 是中文，en 界面的提示里一个字都不能带出来
    if (language === 'en') expect(record.resumeHint).not.toMatch(/[一-鿿]/);
  });
});

describe('useRunWorkbenchModel project-folder failure', () => {
  it.each([
    ['zh', '记账', '项目文件夹“记账”已被替换，请重新选择并确认。', '请打开「编辑空间」，重新确认这个文件夹，然后再运行一次。'],
    ['en', 'Expenses', 'Project folder “Expenses” has been replaced. Re-select and confirm it.', "Open “Edit space”, re-confirm the folder, then run again."],
  ] as const)('gives the folder and recovery instruction in %s', (language, folder, reason, nextStep) => {
    const { language: previousLanguage } = useAppStore.getState();
    const { tasks: previousTasks } = useBackgroundTaskStore.getState();
    const { currentSessionId: previousSession } = useSessionStore.getState();
    useAppStore.setState({ language });
    useSessionStore.setState({ currentSessionId: 'cron-session' });
    useBackgroundTaskStore.setState({ tasks: [makeLedgerTask({
      id: 'cron-task', source: 'cron', sessionId: 'cron-session', status: 'failed',
      failure: { message: `PROJECT_SOURCE_TRUST:identity_changed:${folder}`, category: 'agent_engine' },
    })] });
    const { result, unmount } = renderHook(() => useRunWorkbenchModel());
    try {
      const task = result.current.tasks.find((item) => item.id === 'background:cron-task');
      expect(task).toMatchObject({ status: 'blocked', resumeHint: reason, failureNextStep: nextStep });
      expect(task?.failureCategory).toBeUndefined();
      expect(JSON.stringify(task)).not.toContain('PROJECT_SOURCE_TRUST');
    } finally {
      unmount();
      useAppStore.setState({ language: previousLanguage });
      useBackgroundTaskStore.setState({ tasks: previousTasks });
      useSessionStore.setState({ currentSessionId: previousSession });
    }
  });
});

describe('useRunWorkbenchModel progress line after the time limit', () => {
  const helper = (overrides: Partial<Task> = {}): Partial<Task> & Pick<Task, 'id'> => ({
    id: 'helper', source: 'session_command_center', sessionId: 'backup-session', status: 'running',
    progress: { bashSteps: [{ command: './backup.sh', callId: 'start' }, { command: 'sleep 330', callId: 'poll' }] },
    ...overrides,
  });
  const phaseWith = (language: 'zh' | 'en', step: string, toolCallId: string, task: Partial<Task> & Pick<Task, 'id'>) => {
    const app = useAppStore.getState();
    const { tasks } = useBackgroundTaskStore.getState();
    const { currentSessionId } = useSessionStore.getState();
    useAppStore.setState({ language, sessionTaskProgress: {
      'backup-session': { turnId: 'turn', phase: 'tool_running', step, tool: 'Bash', toolCallId },
    } });
    useSessionStore.setState({ currentSessionId: 'backup-session' });
    useBackgroundTaskStore.setState({ tasks: [makeLedgerTask(task)] });
    const { result, unmount } = renderHook(() => useRunWorkbenchModel());
    try {
      return result.current.run.phase;
    } finally {
      unmount();
      useAppStore.setState({ language: app.language, sessionTaskProgress: app.sessionTaskProgress });
      useBackgroundTaskStore.setState({ tasks });
      useSessionStore.setState({ currentSessionId });
    }
  };

  it.each([
    ['zh', '正在运行命令', '助手收尾（命令已超时停止）'],
    ['en', 'Running a command', 'Helper wrap-up (command timed out)'],
  ] as const)('names the helper instead of a running command in %s, and only for its own step', (language, step, title) => {
    const timedOut = helper({ title, metadata: { commandTimedOut: true } });
    expect(phaseWith(language, step, 'poll', timedOut)).toBe(title);
    // A command Neo runs itself, a helper whose command is still going and another session's helper keep the step.
    expect(phaseWith(language, step, 'foreground', timedOut)).toBe(step);
    expect(phaseWith(language, step, 'poll', helper({ title: 'Backup' }))).toBe(step);
    expect(phaseWith(language, step, 'poll', { ...timedOut, sessionId: 'other-session' })).toBe(step);
    expect(phaseWith(language, step, 'poll', { ...timedOut, status: 'cancelled' })).toBe(step);
  });
});
