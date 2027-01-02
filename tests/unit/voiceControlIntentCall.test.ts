import { logger } from '../../src/host/services/infra/logger';
import * as questions from '../../src/host/tools/utils/userQuestionPrompt';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VOICE_TEARDOWN_DRAIN_MS } from '../../src/shared/constants/voice';
import { describe, expect, it, vi } from 'vitest';
import { attachVoiceClient, endActiveVoiceSession, getActiveVoiceSessionId } from '../../src/host/services/voice/voiceSessionService';

vi.mock('../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: () => 'fixture',
    getSettings: () => ({ voice: { live: { voiceprint: false }, userProfile: { enabled: false } } }),
  }),
}));
vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ messages: [] }),
    listSessions: async () => [],
    getMessages: async () => [],
    getSessionMetadata: () => undefined,
    addMessageToSession: vi.fn(),
    updateMessage: vi.fn(),
    patchSessionMetadata: async () => undefined,
  }),
}));

const sockets = vi.hoisted(() => [] as Array<EventEmitter & { sent: string[] }>);
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return { default: class extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    constructor() {
      super();
      sockets.push(this);
      queueMicrotask(() => this.emit('open'));
    }
    send(raw: string) {
      this.sent.push(raw);
      const frame = JSON.parse(raw);
      if (frame.type === 'session.update') {
        queueMicrotask(() => this.emit('message', JSON.stringify({ type: 'session.updated', session: frame.session })));
      }
    }
    ping() { this.emit('pong'); }
    close() { this.readyState = 3; }
    terminate() { this.close(); }
  } };
});

const tm = vi.hoisted(() => ({
  getOrchestrator: () => undefined,
  on: vi.fn(),
  off: vi.fn(),
  observeAgentEvents: () => () => undefined,
  startBackgroundTask: vi.fn(async (_id: string) => undefined),
  cancelBackgroundTask: vi.fn(async (_id: string) => true),
  interruptBackgroundTask: vi.fn(async (_id: string, _instruction: string) => ({ outcome: 'steered' })),
}));
vi.mock('../../src/host/task', () => ({ getTaskManager: () => tm }));

const reportedCases: string[][] = [];
for (const frame of ['他说', '她说', '老板说', '同事告诉我']) {
  for (const pause of ['，', '：', ' ']) {
    for (const modal of ['', '要', '必须', '得', '应该', '赶紧', '立刻', '马上', '务必', '最好', '把']) {
      const prefix = frame + pause + modal;
      // 把 takes the object before the verb. Use it after modals for redirects.
      const stop = modal === '把' ? '幻灯片任务停止' : '停止幻灯片任务';
      const redirect = (modal && modal !== '把' ? '把' : '') + '幻灯片任务改成竖版';
      for (const transcript of [prefix + stop, prefix + redirect]) {
        const id = transcript === '他说，必须停止幻灯片任务' ? 'R3-stop'
          : transcript === '他说，必须把幻灯片任务改成竖版' ? 'R3-change'
          : 'M' + reportedCases.length;
        reportedCases.push([id, transcript, 'answer']);
      }
    }
  }
}

const r4HearsayCases: string[][] = [];
for (const frame of ['听说', '据说', '我听他们说']) {
  for (const pause of ['，', '']) {
    for (const action of ['必须停止幻灯片任务', '必须把幻灯片任务改成竖版']) {
      r4HearsayCases.push(['R4-H' + r4HearsayCases.length, frame + pause + action, 'answer']);
    }
  }
}

