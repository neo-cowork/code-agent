// @vitest-environment jsdom
// N-FIX-RESUME-AFTER-STOP-DUPLICATE-PARTIAL-AND-STALE-TAB (rework r3). Replays the recorded zh10
// same-tab Stop -> Continue rerun through the production renderer path: useAgent (stream effects,
// 150 ms flush timers, snapshot reload handler), the App-level useMemoryEvents listener,
// sessionStore.switchSession, ChatView's projectContinuedChat and TraceNodeRenderer.
import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import type { StreamRecoverySnapshot } from '../../../src/shared/contract/session';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import fixture from './fixtures/continueAfterStopZh10Rerun.json';

const SESSION_ID = fixture.sessionId;
const TURN_ID = fixture.rerunTurnId;
const USER = fixture.user as unknown as Message;
const PARKED = fixture.parked as unknown as Message;
const FINAL = fixture.final as unknown as Message;
const ITEM_52 = 'Plan how you will handle genuine disagreement respectfully';
const FINAL_TAIL = 'so the club stays sustainable for you too.';
const SESSION: SessionWithMeta = {
  id: SESSION_ID,
  title: 'Book Club Meeting Preparation Checklist',
  modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
  createdAt: USER.timestamp,
  updatedAt: PARKED.timestamp,
  status: 'idle',
  messageCount: 2,
  turnCount: 1,
};

// The sequence ledger and the reload throttle are module state: every test loads the
// production modules fresh, after fake timers are installed.
async function loadProduction() {
  vi.resetModules();
  return {
    ...await import('../../../src/renderer/hooks/useAgent'),
    ...await import('../../../src/renderer/hooks/useMemoryEvents'),
    ...await import('../../../src/renderer/hooks/useTurnProjection'),
    ...await import('../../../src/renderer/utils/continuedListProjection'),
    ...await import('../../../src/renderer/components/features/chat/TraceNodeRenderer'),
    ...await import('../../../src/renderer/stores/appStore'),
    ...await import('../../../src/renderer/stores/sessionStore'),
    ...await import('../../../src/renderer/stores/streamingMessageAccumulatorStore'),
  };
}
let m: Awaited<ReturnType<typeof loadProduction>>;

let seq = 0;
let base = 0;
let hostText = '';
let lead = '';
const listeners = new Map<string, Set<(payload: unknown) => void>>();
const invoke = vi.fn();

function emit(type: string, data: unknown, skipSeq = false): void {
  seq += skipSeq ? 2 : 1;
  const envelope = { type, data, sessionId: SESSION_ID, streamEpoch: fixture.streamEpoch, seq };
  for (const callback of listeners.get(IPC_CHANNELS.AGENT_EVENT) ?? []) callback(envelope);
}

function delta(index: number, skipSeq = false): void {
  const { text, deltaSeq } = fixture.deltas[index];
  hostText += text;
  emit('message_delta', {
    role: 'assistant', path: 'content', op: 'append', text, turnId: TURN_ID, messageId: TURN_ID, deltaSeq,
  }, skipSeq);
}

// The host stores token-level progress, so its snapshot can run a word ahead of the coalesced
// frames. zh10 rendered "53. Prepare Gather a few fun facts…": the reloaded body ended in " Prepare".
function hostSnapshot(): StreamRecoverySnapshot {
  return {
    sessionId: SESSION_ID, runId: 'run-zh10', turnId: TURN_ID, content: hostText + lead, reasoning: '', toolCalls: [],
    estimatedTokens: 0, timestamp: Date.now(), isFinal: false, streamStatus: 'incomplete',
    stableForExecution: false, incompleteToolCallIds: [],
  };
}

function installBridge(): void {
  listeners.clear();
  const on = (channel: string, callback: (payload: unknown) => void) => {
    const bucket = listeners.get(channel) ?? new Set<(payload: unknown) => void>();
    bucket.add(callback);
    listeners.set(channel, bucket);
    return () => bucket.delete(callback);
  };
  const bridge = { invoke: vi.fn(async () => undefined), on, off: () => undefined };
  invoke.mockReset();
  invoke.mockImplementation(async (domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SESSION && action === 'load') {
      return { success: true, data: {
        ...SESSION, status: 'running', activeRun: true, messages: [USER, PARKED], todos: [], streamSnapshot: hostSnapshot(),
      } };
    }
    return { success: true, data: action === 'getSessionTasks' ? [] : null };
  });
  Object.assign(window, { domainAPI: { invoke }, codeAgentDomainAPI: { invoke }, codeAgentAPI: bridge, electronAPI: bridge });
}

