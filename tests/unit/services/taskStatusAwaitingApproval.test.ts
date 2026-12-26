// ============================================================================
// Acceptance ④ tests: task_status truthfully reports awaiting_approval for
// delegate_task tasks and spawn_agent helpers, and dedupe detects
// running -> awaiting_approval -> running inside a single user message.
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';
import type { SubagentResult } from '../../../src/host/agent/subagentExecutorTypes';

vi.mock('../../../src/host/context/subagentContextStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/context/subagentContextStore')>();
  const fs = await import('node:fs');
  const os = await import('node:os');
  const nodePath = await import('node:path');
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'task-status-awaiting-'));
  const store = new actual.SubagentContextStore(nodePath.join(dir, 'contexts.json'));
  return { ...actual, getSubagentContextStore: () => store };
});

import { sessionTaskStatusLabel } from '../../../src/shared/i18n/sessionTaskStatus';
import { TASK_STATUS_UNCHANGED_HINT } from '../../../src/shared/constants/sessionCommandCenter';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { isAgentAwaitingApproval } from '../../../src/host/agent/attendedLiveApprovals';
import { getSpawnGuard, resetSpawnGuard } from '../../../src/host/agent/spawnGuard';
import { getBackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';
import { getSubagentContextStore } from '../../../src/host/context/subagentContextStore';
import {
  getSessionCommandCenter,
} from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { getTaskManager } from '../../../src/host/task/TaskManager';
import { executeTaskStatus } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';

const allow: CanUseToolFn = async () => ({ allow: true });

const baseSettings = {
  permissions: {
    autoApprove: { read: true, write: false, execute: false, network: false },
    devModeAutoApprove: false,
  },
  models: { default: 'openai', providers: {}, routing: {} },
  ui: { language: 'zh' },
};

function makeCtx(sessionId: string, sourceMessageId?: string): ToolContext {
  return {
    sessionId,
    sourceMessageId,
    workingDir: '/tmp/task-status-awaiting',
    abortSignal: new AbortController().signal,
    emit: () => undefined,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}

function makeIsland(): OrchestratorPermissionIsland {
  return new OrchestratorPermissionIsland({
    getSettings: () => baseSettings as never,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'async_agent',
    hasApprovalUi: () => true,
    onEvent: () => {},
  });
}

afterEach(() => {
  resetSpawnGuard();
  getSessionCommandCenter().dispose();
});

describe('task_status awaiting_approval reporting and dedupe (验收④)', () => {
  it('formats awaiting_approval in both zh and en', () => {
    expect(sessionTaskStatusLabel('awaiting_approval', 'zh')).toBe('等待用户确认');
    expect(sessionTaskStatusLabel('awaiting_approval', 'en')).toBe('waiting for user approval');
  });

  it('reports delegate_task awaiting approval and detects running -> waiting -> running inside one user message', async () => {
    const sessionId = 'ac4-delegate-task';
    const taskId = 'task-del-1';
    const manager = getTaskManager();
    const island = makeIsland();
    const runs = (manager as unknown as {
      backgroundRuns: Map<string, { taskId: string; sessionId: string; status: string; orchestrator: unknown }>;
    }).backgroundRuns;
    runs.set(taskId, {
      taskId,
      sessionId,
      status: 'running',
      orchestrator: {
        getPendingPermissionRequests: () => island.listPendingRequests(),
      },
    });

    const center = getSessionCommandCenter();
    const scope = createWorkspaceScope('ac4', [{ sourceId: 'ws', path: '/tmp/ac4', role: 'primary', access: 'read_write' }]);
    const tasksBySession = (center as unknown as {
      tasksBySession: Map<string, Map<string, Record<string, unknown>>>;
    }).tasksBySession;
    const map = new Map<string, Record<string, unknown>>();
    map.set(taskId, {
      id: taskId,
      sessionId,
      title: '删除旧草稿1.md',
      shortName: '删除草稿',
      laneKey: 'delete-draft',
      submissionKey: 'delete-draft',
      prompt: '删除旧草稿1.md',
      workspaceScope: scope,
      status: 'running',
      attempt: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    tasksBySession.set(sessionId, map);

    try {
      // 1) Running (no pending approval yet)
      const first = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-1'), allow);
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error(first.error);
      expect(first.output).toContain('1. 删除草稿：进行中');
      expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);

      // 2) Transitions to awaiting_approval inside the SAME user message -> must NOT return unchanged hint
      const approval = island.requestPermission({
        type: 'command', tool: 'Bash', sessionId, parentToolUseId: 'call-del-1', forceConfirm: true,
        details: { command: 'rm 旧草稿1.md' },
      });
      const req = island.listPendingRequests()[0]!;
      expect(center.taskAwaitsApproval(taskId)).toBe(true);

      const second = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-1'), allow);
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error(second.error);
      expect(second.output).toContain('1. 删除草稿：等待用户确认');
      expect(second.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);

      // 3) Still waiting -> unchanged hint (showing 等待用户确认)
      const stillWaiting = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-1'), allow);
      expect(stillWaiting.ok).toBe(true);
      if (!stillWaiting.ok) throw new Error(stillWaiting.error);
      expect(stillWaiting.output).toContain(TASK_STATUS_UNCHANGED_HINT);
      expect(stillWaiting.output).toContain('1. 删除草稿：等待用户确认');

      // 4) User approves -> transitions back to running inside the SAME user message -> must NOT return unchanged hint
      expect(island.handlePermissionResponse(req.id, 'allow')).toBe('delivered');
      await expect(approval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
      expect(center.taskAwaitsApproval(taskId)).toBe(false);

      const third = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-1'), allow);
      expect(third.ok).toBe(true);
      if (!third.ok) throw new Error(third.error);
      expect(third.output).toContain('1. 删除草稿：进行中');
      expect(third.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    } finally {
      island.drainPendingPermissions();
      runs.delete(taskId);
    }
  });

  it('reports spawn_agent helper awaiting approval via attendedLiveApprovals and detects running -> waiting -> running inside one user message', async () => {
    const sessionId = 'ac4-spawn-agent';
    const agentId = 'helper-ac4-1';
    const island = makeIsland();
    let resolveHelper!: (value: SubagentResult) => void;
    const helperPromise = new Promise<SubagentResult>((resolve) => { resolveHelper = resolve; });

    getSpawnGuard().register(agentId, 'explore', '删除旧草稿1.md', helperPromise, new AbortController(), {
      treeId: sessionId,
      completion: { title: '清理助手', kind: 'user_visible' },
    });
    getBackgroundSubagentRegistry().adopt(helperPromise, {
      agentId,
      sessionId,
      role: 'explore',
      displayName: '清理助手',
      title: '删除旧草稿1.md',
    });

    try {
      // 1) Running (not waiting yet)
      expect(isAgentAwaitingApproval(agentId)).toBe(false);
      const first = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-helper'), allow);
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error(first.error);
      expect(first.output).toContain('清理助手 ：进行中');
      expect(first.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);

      // 2) Helper raises approval -> attendedLiveApprovals remembers agentId -> running -> waiting not deduped
      const approval = island.requestPermission({
        type: 'command', tool: 'Bash', sessionId, agentId, runId: 'run-helper-ac4', forceConfirm: true,
        details: { command: 'rm 旧草稿1.md' },
      });
      const req = island.listPendingRequests()[0]!;
      expect(isAgentAwaitingApproval(agentId)).toBe(true);

      const second = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-helper'), allow);
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error(second.error);
      expect(second.output).toContain('清理助手 ：等待用户确认');
      expect(second.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);

      // 3) User approves -> agentId cleared -> waiting -> running not deduped
      expect(island.handlePermissionResponse(req.id, 'allow')).toBe('delivered');
      await expect(approval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
      expect(isAgentAwaitingApproval(agentId)).toBe(false);

      const third = await executeTaskStatus({}, makeCtx(sessionId, 'user-msg-helper'), allow);
      expect(third.ok).toBe(true);
      if (!third.ok) throw new Error(third.error);
      expect(third.output).toContain('清理助手 ：进行中');
      expect(third.output).not.toContain(TASK_STATUS_UNCHANGED_HINT);
    } finally {
      island.drainPendingPermissions();
      resolveHelper({ success: true, output: 'done', toolsUsed: [], iterations: 1 });
      await helperPromise;
      getSubagentContextStore().clearSession(sessionId);
    }
  });
});
