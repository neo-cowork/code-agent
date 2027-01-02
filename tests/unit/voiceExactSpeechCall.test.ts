import { it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { WebSocket as WsSocket } from 'ws';
import { applyAppGrantsSchema } from '../../src/host/services/core/database/schemaAppGrants';
import type { AgentEvent } from '../../src/shared/contract/agent';
import type { VoiceEvent } from '../../src/shared/contract/voice';
import type { JevQuestionSpec } from '../../src/shared/constants/jevQuestions';
import type { ToolDefinition } from '../../src/shared/contract';
import type { ToolExecutionResult } from '../../src/host/tools/types';
import type { BoundedBackgroundToolInput } from '../../src/host/task/boundedBackgroundTool';
import { runBoundedBackgroundTool, cancelBackgroundRun } from '../../src/host/task/boundedBackgroundTool';

type FakeTaskEvent = { type: string; sessionId: string; data: Record<string, unknown> };
type Observer = (session: string, event: AgentEvent, taskId?: string) => void;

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


const harness = vi.hoisted(() => ({
  logs: [] as Array<{ level: string; msg: string; data?: Record<string, unknown> }>,
  listeners: new Set<(event: FakeTaskEvent) => void>(),
  observers: new Set<Observer>(),
  backgroundRuns: new Map(),
  speechKind: 'to_assistant',
  saved: vi.fn(),
  usage: vi.fn(),
  launch: vi.fn(async ({ name }: { name: string }) => {
    await new Promise(resolve => setTimeout(resolve, 1108));
    return { success: true, output: 'Launched ' + name + ' (pid 68755) in background.' };
  }),
}));

type FakeToolEntry = ToolDefinition & {
  execute: (params: Record<string, unknown>, context: unknown) => Promise<ToolExecutionResult>;
};

function makeToolDefinitions(): Record<string, FakeToolEntry> {
  const defs: Record<string, FakeToolEntry> = {};
  defs['mcp__cua-driver__launch_app'] = {
    name: 'mcp__cua-driver__launch_app',
    description: 'Launch an application via cua-driver',
    requiresPermission: true,
    permissionLevel: 'write',
    outputSchema: { type: 'string' },
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
    execute: params => harness.launch({ name: String(params.name) }),
  };
  return defs;
}

vi.mock('../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => makeToolDefinitions()[name],
    execute: async (name: string, params: Record<string, unknown>, context: unknown) => {
      const def = makeToolDefinitions()[name];
      if (!def) return { success: false, error: `Unknown tool: ${name}` };
      return def.execute(params, context as never);
    },
  }),
}));


vi.mock('../../src/host/model/providers/typesafeProvider', () => ({
  resolveJevRoute: () => ({ kind: 'official', endpoint: 'https://judge.invalid', model: 'fixture', apiKey: 'fixture' }),
  probeJevKeySource: () => 'official',
  probeJevHostedEligible: () => false,
  systemOne: async (state: Record<string, unknown>, questions: Record<string, JevQuestionSpec>) => {
    if ('risk' in questions) {
      return {
        risk: { choice: 'reversible_write', confidence: 0.9 },
        needs_human: { noul: 0.9 },
        touches_secrets: { noul: 0.05 },
        config_or_credential_access: { noul: 0.05 },
      };
    }
    if ('speech_kind' in questions) {
      return { speech_kind: { choice: harness.speechKind, confidence: 0.95 } };
    }
    const candidates = (state.candidates ?? {}) as Record<string, { kind: string; label: string }>;
    const entries = Object.entries(candidates);
    if (entries.length !== 1) {
      return {
        early_first_step_kind: { choice: 'defer', confidence: 0.9 },
        early_first_step_target: { choice: 'none', confidence: 0.9 },
        early_first_step_confident: { noul: 0.1 },
      };
    }
    const [key, candidate] = entries[0];
    return {
      early_first_step_kind: {
        choice: candidate.kind === 'open_application' ? 'open_app' : 'navigate_url',
        confidence: 0.94,
      },
      early_first_step_target: { choice: key, confidence: 0.95 },
      early_first_step_confident: { noul: 0.93 },
    };
  },
}));

vi.mock('../../src/host/telemetry/telemetryService', () => ({
  getTelemetryService: () => ({ startSpan: () => ({ spanId: 'span' }), endSpan: vi.fn() }),
}));