function sessionLoads(): number {
  return invoke.mock.calls.filter(([domain, action]) => domain === IPC_DOMAINS.SESSION && action === 'load').length;
}

// What ChatView hands to the bubble: production turn projection plus the accumulator overlay.
function assistantNodes() {
  const { messages } = m.useSessionStore.getState();
  const live = m.useAppStore.getState().processingSessionIds.has(SESSION_ID);
  return m.projectContinuedChat(m.projectTurns(messages, SESSION_ID, live), messages,
    m.useStreamingMessageAccumulatorStore.getState().visibleEntries)
    .turns.flatMap(turn => turn.nodes)
    .filter(node => node.type === 'assistant_text');
}

function displayed(): string[] {
  return assistantNodes().filter(node => node.content.trim()).map(node => node.content);
}

const renders: Array<{ numbers: number[]; item52: number }> = [];
function checkRender(): void {
  const texts = displayed();
  expect(texts).toHaveLength(1);
  const numbers = texts[0].split('\n').flatMap(line => /^\s*(\d+)\.(?:\s|$)/.exec(line)?.[1] ?? []).map(Number);
  const item52 = texts[0].split(ITEM_52).length - 1;
  const previous = renders.at(-1);
  renders.push({ numbers, item52 });
  expect(numbers).toEqual(numbers.map((_, i) => i + 1));
  expect(numbers.length).toBeLessThanOrEqual(60);
  expect(numbers.length).toBeGreaterThanOrEqual(previous?.numbers.length ?? 0);
  expect(item52).toBeLessThanOrEqual(1);
  if (previous?.item52) expect(item52).toBe(1);
  // After the ten retained parked lines, every line is the saved reply's line or its start.
  const finalLines = FINAL.content.split('\n');
  texts[0].trim().split('\n').slice(10).forEach((line, i) => expect(finalLines[i + 10].startsWith(line)).toBe(true));
}

async function advanceTo(at: number, onTick: () => void = checkRender): Promise<void> {
  while (Date.now() < base + at) {
    await act(async () => { vi.advanceTimersByTime(Math.min(10, base + at - Date.now())); });
    onTick();
  }
}

function mountProduction() {
  renderHook(() => m.useAgent());
  // App.tsx passes a fresh onMemoryLearned callback on every App render.
  return renderHook(() => m.useMemoryEvents({ onMemoryLearned: () => undefined }));
}

async function startRerun(): Promise<void> {
  await act(async () => {
    emit('routing_resolved', { mode: 'auto', agentId: 'default', agentName: 'default' });
    emit('turn_start', { turnId: TURN_ID, iteration: 1 });
    m.useAppStore.getState().setSessionProcessing(SESSION_ID, true);
  });
}

async function commitRerun(onTick: () => void = () => undefined): Promise<void> {
  await advanceTo(fixture.commitAt, onTick);
  await act(async () => {
    emit('message', { ...FINAL, timestamp: Date.now() });
    emit('message_snapshot', { role: 'assistant', turnId: TURN_ID, messageId: FINAL.id, content: FINAL.content, isFinal: true });
    emit('turn_end', { turnId: TURN_ID });
    emit('agent_complete', null);
  });
  onTick();
  await advanceTo(fixture.commitAt + 1_000, onTick);
}

