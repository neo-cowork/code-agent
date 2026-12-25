// @vitest-environment jsdom
// useVoiceInput：MediaRecorder 录音 → IPC ASR 转写的较重媒体 hook。
// stub navigator.mediaDevices.getUserMedia / window.MediaRecorder / AudioContext，
// mock ipcService（settings 加载 + transcribeSpeech）。覆盖支持检测 / 权限错误 /
// 录音→onstop→转写成功失败 / 太短 / retry / toggle / clearError / 设置事件更新。
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { classifyVoiceInputError, resolveHostSpeechErrorMessage, type VoiceInputFailureCode } from '../../../src/renderer/utils/voiceInputError';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { SpeechTranscribeResult } from '../../../src/shared/contract/speech';

const ipc = vi.hoisted(() => ({
  isAvailable: vi.fn(() => true),
  invokeDomain: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ speech: {} })),
  transcribeSpeech: vi.fn(async (..._args: unknown[]): Promise<SpeechTranscribeResult | null> => ({ success: true, text: '你好世界' })),
}));
const pipeline = vi.hoisted(() => ({
  callbacks: null as null | {
    onFrame: (frame: Int16Array) => void;
    onLevels?: (mic: number, playback: number) => void;
    onError?: (code: string) => void;
  },
  inputDevice: undefined as undefined | { label: string; webDeviceId?: string },
  resolveConstraints: vi.fn(async () => ({})),
  start: vi.fn(async () => undefined),
  stop: vi.fn(),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    isAvailable: () => ipc.isAvailable(),
    invokeDomain: (...a: unknown[]) => ipc.invokeDomain(...a),
    transcribeSpeech: (...a: unknown[]) => ipc.transcribeSpeech(...a),
  },
}));
vi.mock('../../../src/renderer/services/voiceAudioPipeline', () => ({
  VoiceAudioPipeline: class {
    constructor(
      callbacks: typeof pipeline.callbacks,
      inputDevice?: { label: string; webDeviceId?: string },
    ) {
      pipeline.callbacks = callbacks;
      pipeline.inputDevice = inputDevice;
    }
    start = pipeline.start;
    stop = pipeline.stop;
  },
  resolveVoiceAudioCaptureConstraints: pipeline.resolveConstraints,
}));
vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { useVoiceInput } from '../../../src/renderer/hooks/useVoiceInput';

// --- 媒体 stub ---
let lastRecorder: FakeMediaRecorder | null = null;
let getUserMediaImpl: () => Promise<MediaStream>;

class FakeMediaRecorder {
  state = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void | Promise<void>) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public stream: MediaStream, public opts: { mimeType: string }) {}
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
  }
}

// 工厂包装：捕获最近创建的实例（避免在构造器里 alias this 触发 eslint no-this-alias）
function makeMediaRecorder(stream: MediaStream, opts: { mimeType: string }) {
  const recorder = new FakeMediaRecorder(stream, opts);
  lastRecorder = recorder;
  return recorder;
}
makeMediaRecorder.isTypeSupported = () => true;

function fakeStream(): MediaStream {
  return { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
}

function installMedia() {
  // jsdom 的 Blob 不实现 arrayBuffer()，转写链路需要它
  if (typeof Blob.prototype.arrayBuffer !== 'function') {
    Blob.prototype.arrayBuffer = function arrayBuffer() {
      return Promise.resolve(new ArrayBuffer(8));
    };
  }
  getUserMediaImpl = () => Promise.resolve(fakeStream());
  (navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
    getUserMedia: () => getUserMediaImpl(),
  };
  (window as unknown as { MediaRecorder: unknown }).MediaRecorder = makeMediaRecorder;
  // AudioContext stub（level meter）
  (window as unknown as { AudioContext: unknown }).AudioContext = class {
    state = 'running';
    createAnalyser() {
      return { fftSize: 0, smoothingTimeConstant: 0, getByteTimeDomainData: () => {} };
    }
    createMediaStreamSource() {
      return { connect: () => {}, disconnect: () => {} };
    }
    close() {
      return Promise.resolve();
    }
  };
}

// 用 Date.now spy 控制时间（不能用 fake timers——会和 RTL waitFor 的定时器轮询死锁）
let nowVal = 1_000_000;

beforeEach(() => {
  useAppStore.setState({ language: 'zh' });
  vi.clearAllMocks();
  nowVal = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => nowVal);
  ipc.isAvailable.mockReturnValue(true);
  ipc.invokeDomain.mockResolvedValue({ speech: { enabled: true } });
  ipc.transcribeSpeech.mockResolvedValue({ success: true, text: '你好世界' });
  lastRecorder = null;
  pipeline.callbacks = null;
  pipeline.inputDevice = undefined;
  pipeline.resolveConstraints.mockResolvedValue({});
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ configured: false }),
  })));
  installMedia();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// 完整录音 → 停止 → 转写 的驱动器
