import { publishUnlessSuperseded } from '../../../../src/host/agent/runtime/delegatedPointingProgress';
import type { AgentEvent } from '../../../../src/shared/contract';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import type { ContextAssemblyCtx } from '../../../../src/host/agent/runtime/contextAssembly/shared';
import { createInferenceStream } from '../../../../src/host/agent/runtime/contextAssembly/inferenceStream';
import { addAndPersistMessage } from '../../../../src/host/agent/runtime/contextAssembly/systemContextStack';
import * as databaseService from '../../../../src/host/services/core/databaseService';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import type { Message } from '../../../../src/shared/contract';
import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { resolveBackgroundRunCompletion } from '../../../../src/host/task/backgroundRunFinish';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

const { persist, broadcast } = vi.hoisted(() => ({
  persist: vi.fn(async (_session: string, _message: Message) => undefined),
  broadcast: vi.fn(),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: persist }),
}));
vi.mock('../../../../src/host/task/TaskManager', () => ({
  getTaskManager: () => ({ broadcastPersistedMessage: broadcast }),
}));

const zh = '屏幕上的标记没有显示出来。请在窗口左上方找到「Sign in」，自己点一下。Neo 没有点击，也没有移动鼠标。';
const en = 'The mark did not appear on your screen. Find “Sign in” in the upper left of the window and click it yourself. Neo did not click or move the mouse.';

