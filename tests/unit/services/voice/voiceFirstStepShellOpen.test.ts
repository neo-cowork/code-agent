// 首步计时的 shell 通道：关功能组模型用命令行 `open -a Calculator` 开应用时，计时器
// 必须把这次 Bash 算作首个动作（带 shell 标记与成败），起止定义与 CUA 同口径；
// 其他 Bash、非应用 open、没被实时执行的引号文本、无任务主的前台事件一律不计。
// harness 形状照抄 tests/unit/voiceFirstStepClock.test.ts：假 TaskManager +
// observeAgentEvents 生产事件旁路 + 假时钟，从 dispatchVoiceIntent 生产入口进。

import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AgentEvent } from '../../../../src/shared/contract/agent';

type FakeEvent = { type: string; sessionId: string; data: { taskId: string } };
type Observer = (session: string, event: AgentEvent, taskId?: string) => void;
const runtime = vi.hoisted(() => ({
  listeners: new Set<(event: FakeEvent) => void>(),
  observers: new Set<Observer>(),
  info: vi.fn(),
  startBackgroundTask: vi.fn(async (_id: string) => undefined),
}));

vi.mock('../../../../src/host/task', () => ({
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
vi.mock('../../../../src/host/session/completionSummaryService', () => ({
  readLatestCompletionSummaryRecord: vi.fn(async () => null),
}));
vi.mock('../../../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => '<role/>'),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getSettings: () => ({ voice: { live: {} } }) }),
}));
vi.mock('../../../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ messages: [{ role: 'assistant', content: '做完了。' }] }),
    addMessageToSession: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: runtime.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyVoiceWorkSettled: vi.fn() },
}));
vi.mock('../../../../src/host/permissions/modes', () => ({
  getPermissionModeManager: () => ({
    markLiveVoiceSession: vi.fn(),
    clearLiveVoiceSession: vi.fn(),
    isLiveVoiceSession: () => true,
    getModeForSession: () => 'readOnly',
  }),
}));
vi.mock('../../../../src/host/agent/agentRegistry', () => ({ resolveAgent: () => undefined }));
vi.mock('../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => undefined }),
}));

const { beginVoiceDispatch, endVoiceDispatch, dispatchVoiceIntent, noteVoiceSpeechStopped } =
  await import('../../../../src/host/services/voice/voiceAgentCoordinator');

const spans = vi.hoisted(() => [] as Array<{ name: string; attributes: Record<string, unknown> }>);
vi.mock('../../../../src/host/telemetry/telemetryService', () => ({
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
function startBash(taskId: string | undefined, id: string, command: string, extraArguments: Record<string, unknown> = {}) {
  emit(taskId, { type: 'tool_call_start', data: { id, name: 'Bash', arguments: { command, ...extraArguments } } });
}
function startTool(taskId: string | undefined, id: string, name: string) {
  emit(taskId, { type: 'tool_call_start', data: { id, name, arguments: { text: prompt } } });
}
function end(taskId: string | undefined, toolCallId: string, success = true) {
  emit(taskId, { type: 'tool_call_end', data: { toolCallId, success, output: title } });
}
function endBackgroundAcceptance(taskId: string | undefined, toolCallId: string) {
  emit(taskId, {
    type: 'tool_call_end',
    data: { toolCallId, success: true, output: title, metadata: { background: true, taskId: 'shell-task-1' } },
  });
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
  if (process.env.VOICE_SHELL_TRACE === '1') {
    for (const span of actions()) {
      process.stdout.write(`TRACE_SHELL_ROW=${JSON.stringify(span.attributes)}\n`);
    }
  }
  // 隐私：命令文本、任务标题、prompt 一个字都不许进遥测。
  const values = JSON.stringify(spans.map(s => Object.values(s.attributes)));
  expect(values).not.toContain(title);
  expect(values).not.toContain(prompt);
  expect(values).not.toContain('open -a');
  expect(values).not.toContain('pgrep');
});

it('times a Bash `open -a` app launch as a shell-marked first action with event-derived start/end and explicit success', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  vi.advanceTimersByTime(50);
  startBash(id, 'bash-1', 'open -a Calculator');
  vi.advanceTimersByTime(12);
  end(id, 'bash-1', true);
  settle(id);
  expect(actions()).toEqual([{ name: 'voice_work', attributes: {
    'voice_work.phase': 'first_cua_action',
    'voice_work.work_item_id': id,
    'voice_work.speech_stopped_at': epoch,
    'voice_work.first_cua_at': epoch + 75,
    'voice_work.speech_to_dispatch_ms': 25,
    'voice_work.speech_to_first_cua_ms': 75,
    'voice_work.speech_to_first_action_ms': 75,
    'voice_work.observe_ms': 0,
    'voice_work.think_ms': 75,
    'voice_work.act_ms': 12,
    'voice_work.first_action': 'shell_open_app',
    'voice_work.first_action_outcome': 'success',
  } }]);
});

it('times the launch-first verification chain from the evidence (`open -a X && sleep 2 && pgrep -x X`) as one shell action', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  vi.advanceTimersByTime(30);
  startBash(id, 'bash-chain', 'open -a Calculator && sleep 2 && pgrep -x Calculator >/dev/null && echo launched');
  vi.advanceTimersByTime(2100);
  end(id, 'bash-chain', true);
  settle(id);
  expect(actions()).toHaveLength(1);
  expect(actions()[0].attributes).toMatchObject({
    'voice_work.first_action': 'shell_open_app',
    'voice_work.first_action_outcome': 'success',
    'voice_work.speech_to_first_action_ms': 55,
    'voice_work.act_ms': 2100,
  });
});

