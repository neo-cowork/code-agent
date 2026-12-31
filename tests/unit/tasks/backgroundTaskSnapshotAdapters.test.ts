import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAllBackgroundTasks: vi.fn(),
  getAllPtySessions: vi.fn(),
  onBackgroundTaskLifecycleEvent: vi.fn((_listener: (event: BackgroundTaskLifecycleEvent) => void) => () => {}),
  onPtySessionLifecycleEvent: vi.fn((_listener: (event: PtySessionLifecycleEvent) => void) => () => {}),
}));

vi.unmock('better-sqlite3');

vi.mock('../../../src/host/tools/modules/shell/backgroundTaskSources', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/tools/modules/shell/backgroundTaskSources')>(),
  getAllBackgroundTasks: mocks.getAllBackgroundTasks,
  getAllPtySessions: mocks.getAllPtySessions,
  onBackgroundTaskLifecycleEvent: mocks.onBackgroundTaskLifecycleEvent,
  onPtySessionLifecycleEvent: mocks.onPtySessionLifecycleEvent,
}));

import Database from 'better-sqlite3';
import { getConfigService } from '../../../src/host/services/core/configService';
import { BackgroundTaskLedger } from '../../../src/host/task/backgroundTaskLedger';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';
import type { BackgroundTaskLedgerChangedData } from '../../../src/shared/contract/agent';
import { getEventBus, shutdownEventBus } from '../../../src/host/services/eventing/bus';
import {
  installBackgroundTaskEventAdapters,
  syncBackgroundTaskSnapshotsToLedger,
  syncShellTaskSnapshotToLedger,
  syncPtySessionSnapshotToLedger,
} from '../../../src/host/task/backgroundTaskSnapshotAdapters';
import {
  resolveBackgroundTaskName,
  type BackgroundTaskLifecycleEvent,
  type PtySessionLifecycleEvent,
} from '../../../src/host/tools/modules/shell/backgroundTaskSources';
import { backgroundTaskFailureCopy } from '../../../src/renderer/utils/agentFailureCopy';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