async function recordAndStop(view: { result: { current: { start: () => void } } }, elapsedMs = 2000) {
  await act(async () => {
    await view.result.current.start();
  });
  // 模拟收到音频块
  act(() => {
    lastRecorder!.ondataavailable?.({ data: new Blob(['audio'], { type: 'audio/webm' }) });
  });
  // 推进时间让 finalDuration >= 1
  nowVal = 1_000_000 + elapsedMs;
  await act(async () => {
    await lastRecorder!.onstop?.();
  });
}

describe('支持检测与前置校验', () => {
  it('设置关闭 → DISABLED', async () => {
    ipc.invokeDomain.mockResolvedValue({ speech: { enabled: false } });
    const { result } = renderHook(() => useVoiceInput());
    await waitFor(() => expect(result.current.isEnabled).toBe(false));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.errorCode).toBe('DISABLED');
  });

  it('MediaRecorder 不存在 → UNSUPPORTED', async () => {
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
    const { result } = renderHook(() => useVoiceInput());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.errorCode).toBe('UNSUPPORTED');
    expect(result.current.isSupported).toBe(false);
    // Codex 审计：unsupported 分支应与 DISABLED 分支对称设 status='error'，
    // 否则 UI 停在 idle 却持有错误（曾经的生产不一致，本 PR 一并修复）
    expect(result.current.status).toBe('error');
  });
});

