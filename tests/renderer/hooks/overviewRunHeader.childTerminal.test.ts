import { describe, expect, it } from 'vitest';
import { formatSessionTaskUserDenied } from '../../../src/shared/constants/sessionCommandCenter';
import type { Message } from '../../../src/shared/contract';
import type { TraceNode, TraceTurn } from '../../../src/shared/contract/trace';
import type { RunUiState } from '../../../src/renderer/types/runWorkbench';
import { buildOverviewRunHeaderModel, hasFailedCurrentRequest } from '../../../src/renderer/utils/overviewRunHeader';
import { buildRunUiState } from '../../../src/renderer/utils/runWorkbenchProjection';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';

describe('task card child lifetime presentation', () => {
  const run = { identity: { turnId: 'turn' }, status: 'completed', title: 'Create the sales presentation', phase: 'Completed', startedAt: 1, endedAt: 5 } as RunUiState;
  it('keeps a live dot while a failed request has a live background child, then removes the green completion dot after the child ends', () => {
    const live = buildOverviewRunHeaderModel({ run, now: 10, primaryFailed: true, backgroundChildren: 1 });
    expect(live?.tone).toBe('live');
    expect(live?.live).toBe(true);
    expect(live?.phase).toBeNull();
    const ended = buildOverviewRunHeaderModel({ run, now: 11, primaryFailed: true, backgroundChildren: 0 });
    expect(ended?.tone).toBe('error');
    expect(ended?.status).toBe('blocked');
    expect(ended?.live).toBe(false);
    expect(buildOverviewRunHeaderModel({ run: { ...run, status: 'running' }, now: 11, primaryFailed: true, backgroundChildren: 0 })?.tone).toBe('error');
    expect(buildOverviewRunHeaderModel({ run, now: 11 })?.tone).toBe('done');
  });
  it('shows the waiting background row without rewriting the stored primary outcome', () => {
    const blocked = { ...run, status: 'blocked' } as RunUiState;
    expect(buildOverviewRunHeaderModel({ run: blocked, primaryFailed: true, backgroundBrowserTakeover: true, now: 10 }))
      .toMatchObject({ tone: 'waiting', terminal: 'waiting-user-action', live: false });
    expect(buildOverviewRunHeaderModel({ run: blocked, primaryFailed: true, now: 10 }))
      .toMatchObject({ tone: 'error', terminal: 'failed-unknown' });
  });

  it('retains the actual user-request failure across an invisible completion wake and clears it on a new user request', () => {
    const user = { id: 'user', role: 'user', content: 'Create sales slides', timestamp: 1 } as Message;
    const failure = { id: 'failed', role: 'assistant', content: '', timestamp: 2, metadata: { agentError: { category: 'generic' } } } as Message;
    const wake = { id: 'wake', role: 'user', content: 'Background child finished', timestamp: 3, isMeta: true } as Message;
    expect(hasFailedCurrentRequest([user, failure, wake])).toBe(true);
    expect(hasFailedCurrentRequest([user, failure, wake, { ...user, id: 'new-user', timestamp: 4 }])).toBe(false);
  });
});

