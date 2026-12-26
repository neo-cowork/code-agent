// @vitest-environment jsdom
// 本机识别缺件的错误卡（N-FIX-LOCAL-TRANSCRIBE-MISSING-MODEL-RAW-ZH-CURL-PATH）：
// host 只给 NOT_INITIALIZED / SPEECH_NO_CHANNEL + 结构化 missingComponent 和一句英文日志短句，
// 卡片主文案由 i18n 按缺的那一件生成；缺程序/模型时，桌面采集页真给「一键准备」才用「去准备」指过去，
// 不给（Intel Mac、已有 Qwen 识别、缺麦克风录音组件、查不到状态）时说清这台电脑没法自动准备、落回语音设置。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPEECH_INPUT_SETTINGS, type SpeechMissingComponent } from '../../../src/shared/contract';
import type { AudioCapturePrerequisites } from '../../../src/shared/contract/audioCapture';
import type { UseVoiceInputReturn } from '../../../src/renderer/hooks/useVoiceInput';
import type { AudioCaptureStatus } from '../../../src/renderer/services/nativeDesktop';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { zh } from '../../../src/renderer/i18n/zh';

const { getAudioCaptureStatusMock } = vi.hoisted(() => ({
  getAudioCaptureStatusMock: vi.fn<() => Promise<AudioCaptureStatus | null>>(),
}));

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  openNativeDesktopSystemSettings: vi.fn(),
  getAudioCaptureStatus: () => getAudioCaptureStatusMock(),
}));

import { VoiceInputButton } from '../../../src/renderer/components/features/chat/ChatInput/VoiceInputButton';
import {
  AudioCaptureReadinessLine,
  getAudioCaptureReadiness,
} from '../../../src/renderer/components/features/settings/sections/audioCaptureReadiness';

/** 桌面采集状态（host getAudioCaptureStatus 的真实形状），默认 = Apple 芯片、有 whisper 程序、没下语音模型。 */
function audioStatus(prerequisites: Partial<AudioCapturePrerequisites> | null): AudioCaptureStatus {
  return {
    capturing: false,
    captureMode: 'microphone',
    vadReady: true,
    soxAvailable: true,
    systemAudioAvailable: true,
    asrEngine: 'whisper',
    powerMode: 'normal',
    totalSegments: 0,
    audioDir: 'audio',
    queueLength: 0,
    ...(prerequisites === null ? {} : {
      prerequisites: {
        recorder: { microphone: 'ready', systemAudio: 'ready' },
        transcriptionEngine: 'missing',
        voiceDetection: 'ready',
        missing: ['transcription_model_missing'],
        oneClickPrepareSupported: true,
        canPrepareDefaultTranscriptionModel: true,
        ...prerequisites,
      },
    }),
  };
}

/** Intel Mac：host 置 oneClickPrepareSupported=false，语音检测不支持，桌面采集页不给「一键准备」。 */
const INTEL_STATUS = audioStatus({
  oneClickPrepareSupported: false,
  voiceDetection: 'unsupported',
  missing: ['transcription_model_missing', 'voice_detection_unsupported'],
  canPrepareDefaultTranscriptionModel: undefined,
});
/** 已有 Qwen 识别、没装 whisper 程序：桌面采集页认为转写已就绪，不报缺件也不给「一键准备」。 */
const QWEN_WITHOUT_WHISPER_STATUS = audioStatus({
  transcriptionEngine: 'ready',
  missing: [],
  canPrepareDefaultTranscriptionModel: undefined,
});

/** 卡片上不许出现的东西：命令、下载链接、家目录路径。 */
const LEAKS = ['curl', 'huggingface', 'brew', '/Users/', '~/'];

function voiceState(patch: Partial<UseVoiceInputReturn>): UseVoiceInputReturn {
  return {
    status: 'error',
    duration: 0,
    isSupported: true,
    isEnabled: true,
    settings: { ...DEFAULT_SPEECH_INPUT_SETTINGS, mode: 'local-only' },
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
    retry: vi.fn(),
    canRetry: true,
    clearError: vi.fn(),
    error: 'Local transcription is not set up: speech model missing (ggml-large-v3-turbo.bin)',
    errorCode: 'NOT_INITIALIZED',
    missingComponent: 'speech-model',
    lastResult: null,
    inputLevel: 0,
    partialText: '',
    silenceWarning: false,
    ...patch,
  };
}

function cardText(): string {
  const icon = document.querySelector('.text-badge-warning');
  const card = icon?.closest('div.absolute');
  expect(card).toBeTruthy();
  return card?.textContent ?? '';
}