describe('麦克风权限错误', () => {
  it('NotAllowedError → MICROPHONE_PERMISSION_DENIED', async () => {
    getUserMediaImpl = () => {
      const e = new Error('denied');
      e.name = 'NotAllowedError';
      return Promise.reject(e);
    };
    const { result } = renderHook(() => useVoiceInput());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.errorCode).toBe('MICROPHONE_PERMISSION_DENIED');
  });

  it.each([
    ['denied', 'MICROPHONE_PERMISSION_DENIED'],
    ['prompt', 'MICROPHONE_UNAVAILABLE'],
    ['granted', 'MICROPHONE_UNAVAILABLE'],
    ['throws', 'MICROPHONE_UNAVAILABLE'],
  ])('NotFoundError + %s → %s, then records after recovery', async (state, expected) => {
    const query = vi.fn(async () => {
      if (state === 'throws') throw new TypeError('unsupported');
      return { state };
    });
    vi.stubGlobal('navigator', { mediaDevices: navigator.mediaDevices, permissions: { query } });
    getUserMediaImpl = async () => { throw new DOMException('missing', 'NotFoundError'); };
    const { result } = renderHook(() => useVoiceInput());
    await act(async () => { await result.current.start(); });
    expect(result.current.errorCode).toBe(expected);
    expect(query).toHaveBeenCalledWith({ name: 'microphone' });

    query.mockResolvedValue({ state: 'granted' });
    getUserMediaImpl = async () => fakeStream();
    await act(async () => {
      result.current.clearError();
      await result.current.start();
    });
    expect(result.current.status).toBe('recording');
    expect(result.current.errorCode).toBeNull();
  });

  it.each([
    ['permission-code', 'prompt', 'MICROPHONE_PERMISSION_DENIED'],
    ['NotAllowedError', 'prompt', 'MICROPHONE_PERMISSION_DENIED'],
    ['callback', 'denied', 'MICROPHONE_PERMISSION_DENIED'],
    ['reject', 'denied', 'MICROPHONE_PERMISSION_DENIED'],
    ['callback', 'prompt', 'MICROPHONE_UNAVAILABLE'],
    ['reject', 'granted', 'MICROPHONE_UNAVAILABLE'],
  ])('stream %s + %s → %s', async (route, state, expected) => {
    vi.stubGlobal('navigator', {
      mediaDevices: navigator.mediaDevices, permissions: { query: async () => ({ state }) },
    });
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ configured: true }) }));
    vi.stubGlobal('WebSocket', class {
      static OPEN = 1;
      readyState = 1;
      onopen?: () => void;
      constructor() { queueMicrotask(() => this.onopen?.()); }
      close() { this.readyState = 3; }
    });
    pipeline.start.mockImplementationOnce(async () => {
      if (route === 'reject') throw new DOMException('missing', 'NotFoundError');
      if (route === 'NotAllowedError') throw new DOMException('blocked', 'NotAllowedError');
      pipeline.callbacks?.onError?.(route === 'permission-code' ? 'MICROPHONE_PERMISSION_DENIED' : 'AUDIO_CAPTURE_FAILED');
    });
    const { result } = renderHook(() => useVoiceInput());
    await act(async () => { await result.current.start(); });
    expect(result.current.errorCode).toBe(expected);
    expect(result.current.status).toBe('error');
  });

  it('其他错误 → MICROPHONE_UNAVAILABLE', async () => {
    getUserMediaImpl = () => Promise.reject(new Error('busy'));
    const { result } = renderHook(() => useVoiceInput());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.errorCode).toBe('MICROPHONE_UNAVAILABLE');
  });
});

