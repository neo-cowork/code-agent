// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { isNativeDesktopAvailable } from '../../../src/renderer/services/nativeDesktop';
import { zh } from '../../../src/renderer/i18n/zh';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPEECH_INPUT_SETTINGS } from '../../../src/shared/contract';
import type { UseVoiceInputReturn } from '../../../src/renderer/hooks/useVoiceInput';

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  isNativeDesktopAvailable: vi.fn(() => true),
  openNativeDesktopSystemSettings: vi.fn(),
}));

import { VoiceInputButton } from '../../../src/renderer/components/features/chat/ChatInput/VoiceInputButton';

let voiceState: UseVoiceInputReturn;

function setHookState(patch: Record<string, unknown> = {}) {
  voiceState = {
    status: 'idle',
    duration: 0,
    isSupported: true,
    isEnabled: true,
    settings: DEFAULT_SPEECH_INPUT_SETTINGS,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
    retry: vi.fn(),
    canRetry: false,
    clearError: vi.fn(),
    error: null,
    errorCode: null,
    missingComponent: null,
    lastResult: null,
    inputLevel: 0,
    partialText: '',
    silenceWarning: false,
    ...patch,
  } as UseVoiceInputReturn;
}

function renderButton(): string {
  return renderToStaticMarkup(
    React.createElement(VoiceInputButton, {
      voice: voiceState,
    }),
  );
}

