// @vitest-environment jsdom
//
// 设置 → 语音「语音转文字」组：词表本地清洗与 100 条上限。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import type { AppSettings } from '../../../src/shared/contract';
import { DEFAULT_SPEECH_INPUT_SETTINGS } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { VOICE_VOCABULARY_MAX_ENTRIES } from '../../../src/shared/constants/voice';

const invokeDomainMock = vi.hoisted(() => vi.fn());
const invokeMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  invokeDomain: invokeDomainMock,
  default: { invokeDomain: invokeDomainMock, invoke: invokeMock },
}));
vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { VoiceInputSettings, cleanVocabularyInput } from '../../../src/renderer/components/features/settings/tabs/VoiceInputSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';

function settingsGet(voice?: Partial<AppSettings['voice']>, speech?: AppSettings['speech']) {
  invokeDomainMock.mockImplementation((_domain: string, action: string) => {
    if (action === 'get') {
      return Promise.resolve({
        speech,
        voice,
      } as AppSettings);
    }
    return Promise.resolve(undefined);
  });
}

describe('VoiceInputSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset().mockResolvedValue(null);
    useAppStore.setState({ language: 'zh' });
  });
  afterEach(() => cleanup());

  it('加载时清洗已有词表并显示有效条数', async () => {
    settingsGet({ vocabulary: ['  foo  ', '', 'bar', 'foo', 'a'.repeat(50)] });
    render(<VoiceInputSettings />);
    const textarea = await screen.findByTestId('voice-vocabulary');
    expect((textarea as HTMLTextAreaElement).value).toBe('foo\nbar');
    const count = await screen.findByTestId('voice-vocabulary-count');
    expect(count.textContent).toContain('2/100');
  });

  it('onChange 只更新原文与计数，不持久化', async () => {
    settingsGet();
    render(<VoiceInputSettings />);
    const textarea = await screen.findByTestId('voice-vocabulary');

    fireEvent.change(textarea, { target: { value: 'first' } });
    fireEvent.change(textarea, { target: { value: 'second\nthird' } });
    fireEvent.change(textarea, { target: { value: '  alpha  \nbeta\n\nalpha\n' + 'x'.repeat(41) + '\ngamma' } });

    await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toContain('alpha'));
    expect(invokeDomainMock.mock.calls.some(([, action]) => action === 'set')).toBe(false);

    const count = await screen.findByTestId('voice-vocabulary-count');
    expect(count.textContent).toContain('3/100');
  });

  it('onBlur 时归一为清洗后的一行一项并仅保存一次 voice.vocabulary', async () => {
    settingsGet();
    render(<VoiceInputSettings />);
    const textarea = await screen.findByTestId('voice-vocabulary');

    fireEvent.change(textarea, {
      target: { value: ['  alpha  ', 'beta', '', 'alpha', 'x'.repeat(41), 'gamma'].join('\n') },
    });
    fireEvent.blur(textarea);

    await waitFor(() => {
      const setCalls = invokeDomainMock.mock.calls.filter(([, action]) => action === 'set');
      expect(setCalls).toHaveLength(1);
      const payload = setCalls[0][2] as Partial<AppSettings>;
      expect(payload.voice?.vocabulary).toEqual(['alpha', 'beta', 'gamma']);
    });

    expect((textarea as HTMLTextAreaElement).value).toBe('alpha\nbeta\ngamma');
  });

  it('blur 时应用 100 条上限并归一文本', async () => {
    settingsGet();
    render(<VoiceInputSettings />);
    const textarea = await screen.findByTestId('voice-vocabulary');

    const lines = Array.from({ length: VOICE_VOCABULARY_MAX_ENTRIES + 10 }, (_, i) => `term-${i}`);
    fireEvent.change(textarea, { target: { value: lines.join('\n') } });
    fireEvent.blur(textarea);

    await waitFor(() => {
      const setCalls = invokeDomainMock.mock.calls.filter(([, action]) => action === 'set');
      expect(setCalls).toHaveLength(1);
      const payload = setCalls[0][2] as Partial<AppSettings>;
      expect(payload.voice?.vocabulary).toHaveLength(VOICE_VOCABULARY_MAX_ENTRIES);
    });

    const normalized = (textarea as HTMLTextAreaElement).value.split('\n');
    expect(normalized).toHaveLength(VOICE_VOCABULARY_MAX_ENTRIES);
  });

  it('cleanVocabularyInput 直接导出清洗规则', () => {
    expect(cleanVocabularyInput('a\n b \n\na\n' + 'c'.repeat(41) + '\nd')).toEqual(['a', 'b', 'd']);
    expect(cleanVocabularyInput(Array.from({ length: 105 }, (_, i) => `x${i}`).join('\n'))).toHaveLength(100);
  });
});

