import { expect, it, onTestFinished, vi, type Mock } from 'vitest';
import type { EventEmitter } from 'events';
import type { VoiceEvent, VoiceTransport } from '../../src/shared/contract/voice';
import type { AgentEvent } from '../../src/shared/contract/agent';
import type { PermissionAskResult } from '../../src/shared/contract';
import type { ToolExecutionResult } from '../../src/host/tools/types';

type TaskEvent = { type: string; sessionId: string; data: Record<string, unknown> };
type Observer = (session: string, event: AgentEvent, taskId?: string) => void;
interface Harness {
  logs: Array<{ msg: string; data?: Record<string, unknown> }>;
  observers: Set<Observer>;
  listeners: Set<(event: TaskEvent) => void>;
  launch: null | ((name: string) => ToolExecutionResult);
  toolCalls: Array<{ toolName: string; params: Record<string, unknown> }>;
  permissionBehavior: 'allow' | 'deny' | 'pending';
  pendingPermissionResolvers: Array<(result: PermissionAskResult) => void>;
  upstreamInjectItem: Mock;
  upstreamRespond: Mock;
  startBackgroundTask: Mock;
}

const zh = '请打开计算器，我想自己算一下这个月一共花了多少钱……';
const opened = '计算器已经打开了。我就停在这里。';
const neutral = '好的，我就停在这里。';
const english = "Calculator is already open. I'll stop here.";
const cases = [
  ['behind', zh, '哎，等等，先不用算了，别的也别做了。', 'Calculator', '计算器', opened],
  ['pending', '请打开文本编辑', '，等等，先别打开了。', 'TextEdit', '文本编辑', neutral],
  ['denied', '请打开文本编辑', '，等等，先别打开了。', 'TextEdit', '文本编辑', neutral],
  ['failed', zh, '哎，等等，先不用算了，别的也别做了。', 'Calculator', '计算器', neutral],
  ['english', 'Open Calculator', ', actually, stop.', 'Calculator', 'Calculator', english],
  ['settling', 'Open Calculator', ', actually, stop.', 'Calculator', 'Calculator', english],
  ['started', 'Open Calculator', ', actually, stop.', 'Calculator', 'Calculator', 'I stopped there.'],
  ['meeting', 'Open Calendar', ' to cancel my meeting', 'Calendar', 'Calendar', ''],
];