describe('task header takes the terminal of the background work this turn handed off', () => {
  type LedgerTask = NonNullable<Parameters<typeof buildRunUiState>[0]['backgroundTasks']>[number];
  const user = (id: string, timestamp: number): TraceNode => ({ id, type: 'user', content: 'Delete the old report draft in the background', timestamp });
  const delegate = (id: string, timestamp: number): TraceNode => ({
    id: `node-${id}`, type: 'tool_call', content: '', timestamp,
    toolCall: { id, name: 'delegate_task', args: { title: 'Delete old draft', prompt: 'Delete old-report-draft.txt' }, success: true, result: 'Handed to a background task' },
  });
  const turn = (turnId: string, nodes: TraceNode[], startTime: number): TraceTurn => ({ turnId, turnNumber: startTime, status: 'completed', startTime, endTime: startTime + 4, nodes });
  const latest = turn('turn-2', [user('u-2', 10), delegate('call_1', 11)], 10);
  const state = (turns: TraceTurn[], backgroundTasks: LedgerTask[], backgroundChildren = 0) => {
    const run = buildRunUiState({ projection: { sessionId: 's', activeTurnIndex: -1, turns }, sessionId: 's', sessionStatus: 'idle', backgroundTasks });
    expect(run.status).toBe('completed');
    return { run, model: buildOverviewRunHeaderModel({ run, now: 100, backgroundChildren }) };
  };
  const header = (turns: TraceTurn[], backgroundTasks: LedgerTask[], backgroundChildren = 0) => state(turns, backgroundTasks, backgroundChildren).model;

  it('① a delegated delete that left the file behind ends the header in delete-incomplete, error tone', () => {
    const model = header([latest], [{ toolCallId: 'call_1', status: 'failed', failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } }]);
    expect(model).toMatchObject({ terminal: 'delete-incomplete', tone: 'error', status: 'blocked', live: false, phase: null });
  });

  it.each(['zh', 'en'] as const)('distinguishes a declined delegation from a stop (%s)', (locale) => {
    const declined = { toolCallId: 'call_1', status: 'cancelled', summary: formatSessionTaskUserDenied(locale) };
    expect(header([latest], [declined])?.terminal).toBe('failed-approval-denied');
    const both = turn('combined', [user('u', 10), delegate('call_1', 11), delegate('call_2', 12)], 10);
    expect(header([both], [declined, { toolCallId: 'call_2', status: 'cancelled' }])?.terminal).toBe('cancelled-by-user');
    expect(header([both], [declined, { toolCallId: 'call_2', status: 'failed' }])?.terminal).toBe('failed-unknown');
  });

  it('② a cancelled delegation (approval denied) ends the header cancelled with neutral tone, never completed', () => {
    const model = header([latest], [{ toolCallId: 'call_1', status: 'cancelled' }]);
    expect(model).toMatchObject({ terminal: 'cancelled-by-user', status: 'cancelled', tone: 'cancelled' });
    expect(model?.terminal).not.toBe('completed');
  });

  it('③ a single running delegated task keeps the header live with no child count, then completed switches terminal', () => {
    const running = state([latest], [{ toolCallId: 'call_1', status: 'running' }]);
    expect(running.run.delegatedPending).toBe(true);
    expect(running.model).toMatchObject({ status: 'running', tone: 'live', terminal: null, live: true, phase: null });
    expect(buildOverviewRunHeaderModel({ run: running.run, now: 100, backgroundChildren: 0, runtimeSettledIdle: true }))
      .toMatchObject({ status: 'running', tone: 'live', terminal: null, live: true });
    expect(header([latest], [{ toolCallId: 'call_1', status: 'running' }], 1)).toMatchObject({ status: 'running', tone: 'live', terminal: null, live: true });
    const ended = state([latest], [{ toolCallId: 'call_1', status: 'completed' }]);
    expect(ended.run.delegatedPending).toBe(false);
    expect(ended.model).toMatchObject({ terminal: 'completed', tone: 'done', live: false });
  });

  it('keeps a delegated approval waiting even when the parent turn has ended', () => {
    const run = buildRunUiState({
      projection: { sessionId: 's', activeTurnIndex: -1, turns: [latest] },
      sessionId: 's', pendingApprovalId: 'approval',
      backgroundTasks: [{ toolCallId: 'call_1', status: 'running' }],
    });
    expect(run).toMatchObject({ delegatedPending: true, status: 'waiting_approval' });
    for (const runtimeSettledIdle of [false, true]) {
      expect(buildOverviewRunHeaderModel({ run, now: 100, backgroundChildren: 0, runtimeSettledIdle }))
        .toMatchObject({ status: 'waiting_approval', tone: 'waiting', live: true, terminal: null });
    }
  });

  it('preserves active tool progress until idle, then hides the stale parent phase', () => {
    const { run } = state([latest], [{ toolCallId: 'call_1', status: 'running' }]);
    const active = { ...run, status: 'using_tools' as const, phase: 'Writing' };
    expect(buildOverviewRunHeaderModel({ run: active, now: 100 }))
      .toMatchObject({ status: 'using_tools', tone: 'live', phase: 'Writing' });
    expect(buildOverviewRunHeaderModel({ run: active, now: 100, runtimeSettledIdle: true }))
      .toMatchObject({ status: 'running', tone: 'live', phase: null, terminal: null });
  });

  it('a running task handed off by an earlier turn does not hold the current turn open', () => {
    const earlier = turn('turn-1', [user('u-1', 1), delegate('call_0', 2)], 1);
    const write: TraceNode = { id: 'node-write', type: 'tool_call', content: '', timestamp: 12, toolCall: { id: 'call_w', name: 'Write', args: { file_path: 'notes.md' }, success: true, result: 'ok' } };
    const current = state([earlier, turn('turn-2', [user('u-2', 10), write], 10)], [{ toolCallId: 'call_0', status: 'running' }]);
    expect(current.run.delegatedPending).toBe(false);
    expect(current.model).toMatchObject({ terminal: 'completed', tone: 'done', live: false });
    const failedEarlier = { toolCallId: 'call_0', status: 'failed', failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } };
    expect(header([earlier, turn('turn-2', [user('u-2', 10), write], 10)], [failedEarlier])).toMatchObject({ terminal: 'completed', tone: 'done' });
  });

  it('reads the host hand-off id on a HANDED_OFF_TO_BACKGROUND step the same way', () => {
    const handedOff: TraceNode = {
      id: 'node-bash', type: 'tool_call', content: '', timestamp: 11,
      toolCall: {
        id: 'call_bash', name: 'Bash', args: { command: 'rm old-report-draft.txt' }, success: false, result: 'HANDED_OFF_TO_BACKGROUND',
        metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND', handoffTaskToolCallId: 'host-handoff:turn-2' },
      },
    };
    const turns = [turn('turn-2', [user('u-2', 10), handedOff], 10)];
    const running = state(turns, [{ toolCallId: 'host-handoff:turn-2', status: 'running' }]);
    expect(running.run.delegatedPending).toBe(true);
    expect(running.model).toMatchObject({ status: 'running', tone: 'live', terminal: null, live: true });
    expect(header(turns, [{ toolCallId: 'host-handoff:turn-2', status: 'failed', failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } }]))
      .toMatchObject({ terminal: 'delete-incomplete', tone: 'error' });
    expect(header(turns, [{ toolCallId: 'host-handoff:turn-2', status: 'completed' }])).toMatchObject({ terminal: 'completed', tone: 'done' });
  });

  it('shows waiting for a browser takeover until Continue and preserves a genuine sibling failure', () => {
    const takeover = { toolCallId: 'call_1', status: 'failed', failure: { reason: BACKGROUND_TASK_BROWSER_TAKEOVER } };
    expect(header([latest], [takeover])).toMatchObject({ terminal: 'waiting-user-action', tone: 'waiting', live: false });
    const continued = buildRunUiState({
      projection: { sessionId: 's', activeTurnIndex: 1, turns: [latest, turn('continue', [user('continue-user', 20)], 20)] },
      sessionId: 's', sessionStatus: 'running', backgroundTasks: [takeover],
    });
    expect(buildOverviewRunHeaderModel({ run: continued, now: 25 })).toMatchObject({ terminal: null, tone: 'live', live: true });
    expect(header([latest], [{ toolCallId: 'call_1', status: 'completed' }])).toMatchObject({ terminal: 'completed' });
    const two = [turn('turn-2', [user('u-2', 10), delegate('call_1', 11), delegate('call_2', 12)], 10)];
    expect(header(two, [takeover, { toolCallId: 'call_2', status: 'failed' }])).toMatchObject({ terminal: 'failed-unknown', tone: 'error' });
  });

  it('failed beats cancelled, a still-running sibling keeps the header live, and a same-id task of another session is ignored', () => {
    const two = [turn('turn-2', [user('u-2', 10), delegate('call_1', 11), delegate('call_2', 12)], 10)];
    expect(header(two, [{ toolCallId: 'call_1', status: 'cancelled' }, { toolCallId: 'call_2', status: 'failed' }])).toMatchObject({ terminal: 'failed-unknown', status: 'blocked' });
    expect(header(two, [{ toolCallId: 'call_1', status: 'cancelled' }, { toolCallId: 'call_2', status: 'failed', failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } }])).toMatchObject({ terminal: 'delete-incomplete' });
    const runningSibling = state(two, [{ toolCallId: 'call_1', status: 'failed' }, { toolCallId: 'call_2', status: 'running' }]);
    expect(runningSibling.run.delegatedPending).toBe(true);
    expect(runningSibling.model).toMatchObject({ status: 'running', tone: 'live', terminal: null, live: true });
    const otherSession = state([latest], [{ toolCallId: 'call_1', sessionId: 'other', status: 'running' }]);
    expect(otherSession.run.delegatedPending).toBe(false);
    expect(otherSession.model).toMatchObject({ terminal: 'completed', tone: 'done' });
    expect(header([latest], [{ toolCallId: 'call_1', sessionId: 'other', status: 'failed', failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE } }])).toMatchObject({ terminal: 'completed' });
  });
});