describe('VoiceInputButton', () => {
  beforeEach(() => {
    setHookState();
  });

  it('renders the idle composer voice entry point', () => {
    const html = renderButton();

    expect(html).toContain('aria-label="语音转文字"');
    expect(html).toContain('title="语音转文字"');
  });

  it('recording state keeps only the stop entry — feedback lives in the composer recording bar (G4)', () => {
    setHookState({
      status: 'recording',
      duration: 12,
      inputLevel: 0.42,
    });

    const html = renderButton();

    expect(html).toContain('aria-label="停止录音并转写"');
    expect(html).toContain('录音中 12s，点击停止');
    expect(html).toContain('bg-red-500');
    // G4：迷你电平条/底部小计时已上移到 DictationRecordingBar，按钮不再内嵌
    expect(html).not.toContain('width:42%');
  });

  it('shows a low-audio warning without opening an error popover', () => {
    setHookState({
      status: 'recording',
      duration: 4,
      silenceWarning: true,
    });

    const html = renderButton();

    expect(html).toContain('未检测到明显语音，请检查麦克风输入');
    expect(html).toContain('bg-amber-700');
    expect(html).toContain('hover:bg-amber-800');
    expect(html).not.toContain('重试');
  });

  it('shows transcribing as a disabled in-progress state', () => {
    setHookState({
      status: 'transcribing',
    });

    const html = renderButton();

    expect(html).toContain('正在识别…');
    expect(html).toContain('cursor-not-allowed');
  });

  it('shows recoverable transcription failure actions', () => {
    setHookState({
      status: 'error',
      error: '模型文件不存在',
      errorCode: 'NOT_INITIALIZED',
      canRetry: true,
    });

    const html = renderButton();

    expect(html).toContain('模型文件不存在');
    expect(html).toContain('边说边出字');
    expect(html).toContain('重试');
    expect(html).toContain('关闭');
  });

  it('shows browser site settings guidance and restarts recording on web retry', () => {
    vi.mocked(isNativeDesktopAvailable).mockReturnValueOnce(false);
    setHookState({ status: 'error', error: '请允许麦克风权限', errorCode: 'MICROPHONE_PERMISSION_DENIED' });
    const view = render(<VoiceInputButton voice={voiceState} />);
    expect(view.getByText(zh.voiceInputButton.browserMicBlocked)).toBeTruthy();
    expect(view.getByRole('button', { name: '关闭' })).toBeTruthy();
    expect(view.queryByRole('button', { name: '打开设置' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '重试' }));
    expect(voiceState.clearError).toHaveBeenCalledTimes(1);
    expect(voiceState.start).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('links microphone permission failures to system settings', () => {
    setHookState({
      status: 'error',
      error: '请允许麦克风权限',
      errorCode: 'MICROPHONE_PERMISSION_DENIED',
    });

    const html = renderButton();

    expect(html).toContain('请允许麦克风权限');
    expect(html).toContain('打开设置');
  });

  it('TLS 网络失败（被 host 错标成 SPEECH_NO_CHANNEL）：给网络文案 + 重试，不给「去配置」，不直出英文原文', () => {
    setHookState({
      status: 'error',
      error: 'Client network socket disconnected before secure TLS connection was established',
      errorCode: 'SPEECH_NO_CHANNEL',
      canRetry: false,
    });

    const html = renderButton();

    expect(html).toContain('网络连接失败，请检查网络后重试');
    expect(html).toContain('重试');
    expect(html).not.toContain('去配置语音转文字');
    // 裸英文原文不占主文案（只留在 title tooltip）
    expect(html).not.toContain('<p class="break-words text-xs leading-5 text-zinc-200">Client network socket');
  });

  it('真正的「没有可用通道」（本地化消息）：仍然引导去配置语音转文字', () => {
    setHookState({
      status: 'error',
      error: '语音转文字没有可用通道：本地识别不可用（whisper-cpp 未安装），云端识别未配置 Groq API Key。',
      errorCode: 'SPEECH_NO_CHANNEL',
    });

    const html = renderButton();

    expect(html).toContain('语音转文字没有可用通道');
    expect(html).toContain('去配置语音转文字');
  });

  it('未知错误 + 裸英文技术串：默认档给通用文案 + 重试，不掉进「去配置」', () => {
    setHookState({
      status: 'error',
      error: 'ECONNRESET',
      errorCode: 'TRANSCRIPTION_FAILED',
      canRetry: false,
    });

    const html = renderButton();

    expect(html).toContain('网络连接失败，请检查网络后重试');
    expect(html).toContain('重试');
    expect(html).not.toContain('去配置语音转文字');
  });

  it('未知错误 + 中文消息：通用兜底文案 + 重试', () => {
    setHookState({
      status: 'error',
      error: '转写失败',
      errorCode: 'TRANSCRIPTION_FAILED',
      canRetry: false,
    });

    const html = renderButton();

    expect(html).toContain('语音转文字失败，请重试');
    expect(html).toContain('重试');
    expect(html).not.toContain('去配置语音转文字');
  });

  // ChatInput 在「正在建会话」那段窗口把 disabled 传下来，靠的就是这条：
  // 按钮留在原位置灰，不是消失。它一消失底栏就少一格、旁边全部横移
  // ——2026-07-27 真机「切到新会话时按钮闪变」的其中一半就是这么来的。
  it('disabled 时置灰留在原位，不是整个消失', () => {
    const html = renderToStaticMarkup(
      React.createElement(VoiceInputButton, { voice: voiceState, disabled: true }),
    );

    expect(html).toContain('aria-label="语音转文字"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('cursor-not-allowed');
  });

  it('stream mode without DashScope key renders localized card, config button, and title in zh and en', async () => {
    const { useAppStore } = await import('../../../src/renderer/stores/appStore');
    const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
    try {
      useAppStore.getState().setLanguage('en');
      setHookState({
        status: 'error',
        settings: { ...DEFAULT_SPEECH_INPUT_SETTINGS, mode: 'stream' },
        error: 'DashScope API key is not configured',
        errorCode: 'SPEECH_NO_CHANNEL',
        missingCredential: 'dashscope',
      });
      const enView = render(<VoiceInputButton voice={voiceState} />);
      const enHtml = enView.container.innerHTML;
      expect(enHtml).toContain('DashScope API key is not configured');
      expect(enHtml).toContain('title="Error: DashScope API key is not configured"');
      expect(enHtml).toContain('Set up voice to text');
      expect(enHtml).not.toMatch(cjk);
      enView.unmount();

      useAppStore.getState().setLanguage('zh');
      const zhView = render(<VoiceInputButton voice={voiceState} />);
      const zhHtml = zhView.container.innerHTML;
      expect(zhHtml).toContain('未配置 DashScope API Key');
      expect(zhHtml).toContain('title="错误: 未配置 DashScope API Key"');
      expect(zhHtml).toContain('去配置语音转文字');
      zhView.unmount();
    } finally {
      useAppStore.getState().setLanguage('zh');
    }
  });

  const timeoutZh = '转写超时（超过 300 秒）。可尝试：\n- 使用更小的模型（如 base 或 small）\n- 增加线程数\n- 分割长音频';
  it.each([
    ['EMPTY_RESULT', '未识别到语音内容', { reason: 'noSpeech' }, 'No speech was detected'],
    ['HALLUCINATION', '未识别到有效语音，请重新说话', { reason: 'hallucination' }, 'No clear speech was recognized. Please try speaking again.'],
    ['DISABLED', '语音输入已关闭', { reason: 'disabled' }, 'Voice input is turned off'],
    ['AUDIO_TOO_LARGE', '音频文件过大（最大 50MB）', { reason: 'audioTooLarge' }, 'Audio file is too large (max 50 MB)'],
    ['AUDIO_TOO_SHORT', '录音时间太短，请说话后再松手', { reason: 'audioTooShort' }, 'The recording was too short. Speak before releasing the button.'],
    ['INVALID_ARGS', '未提供音频数据', { reason: 'audioDataMissing' }, 'No audio data was provided'],
    ['INVALID_ARGS', '不支持的音频格式: .xyz。支持: .wav, .mp3', { reason: 'audioFormatUnsupported', params: { ext: '.xyz', supported: '.wav, .mp3' } }, 'Unsupported audio format: .xyz. Supported: .wav, .mp3'],
    ['SEGMENT_FAILED', '长语音分段失败: exit 1', { reason: 'segmentFailed', params: { detail: 'exit 1' } }, 'Could not split the long recording'],
    ['EMPTY_RESULT', '长语音分段结果为空。', { reason: 'segmentsEmpty' }, 'Splitting the long recording produced no audio'],
    ['EMPTY_RESULT', '转写结果为空，可能音频中没有可识别的语音内容。', { reason: 'transcriptEmpty' }, 'The transcript is empty. The audio may not contain recognizable speech.'],
    ['FS_ERROR', '文件不存在: /tmp/a.wav', { reason: 'audioFileMissing', params: { path: '/tmp/a.wav' } }, 'The audio file could not be found'],
    ['TIMEOUT', timeoutZh, { reason: 'timeout', params: { seconds: 300 } }, 'Transcription timed out (over 300 seconds). Try a smaller model, more threads, or a shorter recording.'],
    ['UNKNOWN', '音频转换失败: exit 1', { reason: 'audioConvertFailed', params: { detail: 'exit 1' } }, 'Could not convert the audio'],
  ] as const)('host error %s "%s": English title has zero CJK, Chinese title is the host text byte for byte', async (errorCode, hostZh, hostFailure, expectedEnTitle) => {
    const { useAppStore } = await import('../../../src/renderer/stores/appStore');
    const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
    try {
      // The hook still hands over the host's Chinese text; the button must not print it in English.
      setHookState({ status: 'error', error: hostZh, errorCode, hostFailure, canRetry: false });

      useAppStore.getState().setLanguage('en');
      const enView = render(<VoiceInputButton voice={voiceState} />);
      expect(enView.getByRole('button', { name: 'Voice to text' }).getAttribute('title')).toBe(`Error: ${expectedEnTitle}`);
      expect(enView.container.textContent).toContain('Voice to text failed — please retry');
      expect(enView.getByRole('button', { name: 'Retry' })).toBeTruthy();
      expect(enView.container.innerHTML).not.toMatch(cjk);
      enView.unmount();

      useAppStore.getState().setLanguage('zh');
      const zhView = render(<VoiceInputButton voice={voiceState} />);
      expect(zhView.getByRole('button', { name: '语音转文字' }).getAttribute('title')).toBe(`错误: ${hostZh}`);
      expect(zhView.container.textContent).toContain('语音转文字失败，请重试');
      expect(zhView.getByRole('button', { name: '重试' })).toBeTruthy();
      zhView.unmount();
    } finally {
      useAppStore.getState().setLanguage('zh');
    }
  });

  it('unknown raw platform error containing Chinese never leaks CJK into English card or title', async () => {
    const { useAppStore } = await import('../../../src/renderer/stores/appStore');
    const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
    try {
      useAppStore.getState().setLanguage('en');
      setHookState({
        status: 'error',
        error: '上游返回未知中文报错',
        errorCode: 'TRANSCRIPTION_FAILED',
        canRetry: false,
      });
      const enView = render(<VoiceInputButton voice={voiceState} />);
      const enHtml = enView.container.innerHTML;
      expect(enHtml).toContain('Voice to text failed — please retry');
      expect(enHtml).toContain('title="Error: Voice to text failed — please retry"');
      expect(enHtml).toContain('Retry');
      expect(enHtml).not.toMatch(cjk);
      enView.unmount();
    } finally {
      useAppStore.getState().setLanguage('zh');
    }
  });
});
