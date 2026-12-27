import { describe, expect, it, vi, type Mock } from 'vitest';
import type { PermissionAskResult } from '../../src/shared/contract';
import type { VoiceEvent, VoiceTransport } from '../../src/shared/contract/voice';
import type { ToolExecutionResult } from '../../src/host/tools/types';
import {
  assertAllowedBoundedEarlyToolCall as boundary, earlyLaunchTarget,
} from '../../src/host/services/voice/voiceEarlyFirstStepPolicy';

interface Harness {
  logs: Array<{ msg: string; data?: Record<string, unknown> }>;
  toolCalls: Array<{ toolName: string; params: Record<string, unknown>; startedAt: number; endedAt: number }>;
  permissionRequests: Array<{ tool: string }>;
  pendingPermissionResolvers: Array<(result: PermissionAskResult) => void>;
  permissionBehavior: 'allow' | 'deny' | 'pending';
  launch: null | ((name: string) => ToolExecutionResult);
  frontFails: boolean;
  cuaLaunchRegistered: boolean;
  listApps: Mock;
  speakerVerdicts: Map<string, 'match' | 'mismatch' | 'unknown'>;
  spans: Array<{ attributes: Record<string, unknown> }>;
  startBackgroundTask: Mock;
  upstreamInjectItem: Mock;
}

const launch = 'mcp__cua-driver__launch_app';
const front = 'mcp__cua-driver__bring_to_front';
const p2 = '打开计算器，放到最前面';
const ordinary = '打开计算器';
const english = 'Open Calculator and bring it to the front';
const dispatch = 'voice early first step dispatched';
const settled = 'voice early first step focus settled';
const foreground = { focus: 'foreground', focusReason: 'explicit_request' };
const kept = { focus: 'kept', focusReason: 'not_requested' };
const params = { pid: 417, window_id: 12 };
const candidateId = 'foreground-turn';

