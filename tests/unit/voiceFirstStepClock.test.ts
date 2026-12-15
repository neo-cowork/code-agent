import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AgentEvent } from '../../src/shared/contract/agent';

type FakeEvent = { type: string; sessionId: string; data: { taskId: string } };
type Observer = (session: string, event: AgentEvent, taskId?: string) => void;
const runtime = vi.hoisted(() => ({
  listeners: new Set<(event: FakeEvent) => void>(),
  observers: new Set<Observer>(),
  info: vi.fn(),
  startBackgroundTask: vi.fn(async (_id: string) => undefined),
}));

vi.mock('../../src/host/task', () => ({
  getTaskManager: () => ({
    on: (_event: string, listener: (event: FakeEvent) => void) => runtime.listeners.add(listener),
    off: (_event: string, listener: (event: FakeEvent) => void) => runtime.listeners.delete(listener),
    observeAgentEvents: (observer: Observer) => {
      runtime.observers.add(observer);
      return () => runtime.observers.delete(observer);
    },
    getSessionState: () => ({ status: 'idle' }),
    startBackgroundTask: runtime.startBackgroundTask,
  }),
}));
vi.mock('../../src/host/session/completionSummaryService', () => ({
  readLatestCompletionSummaryRecord: vi.fn(async () => null),
}));
vi.mock('../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => '<role/>'),
}));
vi.mock('../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getSettings: () => ({ voice: { live: {} } }) }),
}));
vi.mock('../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));
vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ messages: [{ role: 'assistant', content: '做完了。' }] }),
    addMessageToSession: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: runtime.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyVoiceWorkSettled: vi.fn() },
}));
vi.mock('../../src/host/permissions/modes', () => ({
  getPermissionModeManager: () => ({
    markLiveVoiceSession: vi.fn(),
    clearLiveVoiceSession: vi.fn(),
    isLiveVoiceSession: () => true,
    getModeForSession: () => 'readOnly',
  }),
}));
vi.mock('../../src/host/agent/agentRegistry', () => ({ resolveAgent: () => undefined }));
vi.mock('../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => undefined }),
}));

const { beginVoiceDispatch, endVoiceDispatch, dispatchVoiceIntent, noteVoiceSpeechStopped } =
  await import('../../src/host/services/voice/voiceAgentCoordinator');

const spans = vi.hoisted(() => [] as Array<{ name: string; attributes: Record<string, unknown> }>);
vi.mock('../../src/host/telemetry/telemetryService', () => ({
  getTelemetryService: () => ({
    startSpan: (name: string, _kind: string, attributes: Record<string, unknown>) => {
      spans.push({ name, attributes });
      return { spanId: `span-${spans.length}` };
    },
    endSpan: () => undefined,
  }),
}));

const epoch = 1_800_000_000_000;
const title = 'private-title-351';
const prompt = 'private-prompt-927';
const prefix = 'mcp__cua-driver__';
const actions = () => spans.filter(s => s.attributes['voice_work.phase'] === 'first_cua_action');
const dispatch = () => dispatchVoiceIntent({ kind: 'delegate_task', title, prompt, laneKey: 'desk' });

function emit(taskId: string | undefined, event: AgentEvent) {
  for (const observer of runtime.observers) observer('session-1', event, taskId);
}
function start(taskId: string | undefined, id: string, name: string) {
  emit(taskId, { type: 'tool_call_start', data: { id, name, arguments: { text: prompt } } });
}
function end(taskId: string | undefined, toolCallId: string) {
  emit(taskId, { type: 'tool_call_end', data: { toolCallId, success: true, output: title } });
}
function settle(taskId: string) {
  for (const listener of runtime.listeners) {
    listener({ type: 'task_cancelled', sessionId: 'session-1', data: { taskId } });
  }
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  spans.length = 0;
  runtime.info.mockClear();
  runtime.startBackgroundTask.mockClear();
  beginVoiceDispatch({
    neoSessionId: 'session-1', voiceSessionId: 'voice-1',
    onWorkItem: vi.fn(), onEndCall: vi.fn(), onWorkNarration: vi.fn(), onWorkFailed: vi.fn(),
  });
});
afterEach(() => {
  endVoiceDispatch();
  vi.useRealTimers();
  const values = JSON.stringify(spans.map(s => Object.values(s.attributes)));
  expect(values).not.toContain(title);
  expect(values).not.toContain(prompt);
});