describe('录音 → 转写主链路', () => {
  it('流式结果从 partial 演进到 final，并复用 PCM 管线', async () => {
    class FakeWebSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = FakeWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      sent: unknown[] = [];
      send(data: unknown) {
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
      open() {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.();
      }
      message(data: object) {
        this.onmessage?.({ data: JSON.stringify(data) });
      }
    }

    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ configured: true }),
    })));
    vi.stubGlobal('WebSocket', class extends FakeWebSocket {
      constructor() {
        super();
        sockets.push(this);
      }
    });
    ipc.invokeDomain.mockResolvedValue({
      speech: { enabled: true, mode: 'stream' },
      voice: { inputDevice: { label: ' Studio Mic ', webDeviceId: 'cached-id' } },
    });
    const onTranscript = vi.fn();
    const view = renderHook(() => useVoiceInput({ onTranscript }));
    await waitFor(() => expect(view.result.current.settings.mode).toBe('stream'));

    await act(async () => {
      await view.result.current.start();
    });
    expect(fetch).toHaveBeenCalledWith('/api/speech/status');
    await act(async () => {
      sockets[0].open();
    });
    expect(pipeline.start).toHaveBeenCalledTimes(1);
    expect(pipeline.inputDevice).toEqual({ label: 'Studio Mic', webDeviceId: 'cached-id' });

    act(() => {
      sockets[0].message({ type: 'partial', text: '你', sentenceId: 3 });
    });
    expect(view.result.current.partialText).toBe('你');

    act(() => {
      sockets[0].message({ type: 'final', text: '你好', sentenceId: 3 });
    });
    expect(view.result.current.partialText).toBe('你好');
    expect(onTranscript).toHaveBeenCalledWith(
      '你好',
      expect.objectContaining({ success: true, text: '你好' }),
    );

    act(() => {
      view.result.current.stop();
    });
    expect(pipeline.stop).toHaveBeenCalled();
    expect(sockets[0].sent).toContain(JSON.stringify({ type: 'stop' }));
  });

  it('成功转写 → 回调 onTranscript，状态回 idle', async () => {
    const onTranscript = vi.fn();
    const view = renderHook(() => useVoiceInput({ onTranscript }));
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    // Codex 审计：断言 ASR 选项被透传——source='composer' 与 durationSeconds 是 load-bearing，
    // 丢了会让计费/上下文归属错乱却仍绿
    expect(ipc.transcribeSpeech).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      expect.objectContaining({ source: 'composer', durationSeconds: 2, mode: expect.anything(), language: expect.anything() }),
    );
    expect(onTranscript).toHaveBeenCalledWith('你好世界', expect.objectContaining({ success: true }));
    expect(view.result.current.status).toBe('idle');
  });

  it('录音太短（<1s）→ AUDIO_TOO_SHORT', async () => {
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await act(async () => {
      await view.result.current.start();
    });
    act(() => {
      lastRecorder!.ondataavailable?.({ data: new Blob(['a'], { type: 'audio/webm' }) });
    });
    // 不推进时间 → finalDuration 0
    await act(async () => {
      await lastRecorder!.onstop?.();
    });
    expect(view.result.current.errorCode).toBe('AUDIO_TOO_SHORT');
  });

  it('转写返回 success=false → error 状态', async () => {
    ipc.transcribeSpeech.mockResolvedValue({ success: false, error: 'ASR 挂了', code: 'ASR_FAIL' });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.status).toBe('error');
    expect(view.result.current.error).toContain('ASR 挂了');
  });

  it('本机缺语音模型：missingComponent 和 errorCode 一起留下，clearError 一起清掉', async () => {
    ipc.transcribeSpeech.mockResolvedValue({
      success: false,
      error: 'Local transcription is not set up: speech model missing (ggml-large-v3-turbo.bin)',
      code: 'NOT_INITIALIZED',
      missingComponent: 'speech-model',
      recoverable: true,
    });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.status).toBe('error');
    expect(view.result.current.errorCode).toBe('NOT_INITIALIZED');
    expect(view.result.current.missingComponent).toBe('speech-model');
    expect(view.result.current.canRetry).toBe(true);
    act(() => view.result.current.clearError());
    expect(view.result.current.errorCode).toBeNull();
    expect(view.result.current.missingComponent).toBeNull();
  });

  it('转写服务不可用（返回 null）→ error', async () => {
    ipc.transcribeSpeech.mockResolvedValue(null);
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.status).toBe('error');
  });
});

describe('stop / toggle / retry / clearError', () => {
  it('stop 在录音中触发 recorder.stop', async () => {
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await act(async () => {
      await view.result.current.start();
    });
    const stopSpy = vi.spyOn(lastRecorder!, 'stop');
    act(() => view.result.current.stop());
    expect(stopSpy).toHaveBeenCalled();
  });

  it('retry 复用 pendingAudio 重新转写（失败后可重试）', async () => {
    ipc.transcribeSpeech.mockResolvedValueOnce({ success: false, error: 'x', recoverable: true });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.status).toBe('error');
    expect(view.result.current.canRetry).toBe(true);
    ipc.transcribeSpeech.mockResolvedValueOnce({ success: true, text: '重试成功' });
    await act(async () => {
      view.result.current.retry();
    });
    await waitFor(() => expect(view.result.current.status).toBe('idle'));
  });

  it('前置门错误（unsupported）清掉残留 pendingAudio，canRetry 不误亮', async () => {
    // 先制造一次可重试失败 → pendingAudio 留存、canRetry 亮
    ipc.transcribeSpeech.mockResolvedValueOnce({ success: false, error: 'x', recoverable: true });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.canRetry).toBe(true);
    // 再走 unsupported 前置门 → 应清掉残留，canRetry 归 false
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
    await act(async () => {
      await view.result.current.start();
    });
    expect(view.result.current.errorCode).toBe('UNSUPPORTED');
    expect(view.result.current.canRetry).toBe(false);
  });

  it('前置门错误（disabled）同样清掉残留 pendingAudio，canRetry 不误亮', async () => {
    // 与 unsupported 分支对称：先制造可重试失败 → 再关闭语音输入再点开始
    ipc.transcribeSpeech.mockResolvedValueOnce({ success: false, error: 'x', recoverable: true });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.canRetry).toBe(true);
    // 设置事件关闭语音输入 → 走 DISABLED 前置门
    act(() => {
      window.dispatchEvent(new CustomEvent('voice-input-settings-updated', { detail: { enabled: false } }));
    });
    await act(async () => {
      await view.result.current.start();
    });
    expect(view.result.current.errorCode).toBe('DISABLED');
    expect(view.result.current.canRetry).toBe(false);
  });

  it('clearError 复位状态', async () => {
    getUserMediaImpl = () => Promise.reject(new Error('busy'));
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await act(async () => {
      await view.result.current.start();
    });
    expect(view.result.current.status).toBe('error');
    act(() => view.result.current.clearError());
    expect(view.result.current.status).toBe('idle');
    expect(view.result.current.error).toBeNull();
  });
});

