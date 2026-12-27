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
import {
  SPEECH_FAILURE_REASONS,
  type SpeechFailureDetail,
  type SpeechMissingCredential,
  type SpeechTranscribeResult,
} from '../../../src/shared/contract/speech';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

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

  // 服务端语音失败对照表：改动前的中文原文（服务端逐字节）→ 改动前的分类；
  // 改动后只凭 code / missingCredential / failure.reason 分类和取文案，中英文同一分类，中文文案逐字不变。
  // 改动前的分类用「只给 code + 中文原文、不给任何结构化字段」求得，那正是当时界面拿到的全部信息。
  const timeoutZh = '转写超时（超过 300 秒）。可尝试：\n- 使用更小的模型（如 base 或 small）\n- 增加线程数\n- 分割长音频';
  const groqNoChannelZh = '语音转文字没有可用通道：本地识别不可用，云端识别未配置 Groq API Key。';
  const hostSpeechFailures: Array<{
    label: string;
    code: string;
    hostZh: string;
    mode: 'stream' | 'local-first' | 'local-only' | 'cloud-only';
    kind: ReturnType<typeof classifyVoiceInputError>;
    credential?: SpeechMissingCredential;
    failure?: SpeechFailureDetail;
    /** 缺凭证的两条在改动前就由错误卡换成设置引导文案，中文界面显示的不是服务端原文。 */
    zh?: string;
    en: string;
  }> = [
    { label: 'stream: no DashScope key (dictationStreamService)', code: 'SPEECH_NO_CHANNEL', hostZh: '未配置 DashScope API Key', mode: 'stream', kind: 'config', credential: 'dashscope', en: 'DashScope API key is not configured' },
    { label: 'cloud-only: no Groq key', code: 'SPEECH_NO_CHANNEL', hostZh: groqNoChannelZh, mode: 'cloud-only', kind: 'config', credential: 'groq', zh: '说完再转写需要 Groq 密钥，你还没有填写。', en: 'Transcribe after speaking needs a Groq API key, and none is saved yet.' },
    { label: 'local-first: local unavailable and no Groq key', code: 'SPEECH_NO_CHANNEL', hostZh: groqNoChannelZh, mode: 'local-first', kind: 'config', credential: 'groq', zh: '本机识别不可用，也还没有填写 Groq 密钥。', en: "Local transcription isn't available and no Groq API key is saved yet." },
    { label: 'no speech in the result', code: 'EMPTY_RESULT', hostZh: '未识别到语音内容', mode: 'local-first', kind: 'unknown', failure: { reason: 'noSpeech' }, en: 'No speech was detected' },
    { label: 'hallucination filtered', code: 'HALLUCINATION', hostZh: '未识别到有效语音，请重新说话', mode: 'local-first', kind: 'unknown', failure: { reason: 'hallucination' }, en: 'No clear speech was recognized. Please try speaking again.' },
    { label: 'voice input disabled on the host', code: 'DISABLED', hostZh: '语音输入已关闭', mode: 'local-first', kind: 'unknown', failure: { reason: 'disabled' }, en: 'Voice input is turned off' },
    { label: 'audio too large', code: 'AUDIO_TOO_LARGE', hostZh: '音频文件过大（最大 50MB）', mode: 'local-first', kind: 'unknown', failure: { reason: 'audioTooLarge' }, en: 'Audio file is too large (max 50 MB)' },
    { label: 'audio too short on the host', code: 'AUDIO_TOO_SHORT', hostZh: '录音时间太短，请说话后再松手', mode: 'local-first', kind: 'unknown', failure: { reason: 'audioTooShort' }, en: 'The recording was too short. Speak before releasing the button.' },
    { label: 'no audio data', code: 'INVALID_ARGS', hostZh: '未提供音频数据', mode: 'local-first', kind: 'unknown', failure: { reason: 'audioDataMissing' }, en: 'No audio data was provided' },
    { label: 'unsupported audio format', code: 'INVALID_ARGS', hostZh: '不支持的音频格式: .xyz。支持: .wav, .mp3', mode: 'local-only', kind: 'unknown', failure: { reason: 'audioFormatUnsupported', params: { ext: '.xyz', supported: '.wav, .mp3' } }, en: 'Unsupported audio format: .xyz. Supported: .wav, .mp3' },
    { label: 'audio file missing', code: 'FS_ERROR', hostZh: '文件不存在: /tmp/录音/a.wav', mode: 'local-only', kind: 'unknown', failure: { reason: 'audioFileMissing', params: { path: '/tmp/录音/a.wav' } }, en: 'The audio file could not be found' },
    { label: 'audio conversion failed', code: 'UNKNOWN', hostZh: '音频转换失败: Command failed: ffmpeg $& 出错', mode: 'local-only', kind: 'unknown', failure: { reason: 'audioConvertFailed', params: { detail: 'Command failed: ffmpeg $& 出错' } }, en: 'Could not convert the audio' },
    { label: 'long recording split failed', code: 'SEGMENT_FAILED', hostZh: '长语音分段失败: Command failed: ffmpeg', mode: 'cloud-only', kind: 'unknown', failure: { reason: 'segmentFailed', params: { detail: 'Command failed: ffmpeg' } }, en: 'Could not split the long recording' },
    { label: 'long recording split produced nothing', code: 'EMPTY_RESULT', hostZh: '长语音分段结果为空。', mode: 'local-first', kind: 'unknown', failure: { reason: 'segmentsEmpty' }, en: 'Splitting the long recording produced no audio' },
    { label: 'local transcript empty', code: 'EMPTY_RESULT', hostZh: '转写结果为空，可能音频中没有可识别的语音内容。', mode: 'local-only', kind: 'unknown', failure: { reason: 'transcriptEmpty' }, en: 'The transcript is empty. The audio may not contain recognizable speech.' },
    { label: 'local transcription timeout', code: 'TIMEOUT', hostZh: timeoutZh, mode: 'local-only', kind: 'unknown', failure: { reason: 'timeout', params: { seconds: 300 } }, en: 'Transcription timed out (over 300 seconds). Try a smaller model, more threads, or a shorter recording.' },
  ];

  it('covers every failure reason in the speech contract', () => {
    const covered = new Set(hostSpeechFailures.flatMap((row) => (row.failure ? [row.failure.reason] : [])));
    expect([...covered].sort()).toEqual([...SPEECH_FAILURE_REASONS].sort());
  });

  it.each(hostSpeechFailures)(
    'host failure "$label" keeps the pre-change kind and shows UI-language text',
    ({ code, hostZh, mode, kind, credential, failure, zh, en }) => {
      // Before: the UI only had the code and the Chinese host text.
      expect(classifyVoiceInputError(code, hostZh, null)).toBe(kind);

      const zhText = resolveHostSpeechErrorMessage(code, credential, mode, languages.zh, failure);
      const enText = resolveHostSpeechErrorMessage(code, credential, mode, languages.en, failure);
      // Chinese stays byte-identical to what the Chinese UI showed before.
      expect(zhText).toBe(zh ?? hostZh);
      expect(enText).toBe(en);
      expect(enText).not.toMatch(CJK);

      // After: same kind in both languages, decided by structured fields. The message passed
      // here is deliberately the other language's text to prove it is not consulted.
      expect(classifyVoiceInputError(code, enText, null, credential, undefined, failure?.reason)).toBe(kind);
      expect(classifyVoiceInputError(code, zhText, null, credential, undefined, failure?.reason)).toBe(kind);
    },
  );

  it.each([
    ['Chinese raw text', 'SPEECH_NO_CHANNEL', '上游返回未知中文报错', 'config'],
    ['English raw text', 'SPEECH_NO_CHANNEL', 'Client network socket disconnected before secure TLS connection was established', 'network'],
    ['Chinese raw text', 'TRANSCRIPTION_FAILED', '上游返回未知中文报错', 'unknown'],
    ['English raw text', 'TRANSCRIPTION_FAILED', 'Request failed with status code 400', 'network'],
    ['English raw text', 'UNKNOWN', 'whisper-cli exited with code 1', 'network'],
  ] as const)('unknown raw platform error (%s, %s) keeps the current fallback and has no translation', (_label, code, raw, kind) => {
    expect(classifyVoiceInputError(code, raw, null)).toBe(kind);
    expect(resolveHostSpeechErrorMessage(code, undefined, 'local-first', languages.en)).toBeNull();
    expect(resolveHostSpeechErrorMessage(code, undefined, 'local-first', languages.zh)).toBeNull();
  });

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

  it('shows a known host failure in the UI language and drops its reason once the error is cleared', async () => {
    useAppStore.setState({ language: 'en' });
    ipc.transcribeSpeech.mockResolvedValueOnce({
      success: false,
      code: 'TIMEOUT',
      error: timeoutZh,
      failure: { reason: 'timeout', params: { seconds: 300 } },
      recoverable: true,
    });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.isEnabled).toBe(true));
    await recordAndStop(view);

    expect(view.result.current.status).toBe('error');
    expect(view.result.current.hostFailure).toEqual({ reason: 'timeout', params: { seconds: 300 } });
    expect(view.result.current.error).toBe(
      'Transcription timed out (over 300 seconds). Try a smaller model, more threads, or a shorter recording.',
    );
    expect(view.result.current.error).not.toMatch(CJK);
    const current = view.result.current;
    expect(classifyVoiceInputError(
      current.errorCode, current.error, current.missingComponent, current.missingCredential,
      current.localFailureCode, current.hostFailure?.reason,
    )).toBe('unknown');

    act(() => { useAppStore.setState({ language: 'zh' }); });
    expect(view.result.current.error).toBe(timeoutZh);

    act(() => { view.result.current.clearError(); });
    expect(view.result.current.hostFailure).toBeUndefined();
  });

  it('keeps an unknown raw stream error as SPEECH_NO_CHANNEL without inventing a reason', async () => {
    class RawErrorSocket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = RawErrorSocket.CONNECTING;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      close() { this.readyState = 3; this.onclose?.(); }
    }
    const sockets: RawErrorSocket[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ configured: true }) })));
    vi.stubGlobal('WebSocket', class extends RawErrorSocket {
      constructor() { super(); sockets.push(this); }
    });
    ipc.invokeDomain.mockResolvedValue({ speech: { enabled: true, mode: 'stream' } });
    useAppStore.setState({ language: 'en' });
    const view = renderHook(() => useVoiceInput());
    await waitFor(() => expect(view.result.current.settings.mode).toBe('stream'));
    await act(async () => { await view.result.current.start(); });
    act(() => {
      sockets[0].onmessage?.({ data: JSON.stringify({ type: 'error', code: 'SPEECH_NO_CHANNEL', message: 'read ECONNRESET' }) });
    });

    expect(view.result.current.errorCode).toBe('SPEECH_NO_CHANNEL');
    expect(view.result.current.missingCredential).toBeUndefined();
    expect(view.result.current.hostFailure).toBeUndefined();
    expect(view.result.current.error).toBe('read ECONNRESET');
    expect(classifyVoiceInputError(view.result.current.errorCode, view.result.current.error, null)).toBe('network');
  });
});