vi.mock('../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({
    info: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'info', msg, data }); },
    warn: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'warn', msg, data }); },
    error: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'error', msg, data }); },
    debug: vi.fn(),
  }),
}));

vi.mock('../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: () => 'fixture',
    getSettings: () => ({
      voice: { live: { voiceprint: false } },
      permissions: { mode: 'default' },
      browserWorkbench: { allowedHosts: [], blockedHosts: [] },
    }),
  }),
}));

vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ workingDirectory: '/tmp/voice-early-test', messages: [] }),
    getSessionMetadata: () => undefined,
    addMessageToSession: harness.saved,
    listSessions: async () => [], getMessages: async () => [],
    patchSessionMetadata: vi.fn(async () => true),
  }),
}));

vi.mock('../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => '<role/>'),
}));

vi.mock('../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));

vi.mock('../../src/host/session/completionSummaryService', () => ({
  readLatestCompletionSummaryRecord: vi.fn(async () => null),
}));

vi.mock('../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyVoiceWorkSettled: vi.fn() },
}));

vi.mock('../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));

vi.mock('../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => undefined }),
}));

vi.mock('../../src/host/services/voice/voiceCallHooks', () => ({
  emitVoiceCallHook: vi.fn(),
  markSessionHadLiveVoice: vi.fn(),
}));

vi.mock('../../src/host/services/voice/voiceUsageLedger', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/host/services/voice/voiceUsageLedger')>(),
  recordVoiceCall: harness.usage,
}));

function emitAgent(sessionId: string, event: AgentEvent, taskId?: string) {
  for (const observer of harness.observers) observer(sessionId, event, taskId);
}

function emitTask(type: string, sessionId: string, data?: unknown) {
  for (const listener of harness.listeners) {
    listener({ type, sessionId, data: (data ?? {}) as Record<string, unknown> });
  }
}

vi.mock('../../src/host/task', () => ({
  getTaskManager: () => ({
    on: (_event: string, listener: (event: FakeTaskEvent) => void) => harness.listeners.add(listener),
    off: (_event: string, listener: (event: FakeTaskEvent) => void) => harness.listeners.delete(listener),
    observeAgentEvents: (observer: Observer) => {
      harness.observers.add(observer);
      return () => harness.observers.delete(observer);
    },
    getSessionState: () => ({ status: 'idle' }),
    cancelBackgroundTask: (taskId: string) => cancelBackgroundRun(harness.backgroundRuns, taskId),
    executeBoundedBackgroundTool: (input: BoundedBackgroundToolInput) =>
      runBoundedBackgroundTool({
        backgroundRuns: harness.backgroundRuns,
        createOrchestrator: () => {
          return {
            getWorkingDirectory: () => '/tmp/voice-early-test',
            cancel: async () => undefined,
            requestInteractiveToolPermission: async () => ({ approved: false, denialSource: 'user' }),
          } as never;
        },
        emitEvent: (type, sessionId, data) => emitTask(type, sessionId, data),
        emitAgentEvent: async (sessionId, event, eventKey) => {
          emitAgent(sessionId, event, eventKey);
        },
        release: (taskId) => {
          harness.backgroundRuns.delete(taskId);
        },
      }, input),
  }),
}));

await import('../../src/host/tools/toolExecutor');
const { attachVoiceClient, endActiveVoiceSession, getActiveVoiceSessionId } = await import('../../src/host/services/voice/voiceSessionService');
const { bindAppGrantDatabase, mintAppGrantSession, revokeAppSessionGrant } = await import('../../src/host/permissions/appGrantStore');
const grantDb = new Database(':memory:');
applyAppGrantsSchema(grantDb, { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined } as never);
bindAppGrantDatabase(grantDb, true);

const session = 'exact-call';
const opened = '文本编辑已经打开了。我就停在这里。';
const denial = '好，那就不打开了。需要我帮你做点别的吗？';
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function hangup() {
  const ending = endActiveVoiceSession();
  await tick(2000);
  await ending;
}

