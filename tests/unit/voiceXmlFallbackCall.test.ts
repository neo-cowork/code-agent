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
    listSessions: async () => [],
    getMessages: async () => [],
    getSessionMetadata: () => undefined,
    addMessageToSession: vi.fn(),
    patchSessionMetadata: async () => undefined,
  }),
}));
vi.mock('../../src/host/services/infra/logger', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { createLogger: () => logger, logger };
});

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
      // No native function calls were issued in this conversation.
      if (frame.item?.type === 'function_call_output') {
        this.emit('message', JSON.stringify({
          type: 'error', error: { message: 'Unknown function call id: ' + frame.item.call_id },
        }));
      }
    }
    ping() { this.emit('pong'); }
    close() { this.readyState = 3; }
    terminate() { this.close(); }
  } };
});

it('misheard final and XML cancel keep the call alive with an honest empty receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-xml-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  vi.stubEnv('CODE_AGENT_HOME', dir);
  vi.stubEnv('DASHSCOPE_API_KEY', undefined);
  const client = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: vi.fn(), close: vi.fn() });
  try {
    await attachVoiceClient(client as unknown as Parameters<typeof attachVoiceClient>[0], 'xml-session');
    const id = getActiveVoiceSessionId();
    expect(id).toBeTruthy();
    const upstream = sockets[0];
    const emit = (type: string, fields = {}) => upstream.emit('message', JSON.stringify({ type, ...fields }));
    const frames = () => upstream.sent.map(raw => JSON.parse(raw));
    emit('input_audio_buffer.speech_started');
    emit('input_audio_buffer.speech_stopped');
    emit('conversation.item.input_audio_transcription.completed', {
      item_id: 'item', transcript: '请打开文本编辑。等等，先别别打。',
    });
    await vi.waitFor(() => expect(frames().some(f => f.type === 'response.create')).toBe(true));
    const response = { id: 'xml' };
    emit('response.created', { response });
    emit('response.audio_transcript.done', { response_id: response.id, transcript: '<invoke name="cancel_task"></invoke>' });
    const mark = upstream.sent.length;
    emit('response.done', { response });
    await vi.waitFor(() => expect(frames().slice(mark).some(f => f.type === 'conversation.item.create')).toBe(true));
    const errors = client.send.mock.calls.filter(([raw]) => typeof raw === 'string' && JSON.parse(raw).type === 'error');
    expect(errors).toEqual([]);
    expect(getActiveVoiceSessionId()).toBe(id);
    const results = frames().slice(mark).filter(f => f.type === 'conversation.item.create');
    expect(results).toHaveLength(1);
    expect(results[0].item.type).toBe('message');
    const text = results[0].item.content[0].text;
    expect(text).toMatch(/^\[BACKEND\] .*没有在跑的活.*什么都没停.*不要说.*取消.*停止/);
    console.info('xml-call ' + JSON.stringify({ text, errors, active: getActiveVoiceSessionId() === id }));
  } finally {
    await endActiveVoiceSession();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
