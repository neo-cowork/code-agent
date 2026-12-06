import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const worktreeMocks = vi.hoisted(() => ({
  cleanupAgentWorktree: vi.fn(),
  discardAgentWorktree: vi.fn(),
}));
vi.mock('../../../src/host/agent/agentWorktree', () => worktreeMocks);
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  delegateSpawnAgentWorktreeCleanup,
  finalizeForegroundSpawnAgentWorktree,
  withBackgroundWorktreeNote,
} from '../../../src/host/agent/multiagentTools/spawnAgentForegroundBackground';
import { getSpawnGuard, resetSpawnGuard } from '../../../src/host/agent/spawnGuard';
import type { SubagentResult } from '../../../src/host/agent/subagentExecutorTypes';

const ok = { success: true, output: 'report body', iterations: 1, toolsUsed: [] } as unknown as SubagentResult;

function runDelegate(status: 'completed' | 'cancelled') {
  let callback: (agent: { id: string; status: string }) => Promise<void> | void = () => {};
  const notes: string[] = [];
  let finalized = false;
  delegateSpawnAgentWorktreeCleanup({
    guard: { onComplete: (cb) => { callback = cb as typeof callback; } },
    agentId: 'agent-1',
    repoPath: '/Users/tester/repo',
    worktreeInfo: { worktreePath: '/var/folders/x/wt', baseCommit: 'abc' },
    isFinalized: () => finalized,
    markFinalized: () => { finalized = true; },
    onSettled: (note) => notes.push(note),
  });
  return { fire: () => callback({ id: 'agent-1', status }), notes };
}

afterEach(() => {
  vi.useRealTimers();
  worktreeMocks.cleanupAgentWorktree.mockReset();
  worktreeMocks.discardAgentWorktree.mockReset();
});