afterEach(async () => {
  await hangup();
  for (const app of ['calculator', 'textedit']) revokeAppSessionGrant(session, 'name:' + app);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function replay(mode: 'opened' | 'english' | 'stopped' = 'opened', talksOn = false) {
  vi.useFakeTimers();
  vi.setSystemTime(1798395725035);
  vi.stubEnv('CODE_AGENT_VOICE_EARLY_FIRST_STEP', '1');
  vi.stubEnv('DASHSCOPE_API_KEY', undefined);
  harness.speechKind = 'to_assistant';
  harness.logs.length = 0;
  harness.saved.mockClear();
  harness.launch.mockClear();
  harness.usage.mockClear();
  const english = mode === 'english';
  const name = english ? 'Calculator' : 'TextEdit';
  if (mode !== 'stopped') mintAppGrantSession(session, { name }, Date.now());
  const audio: string[] = [];
  const events: VoiceEvent[] = [];
  const client = Object.assign(new EventEmitter(), {
    readyState: 1, OPEN: 1, close: vi.fn(),
    send: (raw: string | Buffer) => typeof raw === 'string' ? events.push(JSON.parse(raw)) : audio.push(raw.toString()),
  });
  await attachVoiceClient(client as unknown as WsSocket, session);
  const id = getActiveVoiceSessionId();
  expect(id).toBeTruthy();
  const socket = sockets.at(-1)!;
  const emit = (type: string, fields = {}) => socket.emit('message', JSON.stringify({ type, ...fields }));
  const frames = () => socket.sent.map(raw => JSON.parse(raw));
  const injections = () => frames().filter(f => f.type === 'conversation.item.create').map(f => f.item.content[0].text);
  const captions = () => events.flatMap(e => e.type === 'assistant.transcript' ? [e.text] : []);
  const saved = () => harness.saved.mock.calls.flatMap(([, m]) => m.role === 'assistant' ? [m.content] : []);
  const checks = () => harness.logs.filter(l => l.msg === 'voice exact speech checked').map(l => l.data);
  const user = (transcript: string, item_id: string) => {
    emit('input_audio_buffer.speech_stopped');
    emit('conversation.item.input_audio_transcription.completed', { item_id, transcript });
  };
  const partial = (stash: string, item_id = 'turn') => emit('conversation.item.input_audio_transcription.delta', { item_id, stash });
  emit('input_audio_buffer.speech_started');
  partial(english ? 'Open Calculator' : '请打开文本编辑。');
  await tick(10806);
  expect(harness.launch).toHaveBeenCalledTimes(mode === 'stopped' ? 0 : 1);
  if (mode !== 'stopped') expect(harness.launch).toHaveBeenCalledWith({ name });
  const final = english ? 'Open Calculator, actually, stop.' : '请打开文本编辑。等等，先别打开了。';
  partial(final);
  if (talksOn) {
    emit('input_audio_buffer.speech_stopped');
    emit('input_audio_buffer.speech_started');
    emit('conversation.item.input_audio_transcription.completed', { item_id: 'turn', transcript: final });
  } else user(final, 'turn');
  await tick(210);
  const line = english ? "Calculator is already open. I'll stop here." : mode === 'stopped' ? '好的，我就停在这里。' : opened;
  const prompt = english ? `[BACKEND] Say exactly “${line}” with nothing before or after it. Ask no question.`
    : `[BACKEND] 请逐字照读「${line}」，前后不要加任何内容，不要提问。`;
  expect(injections()).toEqual([prompt]);
  const narrationId = harness.logs.find(l => l.msg === 'narration injected')?.data?.workItemId;
  expect(narrationId).toMatch(/:early-stop$/);
  const frame = (response_id: string, value: string) =>
    emit('response.audio.delta', { response_id, delta: Buffer.from(value).toString('base64') });
  async function answer(response_id: string, transcript?: string, interrupt = false) {
    const response = { id: response_id };
    emit('response.created', { response });
    expect(events.at(-1)).toEqual({ type: 'response.created', responseId: response_id, narrationId });
    emit('response.output_item.added', { response_id, item: { id: 'item-' + response_id } });
    frame(response_id, response_id + '1');
    emit('response.audio_transcript.delta', { response_id, delta: transcript ?? line });
    frame(response_id, response_id + '2');
    expect(audio, 'held until comparison').toEqual([]);
    expect(captions()).toEqual([]);
    await tick(468);
    if (interrupt) vad();
    if (transcript) emit('response.audio_transcript.done', { response_id, transcript });
    frame(response_id, response_id + '3');
    if (audio.length) client.emit('message', Buffer.from(JSON.stringify({ type: 'narration.playback_started', narrationId })), false);
    emit('response.done', { response: { ...response, usage: {
      total_tokens: 7, input_tokens: 4, output_tokens: 3,
      input_tokens_details: { text_tokens: 4 }, output_tokens_details: { audio_tokens: 3 },
    } } });
    await tick(0);
    const checked = harness.logs.filter(l => l.msg === 'voice exact speech checked').at(-1);
    if (checked) console.info(checked.msg, JSON.stringify(checked.data));
    console.info(JSON.stringify({ response_id, transcript, injections: injections(), created: events.filter(e => e.type === 'response.created'),
      checks: checks(), audio, captions: captions(), saved: saved(), launches: harness.launch.mock.calls.length }));
  }
  const playback = () => client.emit('message', Buffer.from(JSON.stringify({ type: 'narration.playback_started', narrationId })), false);
  const vad = () => {
    emit('input_audio_buffer.speech_started');
    const candidate = events.at(-1);
    if (candidate?.type !== 'speech.started') throw new Error('expected VAD');
    client.emit('message', Buffer.from(JSON.stringify({
      type: 'interrupt.playback', candidateId: candidate.candidateId, playing: false, playedMs: 0, queuedMs: 0,
    })), false);
  };
  return { id, vad, playback, answer, checks, audio, captions, saved, injections, prompt, frame, emit, frames, user, partial, line };
}

it('holds the denial, rejects late audio and releases only the retry', async () => {
  const r = await replay();
  await r.answer('bad', denial);
  expect(r.audio, 'discard late audio').toEqual([]);
  expect(r.captions()).toEqual([]);
  expect(r.saved()).toEqual([]);
  await tick(500);
  expect(r.injections()).toEqual([r.prompt, r.prompt]);
  expect(r.frames()).toContainEqual({ type: 'conversation.item.delete', item_id: 'item-bad' });
  r.frame('bad', 'after-done');
  await r.answer('ok', opened);
  await tick(11000);
  expect(r.injections()).toHaveLength(2);
  expect(r.audio).toEqual(['ok1', 'ok2', 'ok3']);
  expect(r.captions()).toEqual([opened]);
  expect(r.saved()).toEqual([opened]);
  expect(harness.launch).toHaveBeenCalledTimes(1);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'mismatched' }, { attempt: 2, outcome: 'matched' }]);
});