describe('设置加载与事件更新', () => {
  it('挂载从 IPC 拉取 speech 设置', async () => {
    renderHook(() => useVoiceInput());
    await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalledWith(expect.anything(), 'get'));
  });

  it('VOICE_INPUT_SETTINGS_UPDATED_EVENT 更新设置', async () => {
    const { result } = renderHook(() => useVoiceInput());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));
    act(() => {
      window.dispatchEvent(new CustomEvent('voice-input-settings-updated', { detail: { enabled: false } }));
    });
    expect(result.current.isEnabled).toBe(false);
  });

  it('整段口述开麦前刷新并使用 voice.inputDevice', async () => {
    ipc.invokeDomain.mockResolvedValue({
      speech: { enabled: true, mode: 'local-first' },
      voice: { inputDevice: { label: ' USB Mic ', webDeviceId: 'device-7' } },
    });
    const { result } = renderHook(() => useVoiceInput());
    await waitFor(() => expect(result.current.settings.mode).toBe('local-first'));

    await act(async () => {
      await result.current.start();
    });

    expect(pipeline.resolveConstraints).toHaveBeenCalledWith(
      {
        label: 'USB Mic',
        webDeviceId: 'device-7',
      },
      {},
    );
  });
});

const hookFailures = {
  disabled: ['DISABLED', '语音输入已关闭', 'unknown'],
  unsupported: ['UNSUPPORTED', '您的浏览器不支持语音输入', 'unknown'],
  microphoneDenied: ['MICROPHONE_PERMISSION_DENIED', '请允许麦克风权限', 'mic-permission'],
  microphoneUnavailable: ['MICROPHONE_UNAVAILABLE', '无法访问麦克风', 'unknown'],
  recordingFailed: ['RECORDING_ERROR', '录音出错', 'unknown'],
  recordingTooShort: ['AUDIO_TOO_SHORT', '录音时间太短，请说话后再松手', 'unknown'],
  transcriptionFailed: ['TRANSCRIPTION_FAILED', '转写失败', 'unknown'],
  transcriptionUnavailable: ['TRANSCRIPTION_FAILED', '转写服务不可用', 'unknown'],
  streamRecognitionFailed: ['SPEECH_NO_CHANNEL', '实时语音识别失败', 'config'],
  streamConnectionFailed: ['SPEECH_NETWORK', '实时语音连接失败', 'network'],
  streamDisconnected: ['SPEECH_NETWORK', '实时语音连接意外断开', 'network'],
  streamConnectFailed: ['SPEECH_NETWORK', '无法建立实时语音连接', 'network'],
  streamNotReady: ['SPEECH_NETWORK', '实时语音连接尚未就绪', 'network'],
} satisfies Record<VoiceInputFailureCode, [string, string, ReturnType<typeof classifyVoiceInputError>]>;