it('marks a failed launch chain unambiguously as failure', async () => {
  noteVoiceSpeechStopped();
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  startBash(id, 'bash-fail', 'open -a Calculator && sleep 2 && pgrep -x Calculator >/dev/null && echo launched');
  vi.advanceTimersByTime(2100);
  end(id, 'bash-fail', false);
  settle(id);
  expect(actions()).toHaveLength(1);
  expect(actions()[0].attributes['voice_work.first_action_outcome']).toBe('failure');
});

it('does not mistake explicit or timeout-background acceptance for launch completion; a later CUA action is still timed', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  // 显式后台：tool_call_end 的 success 只是「后台任务已受理」，不是 open 命令已完成。
  vi.advanceTimersByTime(10);
  startBash(id, 'bash-explicit-background', 'open -a MissingApp', { run_in_background: true });
  vi.advanceTimersByTime(3);
  endBackgroundAcceptance(id, 'bash-explicit-background');
  // 超时转后台：同一类受理回执，同样不许抢占首步计时位。
  vi.advanceTimersByTime(7);
  startBash(id, 'bash-timeout-handover', 'open -a MissingApp && sleep 2 && pgrep -x MissingApp');
  vi.advanceTimersByTime(1000);
  endBackgroundAcceptance(id, 'bash-timeout-handover');
  vi.advanceTimersByTime(40);
  startTool(id, 'real-first', prefix + 'click');
  vi.advanceTimersByTime(12);
  end(id, 'real-first');
  settle(id);
  expect(actions()).toEqual([{ name: 'voice_work', attributes: {
    'voice_work.phase': 'first_cua_action',
    'voice_work.work_item_id': id,
    'voice_work.speech_stopped_at': epoch,
    'voice_work.first_cua_at': epoch + 1085,
    'voice_work.speech_to_dispatch_ms': 25,
    'voice_work.speech_to_first_cua_ms': 1085,
    'voice_work.speech_to_first_action_ms': 1085,
    'voice_work.observe_ms': 0,
    'voice_work.think_ms': 1085,
    'voice_work.act_ms': 12,
    'voice_work.first_action': 'click',
  } }]);
});