it.each(['opened', 'english', 'stopped'] as const)('accepts normalized %s on first attempt', async mode => {
  const r = await replay(mode);
  await r.answer('ok', r.line.replaceAll('。', '！ ').replace('Calculator', 'ＣＡＬＣＵＬＡＴＯＲ'));
  await tick(11000);
  expect(r.injections()).toEqual([r.prompt]);
  expect(r.audio).toEqual(['ok1', 'ok2', 'ok3']);
  expect(r.captions()).toEqual([r.line]);
  expect(r.saved()).toEqual([r.line]);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'matched', line: mode === 'stopped' ? mode : 'opened', heldMs: 468 }]);
});

it('caps retries and answers the next turn after caption fallback', async () => {
  const r = await replay();
  await r.answer('bad', denial);
  await tick(500);
  await r.answer('again', denial);
  await tick(11000);
  expect(r.injections(), 'two attempts only').toHaveLength(2);
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([opened]);
  expect(r.saved()).toEqual([opened]);
  expect(getActiveVoiceSessionId()).toBe(r.id);
  const mark = r.frames().length;
  r.emit('input_audio_buffer.speech_started');
  await tick(900);
  r.user('你还在吗？', 'next');
  await tick(300);
  expect(r.frames().slice(mark).some(f => f.type === 'response.create')).toBe(true);
  r.emit('response.created', { response: { id: 'next' } });
  r.frame('next', 'answer');
  r.emit('response.audio_transcript.done', { response_id: 'next', transcript: '在。' });
  r.emit('response.done', { response: { id: 'next' } });
  expect(r.audio).toEqual(['answer']);
  expect(r.captions()).toEqual([opened, '在。']);
  console.info(JSON.stringify({ next: r.audio, captions: r.captions(), active: getActiveVoiceSessionId() === r.id }));
});