it('records the first CUA action once with exact speech, observe, think and act timing', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  start(id, 'other', 'Read');
  end(id, 'other');
  vi.advanceTimersByTime(50);
  start(id, 'shot', prefix + 'screenshot');
  vi.advanceTimersByTime(40);
  end(id, 'shot');
  vi.advanceTimersByTime(30);
  start(id, 'first', prefix + 'click');
  start(id, 'later', prefix + 'type');
  end(id, 'later');
  expect(actions()).toHaveLength(0);
  vi.advanceTimersByTime(12);
  end(id, 'first');
  start(id, 'again', prefix + 'click');
  end(id, 'again');
  settle(id);
  expect(actions()).toEqual([{ name: 'voice_work', attributes: {
    'voice_work.phase': 'first_cua_action',
    'voice_work.work_item_id': id,
    'voice_work.speech_stopped_at': epoch,
    'voice_work.first_cua_at': epoch + 75,
    'voice_work.speech_to_dispatch_ms': 25,
    'voice_work.speech_to_first_cua_ms': 75,
    'voice_work.speech_to_first_action_ms': 145,
    'voice_work.observe_ms': 40,
    'voice_work.think_ms': 105,
    'voice_work.act_ms': 12,
    'voice_work.first_action': 'click',
  } }]);
  expect(runtime.info).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reason: expect.anything() }));
});

it.each(['no_cua_call', 'observation_only'])('settles once and ignores late calls for %s', async reason => {
  noteVoiceSpeechStopped();
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  if (reason === 'observation_only') {
    for (const name of ['get_window_state', 'list_apps']) {
      start(id, name, prefix + name);
      end(id, name);
    }
  }
  settle(id);
  start(id, 'late', prefix + 'click');
  end(id, 'late');
  settle(id);
  expect(actions()).toHaveLength(0);
  expect(runtime.info.mock.calls.filter(([, data]) => data?.reason)).toEqual([
    ['voice work settled without first action', { workItemId: id, reason }],
  ]);
});

it('does not time a task with no prior speech end', async () => {
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  noteVoiceSpeechStopped();
  start(id, 'first', prefix + 'click');
  end(id, 'first');
  settle(id);
  expect(actions()).toHaveLength(0);
});

it('keeps the original speech epoch across same-lane queueing and later speech', async () => {
  await dispatch();
  const [[first]] = runtime.startBackgroundTask.mock.calls;
  noteVoiceSpeechStopped();
  await dispatch();
  expect(runtime.startBackgroundTask).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(80);
  noteVoiceSpeechStopped();
  settle(first);
  await vi.advanceTimersByTimeAsync(0);
  const [id] = runtime.startBackgroundTask.mock.calls[1];
  start(id, 'one', prefix + 'get_window_state');
  vi.advanceTimersByTime(5);
  end(id, 'one');
  start(id, 'two', prefix + 'list_apps');
  vi.advanceTimersByTime(6);
  end(id, 'two');
  start(id, 'first', prefix + 'click');
  end(id, 'first');
  settle(id);
  expect(actions()[0].attributes).toMatchObject({
    'voice_work.work_item_id': id,
    'voice_work.speech_stopped_at': epoch,
    'voice_work.speech_to_dispatch_ms': 80,
    'voice_work.observe_ms': 11,
  });
});

it('ignores same-session foreground calls without a taskId and preserves the voice clock', async () => {
  noteVoiceSpeechStopped();
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  start(undefined, 'foreground', prefix + 'type');
  vi.advanceTimersByTime(10);
  end(undefined, 'foreground');
  expect(actions()).toHaveLength(0);

  start(id, 'voice', prefix + 'click');
  vi.advanceTimersByTime(3);
  end(undefined, 'voice');
  expect(actions()).toHaveLength(0);
  vi.advanceTimersByTime(4);
  end(id, 'voice');
  expect(actions()).toHaveLength(1);
  expect(actions()[0].attributes).toMatchObject({
    'voice_work.work_item_id': id,
    'voice_work.first_cua_at': epoch + 10,
    'voice_work.first_action': 'click',
    'voice_work.act_ms': 7,
  });
  settle(id);
});