export function registerAppStopCases(h: Harness, start: () => Promise<{
  ws: EventEmitter & { sent: VoiceEvent[] };
  onEvent: (event: VoiceEvent) => void;
  onToolCall: NonNullable<Parameters<VoiceTransport['connect']>[0]['onToolCall']>;
}>, grant: (name: string) => void) {
  it.each(cases)('app correction through relay %s', async (id, prefix, suffix, app, title, expected) => {
    process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP = '1';
    const noLaunch = id === 'pending' || id === 'denied';
    const candidateId = 'candidate-' + id;
    const itemId = 'turn-' + id;
    const responseId = 'response-' + id;
    const windows = ['Finder'];
    const before = [...windows];
    h.launch = name => {
      if (id === 'failed') return { success: false, error: 'mcp__cua-driver__launch_app /tmp/failed' };
      windows.push(name);
      return { success: true, output: name };
    };
    if (id === 'pending') h.permissionBehavior = 'pending';
    else if (!noLaunch) grant(app);
    const { onEvent, onToolCall, ws } = await start();
    const transcript = (text: string, done: boolean): VoiceEvent => ({
      type: 'user.transcript', candidateId, itemId, text, done,
    });
    const final = transcript(prefix + suffix, true);
    const finish = () => {
      onEvent(transcript(prefix + suffix, false));
      onEvent({ type: 'speech.stopped', candidateId, durationMs: 900 });
      onEvent(final);
    };
    const receipts: Array<{ taskId?: string; event: AgentEvent }> = [];
    const tasks: TaskEvent[] = [];
    const observe: Observer = (_, event, taskId) => {
      receipts.push({ taskId, event });
      if (id === 'settling' && event.type === 'tool_call_end') finish();
    };
    const task = (event: TaskEvent) => tasks.push(event);
    onTestFinished(() => {
      h.launch = null;
      h.observers.delete(observe);
      h.listeners.delete(task);
    });
    if (noLaunch) h.observers.add(observe);
    onEvent({ type: 'speech.started', candidateId });
    onEvent(transcript(prefix, false));
    // Register after the production listener so the settling case interrupts
    // immediately after receipt observation, before bounded dispatch returns.
    await vi.advanceTimersByTimeAsync(0);
    h.observers.add(observe);
    h.listeners.add(task);
    const dispatch = h.logs.find(l => l.msg === 'voice early first step dispatched');
    expect(dispatch?.data).toMatchObject({ utteranceId: candidateId, turnId: itemId, actionKind: 'open_application' });
    const work = String(dispatch?.data?.workItemId);
    const relay = h.upstreamInjectItem.mock.calls;
    const playback = (narrationId: string) => {
      const ack = { type: 'narration.playback_started', narrationId };
      ws.emit('message', Buffer.from(JSON.stringify(ack)), false);
      return ack;
    };
    expect(h.pendingPermissionResolvers).toHaveLength(id === 'pending' ? 1 : 0);
    if (noLaunch) {
      expect(receipts[0]).toMatchObject({ taskId: work, event: { type: 'permission_request' } });
      expect(relay).toEqual([]);
    }
    await vi.advanceTimersByTimeAsync(id === 'started' ? 1 : 100);
    const atCorrection = [...windows];
    if (id !== 'settling') finish();
    await vi.advanceTimersByTimeAsync(10);
    if (id === 'pending') {
      expect(tasks).toContainEqual(expect.objectContaining({ type: 'task_cancelled', data: { taskId: work } }));
      const lateApproval = { approved: true, approvalSource: 'user' } as const;
      h.pendingPermissionResolvers[0](lateApproval);
      console.info(JSON.stringify({ work, lateApproval, after: tasks.at(-1) }));
    }
    await vi.advanceTimersByTimeAsync(200);
    const notices = ws.sent.filter(e => e.type === 'notice' || e.type === 'error');
    const workItems = ws.sent.flatMap(e => e.type === 'work.upsert' ? [e.item] : []);
    const ack = expected ? playback(relay[0]?.[1]) : undefined;
    const confirmed = h.logs.find(l => l.msg === 'narration delivery confirmed' && l.data?.workItemId === ack?.narrationId);
    let late;
    if (expected) {
      onEvent({ type: 'response.created', responseId });
      late = await onToolCall({
        callId: 'late-' + id, responseId, name: 'delegate_task', origin: 'function_call',
        arguments: JSON.stringify({ title: prefix, short_name: "Open", lane_key: id, submission_key: id, prompt: prefix }),
      });
    }
    await vi.advanceTimersByTimeAsync(2000);
    console.info(JSON.stringify({ id, before, prefix, dispatch, receipts, tasks, atCorrection, final,
      workItems, notices, relay, ack: expected ? ack : undefined, confirmed, late, windows, actions: h.toolCalls,
      responses: h.upstreamRespond.mock.calls.length, background: h.startBackgroundTask.mock.calls.length }));
    const detail = id === 'failed' ? '无法打开应用。' : id === 'denied' ? '打开应用未获批准。' : undefined;
    expect(notices).toEqual(detail ? [{
      type: 'notice', code: 'VOICE_WORK_FAILED', message: '执行时出了问题，没有完成', detail,
    }] : []);
    expect(workItems.length).toBeGreaterThan(0);
    for (const item of workItems) {
      expect(item).toMatchObject({ id: work, title, shortName: title });
      expect(['running', 'done', 'failed', 'cancelled']).toContain(item.status);
      expect(item.detail).toBe(item.status === 'failed' ? detail : undefined);
    }
    expect(h.startBackgroundTask).not.toHaveBeenCalled();
    expect(h.upstreamRespond).toHaveBeenCalledTimes(expected ? 0 : 1);
    expect(h.toolCalls).toHaveLength(noLaunch ? 0 : 1);
    if (!noLaunch) {
      expect(h.toolCalls[0]).toMatchObject({ toolName: 'mcp__cua-driver__launch_app', params: { name: app } });
      const end = receipts.find(r => r.event.type === 'tool_call_end');
      expect(end).toMatchObject({ taskId: work, event: { data: {
        toolCallId: work + ':tool-1', success: id !== 'failed', metadata: { executionStarted: true },
      } } });
    } else expect(receipts.some(r => r.event.type === 'tool_call_start')).toBe(false);
    expect(windows).toEqual(noLaunch || id === 'failed' ? before : ['Finder', app]);
    if (id === 'behind') expect(atCorrection).toEqual(windows);
    if (!expected) return expect(relay).toEqual([]);
    expect(relay).toEqual([['[BACKEND] ' + expected, work + ':early-stop']]);
    expect(confirmed?.data).toMatchObject({ workItemId: ack?.narrationId, reason: 'playback' });
    expect(late).toBe(expected);
  });
}