it.each([
  ['extra question', opened + '还需要帮助吗？', 'mismatched'],
  ['missing final', undefined, 'no_transcript'],
  ['XML', '<invoke name="cancel_task"></invoke>', 'mismatched'],
  ['interrupt', opened, 'interrupted'],
])('blocks %s', async (kind, transcript, outcome) => {
  const r = await replay();
  await r.answer('bad', transcript, kind === 'interrupt');
  await tick(kind === 'interrupt' ? 11000 : 500);
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([]);
  expect(r.saved()).toEqual([]);
  if (kind === 'interrupt') {
    expect(r.checks()).toEqual([]);
    r.user('等等，别说了', 'stop');
    expect(r.audio).toEqual([]);
    expect(r.captions()).toEqual([]);
    expect(r.saved()).toEqual([]);
    console.info('voice exact speech checked', JSON.stringify(r.checks()[0]));
  }
  expect(r.checks()).toMatchObject([{ outcome }]);
  expect(harness.logs.filter(l => l.msg === 'voice tool output')).toEqual([]);
  expect(r.injections().length).toBe(kind === 'interrupt' ? 1 : 2);
});

it('keeps a stalled attempt inside the same retry budget', async () => {
  const r = await replay();
  r.emit('response.created', { response: { id: 'stall' } });
  r.frame('stall', 'held');
  await tick(12600);
  expect(r.injections()).toEqual([r.prompt, r.prompt]);
  expect(r.frames().filter(f => f.type === 'response.create')).toHaveLength(2);
  expect(r.checks()).toMatchObject([{ outcome: 'no_transcript' }]);
  r.frame('stall', 'late');
  expect(r.audio).toEqual([]);
});

it('counts discarded usage', async () => {
  const r = await replay();
  await r.answer('bad', denial);
  await hangup();
  expect(harness.usage.mock.calls[0][2]).toMatchObject({ totalTokens: 7, outputAudioTokens: 3 });
  console.info(JSON.stringify(harness.usage.mock.calls[0][2]));
});

it.each([
  ['ordinary', undefined, ''],
  ['finished', 'done', '[BACKEND] 「报告」做完了。已生成。'],
  ['progress', 'milestone', '[BACKEND] 正在整理。'],
  ['voice-question:q:0:ask', 'announcement', '[BACKEND] 选哪份？'],
] as const)('streams %s in the original order', async (workItemId, status, expected) => {
  vi.useFakeTimers();
  const { qwenOmniTransport } = await import('../../src/host/services/voice/qwenOmniTransport');
  const { createNarrationState, enqueueOrInjectNarration, handleNarrationPlaybackStarted } =
    await import('../../src/host/services/voice/voiceNarrationQueue');
  const order: string[] = [];
  const upstream = await qwenOmniTransport.connect({
    apiKey: 'fixture', config: { neoSessionId: session },
    onAudio: frame => order.push(frame.toString()),
    onEvent: event => {
      if (event.type === 'assistant.transcript') order.push(event.text);
    },
  });
  const call = { id: 'call', neoSessionId: session, upstream, narration: createNarrationState() };
  const socket = sockets.at(-1)!;
  const mark = socket.sent.length;
  if (status) enqueueOrInjectNarration(call, {
    workItemId, status, title: '报告',
    summary: status === 'done' ? '已生成。' : status === 'milestone' ? '正在整理。' : '选哪份？',
  });
  const injected = socket.sent.slice(mark).map(raw => JSON.parse(raw));
  expect(injected).toEqual(status ? [
    { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: expected }] } },
    { type: 'response.create' },
  ] : []);
  const emit = (type: string, fields = {}) => socket.emit('message', JSON.stringify({ type, response_id: 'r', ...fields }));
  emit('response.created', { response: { id: 'r' } });
  emit('response.audio.delta', { delta: 'YQ==' });
  emit('response.audio_transcript.delta', { delta: '收到' });
  emit('response.audio.delta', { delta: 'Yg==' });
  expect(order).toEqual(['a', '收到', 'b']);
  if (status) handleNarrationPlaybackStarted(call, workItemId);
  emit('response.audio_transcript.done', { transcript: '收到了。' });
  emit('response.done', { response: { id: 'r' } });
  expect(order).toEqual(['a', '收到', 'b', '收到了。']);
  console.info(JSON.stringify({ workItemId, injected, order }));
  await upstream.close();
});

