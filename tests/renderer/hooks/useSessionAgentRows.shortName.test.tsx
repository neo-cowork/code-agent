// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
import type { AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { zh } from '../../../src/renderer/i18n/zh';

const runtime = vi.hoisted(() => ({ snapshot: null as AgentTreeSnapshot | null }));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: zh }) }));
vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({
  useAgentTreeSnapshot: () => ({ snapshot: runtime.snapshot, refresh: async () => {} }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn().mockResolvedValue([]), invokeDomain: vi.fn().mockResolvedValue(null) },
}));

import { useSessionAgentRows } from '../../../src/renderer/hooks/useSessionAgentRows';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';

const SESSION = 'session-handoff-1';
const FULL_TITLE = '把沙盒主目录桌面上的临时草稿删掉';
const SHORT_NAME = '删掉草稿';
const LEFTOVER = ['/x/Desktop/temp-draft.txt'];

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-handoff-1',
    sessionId: SESSION,
    source: 'session_command_center',
    title: FULL_TITLE,
    status: 'completed',
    createdAt: 100,
    updatedAt: 200,
    completedAt: 200,
    events: [],
    outputRefs: [],
    metadata: { shortName: SHORT_NAME, laneKey: `fg-handoff:${SESSION}:turn-1` },
    ...overrides,
  };
}

function rowsFor(tasks: Task[]) {
  useBackgroundTaskStore.getState().setTasks(tasks);
  return renderHook(() => useSessionAgentRows(SESSION)).result.current.rows;
}

describe('useSessionAgentRows displays task metadata.shortName without file-name override', () => {
  beforeEach(() => {
    runtime.snapshot = null;
    useAppStore.setState({ language: 'zh' });
    useComposerStore.setState({ selectedTeamRecipeId: null, standbyExcludedMemberKeys: [] });
    useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
  });

  afterEach(() => {
    cleanup();
    useBackgroundTaskStore.getState().setTasks([]);
  });

  it('(a) delete-incomplete task with shortName shows shortName, failed status, and delete-incomplete outcomeKey', () => {
    const rows = rowsFor([makeTask({
      status: 'failed',
      leftoverPaths: LEFTOVER,
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'rm output' },
    })]);

    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.displayName ?? row.name).toBe(SHORT_NAME);
    expect(row.name).toBe(SHORT_NAME);
    expect(row.status).toBe('failed');
    expect(row.outcomeKey).toBe('delete-incomplete');
    expect(row.stoppable).toBe(false);
    expect(row.failureReason).toBe(zh.outcomeWords['delete-incomplete'].detail.reason);
  });

  it('(b) completed task with shortName shows shortName', () => {
    const rows = rowsFor([makeTask({ status: 'completed' })]);

    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.displayName ?? row.name).toBe(SHORT_NAME);
    expect(row.status).toBe('done');
    expect(row.outcomeKey).toBeUndefined();
  });

  it('(c) task linked to an agent-tree node via metadata.childRunId displays shortName across states', () => {
    runtime.snapshot = {
      generatedAt: 300,
      roots: [],
      summary: {
        total: 1, running: 0, completed: 0, failed: 1, cancelled: 0, blocked: 0,
        withWorktree: 0, totalTokensUsed: 0, ownershipConflicts: [],
      },
      nodes: [{
        id: 'child-run-1',
        role: 'background',
        background: true,
        status: 'failed',
        statusLabel: '失败',
        children: [],
        worktreeState: { status: 'none' },
        budgetSummary: { tokensUsed: 0, maxTokens: 1000, usagePercent: 0 },
        evidenceRefs: [],
        sources: ['subagentContext'],
        displayName: '助手',
      }],
    };

    const incompleteRows = rowsFor([makeTask({
      status: 'failed',
      leftoverPaths: LEFTOVER,
      failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'rm output' },
      metadata: { shortName: SHORT_NAME, childRunId: 'child-run-1' },
    })]);
    expect(incompleteRows).toHaveLength(1);
    expect(incompleteRows[0]!.key).toBe('child-run-1');
    expect(incompleteRows[0]!.displayName ?? incompleteRows[0]!.name).toBe(SHORT_NAME);
    expect(incompleteRows[0]!.status).toBe('failed');
    expect(incompleteRows[0]!.outcomeKey).toBe('delete-incomplete');
    expect(incompleteRows[0]!.stoppable).toBe(false);

    cleanup();
    runtime.snapshot = {
      ...runtime.snapshot,
      nodes: [{ ...runtime.snapshot.nodes[0]!, status: 'completed', statusLabel: '完成' }],
    };
    const completedRows = rowsFor([makeTask({
      status: 'completed',
      metadata: { shortName: SHORT_NAME, childRunId: 'child-run-1' },
    })]);
    expect(completedRows).toHaveLength(1);
    expect(completedRows[0]!.displayName ?? completedRows[0]!.name).toBe(SHORT_NAME);
    expect(completedRows[0]!.status).toBe('done');
  });

  it('(d) task without shortName keeps its title even when delete-incomplete', () => {
    const rows = rowsFor([
      makeTask({ id: 'task-plain', title: '核对发布清单', status: 'running', metadata: {} }),
      makeTask({ id: 'task-blank', title: '整理周报', status: 'completed', metadata: { shortName: '   ' } }),
      makeTask({
        id: 'task-del-no-short',
        title: '清理旧导出',
        status: 'failed',
        leftoverPaths: LEFTOVER,
        failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'rm output' },
        metadata: undefined,
      }),
    ]);

    expect(rows.map((row) => [row.key, row.displayName ?? row.name])).toEqual([
      ['task-plain', '核对发布清单'],
      ['task-blank', '整理周报'],
      ['task-del-no-short', '清理旧导出'],
    ]);
    expect(rows[2]!.outcomeKey).toBe('delete-incomplete');
  });
});