const readinessLines = {
  zh: {
    ready: '这台电脑已可在本地识别语音。',
    first: '本地识别还没准备好，将改用云端的「说完再转写」。',
    only: '本地识别还没准备好，当前无法转写。请切换到云端模式。',
    unavailable: '暂时无法检查这台电脑的本地识别状态。',
  },
  en: {
    ready: 'Local speech recognition is ready on this computer.',
    first: 'Local speech recognition isn’t ready yet. This mode will use “Transcribe after speaking” in the cloud.',
    only: 'Local speech recognition isn’t ready yet. This mode can’t transcribe now. Switch to a cloud mode.',
    unavailable: 'Couldn’t check local speech recognition on this computer right now.',
  },
};

describe.each([
  { language: 'zh', t: zh, overseas: '海外服务，需要能访问海外网络', cost: '按用量付费' },
  { language: 'en', t: en, overseas: 'overseas service and requires access to overseas networks', cost: 'pay per use' },
] as const)('VoiceInputSettings mode cards ($language)', ({ language, t, overseas, cost }) => {
  const copy = t.settings.voiceInput;
  const modeButton = (mode: keyof typeof copy.modes) => screen.getByRole('button', {
    name: new RegExp(`^${copy.modes[mode].label}`),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset().mockResolvedValue(null);
    useAppStore.setState({ language, showSettings: true, settingsInitialTab: 'voiceInput', settingsModelFocus: null });
    settingsGet(undefined, { ...DEFAULT_SPEECH_INPUT_SETTINGS, mode: 'cloud-only' });
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({
      language: 'zh', showSettings: false, settingsInitialTab: null, settingsModelFocus: null,
    });
  });

  it('explains all four modes without setup jargon and names the key source and cloud cost', async () => {
    render(<VoiceInputSettings />);
    await screen.findAllByText(readinessLines[language].unavailable, { exact: true });
    for (const mode of ['stream', 'cloud-only', 'local-first', 'local-only'] as const) {
      expect(modeButton(mode).parentElement?.textContent).not.toMatch(/\bbrew\b|~\/\.cache|whisper-cpp|DashScope|Groq Key/i);
    }
    expect(modeButton('stream').textContent).toContain(t.settings.model.providers.qwen.name);
    expect(modeButton('stream').textContent).toContain('¥0.009');
    expect(modeButton('cloud-only').textContent).toContain('Groq');
    expect(modeButton('cloud-only').textContent).toContain(overseas);
    expect(modeButton('cloud-only').textContent).toContain(cost);
  });

  it('opens the Qwen model settings without selecting live transcription', async () => {
    render(<VoiceInputSettings />);
    await screen.findAllByText(readinessLines[language].unavailable, { exact: true });
    const selected = modeButton('cloud-only');
    expect(selected.getAttribute('aria-pressed')).toBe('true');
    const shortcut = screen.getByRole('button', {
      name: copy.fillProviderKey.replace('{provider}', t.settings.model.providers.qwen.name),
    });
    expect(shortcut.parentElement?.closest('button')).toBeNull();
    fireEvent.click(shortcut);
    expect(useAppStore.getState().settingsInitialTab).toBe('model');
    expect(useAppStore.getState().settingsModelFocus?.provider).toBe('qwen');
    expect(selected.getAttribute('aria-pressed')).toBe('true');
    expect(modeButton('stream').getAttribute('aria-pressed')).toBe('false');
    expect(invokeDomainMock.mock.calls.some(([, action]) => action === 'set')).toBe(false);
  });

  it.each(['ready', 'fallback', 'not_ready', 'rejected', 'null'] as const)(
    'shows localized local-card status for %s without exposing host strings',
    async (status) => {
      const detail = '本地缺少 whisper-cpp 或模型';
      const installCommand = 'brew install whisper-cpp';
      if (status === 'rejected') {
        invokeMock.mockRejectedValue(new Error(detail));
      } else if (status !== 'null') {
        invokeMock.mockResolvedValue({
          id: 'builtin.voice-input', status, detail, installCommand, preservesExternalAssetsOnUninstall: true,
        });
      }
      const { container } = render(<React.StrictMode><VoiceInputSettings /></React.StrictMode>);
      const lines = readinessLines[language];
      const sharedLine = status === 'ready' ? lines.ready
        : status === 'rejected' || status === 'null' ? lines.unavailable
        : undefined;
      await within(modeButton('local-first')).findByText(sharedLine ?? lines.first, { exact: true });
      await within(modeButton('local-only')).findByText(sharedLine ?? lines.only, { exact: true });
      expect(container.textContent).not.toContain(detail);
      expect(container.textContent).not.toContain(installCommand);
      expect(invokeMock.mock.calls).toEqual([[IPC_CHANNELS.CAPABILITY_STATE_READINESS, 'builtin.voice-input']]);
    },
  );
});