async function offerLater() {
  const { offerVoiceQuestion } = await import('../../src/host/services/voice/voiceQuestionBridge');
  expect(offerVoiceQuestion({
    id: 'later', sessionId: session, timestamp: Date.now(),
    questions: [{ header: '报告', question: '选哪份？', options: [
      { label: '甲', description: '第一份' }, { label: '乙', description: '第二份' },
    ] }],
  }, vi.fn())).toBe(true);
}

it.each(['before create', 'held audio', 'TV verdict'])('resumes after noise during %s and drains the queue', async timing => {
  const r = await replay();
  harness.speechKind = 'not_to_assistant';
  if (timing === 'before create') r.vad();
  await r.answer('noise', opened, timing !== 'before create');
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([]);
  if (timing === 'TV verdict') r.user('今晚节目预告', 'tv');
  else r.emit('input_audio_buffer.speech_stopped');
  await tick(1800);
  expect(r.audio, 'resume original frames').toEqual(['noise1', 'noise2', 'noise3']);
  expect(r.captions()).toEqual([opened]);
  expect(r.saved()).toEqual([opened]);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'matched' }]);
  if (timing === 'TV verdict') {
    expect(harness.logs.find(l => l.msg === 'voice interrupt judged')?.data?.classification).toBe('background');
  }
  await offerLater();
  expect(r.injections()).toEqual([r.prompt]);
  r.playback();
  expect(r.injections()).toEqual([r.prompt, expect.stringContaining('选哪份')]);
  console.info(JSON.stringify({ timing, audio: r.audio, saved: r.saved(), injections: r.injections(), checks: r.checks() }));
});

// No verdict is not permission to speak: the deadline may only free the queue and show the line.
it.each(['continuous speech', 'continuous VAD', 'repeated VAD'])('never plays over the caller past the deadline during %s', async timing => {
  const r = await replay();
  harness.speechKind = 'unavailable';
  await r.answer('held', opened, true);
  const keepTalking = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      if (timing === 'continuous speech') r.partial('我想说的是' + '然后'.repeat(r.frames().length + second), 'long');
      if (timing === 'repeated VAD') r.emit('input_audio_buffer.speech_stopped');
      await tick(1000);
      if (timing === 'repeated VAD') r.vad();
    }
  };
  await keepTalking(14);
  await tick(999);
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([]);
  await tick(1);
  expect(r.audio, 'silent at the deadline').toEqual([]);
  expect(r.captions(), 'host line stays readable').toEqual([opened]);
  expect(r.saved()).toEqual([opened]);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'interrupted' }]);
  expect(harness.logs.filter(l => l.msg === 'narration dropped').map(l => l.data?.reason)).toEqual(['exact_speech_withheld']);
  await keepTalking(15);
  r.frame('held', 'late');
  // Queued during the last utterance: two suppressed turns would drop it by the existing queue rule.
  await offerLater();
  await tick(500);
  expect(r.audio, 'silent while the caller goes on').toEqual([]);
  expect(r.injections(), 'nothing else speaks over the caller').toEqual([r.prompt]);
  if (timing === 'continuous speech') {
    r.user('我想说的是明天的天气怎么样', 'long');
    await tick(300);
    expect(r.frames().at(-1)?.type, 'the caller is answered').toBe('response.create');
    r.emit('response.created', { response: { id: 'next' } });
    r.frame('next', 'answer');
    r.emit('response.audio_transcript.done', { response_id: 'next', transcript: '晴。' });
    r.emit('response.done', { response: { id: 'next' } });
  } else {
    r.emit('input_audio_buffer.speech_stopped');
    await tick(1200);
  }
  expect(r.injections(), 'queue reopens once the caller is done').toEqual([r.prompt, expect.stringContaining('选哪份')]);
  await tick(11000);
  expect(r.audio).toEqual(timing === 'continuous speech' ? ['answer'] : []);
  expect(r.saved()).toEqual(timing === 'continuous speech' ? [opened, '晴。'] : [opened]);
  expect(r.injections().filter(text => text === r.prompt)).toHaveLength(1);
  expect(getActiveVoiceSessionId()).toBe(r.id);
  console.info(JSON.stringify({ timing, audio: r.audio, captions: r.captions(), saved: r.saved(), injections: r.injections(), checks: r.checks() }));
});

