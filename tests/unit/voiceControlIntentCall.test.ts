import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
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

import { logger } from '../../src/host/services/infra/logger';
import * as questions from '../../src/host/tools/utils/userQuestionPrompt';

const tm = vi.hoisted(() => ({
  on: vi.fn(),
  off: vi.fn(),
  observeAgentEvents: () => () => undefined,
  startBackgroundTask: vi.fn(async (_id: string) => undefined),
  cancelBackgroundTask: vi.fn(async (_id: string) => true),
  interruptBackgroundTask: vi.fn(async (_id: string) => ({ outcome: 'steered' })),
}));
vi.mock('../../src/host/task', () => ({ getTaskManager: () => tm }));

const cases = [
  ['T01', '不要取消幻灯片任务', 'answer'],
  ['T02', '先别停止幻灯片任务', 'answer'],
  ['T03', '我没说要取消幻灯片任务', 'answer'],
];

it.each(cases)('%s %s → %s', async (id, transcript, expected) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-control-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  vi.stubEnv('CODE_AGENT_HOME', dir);
  vi.stubEnv('DASHSCOPE_API_KEY', undefined);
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
      emit('input_audio_buffer.speech_started');
      emit('input_audio_buffer.speech_stopped');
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
    const names = [['做2张海报', '海报'], ['制作幻灯片', '幻灯片']];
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
    done(id);
    const host = info.mock.calls.filter(([msg]) => msg === 'voice action tool accepted').map(([, data]) => data);
    const counts = calls.map(fn => fn.mock.calls.length);
    const cancelled = tm.cancelBackgroundTask.mock.calls.map(([key]) => names[ids.indexOf(key)]?.[1]);
    console.info('CASE ' + JSON.stringify({ id, transcript, expected, entry: 'host', host, counts, cancelled, before, after: status(), prompt }));
    expect(counts).toEqual([0, 0, 0]);
    expect(status()).toEqual(before);
    expect(host).toEqual([]);
    expect(cards).not.toHaveBeenCalled();
  } finally {
    for (const [event, listener] of tm.on.mock.calls) {
      if (event === 'event') for (const taskId of tasks.keys()) {
        listener({ type: 'task_cancelled', sessionId: 'control-' + id, data: { taskId } });
      }
    }
    await endActiveVoiceSession();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