describe('background spawn_agent worktree note', () => {
  it('reports the branch to merge, never the absolute path', async () => {
    worktreeMocks.cleanupAgentWorktree.mockResolvedValue({ hasChanges: true, branchName: 'agent/agent-1', worktreePath: '/var/folders/x/wt' });
    const { fire, notes } = runDelegate('completed');
    await fire();
    expect(notes).toEqual(['\n- Worktree: preserved (branch: agent/agent-1) — review and merge changes']);
    expect(notes[0]).not.toContain('/var/folders');
  });

  it('reports auto-clean and cancellation outcomes', async () => {
    worktreeMocks.cleanupAgentWorktree.mockResolvedValue({ hasChanges: false });
    const clean = runDelegate('completed');
    await clean.fire();
    expect(clean.notes).toEqual(['\n- Worktree: auto-cleaned (no changes)']);
    const cancelled = runDelegate('cancelled');
    await cancelled.fire();
    expect(cancelled.notes).toEqual(['\n- Worktree: discarded after cancellation']);
  });

  it('appends the note to the adopted child result (success and failure)', async () => {
    const note = '\n- Worktree: preserved (branch: agent/agent-1) — review and merge changes';
    await expect(withBackgroundWorktreeNote(Promise.resolve(ok), Promise.resolve(note), 'agent-1'))
      .resolves.toMatchObject({ output: `report body${note}` });
    const failed = { success: false, error: 'boom' } as unknown as SubagentResult;
    await expect(withBackgroundWorktreeNote(Promise.resolve(failed), Promise.resolve(note), 'agent-1'))
      .resolves.toMatchObject({ error: `boom${note}` });
  });

  it('does not hang the completion when the cleanup never settles', async () => {
    vi.useFakeTimers();
    const pending = withBackgroundWorktreeNote(Promise.resolve(ok), new Promise<string>(() => {}), 'agent-1');
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(pending).resolves.toBe(ok);
  });

  it('wires the settled note into the adopted foreground spawn (static contract)', () => {
    const source = readFileSync('src/host/agent/multiagentTools/spawnSingleAgent.ts', 'utf8');
    expect(source).toMatch(/onSettled: settleWorktreeNote/);
    expect(source).toMatch(/adoptForegroundSubagent\(\{\s*promise: worktreeInfo \? withBackgroundWorktreeNote\(promise, worktreeNoteSettled, agentId\) : promise/);
  });
});

// N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO-FU1 r1：审批被真人拒绝 / 被收回而结束的后台子代理不是「取消」——
// 它在 worktree 里已写下的改动要保留待合并；用户 Stop（user-cancel）照旧整棵丢弃。
describe('worktree outcome when a background helper is ended by a withheld approval', () => {
  const outcomes = [
    ['permission-denied', 'preserved'],
    ['cancelled-by-user', 'preserved'],
    ['user-cancel', 'discarded'],
  ] as const;
  const worktreeInfo = { worktreePath: '/var/folders/x/wt', branchName: 'agent/agent-1', baseCommit: 'abc' };

  afterEach(() => {
    getSpawnGuard().cancelAll('test-cleanup');
    resetSpawnGuard();
  });

  it.each(outcomes)('detached helper: SpawnGuard.cancel(%s) → worktree %s', async (reason, outcome) => {
    worktreeMocks.cleanupAgentWorktree.mockResolvedValue({ hasChanges: true, branchName: 'agent/agent-1', worktreePath: '/var/folders/x/wt' });
    worktreeMocks.discardAgentWorktree.mockResolvedValue(undefined);
    resetSpawnGuard();
    const guard = getSpawnGuard();
    guard.register('agent-1', 'coder', 'Turn notes.txt into a weekly report', new Promise(() => {}), new AbortController(), { background: true });
    const notes: string[] = [];
    let finalized = false;
    delegateSpawnAgentWorktreeCleanup({
      guard,
      agentId: 'agent-1',
      repoPath: '/tmp/repo',
      worktreeInfo,
      isFinalized: () => finalized,
      markFinalized: () => { finalized = true; },
      onSettled: (note) => notes.push(note),
    });

    expect(guard.cancel('agent-1', undefined, reason)).toBe(true);
    await vi.waitFor(() => expect(notes).toHaveLength(1));
    if (outcome === 'preserved') {
      expect(worktreeMocks.discardAgentWorktree).not.toHaveBeenCalled();
      expect(notes).toEqual(['\n- Worktree: preserved (branch: agent/agent-1) — review and merge changes']);
    } else {
      expect(worktreeMocks.cleanupAgentWorktree).not.toHaveBeenCalled();
      expect(notes).toEqual(['\n- Worktree: discarded after cancellation']);
    }
  });

  it.each(outcomes)('run_in_background finalize with abort reason %s → worktree %s', async (reason, outcome) => {
    worktreeMocks.cleanupAgentWorktree.mockResolvedValue({ hasChanges: true, branchName: 'agent/agent-1', worktreePath: '/var/folders/x/wt' });
    worktreeMocks.discardAgentWorktree.mockResolvedValue(undefined);
    const result = { success: false, error: 'stopped', cancellationReason: 'parent-cancel', iterations: 1, toolsUsed: [] } as unknown as SubagentResult;

    const finalized = await finalizeForegroundSpawnAgentWorktree({
      agentId: 'agent-1', repoPath: '/tmp/repo', worktreeInfo, result, aborted: true, abortReason: reason,
    });

    expect(finalized.worktreeNote).toContain(outcome === 'preserved' ? 'Worktree: preserved' : 'Worktree: discarded after cancellation');
    expect(worktreeMocks.discardAgentWorktree).toHaveBeenCalledTimes(outcome === 'preserved' ? 0 : 1);
  });

  it('passes the abort reason into the run_in_background worktree finalize (static contract)', () => {
    const source = readFileSync('src/host/agent/multiagentTools/spawnSingleAgent.ts', 'utf8');
    expect(source).toMatch(/aborted: abortController\.signal\.aborted,\s*abortReason: abortController\.signal\.reason,/);
  });
});