describe('voice guidance does not depend on the UI language', () => {
  it.each(Object.entries(hookFailures))('%s retains the pre-change kind in zh and en', (localCode, [code, original, kind]) => {
    const failureCode = localCode as VoiceInputFailureCode;
    expect(classifyVoiceInputError(code, original, null)).toBe(kind);
    expect(languages.zh.voiceInputFailures[failureCode]).toBe(original);
    for (const language of ['zh', 'en'] as const) {
      expect(classifyVoiceInputError(code, languages[language].voiceInputFailures[failureCode], null, undefined, failureCode)).toBe(kind);
    }
  });

  it('publishes a stable local failure code when the English UI cannot open a microphone', async () => {
    useAppStore.setState({ language: 'en' });
    getUserMediaImpl = async () => { throw new DOMException('missing', 'NotFoundError'); };
    const { result } = renderHook(() => useVoiceInput());
    await act(async () => { await result.current.start(); });
    const { error, errorCode, localFailureCode, missingComponent } = result.current;
    expect(error).toBe('Could not access the microphone');
    expect(localFailureCode).toBe('microphoneUnavailable');
    expect(classifyVoiceInputError(errorCode, error, missingComponent, undefined, localFailureCode)).toBe('unknown');
  });

  const hostSpeechFailures = [
    ['dashscope missing key (stream)', 'SPEECH_NO_CHANNEL', 'SPEECH_NO_CHANNEL', '未配置 DashScope API Key', null, 'dashscope', 'stream', 'config', '未配置 DashScope API Key', 'DashScope API key is not configured'],
    ['groq missing key (cloud-only)', 'SPEECH_NO_CHANNEL', 'SPEECH_NO_CHANNEL', '语音转文字没有可用通道：本地识别不可用，云端识别未配置 Groq API Key。', null, 'groq', 'cloud-only', 'config', '说完再转写需要 Groq 密钥，你还没有填写。', 'Transcribe after speaking needs a Groq API key, and none is saved yet.'],
    ['groq missing key (local-first)', 'SPEECH_NO_CHANNEL', 'SPEECH_NO_CHANNEL', '语音转文字没有可用通道：本地识别不可用，云端识别未配置 Groq API Key。', null, 'groq', 'local-first', 'config', '本机识别不可用，也还没有填写 Groq 密钥。', "Local transcription isn't available and no Groq API key is saved yet."],
    ['empty speech result', 'EMPTY_RESULT', 'EMPTY_RESULT', '未识别到语音内容', null, undefined, 'local-first', 'unknown', '未识别到语音内容', 'No speech was detected'],
    ['hallucination filtered', 'HALLUCINATION', 'HALLUCINATION', '未识别到有效语音，请重新说话', null, undefined, 'local-first', 'unknown', '未识别到有效语音，请重新说话', 'No clear speech was recognized. Please try speaking again.'],
    ['speech disabled on host', 'DISABLED', 'DISABLED', '语音输入已关闭', null, undefined, 'local-first', 'unknown', '语音输入已关闭', 'Voice input is turned off'],
    ['audio file too large', 'AUDIO_TOO_LARGE', 'AUDIO_TOO_LARGE', '音频文件过大（最大 50MB）', null, undefined, 'local-first', 'unknown', '音频文件过大（最大 50MB）', 'Audio file is too large (max 50 MB)'],
    ['audio too short on host', 'AUDIO_TOO_SHORT', 'AUDIO_TOO_SHORT', '录音时间太短，请说话后再松手', null, undefined, 'local-first', 'unknown', '录音时间太短，请说话后再松手', 'The recording was too short. Speak before releasing the button.'],
    ['invalid audio args', 'INVALID_ARGS', 'INVALID_ARGS', '未提供音频数据', null, undefined, 'local-first', 'unknown', '未提供有效音频或格式不受支持', 'Invalid or unsupported audio data'],
    ['long audio segmentation failed', 'SEGMENT_FAILED', 'SEGMENT_FAILED', '长语音分段失败: exit 1', null, undefined, 'local-first', 'unknown', '长语音分段失败', 'Could not split the long recording'],
    ['audio file missing', 'FS_ERROR', 'FS_ERROR', '文件不存在: /tmp/a.wav', null, undefined, 'local-only', 'unknown', '音频文件不可用', 'Audio file is unavailable'],
    ['local transcription timeout', 'TIMEOUT', 'TIMEOUT', '转写超时（超过 300 秒）。', null, undefined, 'local-only', 'unknown', '语音转写超时，请重试', 'Speech transcription timed out. Please try again.'],
    ['audio conversion failed', 'UNKNOWN', 'AUDIO_CONVERT_FAILED', '音频转换失败: exit 1', null, undefined, 'local-only', 'unknown', '音频转换失败', 'Could not convert the audio'],
  ] as const;

  it.each(hostSpeechFailures)(
    'host failure %s keeps the pre-change kind and localizes text in zh and en',
    (_label, oldCode, newCode, originalZh, missingComponent, missingCredential, mode, expectedKind, expectedZh, expectedEn) => {
      // Pre-change classification on the legacy Chinese message:
      expect(classifyVoiceInputError(oldCode, originalZh, missingComponent)).toBe(expectedKind);
      // Localized text matches expectations and never leaks CJK in en:
      const zhText = resolveHostSpeechErrorMessage(newCode, missingCredential, mode, languages.zh);
      const enText = resolveHostSpeechErrorMessage(newCode, missingCredential, mode, languages.en);
      expect(zhText).toBe(expectedZh);
      expect(enText).toBe(expectedEn);
      expect(enText).not.toMatch(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/);
      // Post-change classification in zh and en without relying on Chinese text:
      expect(classifyVoiceInputError(newCode, zhText, missingComponent, missingCredential)).toBe(expectedKind);
      expect(classifyVoiceInputError(newCode, enText, missingComponent, missingCredential)).toBe(expectedKind);
    },
  );

  it('propagates missingCredential=dashscope from stream WebSocket errors in English and Chinese', async () => {
    class ErrorWebSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = ErrorWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
      emitError(payload: object) {
        this.onmessage?.({ data: JSON.stringify(payload) });
      }
    }
    const sockets: ErrorWebSocket[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ configured: true }) })));
    vi.stubGlobal('WebSocket', class extends ErrorWebSocket {
      constructor() {
        super();
        sockets.push(this);
      }
    });
    ipc.invokeDomain.mockResolvedValue({ speech: { enabled: true, mode: 'stream' } });

    useAppStore.setState({ language: 'en' });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.settings.mode).toBe('stream'));
    await act(async () => { await view.result.current.start(); });
    act(() => {
      sockets[0].emitError({
        type: 'error',
        code: 'SPEECH_NO_CHANNEL',
        missingCredential: 'dashscope',
        message: 'DashScope API key is not configured',
      });
    });

    expect(view.result.current.errorCode).toBe('SPEECH_NO_CHANNEL');
    expect(view.result.current.missingCredential).toBe('dashscope');
    expect(view.result.current.error).toBe('DashScope API key is not configured');
    expect(classifyVoiceInputError(
      view.result.current.errorCode,
      view.result.current.error,
      view.result.current.missingComponent,
      view.result.current.missingCredential,
    )).toBe('config');

    act(() => { useAppStore.setState({ language: 'zh' }); });
    expect(view.result.current.error).toBe('未配置 DashScope API Key');
  });

  it('localizes known speechTranscriptionService Chinese errors in English UI', async () => {
    useAppStore.setState({ language: 'en' });
    ipc.transcribeSpeech.mockResolvedValueOnce({
      success: false,
      code: 'HALLUCINATION',
      error: '未识别到有效语音，请重新说话',
      hallucination: true,
      recoverable: true,
    });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);
    expect(view.result.current.status).toBe('error');
    expect(view.result.current.error).toBe('No clear speech was recognized. Please try speaking again.');
    expect(view.result.current.error).not.toMatch(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/);
    expect(classifyVoiceInputError(view.result.current.errorCode, view.result.current.error, null)).toBe('unknown');
  });
});