describe('Continue rerun after Stop: forced reloads never re-append streamed text', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000_000_000);
    base = Date.now() + 30_000;
    seq = 0;
    hostText = '';
    lead = '';
    renders.length = 0;
    m = await loadProduction();
    installBridge();
    // The parked state after Stop, as the silent session load leaves it.
    m.useSessionStore.setState({
      currentSessionId: SESSION_ID, sessions: [SESSION], messages: [USER, PARKED], todos: [], sessionTasks: [],
      streamSnapshot: null, isLoading: false, isHydratingSession: false, error: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows item 52 once while the App listener re-subscribes in the recorded zh10 window (deltas 2263-2380)', async () => {
    const app = mountProduction();
    await startRerun();
    for (const [index, frame] of fixture.deltas.entries()) {
      await advanceTo(frame.at);
      // zh10 server log: a forced session load at 21:05:47.340, inside frames 2363-2367. The render
      // "53. Prepare Gather…" places the merge while 2363 and 2365 were still buffered.
      if (frame.deltaSeq === 2365) {
        lead = ' Prepare';
        app.rerender();
      }
      await act(async () => { delta(index); });
      checkRender();
    }
    await commitRerun(checkRender);
    expect(renders.at(-1)).toMatchObject({ item52: 1 });
    expect(displayed()).toEqual([FINAL.content]);
    expect(m.useSessionStore.getState().messages.map(({ id, content }) => ({ id, content })))
      .toEqual([USER, PARKED, FINAL].map(({ id, content }) => ({ id, content })));
  });

  it('keeps one growing list without any session reload while the App re-renders on every frame', async () => {
    const app = mountProduction();
    await startRerun();
    const loadsBefore = sessionLoads();
    for (const [index, frame] of fixture.deltas.entries()) {
      await advanceTo(frame.at, () => { app.rerender(); checkRender(); });
      lead = fixture.deltas[index + 1]?.text.match(/^\s*\S+/)?.[0] ?? '';
      app.rerender();
      await act(async () => { delta(index); });
      checkRender();
    }
    expect(sessionLoads()).toBe(loadsBefore);
    await commitRerun(checkRender);
    expect(displayed()).toEqual([FINAL.content]);
  });

  it('does not append buffered text again when a real sequence gap reloads the stream snapshot', async () => {
    mountProduction();
    await startRerun();
    const loadsBefore = sessionLoads();
    for (const [index, frame] of fixture.deltas.entries()) {
      await advanceTo(frame.at);
      // A frame lost right before 2367: the reload returns everything the host emitted so far,
      // including frames this page holds but has not flushed yet.
      await act(async () => { delta(index, frame.deltaSeq === 2367); });
      checkRender();
    }
    expect(sessionLoads()).toBe(loadsBefore + 1);
    await commitRerun(checkRender);
    expect(displayed()).toEqual([FINAL.content]);
  });

  it('keeps the same bubble with the full text through the commit at send recovery', async () => {
    mountProduction();
    await startRerun();
    const frames: Array<{ live: boolean; texts: string[] }> = [];
    const body = () => [...document.querySelectorAll('.select-text')]
      .map(el => (el.firstElementChild?.textContent ?? '').trim());
    const tree = () => {
      const live = m.useAppStore.getState().processingSessionIds.has(SESSION_ID);
      return (
        <React.Profiler id="turn" onRender={() => frames.push({ live, texts: body() })}>
          {assistantNodes().map(node => (
            <m.TraceNodeRenderer key={node.id} node={node} sessionId={SESSION_ID} isStreaming={live} />
          ))}
        </React.Profiler>
      );
    };
    const view = render(tree());
    const repaint = () => view.rerender(tree());
    for (const [index, frame] of fixture.deltas.entries()) {
      await advanceTo(frame.at, repaint);
      await act(async () => { delta(index); });
      repaint();
    }
    await advanceTo(fixture.commitAt, repaint);
    const bubble = document.querySelector('.select-text');
    expect(body()).toHaveLength(1);
    expect(body()[0].endsWith(FINAL_TAIL)).toBe(true);
    const committedFrom = frames.length;
    await commitRerun(repaint);
    const afterCommit = frames.slice(committedFrom);
    expect(afterCommit.some(frame => !frame.live)).toBe(true);
    for (const frame of afterCommit) {
      expect(frame.texts).toHaveLength(1);
      expect(frame.texts[0].endsWith(FINAL_TAIL)).toBe(true);
    }
    // Same element: the commit swaps the saved row in without remounting the bubble.
    expect(document.querySelector('.select-text')).toBe(bubble);
  });

  function completion(prefix?: string) {
    const saved: Message[] = [];
    const events: Array<{ type: string; data: unknown }> = [];
    const ctx = {
      messages: [USER, PARKED], sessionId: SESSION_ID, stoppedListPrefix: prefix,
      turn: { currentTurnId: TURN_ID, toolsUsedInTurn: [], setAdvisoryTailBlock: vi.fn() }, control: {}, stats: { totalToolCallCount: 0 },
      artifact: ArtifactState.forTest(), turnQualityState: {}, contextHealth: {}, modelConfig: SESSION.modelConfig,
      nudgeManager: { runNudgeChecks: vi.fn(), runOutputValidation: vi.fn(), getModifiedFiles: () => new Set() },
      onEvent: (event: typeof events[number]) => events.push(event),
    };
    const assembly = {
      generateId: () => FINAL.id, stripInternalFormatMimicry: (text: string) => text,
      addAndPersistMessage: async (message: Message) => { saved.push(structuredClone(message)); },
      updateContextHealth: vi.fn(),
    };
    const processor = new MessageProcessor(ctx as never, assembly as never, {
      emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn(),
    } as never, {} as never);
    return { processor, saved, events };
  }

  it.each([
    ['prose', 'The meeting is ready.'],
    ['shorter list', '1. New item.\n2. Another item.'],
    ['mismatch before stop', FINAL.content.replace('\n9. ', '\n8. ')],
    ['ordinary run', FINAL.content],
  ])('leaves the response intact for %s', async (kind, content) => {
    const { processor, saved } = completion(kind === 'ordinary run' ? undefined : PARKED.content.split('[cancelled]')[0].trim());
    await processor.handleTextResponse({ type: 'text', content, finishReason: 'stop' }, true, 1, false, { endSpan: vi.fn() });
    expect(saved.map(row => row.content)).toEqual([content]);
  });

  const prefix = PARKED.content.replace(/\s*\[cancelled\]$/, '').trim();
  const tail = FINAL.content.slice(FINAL.content.indexOf('\n11. '));

  async function assertCompletionAndReload(content: string, expected: string) {
    const { processor, saved, events } = completion(prefix);
    expect(await processor.handleTextResponse({
      type: 'text', content, contentParts: [{ type: 'text', text: content }], finishReason: 'stop',
    }, true, 1, false, { endSpan: vi.fn() })).toBe('break');
    expect(saved).toHaveLength(1);
    expect(saved[0].content).toBe(expected);
    expect(saved[0].contentParts).toEqual([{ type: 'text', text: expected }]);
    expect(events.filter(e => ['message', 'turn_end'].includes(e.type))).toEqual([
      { type: 'message', data: saved[0] }, { type: 'turn_end', data: { turnId: TURN_ID } },
    ]);
    await act(async () => {
      for (const event of events) {
        emit(event.type, event.data);
        if (event.type === 'message') emit('message_snapshot', {
          role: 'assistant', turnId: TURN_ID, messageId: saved[0].id, content: saved[0].content, isFinal: true,
        });
      }
      emit('agent_complete', null);
    });
    expect(displayed()).toEqual([expected]);
    act(() => { m.useSessionStore.setState({ messages: [], currentSessionId: null }); });
    invoke.mockImplementation(async (domain: string, action: string) =>
      domain === IPC_DOMAINS.SESSION && action === 'load'
        ? { success: true, data: { ...SESSION, messages: [USER, PARKED, ...saved], todos: [], streamSnapshot: null } }
        : { success: true, data: [] });
    await act(async () => { await m.useSessionStore.getState().switchSession(SESSION_ID, { force: true }); });
    expect(displayed()).toEqual([expected]);
  }

  it.each([
    ['closing sentence', tail + '\n\nThat concludes the checklist.'],
    ['section heading', tail.replace('\n31. ', '\n\n## Meeting day\n\n31. ')],
    ['continuation line', tail.replace('\n12. ', '\n   Include the remote participants.\n12. ')],
    ['skipped ordinal after stop', tail.replace('\n11. ', '\n12. ')],
  ])('retains the zh10 prefix and exact tail through completion and reload with a %s', async (_, suffix) => {
    const content = FINAL.content.slice(0, FINAL.content.indexOf('\n11. ')) + suffix;
    const expected = prefix + suffix;
    mountProduction();
    await startRerun();
    await act(async () => {
      emit('message_delta', {
        role: 'assistant', path: 'content', op: 'append', text: content, turnId: TURN_ID,
        messageId: TURN_ID, deltaSeq: fixture.deltas[0].deltaSeq,
      });
      vi.advanceTimersByTime(200);
    });
    expect(displayed()).toEqual([expected]);
    await assertCompletionAndReload(content, expected);
  });

  it('persists and emits the zh10 stopped wording and exact new tail through a fresh load', async () => {
    const expected = prefix + tail;
    expect(prefix.split('\n')).toHaveLength(10);
    expect(prefix.split('\n')[9]).toBe('10. Buy or brew coffee, tea, and water in quantities');
    mountProduction();
    await startRerun();
    for (const [index, frame] of fixture.deltas.entries()) {
      await advanceTo(frame.at);
      await act(async () => { delta(index, frame.deltaSeq === 2367); });
    }
    await advanceTo(fixture.commitAt);
    await assertCompletionAndReload(FINAL.content, expected);
    expect(expected.split('\n').map(line => parseInt(line, 10))).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
  });
});
