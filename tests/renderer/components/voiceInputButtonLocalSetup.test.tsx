// @vitest-environment jsdom
// 本机识别缺件的错误卡（N-FIX-LOCAL-TRANSCRIBE-MISSING-MODEL-RAW-ZH-CURL-PATH）：
// host 只给 NOT_INITIALIZED / SPEECH_NO_CHANNEL + 结构化 missingComponent 和一句英文日志短句，
// 卡片主文案由 i18n 按缺的那一件生成；缺程序/模型时「去准备」打开桌面采集页（它的「一键准备」能补齐）。
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPEECH_INPUT_SETTINGS, type SpeechMissingComponent } from '../../../src/shared/contract';
import type { UseVoiceInputReturn } from '../../../src/renderer/hooks/useVoiceInput';
import { useAppStore } from '../../../src/renderer/stores/appStore';

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  openNativeDesktopSystemSettings: vi.fn(),
}));

import { VoiceInputButton } from '../../../src/renderer/components/features/chat/ChatInput/VoiceInputButton';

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
});

afterEach(() => {
  cleanup();
});

describe('VoiceInputButton — 本机缺语音模型', () => {
  it('中文：说清缺什么、下一步点哪里，不带命令/链接/路径，也不带 host 英文原句', () => {
    render(<VoiceInputButton voice={voiceState({})} />);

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

  it('English: plain language with the next click, no command, link, path or Chinese', () => {
    useAppStore.getState().setLanguage('en');
    render(<VoiceInputButton voice={voiceState({})} />);

    const text = cardText();
    expect(text).toContain('Local recognition is missing its speech model. Click “Set up”, then press “Prepare” on the page that opens to download it.');
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy();
    for (const leak of LEAKS) expect(text).not.toContain(leak);
    expect(text).not.toMatch(/[一-鿿]/);
  });

  it('点「去准备」：先收起错误卡，再打开桌面采集页', () => {
    const clearError = vi.fn();
    render(<VoiceInputButton voice={voiceState({ clearError })} />);

    fireEvent.click(screen.getByRole('button', { name: '去准备' }));

    expect(clearError).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().showDesktopPanel).toBe(true);
  });

  it('缺转写程序：同样指向「去准备」', () => {
    render(<VoiceInputButton voice={voiceState({
      error: 'Local transcription is not set up: transcription program missing',
      missingComponent: 'transcription-program',
    })} />);

    expect(cardText()).toContain('本机识别还缺转写程序');
    fireEvent.click(screen.getByRole('button', { name: '去准备' }));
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
  ])('SPEECH_NO_CHANNEL + 英文消息 + missingComponent：按缺件给人话，绝不当成网络失败（%s）', (error, missingComponent) => {
    render(<VoiceInputButton voice={voiceState({ errorCode: 'SPEECH_NO_CHANNEL', error, missingComponent, canRetry: false })} />);

    const text = cardText();
    expect(text).not.toContain('网络连接失败');
    expect(text).toContain('本机识别还缺');
    expect(screen.getByRole('button', { name: '去准备' })).toBeTruthy();
  });
});