it.each([
  ['请在屏幕上指给我看该点哪里登录。不要替我点击。', '「Sign in」在左上方。我没有点击。', '', zh],
  ['请指给我看。', '我已经帮你标好了。请看屏幕上的红点。', '备忘录已打开。', zh],
  ['Show me where to sign in.', 'I placed a marker on the button.', 'Notes is open.', en],
])('projects installed-zh3 once through SessionCommandCenter without a wake for %s', async (prompt, account, note, report) => {
  persist.mockClear();
  broadcast.mockClear();
  const root = mkdtempSync(join(tmpdir(), 'neo-mark-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', root);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  const sessionId = 'screen-mark';

  const messages: Message[] = [
    { id: 'u', role: 'user', content: prompt, timestamp: 1 },
    { id: 'a', role: 'assistant', content: '', timestamp: 2, toolCalls: [
      { id: 'look', name: 'mcp__cua-driver__get_window_state', arguments: {} },
      { id: 'point', name: 'point_on_screen', arguments: {} },
    ] },
    { id: 't', role: 'tool', content: '', timestamp: 3, toolResults: [
      { toolCallId: 'look', success: true, output: 'Sign in' },
      { toolCallId: 'point', success: false, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' },
        error: 'The mark was not shown. Target (untrusted screen text): "Sign in", upper left of the window.' },
    ] },
    { id: 'f', role: 'assistant', timestamp: 4, content: '__NEO_TASK_OUTCOME__{"status":"done"}\n' + note + '\n' + account },
  ];
  const manager = Object.assign(new EventEmitter(), {
    startBackgroundTask: vi.fn(async () => undefined),
    getSessionState: () => ({ status: 'idle' }), hasActivePrimaryRun: () => false,
  });
  const wakeForegroundBrain = vi.fn(async () => undefined);
  const center = new SessionCommandCenter(manager as unknown as TaskManager, { wakeForegroundBrain });
  try {
    const spawned = await center.spawn({
      sessionId, title: 'Notes', shortName: 'Notes', laneKey: 'notes', submissionKey: 'notes', prompt,
      workspaceScope: createWorkspaceScope(sessionId, [{ sourceId: 'primary', path: root, role: 'primary', access: 'read_write' }]),
      parentTurnId: 'turn-notes',
    });
    if (spawned.outcome === 'requires_choice') throw new Error('Unexpected admission result');
    const taskId = spawned.task.id;
    const completion = resolveBackgroundRunCompletion({ getMessages: () => messages } as AgentOrchestrator, new Set(), undefined);
    manager.emit(completion.type, { type: completion.type, sessionId, data: { taskId, ...completion.data } });
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalled());
    const rows = persist.mock.calls.map(([, row]) => row);
    for (const row of rows) {
      expect(row.content).toContain(report);
      // The separate stop notice carries only the summary.
      if (note && (row.role === 'assistant' || row.id === 'session-task-result-' + taskId)) {
        expect(row.content).toContain(note);
      }
      expect(row.content).not.toMatch(/标好了|红点|placed a marker/iu);
    }
    expect(rows.find(row => row.id === 'session-task-result-' + taskId)?.content).toContain(report);
    expect(rows.filter(row => row.role === 'assistant')).toEqual([
      expect.objectContaining({ id: 'session-task-sensitive-step-' + taskId, content: expect.stringContaining(report) }),
    ]);
    expect(wakeForegroundBrain).not.toHaveBeenCalled();
  } finally {
    center.dispose();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

const progress = '正在屏幕上定位登录控件，稍后把结果告诉你。';
const started = "Started a background check of your Notes window; I'll point out the exact sign-in control on your screen as soon as it reports back.";
const englishReport = en + '\n\nThe full request is still unfinished.';
const running = "The pointer check is running in the background; I'll report where to click as soon as it finishes.";
const waiting = "Still waiting on the screen check to finish; I'll tell you where to click once the result comes back.";
const handedOff = "The background helper is looking at your Notes window now — I'll report back as soon as it finishes.";

it.each([
  ['installed-zh2-final report first', progress, zh, 'notes', [zh]],
  ['installed-en report first', started, englishReport, 'notes', [englishReport]],
  ['installed-en during stream', started, englishReport, 'notes', [englishReport]],
  ['installed-en progress first', started, '', 'notes', [started, englishReport]],
  ['named check report first', running, englishReport, 'notes', [englishReport]],
  ['named check progress first', running, '', 'notes', [running, zh]],
  ['unrelated check', 'The backup check is running in the background.', en, 'notes', [en, 'The backup check is running in the background.']],
  ['waiting report first', waiting, englishReport, 'notes', [englishReport]],
  ['waiting during stream', waiting, englishReport, 'notes', [englishReport]],
  ['waiting progress first', waiting, '', 'notes', [waiting, zh]],
  ['unrelated wait', 'Still waiting for the backup result.', en, 'notes', [en, 'Still waiting for the backup result.']],
  ['stream break', 'Notes is open.', '', 'notes', []],
  ['independent action', 'Started the window manager.', en, 'notes', [en, 'Started the window manager.']],
  ['interrupted independent answer', 'Notes is open.', '', 'notes', []],
  ['English report first', handedOff, en, 'notes', [en]],
  ['report during stream', progress, zh, 'notes', [zh]],
  ['progress first', progress, '', 'notes', [progress, zh]],
  ['shown control', progress, 'The mark was shown.', 'notes', ['The mark was shown.', progress]],
  ['other task', progress, zh, 'other', [zh, progress]],
  ['unrelated progress', '正在上传文档。', zh, 'notes', [zh, '正在上传文档。']],
  ['separate fact', '我正在查看窗口。另一个文件已保存。', zh, 'notes', [zh, '我正在查看窗口。另一个文件已保存。']],
  ['independent reply', 'Notes is also available on the web.', en, 'notes', [en, 'Notes is also available on the web.']],
] satisfies [string, string, string, string, string[]][])('foreground order: %s', async (label, text, first, taskId, expected) => {
  const turn = new TurnState();
  turn.beginTurn('continuation', 'span');
  const rows: Message[] = [];
  const events: string[] = [];
  const deltas: string[] = [];
  const messages: Message[] = [
    { role: 'user', id: 'request', content: 'Point on my screen', timestamp: 1 },
    { role: 'assistant', id: 'submit', content: '', timestamp: 2,
      metadata: { correlation: { turnId: 'parent' } },
      toolCalls: [{ name: 'delegate_task', id: 'call', arguments: { prompt: 'Use point_on_screen' } }] },
    { role: 'tool', id: 'receipt', content: '', timestamp: 3, toolResults: [{
      toolCallId: 'call', success: true,
      output: 'Background task "Sign In" has started and is not finished yet; I will report the result here when it is done.',
      metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId, shortName: 'Sign In', status: 'running' }] } },
    }] },
  ];
  const sessionId = 'foreground';
  const runtime = {
    messages, sessionId, turn, control: {},
    persistMessage: async (m: Message) => { rows.push(m); },
    onEvent: publishUnlessSuperseded((e: AgentEvent) => {
      if (e.type === 'message_delta' && e.data.path === 'content') deltas.push(e.data.text);
      if (e.type === 'message') events.push(e.data.content);
    }),
  };
  const ctx = { runtime, generateId: () => 'partial', recordContextEventsForMessage: vi.fn() } as unknown as ContextAssemblyCtx;
  const deliver = (content: string) => {
    const report: Message = { role: 'assistant', id: 'session-task-sensitive-step-notes', content, timestamp: 4,
      metadata: { correlation: { turnId: 'parent' } } };
    rows.push(report);
    runtime.onEvent({ type: 'message', data: report });
  };
  const database = vi.spyOn(databaseService, 'getDatabase').mockReturnValue({
    getMessageById: (session: string, id: string) => session === sessionId && rows.find(row => row.id === id),
  } as unknown as ReturnType<typeof databaseService.getDatabase>);
  try {
    const stream = createInferenceStream(ctx, [], new AbortController());
    if (first && !label.includes('during stream')) deliver(first);
    await stream.streamCallback(text.slice(0, 3));
    if (label.includes('during stream')) deliver(first);
    await stream.streamCallback({ type: 'text', content: text.slice(3) });
    if (label === 'stream break') {
      await stream.streamCallback({ type: 'stream_break' });
      expect(rows).toEqual([expect.objectContaining({ id: 'partial', content: expect.stringContaining(text) })]);
      expect(turn.lastStreamedContent).toBe('');
      stream.settle(false);
      return;
    }
    if (label === 'interrupted independent answer') {
      stream.settle(false);
      expect(turn.lastStreamedContent).toBe(text);
      expect(deltas).toEqual([]);
      return;
    }
    const reply = await stream.finish({ type: 'text', content: text });
    stream.settle(true);
    const message: Message = { role: 'assistant', id: 'progress', timestamp: 5, content: reply.content ?? '' };
    await addAndPersistMessage(ctx, message);
    runtime.onEvent({ type: 'message', data: message });
    if (!first) deliver(text === started ? englishReport : zh);
    expect(rows.map(row => row.content)).toEqual(expected);
    expect(events).toEqual(expected);
    if (expected.length === 1) {
      expect(deltas).toEqual([]);
      expect(turn.lastStreamedContent).toBe('');
      expect(messages).not.toContain(message);
    }
  } finally {
    database.mockRestore();
  }
});