it('ignores other Bash, non-app opens, and quoted text with no execution; first CUA action stays unchanged', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  // 这些都不许被算作首动作：普通命令、开网址、开文件、引号里的文本、open 无 -a/-b 值。
  startBash(id, 'b1', 'ls -la /tmp');
  end(id, 'b1');
  startBash(id, 'b2', 'open https://example.com/pricing');
  end(id, 'b2');
  startBash(id, 'b3', 'open ~/notes.txt');
  end(id, 'b3');
  startBash(id, 'b4', 'echo "open -a Calculator"');
  end(id, 'b4');
  startBash(id, 'b5', 'pgrep -x Calculator || echo missing');
  end(id, 'b5');
  startBash(id, 'b6', 'true || open -a Calculator');
  end(id, 'b6');
  startBash(id, 'b7', 'echo bash -c \'open -a Calculator\'');
  end(id, 'b7');
  startBash(id, 'b8', 'pgrep -x Calculator && open -a Calculator');
  end(id, 'b8');
  // 壳包装的 open 一律保守不计：-n 只检查语法不执行，-c 虽真执行但宁可漏计。
  startBash(id, 'b9', 'bash -n -c \'open -a Calculator\'');
  end(id, 'b9');
  startBash(id, 'b10', 'bash -c \'open -a Calculator\'');
  end(id, 'b10');
  vi.advanceTimersByTime(40);
  // 真正的首个动作仍是 CUA 点击：计时与字段形状和纯 CUA 完全一致（无 outcome 字段）。
  startTool(id, 'first', prefix + 'click');
  vi.advanceTimersByTime(12);
  end(id, 'first');
  settle(id);
  expect(actions()).toHaveLength(1);
  const attrs = actions()[0].attributes;
  expect(attrs).toMatchObject({
    'voice_work.first_action': 'click',
    'voice_work.speech_to_first_action_ms': 65,
    'voice_work.act_ms': 12,
  });
  expect('voice_work.first_action_outcome' in attrs).toBe(false);
});

it('does not count `pgrep -x X || open -a X`: a successful check means the open never ran, and the following CUA click is timed from its own start', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  // 检查成功 = 应用已在跑，`||` 右臂的 open 根本没执行——不许抢占首步计时。
  startBash(id, 'bash-check', 'pgrep -x Calculator || open -a Calculator');
  vi.advanceTimersByTime(15);
  end(id, 'bash-check', true);
  vi.advanceTimersByTime(40);
  startTool(id, 'real-first', prefix + 'click');
  vi.advanceTimersByTime(12);
  end(id, 'real-first');
  settle(id);
  // 零 shell 启动回执；唯一动作是这次点击，从它自己的起止计时（80=25+15+40，act 12）。
  expect(actions()).toEqual([{ name: 'voice_work', attributes: {
    'voice_work.phase': 'first_cua_action',
    'voice_work.work_item_id': id,
    'voice_work.speech_stopped_at': epoch,
    'voice_work.first_cua_at': epoch + 80,
    'voice_work.speech_to_dispatch_ms': 25,
    'voice_work.speech_to_first_cua_ms': 80,
    'voice_work.speech_to_first_action_ms': 80,
    'voice_work.observe_ms': 0,
    'voice_work.think_ms': 80,
    'voice_work.act_ms': 12,
    'voice_work.first_action': 'click',
  } }]);
});

it('ignores a foreground shell open with no task owner', async () => {
  noteVoiceSpeechStopped();
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  startBash(undefined, 'foreground-open', 'open -a Calculator');
  end(undefined, 'foreground-open');
  startTool(id, 'voice', prefix + 'click');
  vi.advanceTimersByTime(7);
  end(id, 'voice');
  settle(id);
  expect(actions()).toHaveLength(1);
  expect(actions()[0].attributes['voice_work.first_action']).toBe('click');
});

it('shell open as first action wins over a later CUA action and is observed like any first action', async () => {
  noteVoiceSpeechStopped();
  vi.advanceTimersByTime(25);
  await dispatch();
  const [[id]] = runtime.startBackgroundTask.mock.calls;
  vi.advanceTimersByTime(10);
  startTool(id, 'shot', prefix + 'screenshot');
  vi.advanceTimersByTime(20);
  end(id, 'shot');
  vi.advanceTimersByTime(5);
  startBash(id, 'bash-open', 'open -a Calculator');
  vi.advanceTimersByTime(30);
  end(id, 'bash-open', true);
  startTool(id, 'later', prefix + 'click');
  end(id, 'later');
  settle(id);
  expect(actions()).toHaveLength(1);
  expect(actions()[0].attributes).toMatchObject({
    'voice_work.first_action': 'shell_open_app',
    'voice_work.first_action_outcome': 'success',
    // 截图仍是动作前的观察耗时，起止口径与 CUA 一致。
    'voice_work.observe_ms': 20,
    'voice_work.first_cua_at': epoch + 35,
    'voice_work.speech_to_first_action_ms': 60,
    'voice_work.act_ms': 30,
  });
});