export function registerEarlyForegroundCases(h: Harness, startCall: () => Promise<{
  ws: { sent: VoiceEvent[] };
  onEvent: (event: VoiceEvent) => void;
  onToolCall: NonNullable<Parameters<VoiceTransport['connect']>[0]['onToolCall']>;
}>, grant: () => void, end: () => Promise<void>) {
  const log = (msg: string) => h.logs.filter(row => row.msg === msg).map(row => row.data);
  const calls = () => h.toolCalls.map(({ toolName, params }) => ({ toolName, params }));
  const tick = (ms = 250) => vi.advanceTimersByTimeAsync(ms);
  async function begin(text: string) {
    const { ws, onEvent, onToolCall } = await startCall();
    const caption = (value: string, done = false) => onEvent({ type: 'user.transcript', candidateId, text: value, done });
    const stop = () => onEvent({ type: 'speech.stopped', candidateId, durationMs: 800 });
    const delegate = (prompt: string) => onToolCall({
      callId: 'delegate-front', name: 'delegate_task', origin: 'function_call',
      arguments: JSON.stringify({
        title: 'Open Calculator', short_name: '打开计算', lane_key: 'calc', submission_key: 'calc', prompt,
      }),
    });
    onEvent({ type: 'speech.started', candidateId });
    caption(text);
    return { caption, stop, delegate, ws };
  }

  describe('early foreground', () => {
    it.each([
      ['P1', '把计算器放到最前面'], ['P2', p2], ['P3', '打开计算器并放到最前面'],
      ['P4', '把计算器切到最前面'], ['P5', '切到计算器'], ['EN1', 'Bring Calculator to the front'],
      ['EN2', english], ['EN3', 'Open Calculator in the foreground'], ['put', 'Put Calculator on top'],
      ['move', 'Move Calculator to the foreground'], ['switch', 'Switch Calculator to the front'],
    ])('%s launches then fronts before speech stops with one session grant', async (id, text) => {
      grant();
      const { caption, stop, ws, delegate } = await begin(text);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
      expect(h.toolCalls[0].endedAt).toBeLessThanOrEqual(h.toolCalls[1].startedAt);
      expect(h.toolCalls[1].endedAt).toBeLessThan(Date.now());
      expect(h.listApps).toHaveBeenCalledWith(expect.any(String), 'cua-driver', 'list_apps', {}, expect.anything());
      expect(h.permissionRequests).toHaveLength(0);
      expect(log(dispatch)).toMatchObject([foreground]);
      expect(log(settled)).toMatchObject([{ ...foreground, outcome: 'fronted' }]);
      expect(JSON.stringify([...log(dispatch), ...log(settled)])).not.toMatch(/计算器|Calculator/i);
      if (process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ id, calls: h.toolCalls, speechStoppedAt: Date.now(), dispatch: log(dispatch), settled: log(settled) }) + '\n');
      }
      stop();
      caption(text, true);
      await tick();
      expect(h.spans.filter(s => s.attributes['voice_work.phase'] === 'first_cua_action')).toHaveLength(1);
      expect(new Set(ws.sent.flatMap(e => e.type === 'work.upsert' ? [e.item.id] : [])).size).toBe(1);
      expect(h.upstreamInjectItem).not.toHaveBeenCalled();
      expect(await delegate(text)).toContain('already open');
      expect(h.startBackgroundTask).not.toHaveBeenCalled();
      expect(calls()).toHaveLength(2);
    });

    it.each(['later caption', 'final caption', 'during launch'])('P2 split at %s fronts once', async phase => {
      grant();
      const { caption, stop } = await begin(ordinary);
      await tick(phase === 'during launch' ? 40 : 120);
      expect(calls()).toHaveLength(phase === 'during launch' ? 0 : 1);
      expect(log(dispatch)).toMatchObject([kept]);
      if (phase === 'final caption') stop();
      caption(p2, phase === 'final caption');
      if (phase !== 'final caption') caption(p2 + '，我想算这个月的支出');
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
      expect(log(settled)).toMatchObject([{ ...foreground, outcome: 'fronted' }]);
      if (process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ phase, calls: h.toolCalls, dispatch: log(dispatch), settled: log(settled) }) + '\n');
      }
      if (phase !== 'final caption') {
        expect(h.toolCalls[1].endedAt).toBeLessThan(Date.now());
        stop();
      }
    });

    it.each([
      ['Open Calculator', ' in the foreground'],
      [ordinary, '并放到最前面'],
    ])('keeps the original target across growing captions for %s%s', async (prefix, suffix) => {
      grant();
      const { caption } = await begin(prefix);
      await tick(120);
      let text = prefix;
      for (const word of suffix.match(/ [a-z]+|./g) ?? []) {
        text += word;
        caption(text);
      }
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
    });

    it.each([ordinary, 'Open Calculator', "Open Calculator, don't bring it to the front", '打开计算器，不要放到最前面',
      '打开计算器我想把备忘录放到最前面', 'Open Calculator for a report and bring it to the front',
      'Open Calculator and bring Notes to the front', 'Open Calculator to check the foreground color',
    ])('P6 or no explicit same-app request keeps focus for %s', async text => {
      grant();
      const { caption, stop } = await begin(text);
      await tick();
      stop();
      caption(text, true);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }]);
      expect(log(dispatch)).toMatchObject([kept]);
      if (text === ordinary && process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ id: 'P6', calls: h.toolCalls, dispatch: log(dispatch) }) + '\n');
      }
    });

    it.each(['whole', 'extended'])('retains the spending exclusion without cancelling activation (%s)', async mode => {
      grant();
      const first = '把计算器放到最前面';
      const text = first + '，算一下这月开销，不要把房租算进去';
      const { caption, stop, delegate } = await begin(mode === 'whole' ? text : first);
      await tick(40);
      if (mode === 'extended') caption(text);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
      expect(h.toolCalls[0].endedAt).toBeLessThanOrEqual(h.toolCalls[1].startedAt);
      const speechStoppedAt = Date.now();
      expect(h.toolCalls[1].endedAt).toBeLessThan(speechStoppedAt);
      stop();
      caption(text, true);
      const result = await delegate(text);
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
      const prompt = h.startBackgroundTask.mock.calls[0][2];
      expect(prompt).toContain('算一下这月开销，不要把房租算进去');
      expect(log(settled)).toMatchObject([{ ...foreground, outcome: 'fronted' }]);
      if (process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ mode, calls: h.toolCalls, speechStoppedAt, dispatch: log(dispatch), settled: log(settled), result, prompt }) + '\n');
      }
    });

    it.each([
      ['把计算器放到最前面', '，先不要前置了'],
      [p2, '，不要把它放到前台'],
      [english, ", don't bring it to the front"],
    ])('cancels a withdrawn activation during launch for %s%s', async (prefix, withdrawal) => {
      grant();
      const { caption } = await begin(prefix);
      await tick(40);
      caption(prefix + withdrawal);
      await tick();
      expect(calls().filter(c => c.toolName === front)).toHaveLength(0);
      expect(log(settled)).toMatchObject([{ outcome: 'cancelled' }]);
      if (process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ withdrawal, calls: h.toolCalls, dispatch: log(dispatch), settled: log(settled) }) + '\n');
      }
    });

    it.each([
      ['Open Calculator', ' for me and bring it to the front'],
      ['Open Calculator', ' please and bring it to the front'],
      [ordinary, '帮我放到最前面'],
      [ordinary, '把它放到最前面'],
    ])('keeps polite app boundaries in %s%s', async (prefix, suffix) => {
      grant();
      const { caption, stop, delegate } = await begin(prefix);
      await tick(120);
      const text = prefix + suffix;
      caption(text);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
      stop();
      caption(text, true);
      expect(await delegate(text)).toContain('already open');
      expect(h.startBackgroundTask).not.toHaveBeenCalled();
    });

    it.each(['whole', 'extended'])('retains focus when 分别 describes later work (%s)', async mode => {
      grant();
      const command = '把计算器放到最前面';
      const text = command + '，我要分别算一下房租和水电费';
      const { caption, stop, delegate } = await begin(mode === 'whole' ? text : command);
      await tick(40);
      if (mode === 'extended') caption(text);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
      expect(h.toolCalls[1].endedAt).toBeLessThan(Date.now());
      stop();
      caption(text, true);
      await delegate(text);
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
    });

    it('keeps the first instruction when another open is appended', async () => {
      grant();
      const { caption, delegate } = await begin(p2);
      await tick(40);
      const text = p2 + '，然后打开备忘录';
      caption(text);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
      await delegate(text);
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
    });

    it('keeps an unfinished foreground suffix through the next caption', async () => {
      grant();
      const { caption } = await begin(ordinary);
      await tick(120);
      for (const suffix of ['放', '放到', '放到最', '放到最前', '放到最前面']) caption(ordinary + suffix);
      await tick();
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }, { toolName: front, params }]);
    });

    it.each([ordinary, 'Open Calculator'])('defers activating legacy fallback for %s and preserves the full request', async text => {
      grant();
      h.cuaLaunchRegistered = false;
      const { caption, stop, delegate } = await begin(text);
      await tick();
      stop();
      caption(text, true);
      await tick();
      expect(calls()).toEqual([]);
      expect(log('voice early first step deferred')).toMatchObject([{ ...kept, reason: 'legacy_open_activates' }]);
      expect(log(dispatch)).toHaveLength(0);
      if (process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ legacy: 'ordinary', calls: calls(), deferred: log('voice early first step deferred') }) + '\n');
      }
      await delegate(text);
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
    });

    it('can activate the legacy fallback once when the next caption explicitly requests it', async () => {
      grant();
      h.cuaLaunchRegistered = false;
      const { caption } = await begin(ordinary);
      await tick();
      expect(calls()).toEqual([]);
      caption(p2);
      await tick();
      expect(calls()).toEqual([{ toolName: 'computer_use', params: { action: 'open_application', targetApp: 'Calculator' } }]);
      expect(log(dispatch)).toMatchObject([{ focus: 'foreground', focusReason: 'legacy_open_activates' }]);
    });

    it('withdraws an activating fallback before permission resolves', async () => {
      h.cuaLaunchRegistered = false;
      h.permissionBehavior = 'pending';
      const { caption } = await begin(english);
      await tick();
      expect(h.permissionRequests).toMatchObject([{ tool: 'computer_use' }]);
      caption("Open Calculator, don't bring it to the front");
      h.pendingPermissionResolvers.shift()?.({ approved: true, approvalSource: 'user' });
      await tick();
      expect(calls()).toEqual([]);
    });

    it('legacy open activates without another action', async () => {
      grant();
      h.cuaLaunchRegistered = false;
      await begin(p2);
      await tick();
      expect(calls()).toEqual([{ toolName: 'computer_use', params: { action: 'open_application', targetApp: 'Calculator' } }]);
      expect(log(dispatch)).toMatchObject([{ focus: 'foreground', focusReason: 'legacy_open_activates' }]);
      if (process.env.VOICE_FOCUS_TRACE) {
        process.stdout.write(JSON.stringify({ legacy: 'explicit', calls: calls(), dispatch: log(dispatch), settled: log(settled) }) + '\n');
      }
    });

    it.each(['stop during launch', 'stop after launch', 'replacement', 'speaker mismatch', 'call end', 'withdrawal'])(
      'cancels on %s', async reason => {
        grant();
        const during = ['stop during launch', 'call end', 'withdrawal'].includes(reason);
        const { caption } = await begin(during ? english : 'Open Calculator');
        await tick(during ? 40 : 120);
        if (reason === 'call end') {
          const ending = end();
          await tick(2000);
          await ending;
        } else {
          if (reason === 'speaker mismatch') h.speakerVerdicts.set(candidateId, 'mismatch');
          if (reason.startsWith('stop')) caption('Open Calculator, wait, stop');
          if (reason === 'replacement') caption('Open Notes and bring it to the front');
          if (reason === 'withdrawal') caption("Open Calculator, don't bring it to the front");
          else caption(english);
        }
        await tick();
        expect(calls().filter(c => c.toolName === front)).toHaveLength(0);
        expect(log(settled)).toMatchObject([{ outcome: 'cancelled' }]);
      },
    );

    it.each(['denied', 'failed', 'no_pid', 'foreign app'])('does not front on launch %s', async failure => {
      if (failure !== 'denied') grant();
      if (failure === 'failed') h.launch = () => ({ success: false, error: 'failed' });
      if (failure === 'no_pid') h.launch = () => ({ success: true, output: 'pid 417', metadata: { mcpStructuredContent: { windows: [] } } });
      if (failure === 'foreign app') h.listApps.mockResolvedValue({
        success: true, metadata: { mcpStructuredContent: { apps: [{ name: 'Notes', pid: params.pid }] } },
      });
      await begin(p2);
      await tick();
      expect(calls().filter(c => c.toolName === front)).toHaveLength(0);
      expect(log(settled)).toMatchObject([{ outcome: failure === 'foreign app' ? 'failed' : failure }]);
    });

    it('uses just the receipt pid when the launch has no window yet', async () => {
      grant();
      h.launch = () => ({ success: true, metadata: { mcpStructuredContent: { pid: 417, windows: [] } } });
      await begin(p2);
      await tick();
      expect(calls()[1]).toEqual({ toolName: front, params: { pid: 417 } });
    });

    it.each(['denied', 'failed', 'stop'])('allow-once asks again and handles front %s', async outcome => {
      h.permissionBehavior = 'pending';
      const { caption, stop, delegate } = await begin(english);
      await tick();
      expect(h.permissionRequests).toMatchObject([{ tool: launch }]);
      h.pendingPermissionResolvers.shift()?.({ approved: true, approvalSource: 'user' });
      await tick();
      expect(h.permissionRequests).toMatchObject([{ tool: launch }, { tool: front }]);
      expect(calls()).toEqual([{ toolName: launch, params: { name: 'Calculator' } }]);
      if (outcome === 'stop') caption(english + ', wait, stop');
      h.frontFails = outcome === 'failed';
      h.pendingPermissionResolvers.shift()?.(outcome === 'denied'
        ? { approved: false, denialSource: 'user' }
        : { approved: true, approvalSource: 'user' });
      await tick();
      expect(calls().filter(c => c.toolName === front)).toHaveLength(outcome === 'failed' ? 1 : 0);
      expect(log(settled)).toMatchObject([{ outcome: outcome === 'stop' ? 'cancelled' : outcome }]);
      if (outcome === 'stop') return;
      stop();
      caption(english, true);
      expect(await delegate(english)).not.toContain('already open');
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(h.startBackgroundTask.mock.calls[0][4])).toContain('The app is not in front');
    });

    it('keeps substantive follow-on work after a successful front', async () => {
      grant();
      const { delegate } = await begin(english);
      await tick();
      await delegate(english + ' and calculate the total');
      expect(h.startBackgroundTask).toHaveBeenCalledTimes(1);
    });

    it('rejects foreign pid, changed window, extra keys and click even with a receipt', () => {
      const action = { kind: 'open_application', targetApp: 'Calculator' } as const;
      const target = earlyLaunchTarget(action, { success: true, metadata: { executionStarted: true, mcpStructuredContent: params } });
      expect(boundary(front, params, undefined, target).ok).toBe(true);
      expect(boundary(front, { ...params, pid: 418 }, undefined, target).ok).toBe(false);
      expect(boundary(front, { ...params, window_id: 13 }, undefined, target).ok).toBe(false);
      expect(boundary(front, { pid: 417 }, undefined, target).ok).toBe(false);
      expect(boundary(front, { ...params, name: 'Calculator' }, undefined, target).ok).toBe(false);
      expect(boundary('mcp__cua-driver__click', params, undefined, target).ok).toBe(false);
      expect(boundary(front, params).ok).toBe(false);
      for (const pid of [0, -1, 1.5, '417']) {
        expect(earlyLaunchTarget(action, { success: true, metadata: { executionStarted: true, mcpStructuredContent: { pid } } })).toBeUndefined();
      }
    });
  });
}