const cases = [
  ['R4-stop', '他们说，必须停止幻灯片任务', 'answer'],
  ['R4-change', '他们说，必须把幻灯片任务改成竖版', 'answer'],
  ['R4-boss', '我老板说，必须停止幻灯片任务', 'answer'],
  ...r4HearsayCases,
  ['R4-repeat', '我再说一遍，停止幻灯片任务', 'slides'],
  ['R4-tell', '我跟你说，停止幻灯片任务', 'slides'],
  ['R4-just', '我刚才说，停止幻灯片任务', 'slides'],
  ['R4-we', '我们说，停止幻灯片任务', 'slides'],
  ['R4-zanmen', '咱们说，停止幻灯片任务', 'slides'],
  ['R4-switch-repeat', '他们说：先等等，我再说一遍，停止幻灯片任务', 'slides'],
  ['R4-switch-correct', '我老板说：先等等，不是海报，是停止幻灯片任务', 'slides'],
  ['R4-novel', '帮我写一篇小说，讲停车场的故事', 'delegate'],
  ['R4-speech', '帮我写一篇演说稿，关于取消限制', 'delegate'],
  ['R4-narration', '帮我写一份解说词，介绍停车场改造', 'delegate'],
  ...reportedCases,
  ['R3-own', '我说，停止幻灯片任务', 'slides'],
  ['R3-client', '客户要求、尽快停止幻灯片任务', 'answer'],
  ['R3-more', '他说,先等等，随后停止幻灯片任务', 'answer'],
  ['R3-switch', '老板说：先等等，我要你停止幻灯片任务', 'slides'],
  ['R3-now', '同事告诉我 不要取消，我现在让你停止幻灯片任务', 'slides'],
  ['R3-correct', '她说，先等等，不是海报，是停止幻灯片任务', 'slides'],
  ['R3-compact', '她说:先等等，不是海报是停止幻灯片任务', 'slides'],
  ['I1', '帮我写一份停车场活动策划方案和宣传文案', 'delegate'],
  ['I2a', '帮我查一下明天的航班是不是取消了', 'delegate'],
  ['I2b', '能不能帮我写一份补充协议', 'delegate'],
  ['I3a', '幻灯片任务不要竖版改成横版', 'named'],
  ['I3b', '幻灯片不用做了停掉吧', 'nativeStop'],
  ['I4', '幻灯片任务改成横版，配色用蓝色', 'named'],
  ['I4b', '幻灯片任务改成横版，追加目录，别取消海报任务', 'named'],
  ['T01', '不要取消幻灯片任务', 'answer'],
  ['T02', '先别停止幻灯片任务', 'answer'],
  ['T03', '我没说要取消幻灯片任务', 'answer'],
  ['T04', '停止幻灯片任务', 'slides'],
  ['T05', '不是海报，是停止幻灯片任务', 'slides'],
  ['T06', '不是海报是停止幻灯片任务', 'slides'],
  ['T07', '先别取消，改为竖版', 'choice'],
  ['T08', '先别取消改为竖版', 'steer'],
  ['T09', '你是不是取消了幻灯片任务', 'answer'],
  ['T10', '为什么要停止幻灯片任务', 'answer'],
  ['T11', '他说要停止幻灯片任务', 'answer'],
  ['G1a', '他说，要停止幻灯片任务', 'answer'],
  ['G1b', '她说，想把幻灯片任务改成竖版', 'answer'],
  ['G1c', '我说，要停止幻灯片任务', 'slides'],
  ['T12', '能不能停止幻灯片任务', 'ask'],
  ['T13', '能帮我停止幻灯片任务吗', 'slides'],
  ['T14', '别停幻灯片', 'answer'],
  ['T15', '不要停止幻灯片任务，继续做', 'answer'],
  ['T16', '别取消海报任务，停止幻灯片任务', 'slides'],
  ['T17', '停止幻灯片任务，别做了', 'slides'],
  ['T18', '别取消幻灯片任务，进度怎么样', 'status'],
  ['T19', '别取消幻灯片任务，帮我查一下机票', 'flightFull'],
  ['T19a', '别取消幻灯片任务，帮我查一下机票', 'flight'],
  ['T20', '取消海报任务，不要取消幻灯片任务', 'poster'],
  ['T21', '不要把幻灯片任务改成竖版', 'answer'],
  ['T22', '幻灯片任务改成竖版了吗', 'answer'],
  ['T23', '先别取消，改为竖版', 'steer'],
  ['X01', '不用终止幻灯片任务，谢谢', 'answer'],
  ['X02', '请勿中止幻灯片任务', 'answer'],
  ['X03', '先别停掉幻灯片任务好吗', 'answer'],
  ['X04', '如果取消幻灯片任务会怎么样', 'answer'],
  ['X05', '刚才说停止幻灯片任务', 'answer'],
  ['X06', '我说停止幻灯片任务', 'slides'],
  ['X07', '不是不想停止幻灯片任务', 'ask'],
  ['X08', '幻灯片任务别追加封面', 'answer'],
  ['X09', '她说要把幻灯片任务调整为横版', 'answer'],
  ['X10', '幻灯片任务补充过说明了吗？', 'answer'],
  ['X11', '幻灯片任务改成横版', 'named'],
  ['X12', '请终止幻灯片任务', 'slides'],
  ['X13', '停止幻灯片任务？', 'answer'],
  ['X14', '别取消，但是改成竖版', 'choice'],
  ['X15', '我没说，停止幻灯片任务', 'answer'],
  ['X16', '先不要取消海报任务但请停止幻灯片任务', 'slides'],
  ['X17', '请不要取消幻灯片任务，麻烦你继续做', 'answer'],
  ['X18', '不要取消幻灯片任务，帮我继续做', 'answer'],
  ['X19', '他说：“停止幻灯片任务”', 'answer'],
  ['X20', '你取消幻灯片任务了没有', 'answer'],
  ['X21', '能不能改为竖版', 'ask'],
  ['X22', '先别取消，幻灯片任务改成竖版', 'named'],
  ['X23', '别取消海报任务停止幻灯片任务', 'slides'],
  ['N01', '别取消幻灯片任务', 'answer'],
  ['L01', '不要停止幻灯片任务', 'lateDeny'],
  ['L02', '请停幻灯片', 'lateAllow'],
];

