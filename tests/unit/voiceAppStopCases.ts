import { expect, it, onTestFinished, vi, type Mock } from 'vitest';
import {
  VOICE_FALSE_INTERRUPTION_MAX_HOLD_MS,
  VOICE_NARRATION_PLAYBACK_ACK_TIMEOUT_MS,
  VOICE_NARRATION_RETRY_BASE_MS,
} from '../../src/shared/constants/voice';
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
  upstreamResponding: boolean;
  cancelIds: string[];
}

const zh = '请打开计算器，我想自己算一下这个月一共花了多少钱……';
const opened = '计算器已经打开了。我就停在这里。';
const neutral = '好的，我就停在这里。';
const english = "Calculator is already open. I'll stop here.";
const exact = (line: string) => line === english || line === 'I stopped there.'
  ? `[BACKEND] Say exactly “${line}” with nothing before or after it. Ask no question.`
  : `[BACKEND] 请逐字照读「${line}」，前后不要加任何内容，不要提问。`;
const cases = [
  ['parallel-implicit', zh, '哎，等等，先不用算了，别的也别做了。', 'Calculator', '计算器', opened],
  ['parallel-next', zh, '哎，等等，先不用算了，别的也别做了。', 'Calculator', '计算器', opened],
  ['parallel-explicit', zh, '哎，等等，先不用算了，别的也别做了。', 'Calculator', '计算器', opened],
  ['behind', zh, '哎，等等，先不用算了，别的也别做了。', 'Calculator', '计算器', opened],
  ['opened-textedit', '请打开文本编辑', '，等等，先别打开了。', 'TextEdit', '文本编辑', '文本编辑已经打开了。我就停在这里。'],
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
  it('retries the exact app stop tuple once before a single silent caption', async () => {
    grant('Calculator');
    h.launch = name => ({ success: true, output: name });
    onTestFinished(() => { h.launch = null; });
    const { onEvent, ws } = await start();
    const candidateId = 'retry-stop';
    onEvent({ type: 'speech.started', candidateId });
    onEvent({ type: 'user.transcript', candidateId, text: 'Open Calculator', done: false });
    await vi.advanceTimersByTimeAsync(500);
    onEvent({ type: 'speech.stopped', candidateId, durationMs: 500 });
    onEvent({ type: 'user.transcript', candidateId, text: 'Open Calculator, actually, stop.', done: true });
    await vi.advanceTimersByTimeAsync(100);

    const work = h.logs.find(l => l.msg === 'voice early first step dispatched')?.data?.workItemId;
    const narrationId = work + ':early-stop';
    const tuple = [exact(english), narrationId, english];
    const reject = () => onEvent({ type: 'injection.rejected', narrationId, reason: 'exact_mismatch', message: 'rewrite' });
    const captions = () => ws.sent.filter(e => e.type === 'assistant.transcript');
    expect(h.upstreamInjectItem.mock.calls).toEqual([tuple]);
    reject();
    await vi.advanceTimersByTimeAsync(VOICE_NARRATION_RETRY_BASE_MS);
    expect(h.upstreamInjectItem.mock.calls).toEqual([tuple, tuple]);
    expect(captions()).toEqual([]);
    reject();
    await vi.advanceTimersByTimeAsync(VOICE_NARRATION_PLAYBACK_ACK_TIMEOUT_MS * 2);
    expect(h.upstreamInjectItem.mock.calls).toEqual([tuple, tuple]);
    expect(captions()).toEqual([{ type: 'assistant.transcript', text: english, done: true }]);
    expect(h.toolCalls).toHaveLength(1);
  });

  it('misheard final after TextEdit returns confirmed open to XML cancel', async () => {
    grant('TextEdit');
    const windows = ['Finder'];
    h.launch = name => {
      windows.push(name);
      return { success: true, output: name };
    };
    onTestFinished(() => { h.launch = null; });
    const { onEvent, onToolCall } = await start();
    const candidateId = 'misheard';
    const responseId = 'misheard-response';
    onEvent({ type: 'speech.started', candidateId });
    onEvent({ type: 'user.transcript', candidateId, text: '请打开文本编辑。', done: false });
    await vi.advanceTimersByTimeAsync(500);
    onEvent({ type: 'speech.stopped', candidateId, durationMs: 500 });
    onEvent({ type: 'user.transcript', candidateId, text: '请打开文本编辑。等等，先别别打。', done: true });
    await vi.advanceTimersByTimeAsync(100);
    onEvent({ type: 'response.created', responseId });
    const result = await onToolCall({
      callId: 'xml-fallback-misheard-response-1', responseId, name: 'cancel_task', origin: 'xml_fallback', arguments: '{}',
    });
    expect(result).toBe('文本编辑已经打开了。我就停在这里。');
    expect(h.cancelIds).toEqual([]);
    expect(windows).toEqual(['Finder', 'TextEdit']);
    expect(h.toolCalls).toMatchObject([{ toolName: 'mcp__cua-driver__launch_app', params: { name: 'TextEdit' } }]);
  });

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
    const parallel = id.startsWith('parallel-');
    if (parallel) {
      await onToolCall({
        callId: 'work-report', name: 'delegate_task', origin: 'function_call',
        arguments: JSON.stringify({
          title: '写周报', short_name: '写周报', lane_key: 'weekly', submission_key: 'weekly', prompt: '写周报',
        }),
      });
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
      h.upstreamRespond.mockClear();
    }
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
    if (id === 'opened-textedit') {
      expect(before).not.toContain(app);
      expect(atCorrection).toEqual(['Finder', app]);
      expect(receipts.some(r => r.taskId === work && r.event.type === 'tool_call_end'
        && r.event.data.success === true)).toBe(true);
    }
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
    const tools = () => h.logs.filter(l => l.msg === 'voice tool output').map(l => l.data?.name);
    const openedCheck = id === 'behind' || id === 'opened-textedit';
    if (openedCheck) {
      console.info(JSON.stringify({ id, tools: tools(), stops: h.cancelIds, relay, windows }));
      expect(tools()).toEqual([]);
      expect(h.cancelIds).toEqual([]);
      expect(relay).toEqual([[exact(expected), work + ':early-stop', expected]]);
      expect(relay[0][0]).not.toContain('不打开了');
    }
    if (parallel) {
      const report = h.startBackgroundTask.mock.calls[0][0];
      expect(report).not.toBe(work);
      expect(workItems).toContainEqual(expect.objectContaining({ id: report, shortName: '写周报', status: 'running' }));
      expect(workItems).toContainEqual(expect.objectContaining({ id: work, status: 'done' }));
      expect(h.upstreamRespond).toHaveBeenCalledTimes(1);
      expect(h.cancelIds).toEqual([]);
      expect(tools()).toEqual(['delegate_task']);
      onEvent({ type: 'response.created', responseId });
      const cancel = (response: string) => onToolCall({
        callId: 'cancel-' + response, responseId: response, name: 'cancel_task', origin: 'function_call', arguments: '{}',
      });
      const explicit = id === 'parallel-explicit';
      const reply = id === 'parallel-implicit' ? await cancel(responseId) : undefined;
      onEvent({ type: 'response.done', responseId });
      expect(relay).toEqual([[exact(opened), work + ':early-stop', opened]]);
      playback(relay[0][1]);
      expect(h.logs.some(l => l.msg === 'narration delivery confirmed'
        && l.data?.workItemId === work + ':early-stop' && l.data.reason === 'playback')).toBe(true);
      if (explicit || id === 'parallel-next') {
        const stop = 'stop-report';
        onEvent({ type: 'speech.started', candidateId: stop });
        onEvent({ type: 'speech.stopped', candidateId: stop, durationMs: 900 });
        onEvent({ type: 'user.transcript', candidateId: stop, itemId: 'new-stop',
          text: explicit ? '请停止一号任务写周报' : '请停下来。', done: true });
        await vi.advanceTimersByTimeAsync(200);
      }
      if (!explicit) {
        // Even a delayed call belongs to the correction, not a newer final transcript.
        const result = reply ?? await cancel(responseId);
        console.info(JSON.stringify({ id, work, report, result, stops: h.cancelIds, relay, windows }));
        expect(h.cancelIds).toEqual([]);
        expect(result).toBe(opened);
        if (id === 'parallel-next') {
          onEvent({ type: 'response.created', responseId: 'next' });
          expect(await cancel('next')).toContain('正在让');
        }
      }
      const stops = h.logs.filter(l => l.msg === 'stop requested').map(l => l.data?.workItemId);
      console.info(JSON.stringify({ id, work, report, stops, cancelIds: h.cancelIds, tools: tools(), relay, windows }));
      expect(stops).toEqual(id === 'parallel-implicit' ? [] : [report]);
      expect(h.cancelIds).toEqual(stops);
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
      expect(h.toolCalls).toMatchObject([{ toolName: 'mcp__cua-driver__launch_app', params: { name: app } }]);
      expect(windows).toEqual(['Finder', app]);
      expect(windows).toEqual(atCorrection);
      expect(relay).toEqual([[exact(opened), work + ':early-stop', opened]]);
      return;
    }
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
    if (openedCheck) expect(atCorrection).toEqual(windows);
    if (!expected) return expect(relay).toEqual([]);
    expect(relay).toEqual([[exact(expected), work + ':early-stop', expected]]);
    expect(confirmed?.data).toMatchObject({ workItemId: ack?.narrationId, reason: 'playback' });
    expect(late).toBe(expected);
  });

  // A host narration's response.created acknowledges the host's own request. It must leave the
  // origin queued for the caller's unacknowledged reply alone, or that reply's tool call is
  // judged against whatever the caller said last.
  it.each([
    ['A ordinary narration', 'ordinary'],
    ['B early-stop line while nobody is speaking', 'silent'],
    ['C early-stop line while the caller is speaking', 'talking'],
    ['D no narration in between', 'none'],
  ] as const)('keeps the origin of a pending reply: %s', async (label, mode) => {
    const stopLine = mode === 'silent' || mode === 'talking';
    if (stopLine) grant('Calculator');
    h.launch = name => ({ success: true, output: name });
    onTestFinished(() => { h.launch = null; });
    const { onEvent, onToolCall, ws } = await start();
    const say = async (candidateId: string, text: string) => {
      onEvent({ type: 'speech.started', candidateId });
      onEvent({ type: 'speech.stopped', candidateId, durationMs: 900 });
      onEvent({ type: 'user.transcript', candidateId, itemId: 'item-' + candidateId, text, done: true });
      await vi.advanceTimersByTimeAsync(100);
    };
    const created = (responseId: string, narrationId?: string) =>
      onEvent({ type: 'response.created', responseId, ...(narrationId ? { narrationId } : {}) });
    const delegate = (responseId: string, title: string) => onToolCall({
      callId: 'call-' + responseId, responseId, name: 'delegate_task', origin: 'function_call',
      arguments: JSON.stringify({ title, short_name: title, lane_key: responseId, submission_key: responseId, prompt: title }),
    });
    const heldCalls = () => h.logs.filter(l => l.msg === 'voice reception held ambiguous task tool call').map(l => l.data?.ambiguity);
    const half = '帮我新建一个文档，文件名叫';
    const whole = '帮我把周报整理成三点。';

    // The reply to a half sentence is requested; the upstream has not acknowledged it yet.
    await say('half', half);
    expect(h.upstreamRespond).toHaveBeenCalledTimes(1);
    let narrationId: string | undefined;
    if (stopLine) {
      // The caller goes on, names an app and takes it back: the latest sentence moves, no reply is requested.
      onEvent({ type: 'speech.started', candidateId: 'stop' });
      onEvent({ type: 'user.transcript', candidateId: 'stop', itemId: 'item-stop', text: 'Open Calculator', done: false });
      await vi.advanceTimersByTimeAsync(500);
      onEvent({ type: 'speech.stopped', candidateId: 'stop', durationMs: 500 });
      if (mode === 'talking') onEvent({ type: 'speech.started', candidateId: 'more' });
      onEvent({ type: 'user.transcript', candidateId: 'stop', itemId: 'item-stop', text: 'Open Calculator, actually, stop.', done: true });
      await vi.advanceTimersByTimeAsync(100);
      expect(h.upstreamRespond).toHaveBeenCalledTimes(1);
      expect(h.upstreamInjectItem.mock.calls).toEqual([[exact(english), expect.stringMatching(/:early-stop$/), english]]);
      narrationId = h.upstreamInjectItem.mock.calls[0][1];
      // The transport reports a held line as an active response until it is resolved.
      h.upstreamResponding = mode === 'talking';
      created('narration', narrationId);
    } else {
      if (mode === 'ordinary') created('narration', 'voice-work-weekly-report');
      // The caller's next two sentences land before the first reply is acknowledged.
      await say('whole', whole);
      await say('tail', '再建一个表格，名字叫');
      expect(h.upstreamRespond).toHaveBeenCalledTimes(3);
    }

    created('reply');
    if (mode === 'none') created('reply');
    const first = await delegate('reply', '新建文档');
    const afterFirst = { held: heldCalls(), dispatched: h.startBackgroundTask.mock.calls.length };
    console.info(JSON.stringify({ label, reply: 'reply', result: first, ...afterFirst }));
    expect(afterFirst).toEqual({ held: ['incomplete_tail'], dispatched: 0 });
    expect(first).toContain('尚未派发');

    if (!stopLine) {
      created('reply-2');
      const second = await delegate('reply-2', '整理周报');
      created('reply-3');
      const third = await delegate('reply-3', '新建表格');
      const after = { held: heldCalls(), dispatched: h.startBackgroundTask.mock.calls.length };
      console.info(JSON.stringify({ label, results: [second, third], ...after }));
      expect(after).toEqual({ held: ['incomplete_tail', 'incomplete_tail'], dispatched: 1 });
      expect(third).toContain('尚未派发');
    }
    if (mode === 'talking') {
      // Requested under an open VAD: the line stays held and, with no verdict by the deadline, is only shown.
      const captions = () => ws.sent.filter(e => e.type === 'assistant.transcript');
      await vi.advanceTimersByTimeAsync(VOICE_FALSE_INTERRUPTION_MAX_HOLD_MS - 200);
      expect(captions()).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      onEvent({ type: 'injection.rejected', narrationId, reason: 'exact_interrupted', message: 'exact_interrupted' });
      expect(captions()).toEqual([{ type: 'assistant.transcript', text: english, done: true }]);
      expect(h.logs.filter(l => l.msg === 'narration dropped').map(l => l.data?.reason)).toEqual(['exact_speech_withheld']);
    }
  });
}