describe('backgroundTaskSnapshotAdapters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(10_000);
  });

  afterEach(() => {
    shutdownEventBus();
  });

  it.each([
    ['zh', 'cp missing-report.txt archive/', 'Copy missing-report.txt into archive in background', '复制 missing-report.txt 到 archive'],
    ['zh', 'cp missing-report.txt archive/', '把缺失的报告移入归档', '把缺失的报告移入归档'],
    ['en', 'cp missing-report.txt archive/', '把缺失的报告移入归档', 'Copy missing-report.txt to archive'],
    ['en', 'curl https://example.com/health', undefined, 'example.com'],
  ] as const)('persists the %s shell terminal message for %s (%s)', (language, command, displayName, expectedTitle) => {
    const config = getConfigService();
    const settings = config.getSettings();
    const getSettings = vi.spyOn(config, 'getSettings').mockReturnValue({
      ...settings,
      ui: { ...settings.ui, language },
    });
    const db = new Database(':memory:');
    try {
      const ledger = new BackgroundTaskLedger({ store: new SqliteBackgroundTaskStore(db) });
      syncShellTaskSnapshotToLedger({
        taskId: 'missing-report', status: 'failed', command,
        displayName, cwd: '/repo', sessionId: 'session-1', startTime: 1_000, endTime: 1_250,
        duration: 250, exitCode: 1, outputFile: '/tmp/missing-report.log',
      }, ledger);

      const row = db.prepare('SELECT notification_json FROM background_task_notifications').get() as {
        notification_json: string;
      };
      expect(JSON.parse(row.notification_json)).toMatchObject({
        message: `${expectedTitle} 失败，耗时 不到 1 秒`,
        payload: { source: 'shell', label: expectedTitle },
      });
    } finally {
      getSettings.mockRestore();
      db.close();
    }
  });

  it('does not publish invalidations during pull-driven snapshot reconciliation', () => {
    mocks.getAllBackgroundTasks.mockReturnValue([{
      taskId: 'quiet-shell',
      status: 'running',
      command: 'npm run dev',
      cwd: '/repo',
      sessionId: 'session-quiet',
      startTime: 1_000,
      duration: 9_000,
      outputFile: '/tmp/quiet-shell.log',
    }]);
    mocks.getAllPtySessions.mockReturnValue([]);
    const invalidations: BackgroundTaskLedgerChangedData[] = [];
    getEventBus().subscribe<BackgroundTaskLedgerChangedData>(
      'agent:background_task_ledger_changed',
      (event) => {
        invalidations.push(event.data);
      },
    );
    const ledger = new BackgroundTaskLedger();

    ledger.runQuiet(() => {
      syncBackgroundTaskSnapshotsToLedger(ledger);
      syncBackgroundTaskSnapshotsToLedger(ledger);
    });

    expect(ledger.getTask('shell:quiet-shell')).toMatchObject({ status: 'running' });
    expect(invalidations).toEqual([]);
  });

  it('maps shell and pty snapshots into ledger tasks with stable log refs', () => {
    mocks.getAllBackgroundTasks.mockReturnValue([
      {
        taskId: 'shell-1',
        status: 'failed',
        command: 'npm test',
        cwd: '/repo',
        sessionId: 'session-1',
        toolCallId: 'tool-1',
        startTime: 1_000,
        endTime: 2_500,
        duration: 1_500,
        exitCode: 1,
        outputFile: '/tmp/shell-1.log',
      },
    ]);
    mocks.getAllPtySessions.mockReturnValue([
      {
        sessionId: 'pty-1',
        status: 'running',
        command: 'bash',
        args: ['-lc', 'npm run dev'],
        cwd: '/repo',
        ownerSessionId: 'session-1',
        toolCallId: 'tool-2',
        startTime: 3_000,
        duration: 7_000,
        outputFile: '/tmp/pty-1.log',
        cols: 120,
        rows: 30,
      },
    ]);

    const ledger = new BackgroundTaskLedger();
    syncBackgroundTaskSnapshotsToLedger(ledger);
    syncBackgroundTaskSnapshotsToLedger(ledger);

    const shellTask = ledger.getTask('shell:shell-1');
    expect(shellTask).toMatchObject({
      kind: 'shell',
      source: 'shell',
      title: '后台命令',
      status: 'failed',
      command: 'npm test',
      cwd: '/repo',
      sessionId: 'session-1',
      toolCallId: 'tool-1',
      completedAt: 2_500,
      durationMs: 1_500,
      failure: {
        message: 'Process exited with code 1',
        reason: 'shell_command_failed',
        exitCode: 1,
        category: 'command_failed',
      },
    });
    expect(shellTask?.outputRefs).toEqual([
      expect.objectContaining({
        id: 'shell:shell-1:log',
        type: 'log',
        path: '/tmp/shell-1.log',
      }),
    ]);

    const ptyTask = ledger.getTask('pty:pty-1');
    expect(ptyTask).toMatchObject({
      kind: 'pty',
      source: 'pty',
      title: '后台命令',
      status: 'running',
      command: 'bash -lc npm run dev',
      cwd: '/repo',
      sessionId: 'session-1',
      toolCallId: 'tool-2',
      startedAt: 3_000,
      updatedAt: 10_000,
      durationMs: 7_000,
      metadata: expect.objectContaining({
        createdBy: 'neo',
        recoveryStatus: 'running-live',
        recoveryPlan: expect.objectContaining({
          status: 'running-live',
          recoverable: true,
          controlActions: ['poll', 'open_log', 'kill'],
        }),
      }),
    });
    expect(ptyTask?.outputRefs).toEqual([
      expect.objectContaining({
        id: 'pty:pty-1:log',
        type: 'log',
        path: '/tmp/pty-1.log',
      }),
    ]);

    const notifications = ledger.drainNotifications('session-1');
    expect(notifications).toEqual([
      expect.objectContaining({
        id: 'shell:shell-1:terminal:failed',
        taskId: 'shell:shell-1',
        type: 'task_failed',
        message: expect.stringContaining('后台命令 失败'),
        payload: expect.objectContaining({ source: 'shell', status: 'failed', label: '后台命令', exitCode: 1, durationMs: 1_500 }),
      }),
    ]);
    expect(notifications[0]?.message).not.toMatch(/退出码|exit code|\.log/);
    expect(ledger.drainNotifications('session-1')).toEqual([]);
  });

  it('shell task wrapped in sandbox-exec without displayCommand uses a generic task title; message has no log path', () => {
    const ledger = new BackgroundTaskLedger();
    syncShellTaskSnapshotToLedger({
      taskId: 'abcdef123456', status: 'completed', command: 'sandbox-exec -f /var/folders/x/profile-1.sb /bin/sh -c "x"',
      cwd: '/repo', sessionId: 's-wrap', startTime: 1_000, endTime: 2_000, duration: 1_000, exitCode: 0,
      outputFile: '/tmp/wrap.log',
    }, ledger);
    expect(ledger.getTask('shell:abcdef123456')?.title).toBe('后台命令');
    const [n] = ledger.drainNotifications('s-wrap');
    expect(n?.message).not.toMatch(/sandbox-exec|\.log/);
    expect(n?.payload).toMatchObject({ outputFile: '/tmp/wrap.log' });
  });

  it('shell task title uses displayName while displayCommand keeps the real command', () => {
    const config = getConfigService();
    const settings = config.getSettings();
    using _getSettings = vi.spyOn(config, 'getSettings').mockReturnValue({
      ...settings,
      ui: { ...settings.ui, language: 'en' },
    });
    const ledger = new BackgroundTaskLedger();
    syncShellTaskSnapshotToLedger({
      taskId: 'named123456', status: 'running', command: 'sandbox-exec -f /tmp/p.sb /bin/sh -c "osascript -e x"',
      displayCommand: 'osascript -e x', displayName: 'Ask Finder for selection',
      cwd: '/repo', sessionId: 's-named', startTime: 1_000, duration: 0, outputFile: '/tmp/named.log',
    }, ledger);
    expect(ledger.getTask('shell:named123456')?.title).toBe('Ask Finder for selection');
  });

  it('unnamed shell and PTY titles use the same target fallback; details retain commands', () => {
    const ledger = new BackgroundTaskLedger();
    const command = 'curl -s -m 5 http://127.0.0.1:8899/; echo done';
    const displayName = resolveBackgroundTaskName(undefined, command);
    syncShellTaskSnapshotToLedger({
      taskId: 'unnamed', status: 'running', command, displayCommand: command, displayName,
      cwd: '/repo', startTime: 1_000, duration: 0, outputFile: '/tmp/unnamed.log',
    }, ledger);
    syncPtySessionSnapshotToLedger({
      sessionId: 'unnamed', status: 'running', command, args: [], displayCommand: command, displayName,
      cwd: '/repo', startTime: 1_000, duration: 0, outputFile: '/tmp/unnamed.log', cols: 80, rows: 24,
    }, ledger);
    expect(ledger.getTask('shell:unnamed')).toMatchObject({ title: '127.0.0.1:8899', command });
    expect(ledger.getTask('pty:unnamed')).toMatchObject({ title: '127.0.0.1:8899', command });
  });

  it('PTY snapshots retain the full unwrapped command in ledger and SQLite recovery when displayName is shortened', () => {
    const db = new Database(':memory:');
    try {
      const store = new SqliteBackgroundTaskStore(db);
      const ledger = new BackgroundTaskLedger({ store });
      const unwrapped = 'npm run dev';
      const shortName = resolveBackgroundTaskName(undefined, unwrapped);
      expect(shortName).toBe('本地预览服务');

      syncPtySessionSnapshotToLedger({
        sessionId: 'pty-unsandboxed',
        status: 'running',
        command: unwrapped,
        args: [],
        displayCommand: unwrapped,
        displayName: shortName,
        cwd: '/repo',
        ownerSessionId: 'session-pty',
        startTime: 1_000,
        duration: 500,
        outputFile: '/tmp/pty-unsandboxed.log',
        cols: 80,
        rows: 24,
      }, ledger);

      syncPtySessionSnapshotToLedger({
        sessionId: 'pty-sandboxed',
        status: 'completed',
        command: 'sandbox-exec -f /var/folders/x/profile.sb /bin/sh -c "npm run dev"',
        args: [],
        displayCommand: unwrapped,
        displayName: shortName,
        sandboxed: true,
        cwd: '/repo',
        ownerSessionId: 'session-pty',
        startTime: 2_000,
        endTime: 3_000,
        duration: 1_000,
        exitCode: 0,
        outputFile: '/tmp/pty-sandboxed.log',
        cols: 80,
        rows: 24,
      }, ledger);

      const genericFallbackCommand = '[ -f ready ] && echo ok';
      syncPtySessionSnapshotToLedger({
        sessionId: 'pty-generic',
        status: 'running',
        command: genericFallbackCommand,
        args: [],
        displayCommand: genericFallbackCommand,
        displayName: resolveBackgroundTaskName(undefined, genericFallbackCommand),
        cwd: '/repo',
        ownerSessionId: 'session-pty',
        startTime: 3_500,
        duration: 100,
        outputFile: '/tmp/pty-generic.log',
        cols: 80,
        rows: 24,
      }, ledger);

      expect(ledger.getTask('pty:pty-unsandboxed')).toMatchObject({ title: '本地预览服务', command: 'npm run dev' });
      expect(ledger.getTask('pty:pty-sandboxed')).toMatchObject({ title: '本地预览服务', command: 'npm run dev' });
      expect(ledger.getTask('pty:pty-generic')).toMatchObject({
        title: '后台命令',
        command: genericFallbackCommand,
      });
      expect(store.loadTerminalTask('pty:pty-unsandboxed')).toMatchObject({ title: '本地预览服务', command: 'npm run dev' });
      expect(store.loadTerminalTask('pty:pty-sandboxed')).toMatchObject({ title: '本地预览服务', command: 'npm run dev' });
    } finally {
      db.close();
    }
  });

  it.each([['zh', zh], ['en', en]] as const)('says in %s that a command ended at its time limit, and only then', (_, t) => {
    const ledger = new BackgroundTaskLedger();
    const reason = (record: { timedOut?: boolean; stoppedByRequest?: boolean }) => {
      const shared = { status: 'failed' as const, command: './backup.sh', cwd: '/repo', startTime: 1_000, endTime: 2_000, duration: 1_000,
        maxRuntime: 1_800_000, ...record };
      syncShellTaskSnapshotToLedger({ ...shared, taskId: 'backup', outputFile: '/tmp/backup.log' }, ledger);
      syncPtySessionSnapshotToLedger({ ...shared, sessionId: 'backup', args: [], cols: 80, rows: 24, outputFile: '/tmp/backup.log' }, ledger);
      return ['shell:backup', 'pty:backup'].map((id) => ledger.getTask(id)!)
        .map((task) => (task.status === 'failed' ? backgroundTaskFailureCopy(task, t) : task.status));
    };
    expect(reason({ timedOut: true })).toEqual(Array(2).fill(t.sessionTaskPresentation.commandTimedOut));
    expect(reason({})).toEqual(Array(2).fill(t.backgroundPanel.shellCommandFailed));
    expect(reason({ timedOut: true, stoppedByRequest: true })).toEqual(['cancelled', 'cancelled']);
  });

  it('maps stopped shell snapshots to cancelled with displayCommand and task_cancelled notification', () => {
    mocks.getAllBackgroundTasks.mockReturnValue([
      {
        taskId: 'shell-stopped',
        status: 'failed',
        stoppedByRequest: true,
        command: 'sandbox-exec -f /tmp/profile.sb /bin/sh -c "sleep 600 && echo done"',
        displayCommand: 'sleep 600 && echo done',
        cwd: '/repo',
        sessionId: 'session-stop',
        toolCallId: 'tool-stop',
        startTime: 1_000,
        endTime: 1_500,
        duration: 500,
        outputFile: '/tmp/shell-stopped.log',
      },
    ]);
    mocks.getAllPtySessions.mockReturnValue([]);

    const ledger = new BackgroundTaskLedger();
    syncBackgroundTaskSnapshotsToLedger(ledger);
    syncBackgroundTaskSnapshotsToLedger(ledger);

    const shellTask = ledger.getTask('shell:shell-stopped');
    expect(shellTask).toMatchObject({
      kind: 'shell',
      source: 'shell',
      title: '后台命令',
      status: 'cancelled',
      command: 'sandbox-exec -f /tmp/profile.sb /bin/sh -c "sleep 600 && echo done"',
      sessionId: 'session-stop',
      toolCallId: 'tool-stop',
      completedAt: 1_500,
      durationMs: 500,
      failure: undefined,
    });

    const notifications = ledger.drainNotifications('session-stop');
    expect(notifications).toEqual([
      expect.objectContaining({
        id: 'shell:shell-stopped:terminal:cancelled',
        taskId: 'shell:shell-stopped',
        type: 'task_cancelled',
        title: '任务已停止',
        message: '后台命令 已停止，耗时 不到 1 秒',
      }),
    ]);
    expect(notifications[0]?.message).not.toContain('sandbox-exec');
    expect(notifications[0]?.message).not.toContain('失败');
    expect(notifications[0]?.message).not.toContain('退出码');
  });

  it('maps completed shell and pty snapshots with empty output to completed', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'background-empty-output-'));
    try {
      const emptyShellLog = path.join(tempDir, 'empty-shell.log');
      const emptyPtyLog = path.join(tempDir, 'empty-pty.log');
      const nonEmptyShellLog = path.join(tempDir, 'non-empty-shell.log');
      await writeFile(emptyShellLog, '', 'utf8');
      await writeFile(emptyPtyLog, '', 'utf8');
      await writeFile(nonEmptyShellLog, 'completed\n', 'utf8');

      mocks.getAllBackgroundTasks.mockReturnValue([
        {
          taskId: 'empty-shell',
          status: 'completed',
          command: 'true',
          cwd: '/repo',
          startTime: 1_000,
          endTime: 1_100,
          duration: 100,
          exitCode: 0,
          outputFile: emptyShellLog,
        },
        {
          taskId: 'non-empty-shell',
          status: 'completed',
          command: 'printf completed',
          cwd: '/repo',
          startTime: 2_000,
          endTime: 2_100,
          duration: 100,
          exitCode: 0,
          outputFile: nonEmptyShellLog,
        },
      ]);
      mocks.getAllPtySessions.mockReturnValue([
        {
          sessionId: 'empty-pty',
          status: 'completed',
          command: 'true',
          args: [],
          cwd: '/repo',
          startTime: 3_000,
          endTime: 3_100,
          duration: 100,
          exitCode: 0,
          outputFile: emptyPtyLog,
          cols: 120,
          rows: 30,
        },
      ]);

      const ledger = new BackgroundTaskLedger();
      syncBackgroundTaskSnapshotsToLedger(ledger);

      expect(ledger.getTask('shell:empty-shell')).toMatchObject({
        status: 'completed',
        failure: undefined,
        outputRefs: [expect.objectContaining({ size: 0 })],
      });
      expect(ledger.getTask('pty:empty-pty')).toMatchObject({
        status: 'completed',
        failure: undefined,
        outputRefs: [expect.objectContaining({ size: 0 })],
      });
      expect(ledger.getTask('shell:non-empty-shell')).toMatchObject({
        status: 'completed',
        failure: undefined,
        outputRefs: [expect.objectContaining({ size: 10 })],
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    { status: 'completed' as const, exitCode: 0, stoppedByRequest: false, expected: 'completed' },
    { status: 'failed' as const, exitCode: 3, stoppedByRequest: false, expected: 'failed' },
    { status: 'failed' as const, exitCode: undefined, stoppedByRequest: true, expected: 'cancelled' },
  ])('public snapshot entries preserve $expected with missing logs', ({ status, exitCode, stoppedByRequest, expected }) => {
    const config = getConfigService();
    const settings = config.getSettings();
    using _getSettings = vi.spyOn(config, 'getSettings').mockReturnValue({
      ...settings,
      ui: { ...settings.ui, language: 'en' },
    });
    const ledger = new BackgroundTaskLedger();
    const shared = {
      status, exitCode, stoppedByRequest, command: 'true', displayName: 'Archive meeting notes',
      cwd: '/repo', startTime: 1_000, duration: 100,
    };
    syncShellTaskSnapshotToLedger({
      ...shared, taskId: 'missing-shell', sessionId: 'session-1', outputFile: '/missing/shell.log',
    }, ledger);
    syncPtySessionSnapshotToLedger({
      ...shared, sessionId: 'missing-pty', ownerSessionId: 'session-1', args: [], cols: 80, rows: 24, outputFile: '',
    }, ledger);

    for (const id of ['shell:missing-shell', 'pty:missing-pty']) {
      expect(ledger.getTask(id)?.status).toBe(expected);
      expect(ledger.getTask(id)?.failure).toEqual(expected === 'failed'
        ? { message: 'Process exited with code 3', reason: 'shell_command_failed', exitCode: 3, category: 'command_failed' }
        : undefined);
      expect(ledger.getTask(id)?.outputRefs[0]?.size).toBeUndefined();
    }
    const notifications = ledger.drainNotifications('session-1');
    expect(notifications).toHaveLength(2);
    for (const source of ['shell', 'pty']) {
      const notification = notifications.find((item) => item.taskId.startsWith(`${source}:`));
      expect(notification).toMatchObject({
        type: `task_${expected}`,
        payload: { source, status: expected, label: 'Archive meeting notes', durationMs: 100 },
      });
      expect(notification?.message).not.toMatch(/退出码|exit code|\.log|Process exited/);
    }
  });

  it('installs lifecycle event adapters once and updates ledger from shell events', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'background-lifecycle-'));
    const outputFile = path.join(tempDir, 'event-shell.log');
    await writeFile(outputFile, 'build complete\n', 'utf8');
    const ledger = new BackgroundTaskLedger();
    const invalidations: BackgroundTaskLedgerChangedData[] = [];
    getEventBus().subscribe<BackgroundTaskLedgerChangedData>(
      'agent:background_task_ledger_changed',
      (event) => {
        invalidations.push(event.data);
      },
    );
    const detach = installBackgroundTaskEventAdapters(ledger);
    try {
      installBackgroundTaskEventAdapters(ledger);

      expect(mocks.onBackgroundTaskLifecycleEvent).toHaveBeenCalledTimes(1);
      expect(mocks.onPtySessionLifecycleEvent).toHaveBeenCalledTimes(1);

      const shellListener = mocks.onBackgroundTaskLifecycleEvent.mock.calls[0][0];
      shellListener({
        type: 'started',
        task: {
          taskId: 'event-shell',
          status: 'running',
          command: 'npm run build',
          cwd: '/repo',
          sessionId: 'session-event',
          toolCallId: 'tool-event',
          startTime: 4_000,
          duration: 0,
          outputFile,
        },
      });
      shellListener({
        type: 'completed',
        task: {
          taskId: 'event-shell',
          status: 'completed',
          command: 'npm run build',
          cwd: '/repo',
          sessionId: 'session-event',
          toolCallId: 'tool-event',
          startTime: 4_000,
          endTime: 5_500,
          duration: 1_500,
          exitCode: 0,
          outputFile,
        },
      });

      expect(ledger.getTask('shell:event-shell')).toMatchObject({
        status: 'completed',
        sessionId: 'session-event',
        toolCallId: 'tool-event',
        completedAt: 5_500,
      });
      expect(ledger.drainNotifications('session-event')).toEqual([
        expect.objectContaining({
          id: 'shell:event-shell:terminal:completed',
          type: 'task_completed',
        }),
      ]);
      expect(invalidations).toContainEqual({
        taskId: 'shell:event-shell',
        sessionId: 'session-event',
        status: 'completed',
        updatedAt: 5_500,
      });

    } finally {
      detach();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('reloads persisted running shell tasks with explicit recovery status', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'background-recovery-'));
    const db = new Database(':memory:');
    try {
      const liveLog = path.join(tempDir, 'live.log');
      const deadLog = path.join(tempDir, 'dead.log');
      await writeFile(liveLog, 'live output\n', 'utf8');
      await writeFile(deadLog, 'dead output\n', 'utf8');

      const store = new SqliteBackgroundTaskStore(db);
      store.upsertTask({
        id: 'shell:live',
        kind: 'shell',
        sessionId: 'session-live',
        source: 'shell',
        title: 'npm run dev',
        command: 'npm run dev',
        status: 'running',
        createdAt: 100,
        updatedAt: 150,
        startedAt: 100,
        metadata: {
          createdBy: 'neo',
          pid: process.pid,
        },
        events: [],
        outputRefs: [{
          id: 'shell:live:log',
          taskId: 'shell:live',
          type: 'log',
          path: liveLog,
          createdAt: 100,
        }],
      });
      store.upsertTask({
        id: 'shell:dead',
        kind: 'shell',
        sessionId: 'session-dead',
        source: 'shell',
        title: 'npm run old-dev',
        command: 'npm run old-dev',
        status: 'running',
        createdAt: 200,
        updatedAt: 250,
        startedAt: 200,
        metadata: {
          createdBy: 'neo',
        },
        events: [],
        outputRefs: [{
          id: 'shell:dead:log',
          taskId: 'shell:dead',
          type: 'log',
          path: deadLog,
          createdAt: 200,
        }],
      });

      expect(store.loadTerminalTask('shell:live')).toMatchObject({
        status: 'running',
        metadata: expect.objectContaining({
          recoveryStatus: 'running-recovered',
          recoveryPlan: expect.objectContaining({
            status: 'running-recovered',
            recoverable: true,
            controlActions: ['poll', 'open_log', 'kill'],
          }),
        }),
      });
      expect(store.loadTerminalTask('shell:dead')).toMatchObject({
        status: 'orphaned',
        failure: expect.objectContaining({ category: 'dead_log_only' }),
        metadata: expect.objectContaining({
          recoveryStatus: 'dead-log-only',
          recoveryPlan: expect.objectContaining({
            status: 'dead-log-only',
            recoverable: false,
            controlActions: ['open_log', 'retry'],
          }),
        }),
      });
    } finally {
      db.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
