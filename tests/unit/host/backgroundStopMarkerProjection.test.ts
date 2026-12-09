import { describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import type { AgentEvent, Message, StreamInterruptionReason } from '../../../src/shared/contract';
import type { RunCancelReason } from '../../../src/host/runtime/runContext';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { TaskManager } from '../../../src/host/task/TaskManager';
import type { BackgroundTaskRun } from '../../../src/host/task/taskManagerTypes';
import { applyOwnedStopMarker } from '../../../src/renderer/hooks/agent/effects/ownedStopMarker';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { getStreamInterruptionReasonLabel } from '../../../src/renderer/utils/streamInterruptionPresentation';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { projectCompanionEvent } from '../../../src/host/services/companion/projectCompanionEvent';

const USER = '把这几份会议记录整理成项目交接';
const PARTIAL = '会议里定了下周的交接人。';

function harness(options: { topology: string; historyVisibility?: 'visible' | 'meta'; streamed?: string }) {
  const messages: Message[] = [{ id: 'user-bg', role: 'user', content: USER, timestamp: 1 }];
  const persisted: Message[] = [];
  const events: AgentEvent[] = [];
  const ctx = {
    messages,
    turn: new TurnState(),
    control: new ControlState(),
    toolExecutor: { getExecutionTopology: () => options.topology },
    historyVisibility: options.historyVisibility,
    workingDirectory: os.tmpdir(),
    sessionId: 's1',
    persistMessage: vi.fn(async (message: Message) => { persisted.push(message); }),
    onEvent: (event: AgentEvent) => { events.push(event); },
  } as unknown as RuntimeContext;
  ctx.turn.beginTurn('bg-turn', 'span-bg');
  if (options.streamed) ctx.turn.appendStreamedContent(options.streamed);
  return { ctx, runtime: new ConversationRuntime(ctx), messages, persisted, events };
}

function installRun(manager: TaskManager, taskId: string, runtime: ConversationRuntime, pendingApproval: boolean): { cancelReason: () => RunCancelReason | undefined; settled: () => Promise<void> } {
  let seen: RunCancelReason | undefined;
  let pending = Promise.resolve();
  const orchestrator = {
    cancel: (reason?: RunCancelReason) => {
      seen = reason;
      pending = runtime.cancel(reason);
      return pending;
    },
    getPendingPermissionRequests: () => (pendingApproval ? [{ id: 'approval-1' }] : []),
  } as unknown as AgentOrchestrator;
  const run: BackgroundTaskRun = { taskId, sessionId: 's1', orchestrator, status: 'running' };
  (manager as unknown as { backgroundRuns: Map<string, BackgroundTaskRun> }).backgroundRuns.set(taskId, run);
  return { cancelReason: () => seen, settled: () => pending };
}

function textNodes(messages: Message[]) {
  return projectTurns(messages, 's1', false).turns.flatMap((turn) => turn.nodes).filter((node) => node.type === 'assistant_text');
}

function assertNoBracket(nodes: ReturnType<typeof textNodes>): void {
  for (const node of nodes) {
    expect(node.content ?? '').not.toMatch(/\[(?:cancelled|approval-withdrawn)\]/);
  }
}

function labels(reason: StreamInterruptionReason): string[] {
  return [zh, en].map((bundle) => getStreamInterruptionReasonLabel(reason, bundle));
}

describe('background stop marker projection', () => {
  it('TaskManager.cancelBackgroundTask keeps the marker in storage and localizes the chat row', async () => {
    const { runtime, messages, persisted, events } = harness({ topology: 'async_agent', historyVisibility: 'meta' });
    const manager = new TaskManager();
    const forwarded = installRun(manager, 'task-stop', runtime, false);

    expect(await manager.cancelBackgroundTask('task-stop')).toBe(true);
    expect(forwarded.cancelReason()).toBeUndefined();

    const marker = persisted[0];
    expect(marker).toMatchObject({ role: 'assistant', content: '[cancelled]' });
    expect(marker.metadata?.workbench?.runCancellation).toBeUndefined();
    expect(marker.id).toEqual(expect.any(String));
    expect(events.some((event) => event.type === 'message' && event.data?.content === '[cancelled]')).toBe(true);
    expect(applyOwnedStopMarker(events.find((event) => event.type === 'message')?.data, {
      addMessage: () => { throw new Error('owned stop should not add'); },
      updateMessage: () => { throw new Error('owned stop should not update'); },
      setMessages: () => { throw new Error('owned stop should not rewrite'); },
      getMessages: () => messages,
      queueUpdate: () => {},
    })).toBe(false);

    const reopened = [
      { id: 'user-bg', role: 'user' as const, content: USER, timestamp: 1 },
      { ...marker },
    ];
    for (const view of [messages, reopened]) {
      const nodes = textNodes(view);
      expect(nodes).toEqual([expect.objectContaining({ content: '', metadata: expect.objectContaining({ streamInterruptionReason: 'user' }) })]);
      assertNoBracket(nodes);
    }
    expect(labels('user')).toEqual(['你停止了这次执行', 'You stopped this run']);
    expect(projectCompanionEvent('message', marker)).toBeNull();
    expect(projectCompanionEvent('message_snapshot', { content: marker.content })).toBeNull();
    expect(projectCompanionEvent('message_delta', { role: 'assistant', path: 'content', op: 'append', text: marker.content })).toBeNull();
    expect(projectCompanionEvent('message', { id: 'user-bg', role: 'user', content: '[cancelled]' })).toMatchObject({ content: '[cancelled]' });
  });

  it('keeps partial assistant prose and strips only the marker', async () => {
    const { runtime, messages, persisted } = harness({ topology: 'async_agent', historyVisibility: 'meta', streamed: PARTIAL });
    const manager = new TaskManager();
    installRun(manager, 'task-partial', runtime, false);
    await manager.cancelBackgroundTask('task-partial');

    const marker = persisted[0];
    expect(marker.content).toBe(`${PARTIAL}\n\n[cancelled]`);
    expect(marker.metadata?.workbench).toBeUndefined();
    const reopened = [
      { id: 'user-bg', role: 'user' as const, content: USER, timestamp: 1 },
      { ...marker },
    ];
    for (const view of [messages, reopened]) {
      const nodes = textNodes(view);
      expect(nodes.map((node) => node.content)).toEqual([PARTIAL]);
      assertNoBracket(nodes);
    }
    expect(projectCompanionEvent('message', marker)).toEqual({ id: marker.id, role: 'assistant', content: PARTIAL });
    expect(projectCompanionEvent('message_snapshot', { content: marker.content })).toMatchObject({ content: PARTIAL });
    expect(projectCompanionEvent('message', { id: 'user-bg', role: 'user', content: USER })).toMatchObject({ content: USER });
  });

  it('cancelBackgroundTasksAwaitingApproval retains the withdrawal marker without a bracketed bubble', async () => {
    const { runtime, messages, persisted, events } = harness({ topology: 'async_agent', historyVisibility: 'meta' });
    const manager = new TaskManager();
    const forwarded = installRun(manager, 'task-withdraw', runtime, true);

    manager.cancelBackgroundTasksAwaitingApproval('s1');
    await forwarded.settled();

    expect(forwarded.cancelReason()).toBe('approval-withdrawn');
    const marker = persisted[0];
    expect(marker.content).toBe('[approval-withdrawn]');
    expect(marker.metadata?.workbench?.runCancellation).toBeUndefined();
    expect(events.filter((event) => event.type === 'message')).toEqual([]);
    const nodes = textNodes(messages);
    expect(nodes).toEqual([expect.objectContaining({
      content: '',
      metadata: expect.objectContaining({ streamInterruptionReason: 'approval-withdrawn' }),
    })]);
    assertNoBracket(nodes);
    expect(labels('approval-withdrawn')).toEqual([
      '收到新消息，已取消等待确认的后台任务',
      'A new message cancelled the background task awaiting approval',
    ]);
    expect(projectCompanionEvent('message', marker)).toBeNull();
    expect(projectCompanionEvent('message_snapshot', { content: marker.content })).toBeNull();
  });

  it('omits main-run ownership for a non-main topology and keeps it on main', async () => {
    const background = harness({ topology: 'async_agent', historyVisibility: 'visible' });
    await background.runtime.cancel('user');
    expect(background.persisted[0].content).toBe('[cancelled]');
    expect(background.persisted[0].metadata?.workbench?.runCancellation).toBeUndefined();
    expect(textNodes(background.messages)[0]).toMatchObject({ content: '', metadata: { streamInterruptionReason: 'user' } });

    const main = harness({ topology: 'main', historyVisibility: 'visible' });
    await main.runtime.cancel('user');
    expect(main.persisted[0].metadata?.workbench?.runCancellation).toMatchObject({
      status: 'cancelled',
      reason: 'user_cancelled',
      userMessageId: 'user-bg',
    });
    expect(applyOwnedStopMarker(main.events.find((event) => event.type === 'message')?.data, {
      addMessage: () => {},
      updateMessage: () => {},
      setMessages: () => {},
      getMessages: () => main.messages.slice(0, 1),
      queueUpdate: () => {},
    })).toBe(true);
  });
});