it('stays silent when a late final arrives after the caller has started again', async () => {
  const r = await replay();
  await r.answer('held', opened, true);
  r.emit('input_audio_buffer.speech_stopped');
  await tick(400);
  r.vad();
  r.emit('conversation.item.input_audio_transcription.completed', { item_id: 'first', transcript: '嗯' });
  await tick(3000);
  expect(r.audio, 'the caller is mid-sentence').toEqual([]);
  expect(r.captions()).toEqual([]);
  r.user('等等，别说了', 'second');
  await tick(11000);
  expect(r.audio).toEqual([]);
  expect(r.saved()).toEqual([]);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'interrupted' }]);
  expect(r.injections()).toEqual([r.prompt]);
});

it.each(['addressed to Neo', 'noise'])('holds a line requested while the caller is already talking again, %s', async timing => {
  const r = await replay('opened', true);
  await r.answer('held', opened);
  await tick(3000);
  expect(r.audio, 'the caller is still talking').toEqual([]);
  expect(r.captions()).toEqual([]);
  if (timing === 'noise') {
    r.emit('input_audio_buffer.speech_stopped');
    await tick(1200);
  } else r.user('等等，别说了', 'more');
  await tick(0);
  expect(r.audio).toEqual(timing === 'noise' ? ['held1', 'held2', 'held3'] : []);
  expect(r.saved()).toEqual(timing === 'noise' ? [opened] : []);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: timing === 'noise' ? 'matched' : 'interrupted' }]);
  expect(r.injections()).toEqual([r.prompt]);
});

it('waits for the final when words were heard instead of treating the pause as noise', async () => {
  const r = await replay();
  harness.speechKind = 'unavailable';
  await r.answer('held', opened, true);
  r.partial('我想', 'slow');
  r.emit('input_audio_buffer.speech_stopped');
  await tick(3000);
  expect(r.audio, 'no verdict yet').toEqual([]);
  expect(r.captions()).toEqual([]);
  r.emit('conversation.item.input_audio_transcription.completed', { item_id: 'slow', transcript: '等等，别说了' });
  await tick(11000);
  expect(r.audio).toEqual([]);
  expect(r.saved()).toEqual([]);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'interrupted' }]);
});

it.each(['final has no verdict', 'final never arrives'])('shows the line silently when the %s', async timing => {
  const r = await replay();
  harness.speechKind = 'unavailable';
  await r.answer('held', opened, true);
  if (timing === 'final never arrives') {
    r.partial('今晚节目', 'tv');
    r.emit('input_audio_buffer.speech_stopped');
    await tick(15000);
  } else {
    r.user('今晚节目预告', 'tv');
    await tick(1800);
    expect(harness.logs.find(l => l.msg === 'voice interrupt judged')?.data).toMatchObject({ verdict: 'fallback_rules', classification: 'unverified' });
  }
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([opened]);
  expect(r.saved()).toEqual([opened]);
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'interrupted' }]);
  await offerLater();
  expect(r.injections(), 'queue is free').toEqual([r.prompt, expect.stringContaining('选哪份')]);
});

it('delivers the retry after noise during its backoff', async () => {
  const r = await replay();
  await r.answer('bad', denial);
  r.vad();
  await tick(600);
  expect(r.injections(), 'no retry over an open VAD').toEqual([r.prompt]);
  r.emit('input_audio_buffer.speech_stopped');
  await tick(1200);
  expect(r.injections()).toEqual([r.prompt, r.prompt]);
  await r.answer('retry', opened);
  expect(r.audio).toEqual(['retry1', 'retry2', 'retry3']);
  expect(r.saved()).toEqual([opened]);
});

