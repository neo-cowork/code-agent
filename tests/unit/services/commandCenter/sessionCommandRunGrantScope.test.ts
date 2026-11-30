// ============================================================================
// SessionCommandCenter 准入与未启动取消释放 run 档指令作用域（ADR-093）
// ============================================================================

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { recordHumanGrant } from '../../../../src/host/permissions/humanGrantPolicy';
import { resolvePreAskGrant } from '../../../../src/host/permissions/preAskGrant';
import { bindToolGrantDatabase, listToolGrants } from '../../../../src/host/permissions/toolGrantStore';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents = vi.fn(() => () => undefined);
  getSessionState = vi.fn(() => ({ status: 'idle' }));
  hasActivePrimaryRun = vi.fn(() => false);
}

describe('SessionCommandCenter run 档指令作用域生命周期（ADR-093）', () => {
  let manager: FakeTaskManager;
  let center: SessionCommandCenter;

  beforeEach(() => {
    bindToolGrantDatabase(null, true);
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    manager = new FakeTaskManager();
    center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    center.dispose();
  });

  it('launch 启动失败在 settle 时释放成员，避免孤儿任务锁死作用域授权', async () => {
    let rejectLaunch!: (error: Error) => void;
    manager.startBackgroundTask.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectLaunch = reject;
    }));
    const scope = createWorkspaceScope('sess-launch-fail', [{
      sourceId: 'src-lf', path: '/tmp/launch-fail', role: 'primary', access: 'read_write',
    }]);

    const spawned = await center.spawn({
      sessionId: 'sess-launch-fail',
      title: '启动即失败的任务',
      shortName: '失败任务',
      laneKey: 'lane-lf',
      submissionKey: 'sub-lf',
      prompt: '跑一下',
      workspaceScope: scope,
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected choice');

    recordHumanGrant('allow_run', {
      id: 'req-lf',
      sessionId: 'sess-launch-fail',
      runId: spawned.task.id,
      tool: 'Bash',
      type: 'command',
      timestamp: Date.now(),
      details: { command: 'curl https://example.com' },
    });
    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.com',
      sessionId: 'sess-launch-fail',
      runId: spawned.task.id,
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })?.ledgerReason).toBe('tool_grant:run');

    rejectLaunch(new Error('launch boom'));
    // 等 failLaunch 的异步 settle 完成
    await vi.waitFor(() => {
      expect(center.list('sess-launch-fail')[0]?.status).toBe('failed');
    });

    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.com',
      sessionId: 'sess-launch-fail',
      runId: spawned.task.id,
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })).toBeNull();
    expect(listToolGrants()).toEqual([]);
  });
});