beforeEach(() => {
  useAppStore.getState().setLanguage('zh');
  useAppStore.getState().setShowDesktopPanel(false);
  getAudioCaptureStatusMock.mockReset();
  getAudioCaptureStatusMock.mockResolvedValue(audioStatus({}));
});

afterEach(() => {
  cleanup();
});

describe('VoiceInputButton — 本机缺语音模型', () => {
  it('中文：说清缺什么、下一步点哪里，不带命令/链接/路径，也不带 host 英文原句', async () => {
    render(<VoiceInputButton voice={voiceState({})} />);

    await screen.findByRole('button', { name: '去准备' });
    const text = cardText();
    expect(text).toContain('本机识别还缺语音模型。点「去准备」，在打开的页面点「一键准备」自动下载。');
    expect(screen.getByRole('button', { name: '去准备' })).toBeTruthy();
    // 已有的「重试」保留：准备好以后可以重转同一段录音
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
    for (const leak of LEAKS) expect(text).not.toContain(leak);
    expect(text).not.toContain('Local transcription is not set up');
    // tooltip 也给人话，不给 host 英文日志句
    expect(screen.getByRole('button', { name: '语音转文字' }).getAttribute('title')).toContain('本机识别还缺语音模型');
  });

  it('English: plain language with the next click, no command, link, path or Chinese', async () => {
    useAppStore.getState().setLanguage('en');
    render(<VoiceInputButton voice={voiceState({})} />);

    await screen.findByRole('button', { name: 'Set up' });
    const text = cardText();
    expect(text).toContain('Local recognition is missing its speech model. Click “Set up”, then press “Prepare” on the page that opens to download it.');
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy();
    for (const leak of LEAKS) expect(text).not.toContain(leak);
    expect(text).not.toMatch(/[一-鿿]/);
  });

  it('点「去准备」：先收起错误卡，再打开桌面采集页', async () => {
    const clearError = vi.fn();
    render(<VoiceInputButton voice={voiceState({ clearError })} />);

    fireEvent.click(await screen.findByRole('button', { name: '去准备' }));

    expect(clearError).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().showDesktopPanel).toBe(true);
  });

  it('缺转写程序：同样指向「去准备」', async () => {
    getAudioCaptureStatusMock.mockResolvedValue(audioStatus({
      missing: ['transcription_engine_missing'],
      canPrepareDefaultTranscriptionModel: undefined,
    }));
    render(<VoiceInputButton voice={voiceState({
      error: 'Local transcription is not set up: transcription program missing',
      missingComponent: 'transcription-program',
    })} />);

    const setUp = await screen.findByRole('button', { name: '去准备' });
    expect(cardText()).toContain('本机识别还缺转写程序。点「去准备」');
    fireEvent.click(setUp);
    expect(useAppStore.getState().showDesktopPanel).toBe(true);
  });

  it('缺 ffmpeg：应用内装不了，说清本机跑不了，按钮仍是去语音设置改用云端', () => {
    const openSettingsTab = vi.spyOn(useAppStore.getState(), 'openSettingsTab');
    render(<VoiceInputButton voice={voiceState({
      error: 'Local transcription is not set up: ffmpeg missing',
      missingComponent: 'ffmpeg',
    })} />);

    const text = cardText();
    expect(text).toContain('这台电脑暂时没法在本机识别语音');
    expect(text).not.toContain('ffmpeg');
    expect(screen.queryByRole('button', { name: '去准备' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '去配置语音转文字' }));
    expect(openSettingsTab).toHaveBeenCalledWith('voiceInput');
    expect(useAppStore.getState().showDesktopPanel).toBe(false);
    openSettingsTab.mockRestore();
  });

  it('设置里选了非默认模型又没下载：「一键准备」只下默认模型，所以改指去换模型，不再给「去准备」', () => {
    const openSettingsTab = vi.spyOn(useAppStore.getState(), 'openSettingsTab');
    const clearError = vi.fn();
    render(<VoiceInputButton voice={voiceState({
      clearError,
      settings: { ...DEFAULT_SPEECH_INPUT_SETTINGS, mode: 'local-only', localModel: 'ggml-large-v3.bin' },
      error: 'Local transcription is not set up: speech model missing (ggml-large-v3.bin)',
    })} />);

    const text = cardText();
    expect(text).toContain('本机识别还缺你选的语音模型，「一键准备」只会下载默认模型。点「去换模型」，把「转写模型」换回默认的或已下载的，再试一次。');
    for (const leak of LEAKS) expect(text).not.toContain(leak);
    expect(screen.queryByRole('button', { name: '去准备' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '去换模型' }));
    expect(clearError).toHaveBeenCalledTimes(1);
    expect(openSettingsTab).toHaveBeenCalledWith('voiceModel');
    expect(useAppStore.getState().showDesktopPanel).toBe(false);
    openSettingsTab.mockRestore();
  });

  it('English: a missing non-default model points to Change model', () => {
    useAppStore.getState().setLanguage('en');
    render(<VoiceInputButton voice={voiceState({
      settings: { ...DEFAULT_SPEECH_INPUT_SETTINGS, mode: 'local-only', localModel: 'ggml-medium.bin' },
    })} />);

    const text = cardText();
    expect(text).toContain('Local recognition is missing the speech model you picked, and “Prepare” only downloads the default one.');
    expect(text).not.toMatch(/[一-鿿]/);
    expect(screen.getByRole('button', { name: 'Change model' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
  });

  it.each<[string, SpeechMissingComponent]>([
    ['No transcription channel: local transcription is not set up (speech-model missing) and no Groq API Key is configured', 'speech-model'],
    ['No transcription channel: local transcription is not set up (transcription-program missing) and no Groq API Key is configured', 'transcription-program'],
  ])('SPEECH_NO_CHANNEL + 英文消息 + missingComponent：按缺件给人话，绝不当成网络失败（%s）', async (error, missingComponent) => {
    render(<VoiceInputButton voice={voiceState({ errorCode: 'SPEECH_NO_CHANNEL', error, missingComponent, canRetry: false })} />);

    expect(await screen.findByRole('button', { name: '去准备' })).toBeTruthy();
    const text = cardText();
    expect(text).not.toContain('网络连接失败');
    expect(text).toContain('本机识别还缺');
  });
});

describe('VoiceInputButton — 桌面采集页不给「一键准备」时不往那里指（PR#4715 ai-review I1）', () => {
  it.each<[string, AudioCaptureStatus | null, SpeechMissingComponent, string]>([
    ['Intel Mac', INTEL_STATUS, 'speech-model', '本机识别还缺语音模型，这台电脑上没法自动准备。可点「去配置语音转文字」改用云端识别。'],
    ['已有 Qwen、缺 whisper 程序', QWEN_WITHOUT_WHISPER_STATUS, 'transcription-program', '本机识别还缺转写程序，这台电脑上没法自动准备。可点「去配置语音转文字」改用云端识别。'],
    ['缺麦克风录音组件（准备第一步就会失败）', audioStatus({ recorder: { microphone: 'missing', systemAudio: 'missing' }, missing: ['recorder_missing', 'transcription_model_missing'] }), 'speech-model', '本机识别还缺语音模型，这台电脑上没法自动准备。'],
    ['查不到桌面采集状态', null, 'speech-model', '本机识别还缺语音模型，这台电脑上没法自动准备。'],
  ])('%s：说清没法自动准备，不给「去准备」，保留语音设置入口', async (_case, status, missingComponent, expected) => {
    getAudioCaptureStatusMock.mockResolvedValue(status);
    const openSettingsTab = vi.spyOn(useAppStore.getState(), 'openSettingsTab');
    const clearError = vi.fn();
    render(<VoiceInputButton voice={voiceState({ clearError, missingComponent })} />);

    const voiceSettings = await screen.findByRole('button', { name: '去配置语音转文字' });
    expect(cardText()).toContain(expected);
    expect(screen.queryByRole('button', { name: '去准备' })).toBeNull();
    fireEvent.click(voiceSettings);
    expect(clearError).toHaveBeenCalledTimes(1);
    expect(openSettingsTab).toHaveBeenCalledWith('voiceInput');
    expect(useAppStore.getState().showDesktopPanel).toBe(false);
    openSettingsTab.mockRestore();
  });

  it('English: Intel Mac gets the cloud fallback, not Set up', async () => {
    useAppStore.getState().setLanguage('en');
    getAudioCaptureStatusMock.mockResolvedValue(INTEL_STATUS);
    render(<VoiceInputButton voice={voiceState({})} />);

    expect(await screen.findByRole('button', { name: 'Set up voice to text' })).toBeTruthy();
    const text = cardText();
    expect(text).toContain('Local recognition is missing its speech model, and this computer can’t set it up automatically.');
    expect(text).not.toMatch(/[一-鿿]/);
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
  });

  it('还在问桌面采集状态时：只说缺什么，既不给「去准备」也不先给语音设置，问到后再给', async () => {
    let resolveStatus: (value: AudioCaptureStatus | null) => void = () => undefined;
    getAudioCaptureStatusMock.mockReturnValue(new Promise((resolve) => { resolveStatus = resolve; }));
    render(<VoiceInputButton voice={voiceState({})} />);

    expect(cardText()).toContain('本机识别还缺语音模型。');
    expect(cardText()).not.toContain('一键准备');
    expect(screen.queryByRole('button', { name: '去准备' })).toBeNull();
    expect(screen.queryByRole('button', { name: '去配置语音转文字' })).toBeNull();
    resolveStatus(audioStatus({}));
    expect(await screen.findByRole('button', { name: '去准备' })).toBeTruthy();
  });

  it('错误卡和桌面采集页用同一条判据：页面不给按钮的状态，卡片也不往那里指', async () => {
    const text = zh.settings.nativeDesktop.audioReadiness;
    for (const [status, pageOffers] of [[INTEL_STATUS, false], [QWEN_WITHOUT_WHISPER_STATUS, false], [audioStatus({}), true]] as const) {
      const page = render(
        <AudioCaptureReadinessLine
          readiness={getAudioCaptureReadiness(status, 'meeting')}
          text={text}
          onRecheck={vi.fn()}
          onPrepare={vi.fn()}
        />,
      );
      expect(page.queryByTestId('audio-capture-prepare-btn') !== null).toBe(pageOffers);
      page.unmount();

      getAudioCaptureStatusMock.mockResolvedValue(status);
      const card = render(<VoiceInputButton voice={voiceState({})} />);
      await waitFor(() => expect(cardText()).not.toBe(''));
      await screen.findByRole('button', { name: pageOffers ? '去准备' : '去配置语音转文字' });
      card.unmount();
    }
  });
});

describe('VoiceInputButton — Groq credential', () => {
  it.each([
    ['zh', 'cloud-only', '说完再转写需要 Groq 密钥，你还没有填写。'],
    ['zh', 'local-first', '本机识别不可用，也还没有填写 Groq 密钥。'],
    ['en', 'cloud-only', 'Transcribe after speaking needs a Groq API key, and none is saved yet.'],
    ['en', 'local-first', "Local transcription isn't available and no Groq API key is saved yet."],
  ] as const)('%s %s renders missing key copy and opens voice settings', (language, mode, copy) => {
    useAppStore.getState().setLanguage(language);
    const openSettingsTab = vi.spyOn(useAppStore.getState(), 'openSettingsTab');
    const error = mode === 'cloud-only' ? 'Groq credential missing' : '云端识别未配置 Groq API Key。';
    render(<VoiceInputButton voice={voiceState({
      settings: { ...DEFAULT_SPEECH_INPUT_SETTINGS, mode },
      error, errorCode: 'SPEECH_NO_CHANNEL', missingCredential: 'groq', missingComponent: null, canRetry: false,
    })} />);
    expect(cardText()).toContain(copy);
    expect(document.body.innerHTML).not.toContain(error);
    if (language === 'zh') expect(document.body.innerHTML).not.toMatch(/API key/i);
    const name = language === 'zh' ? '去配置语音转文字' : 'Set up voice to text';
    fireEvent.click(screen.getByRole('button', { name }));
    expect(openSettingsTab).toHaveBeenCalledWith('voiceInput');
    openSettingsTab.mockRestore();
  });

  it('ffmpeg takes priority when Groq is also missing', () => {
    render(<VoiceInputButton voice={voiceState({
      error: 'No transcription channel', errorCode: 'SPEECH_NO_CHANNEL', missingCredential: 'groq',
      missingComponent: 'ffmpeg', canRetry: false,
    })} />);
    expect(cardText()).toContain('缺少音频转换组件');
    expect(screen.getByRole('button', { name: '去配置语音转文字' })).toBeTruthy();
  });

  it.each(['SPEECH_NETWORK', 'SPEECH_NO_CHANNEL'])('%s socket failure offers retry', (errorCode) => {
    const start = vi.fn();
    render(<VoiceInputButton voice={voiceState({
      error: 'Client network socket disconnected', errorCode, missingComponent: null, canRetry: false, start,
    })} />);
    expect(cardText()).toContain('网络连接失败，请检查网络后重试');
    expect(cardText()).not.toContain('去配置语音转文字');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(start).toHaveBeenCalledOnce();
  });
});