it('recovers a lost create during repeated VAD', async () => {
  const r = await replay();
  for (let second = 0; second < 7; second++) {
    r.vad();
    await tick(700);
    r.emit('input_audio_buffer.speech_stopped');
    await tick(300);
  }
  expect(r.injections()).toEqual([r.prompt]);
  await tick(1200);
  expect(r.injections()).toEqual([r.prompt, r.prompt]);
  await r.answer('retry', opened);
  expect(r.audio).toEqual(['retry1', 'retry2', 'retry3']);
  expect(r.saved()).toEqual([opened]);
});

it('unblocks a mismatch retry after empty VAD without a new user turn', async () => {
  const r = await replay();
  await r.answer('noise', denial, true);
  r.user('', 'cough');
  await tick(1800);
  expect(r.injections()).toEqual([r.prompt, r.prompt]);
  expect(r.audio).toEqual([]);
  await r.answer('retry', opened);
  expect(r.audio).toEqual(['retry1', 'retry2', 'retry3']);
  expect(r.saved()).toEqual([opened]);
});

it('restores the stalled-response watchdog after noise clears', async () => {
  const r = await replay();
  r.emit('response.created', { response: { id: 'stall' } });
  r.frame('stall', 'held');
  r.vad();
  r.emit('input_audio_buffer.speech_stopped');
  await tick(14000);
  expect(r.checks()).toMatchObject([{ outcome: 'no_transcript' }]);
  expect(r.injections()).toEqual([r.prompt, r.prompt]);
  expect(r.audio).toEqual([]);
});

const drops = () => harness.logs.filter(l => l.msg === 'narration dropped').map(l => l.data?.reason);

it('still shows the line when noise follows a missing verdict before the line is created', async () => {
  const r = await replay();
  harness.speechKind = 'unavailable';
  r.vad();
  r.user('今晚节目预告', 'tv');
  await tick(1800);
  r.vad();
  r.emit('input_audio_buffer.speech_stopped');
  await tick(1300);
  r.emit('response.created', { response: { id: 'late' } });
  r.frame('late', 'late1');
  r.emit('response.audio_transcript.done', { response_id: 'late', transcript: opened });
  r.emit('response.done', { response: { id: 'late' } });
  await tick(0);
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([opened]);
  expect(r.saved()).toEqual([opened]);
  expect(drops()).toEqual(['exact_speech_withheld']);
  await tick(11000);
  expect(r.injections()).toEqual([r.prompt]);
});

it('reopens the queue when the caller stops just before the deadline and no final follows', async () => {
  const r = await replay();
  harness.speechKind = 'unavailable';
  await r.answer('held', opened, true);
  r.partial('今晚节目', 'tv');
  await tick(14500);
  r.emit('input_audio_buffer.speech_stopped');
  await tick(500);
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([opened]);
  await tick(1200);
  await offerLater();
  expect(r.injections(), 'queue is free once the pause has run out').toEqual([r.prompt, expect.stringContaining('选哪份')]);
  expect(r.audio).toEqual([]);
});

it('ends the pause with a line given up before it was created', async () => {
  const r = await replay();
  r.vad();
  r.user('等等，别说了', 'stop');
  await tick(300);
  const mark = r.frames().length;
  r.vad();
  r.emit('response.created', { response: { id: 'late' } });
  r.frame('late', 'late1');
  expect(r.checks()).toMatchObject([{ attempt: 1, outcome: 'interrupted' }]);
  await tick(20000);
  // The caller is still talking. The discarded response stalls and is cancelled like any other.
  expect(r.frames().slice(mark).map(f => f.type)).toEqual(['response.cancel']);
  expect(r.audio).toEqual([]);
  expect(r.captions()).toEqual([]);
  expect(r.injections()).toEqual([r.prompt]);
});

it.each(['after a mismatch', 'after a lost create'])('delivers the retry when words without a final come %s', async timing => {
  const r = await replay();
  harness.speechKind = 'unavailable';
  if (timing === 'after a mismatch') await r.answer('bad', denial);
  r.vad();
  r.partial('今晚节目', 'tv');
  if (timing === 'after a lost create') await tick(6000);
  r.emit('input_audio_buffer.speech_stopped');
  await tick(3000);
  expect(r.injections(), 'the retry leaves no deadline to wait for').toEqual([r.prompt, r.prompt]);
  await r.answer('retry', opened);
  expect(r.audio).toEqual(['retry1', 'retry2', 'retry3']);
  expect(r.saved()).toEqual([opened]);
});