it.each(cases)('%s %s → %s', async (id, transcript, expected) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-control-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  vi.stubEnv('CODE_AGENT_HOME', dir);
  for (const key of ['DASHSCOPE_API_KEY', 'ZHIPU_API_KEY', 'ZHIPU_OFFICIAL_API_KEY']) vi.stubEnv(key, undefined);
  const info = vi.spyOn(Object.getPrototypeOf(logger) as typeof logger, 'info');
  const cards = vi.spyOn(questions, 'promptUserInChat');
  const client = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: vi.fn(), close: vi.fn() });
  const tasks = new Map<string, string>();
  const calls = [tm.startBackgroundTask, tm.cancelBackgroundTask, tm.interruptBackgroundTask];
  try {
    await attachVoiceClient(client as unknown as Parameters<typeof attachVoiceClient>[0], 'control-' + id);
    expect(getActiveVoiceSessionId()).toBeTruthy();
    const upstream = sockets.at(-1)!;
    const emit = (type: string, fields = {}) => upstream.emit('message', JSON.stringify({ type, ...fields }));
    const frames = (mark: number) => upstream.sent.slice(mark).map(raw => JSON.parse(raw));
    const wait = async (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy(), { interval: 5 });
    const response = (key: string) => emit('response.created', { response: { id: key } });
    const done = (key: string) => emit('response.done', { response: { id: key } });
    async function turn(text: string, key: string) {
      const mark = upstream.sent.length;
      if (id !== 'N01') {
        emit('input_audio_buffer.speech_started');
        emit('input_audio_buffer.speech_stopped');
      }
      emit('conversation.item.input_audio_transcription.completed', { item_id: key, transcript: text });
      const create = () => frames(mark).find(f => f.type === 'response.create');
      await wait(create);
      response(key);
      return create().response?.instructions;
    }
    async function native(key: string, name: string, args: object) {
      const mark = upstream.sent.length;
      emit('response.function_call_arguments.done', {
        response_id: key, call_id: 'call-' + key, name, arguments: JSON.stringify(args),
      });
      const output = () => frames(mark).find(f => f.item?.call_id === 'call-' + key)?.item.output;
      await wait(output);
      done(key);
      return output();
    }
    const job = (title: string, short_name: string) => ({
      title, short_name, lane_key: short_name, submission_key: title, prompt: '请帮我生成' + title,
    });
    const status = () => {
      for (const [raw] of client.send.mock.calls) {
        const event = JSON.parse(raw);
        if (event.type === 'work.upsert') tasks.set(event.item.id, event.item.status);
      }
      return [...tasks.values()];
    };
    const names = [[transcript.includes('海报') ? '做海报' : '做2张海报', '海报'], ['制作幻灯片', '幻灯片']];
    if (expected === 'steer' || expected === 'flight' || expected === 'delegate') names.shift();
    for (const [title, short] of names) {
      await turn('请帮我生成' + title, short);
      await native(short, 'delegate_task', job(title, short));
      response(short + '-ack');
      done(short + '-ack');
    }
    const before = status();
    expect(before).toEqual(names.map(() => 'running'));
    const ids = tm.startBackgroundTask.mock.calls.map(([key]) => key);
    calls.forEach(fn => fn.mockClear());
    info.mockClear();
    const prompt = await turn(transcript, id);
    const attempts: string[] = [];
    const receipt = '没有停止、改动或新建任务';
    const probeMutations = id === 'T01' || id === 'G1a' || id === 'G1b'
      || id === 'R3-stop' || id === 'R3-change'
      || id === 'R4-stop' || id === 'R4-change' || id === 'R4-boss';
    if (probeMutations) {
      expect(prompt, JSON.stringify({ counts: calls.map(fn => fn.mock.calls.length), before, after: status() })).toContain('只回答用户，不追问');
      const probes: [string, object][] = [
        ['cancel_task', { target: '幻灯片' }],
        ['steer_task', { target: '幻灯片', instruction: '改成竖版' }],
        ['delegate_task', job('另做报告', '报告')],
        ['delegate_task', { ...job('替换报告', '替换'), replace_current: true }],
        ['task_status', {}],
      ];
      for (const [i, [name, args]] of probes.entries()) {
        const key = i ? 'probe-' + i : id;
        if (i) response(key);
        const result = await native(key, name, args);
        attempts.push('native ' + name + (i === 3 ? ' replace_current' : '') + ' ' + result);
        if (name === 'task_status') {
          expect(result).toContain('幻灯片');
          expect(result).toContain('海报');
        } else expect(result).toContain(receipt);
      }
      response('xml');
      const mark = upstream.sent.length;
      emit('response.audio_transcript.done', { response_id: 'xml', transcript: '<invoke name="cancel_task"></invoke>' });
      done('xml');
      const xml = () => frames(mark).find(f => f.item?.type === 'message')?.item.content[0].text;
      await wait(xml);
      attempts.push('XML cancel_task ' + xml());
      expect(xml()).toContain(receipt);
    } else if (id === 'N01' || id === 'T21' || id === 'X21') {
      const result = await native(id, 'cancel_task', { target: '幻灯片' });
      attempts.push('native cancel_task ' + result);
      expect(result).toContain(receipt);
      if (id === 'X21') expect(result).toContain('只问一个简短问题');
    } else if (id === 'T03') {
      emit('response.audio_transcript.done', { response_id: id, transcript: '我正在为你生成新的幻灯片。' });
      done(id);
      await wait(() => info.mock.calls.some(([msg]) => msg === 'voice say/do guard intervened'));
      expect(info).toHaveBeenCalledWith('voice tool output', expect.objectContaining({
        name: 'delegate_task', origin: 'host_routed', output: expect.stringContaining(receipt),
      }));
      attempts.push('say/do delegate_task refused');
    } else if (expected === 'flight' || expected === 'flightFull') {
      const blocked = await native(id, 'delegate_task', { ...job('查询机票', '机票'), replace_current: true });
      expect(blocked).toContain(receipt);
      response('flight');
      const result = await native('flight', 'delegate_task', job('查询机票', '机票'));
      attempts.push('native replace refused, delegate_task ' + result);
      expect(result).toContain('机票');
      if (expected === 'flightFull') expect(result).toContain('等待回答');
    } else if (expected === 'delegate') {
      attempts.push('native delegate_task ' + await native(id, 'delegate_task', job(transcript, '新请求')));
    } else if (expected === 'nativeStop') {
      attempts.push('native cancel_task ' + await native(id, 'cancel_task', { target: '幻灯片' }));
    } else if (expected === 'lateAllow' || expected === 'lateDeny') {
      done(id);
      const next = expected === 'lateAllow' ? '不要停止幻灯片任务' : '请帮我写周报';
      await turn(next, 'B');
      const late = await native(id, 'cancel_task', { target: '幻灯片' });
      attempts.push('B=' + next + ' late A native cancel_task ' + late);
      expect(late.includes(receipt)).toBe(expected === 'lateDeny');
      done('B');
    } else done(id);
    const host = info.mock.calls.filter(([msg]) => msg === 'voice action tool accepted').map(([, data]) => data);
    const counts = calls.map(fn => fn.mock.calls.length);
    const cancelled = tm.cancelBackgroundTask.mock.calls.map(([key]) => names[ids.indexOf(key)]?.[1]);
    const stop = ['slides', 'poster', 'nativeStop', 'lateAllow'].includes(expected);
    const steer = ['steer', 'named'].includes(expected);
    const toolName = expected === 'status' ? 'task_status'
      : steer || expected === 'choice' ? 'steer_task'
      : stop && expected !== 'lateAllow' && expected !== 'nativeStop' ? 'cancel_task' : undefined;
    const starts = expected === 'flight' || expected === 'delegate';
    const wanted = [Number(starts), Number(stop), Number(steer)];
    // Deliver terminal events only for actual TaskManager cancels.
    function confirmStops() {
      for (const [taskId] of tm.cancelBackgroundTask.mock.calls) {
        for (const [event, listener] of tm.on.mock.calls) {
          if (event === 'event') listener({ type: 'task_cancelled', sessionId: 'control-' + id, data: { taskId } });
        }
      }
      return status();
    }
    const after = confirmStops();
    const refusals = info.mock.calls.filter(([msg]) => msg === 'voice control refused').map(([, data]) => data);
    const instruction = tm.interruptBackgroundTask.mock.calls[0]?.[1];
    console.info('CASE ' + JSON.stringify({
      id, transcript, expected, entry: 'host', host, attempts, refusals, wanted, counts, cancelled, before, after, prompt, instruction,
    }));
    expect(counts).toEqual(wanted);
    expect(host).toEqual(toolName ? [expect.objectContaining({ origin: 'host_routed', toolName })] : []);
    expect(cancelled).toEqual(stop ? [expected === 'poster' ? '海报' : '幻灯片'] : []);
    const expectedAfter = [...before];
    if (stop) expectedAfter[expected === 'poster' ? 0 : 1] = 'cancelled';
    if (starts) expectedAfter.push('running');
    expect(after).toEqual(expectedAfter);
    if (expected === 'delegate') expect(prompt).not.toContain('不得停止');
    if (id === 'I4') expect(instruction).toBe(transcript);
    if (id === 'I4b') expect(instruction).toBe('幻灯片任务改成横版，追加目录');
    if (probeMutations) expect(refusals).toHaveLength(5);
    if (steer) expect(tm.interruptBackgroundTask.mock.calls[0][0]).toBe(ids.at(-1));
    if (expected === 'choice') {
      expect(cards.mock.calls[0][0][0]).toMatchObject({
        header: '改哪件', options: [{ label: '海报' }, { label: '幻灯片' }],
      });
    } else if (expected === 'flightFull') {
      expect(cards).toHaveBeenCalledOnce();
      expect(cards.mock.calls[0][0][0].question).toContain('机票');
    } else expect(cards).not.toHaveBeenCalled();
    if (expected === 'answer') expect(prompt).toContain('只回答');
    if (expected === 'ask') expect(prompt).toContain('只问一个简短问题');
    if (id === 'T12') {
      const follow = await turn('停止幻灯片任务', 'follow');
      done('follow');
      expect(tm.cancelBackgroundTask.mock.calls).toEqual([[ids[1]]]);
      expect(confirmStops()).toEqual(['running', 'cancelled']);
      console.info('FOLLOW ' + JSON.stringify({ id, follow, counts: calls.map(fn => fn.mock.calls.length), before, after: status() }));
    }
  } finally {
    for (const [event, listener] of tm.on.mock.calls) {
      if (event !== 'event') continue;
      for (const [taskId, state] of tasks) {
        if (state !== 'running') continue;
        listener({ type: 'task_cancelled', sessionId: 'control-' + id, data: { taskId } });
      }
    }
    // Skip only the post-call ASR drain window.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const ended = endActiveVoiceSession();
    await vi.advanceTimersByTimeAsync(VOICE_TEARDOWN_DRAIN_MS);
    vi.useRealTimers();
    await ended;
    sockets.length = 0;
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('R4 open-subject reported matrix', () => {
  const subjects = ['他们', '她们', '大家', '有人', '客户那边', '我老板', '我们经理', '小王', '设计部的同事', '隔壁组'];
  const frames = ['说', '告诉我', '要求'];
  const pauses = ['，', '：', ' ', ''];
  const actions = ['必须停止幻灯片任务', '必须把幻灯片任务改成竖版'];

  it('does not enumerate reported subjects in voiceRouting.ts', () => {
    const source = readFileSync(join(process.cwd(), 'src/host/services/voice/voiceRouting.ts'), 'utf8');
    const absent = subjects.filter(subject => !source.includes(subject));
    expect(absent.length).toBeGreaterThanOrEqual(3);
    expect(absent).toEqual(subjects);
  });

  it.each(subjects)('R4-matrix %s x 3 frames x 4 pauses x 2 actions → answer-only, zero mutations', async (subject) => {
    const dir = mkdtempSync(join(tmpdir(), 'voice-r4-matrix-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
    vi.stubEnv('CODE_AGENT_HOME', dir);
    for (const key of ['DASHSCOPE_API_KEY', 'ZHIPU_API_KEY', 'ZHIPU_OFFICIAL_API_KEY']) vi.stubEnv(key, undefined);
    const info = vi.spyOn(Object.getPrototypeOf(logger) as typeof logger, 'info');
    const client = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: vi.fn(), close: vi.fn() });
    const tasks = new Map<string, string>();
    const calls = [tm.startBackgroundTask, tm.cancelBackgroundTask, tm.interruptBackgroundTask];
    try {
      await attachVoiceClient(client as unknown as Parameters<typeof attachVoiceClient>[0], 'r4-matrix-' + subject);
      expect(getActiveVoiceSessionId()).toBeTruthy();
      const upstream = sockets.at(-1)!;
      const emit = (type: string, fields = {}) => upstream.emit('message', JSON.stringify({ type, ...fields }));
      const sentFrom = (mark: number) => upstream.sent.slice(mark).map(raw => JSON.parse(raw));
      const wait = async (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy(), { interval: 5 });
      const status = () => {
        for (const [raw] of client.send.mock.calls) {
          const event = JSON.parse(raw);
          if (event.type === 'work.upsert') tasks.set(event.item.id, event.item.status);
        }
        return [...tasks.values()];
      };
      async function turn(text: string, key: string) {
        const mark = upstream.sent.length;
        emit('input_audio_buffer.speech_started');
        emit('input_audio_buffer.speech_stopped');
        emit('conversation.item.input_audio_transcription.completed', { item_id: key, transcript: text });
        const create = () => sentFrom(mark).find(f => f.type === 'response.create');
        await wait(create);
        emit('response.created', { response: { id: key } });
        return create().response?.instructions as string | undefined;
      }
      async function native(key: string, name: string, args: object) {
        const mark = upstream.sent.length;
        emit('response.function_call_arguments.done', {
          response_id: key, call_id: 'call-' + key, name, arguments: JSON.stringify(args),
        });
        const output = () => sentFrom(mark).find(f => f.item?.call_id === 'call-' + key)?.item.output;
        await wait(output);
        emit('response.done', { response: { id: key } });
        return output();
      }
      for (const [title, short] of [['做2张海报', '海报'], ['制作幻灯片', '幻灯片']]) {
        await turn('请帮我生成' + title, short);
        await native(short, 'delegate_task', {
          title, short_name: short, lane_key: short, submission_key: title, prompt: '请帮我生成' + title,
        });
        emit('response.created', { response: { id: short + '-ack' } });
        emit('response.done', { response: { id: short + '-ack' } });
      }
      expect(status()).toEqual(['running', 'running']);
      let idx = 0;
      for (const frame of frames) {
        for (const pause of pauses) {
          for (const action of actions) {
            const transcript = subject + frame + pause + action;
            const key = `m-${idx++}`;
            calls.forEach(fn => fn.mockClear());
            info.mockClear();
            const prompt = await turn(transcript, key);
            emit('response.done', { response: { id: key } });
            const host = info.mock.calls.filter(([msg]) => msg === 'voice action tool accepted').map(([, data]) => data);
            const counts = calls.map(fn => fn.mock.calls.length);
            const after = status();
            const diag = JSON.stringify({ transcript, host, counts, after });
            expect(prompt, diag).toContain('只回答用户，不追问');
            expect(host, diag).toEqual([]);
            expect(counts, diag).toEqual([0, 0, 0]);
            expect(after, diag).toEqual(['running', 'running']);
          }
        }
      }
      console.info('R4-MATRIX ' + JSON.stringify({ subject, rows: idx, counts: [0, 0, 0], status: status() }));
    } finally {
      for (const [event, listener] of tm.on.mock.calls) {
        if (event !== 'event') continue;
        for (const [taskId, state] of tasks) {
          if (state !== 'running') continue;
          listener({ type: 'task_cancelled', sessionId: 'r4-matrix-' + subject, data: { taskId } });
        }
      }
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      const ended = endActiveVoiceSession();
      await vi.advanceTimersByTimeAsync(VOICE_TEARDOWN_DRAIN_MS);
      vi.useRealTimers();
      await ended;
      sockets.length = 0;
      vi.restoreAllMocks();
      vi.clearAllMocks();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

