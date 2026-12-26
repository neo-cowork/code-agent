// @vitest-environment jsdom
//
// 设置 → 语音转文字：「说完再转写」卡上的「填写 Groq 密钥」按钮 + 模式卡下方的 Groq 密钥行。
// 只 mock IPC 边界（ipcService）；settings get/set 由一个有状态的假 host 回放 apiKeySource，
// 与真 host 一样不回传 key 本身。
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import type { AppSettings, ModelProviderSettings } from '../../../src/shared/contract';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const invokeDomainMock = vi.hoisted(() => vi.fn());
const invokeMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  invokeDomain: invokeDomainMock,
  default: { invokeDomain: invokeDomainMock, invoke: invokeMock },
}));

import { ToastContainer } from '../../../src/renderer/components/Toast';
import { VoiceInputSettings } from '../../../src/renderer/components/features/settings/tabs/VoiceInputSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';

const DUMMY_KEY = 'gsk_test_dummy_0001';
type KeySource = ModelProviderSettings['apiKeySource'];

/** 假 host：set 非空 groq.apiKey → 之后 get 回 'saved'；set 空串 → 回到未配置；failSet 模拟本机服务不可达。 */
function fakeHost(initialSource: KeySource, { failSet = false } = {}) {
  let source = initialSource;
  invokeDomainMock.mockImplementation((_domain: string, action: string, payload?: Partial<AppSettings>) => {
    if (action === 'get') {
      return Promise.resolve({
        models: { providers: { groq: { enabled: false, apiKeyConfigured: Boolean(source), ...(source ? { apiKeySource: source } : {}) } } },
      } as unknown as AppSettings);
    }
    if (action === 'set') {
      if (failSet) return Promise.reject(new Error('fetch failed'));
      const apiKey = payload?.models?.providers?.groq?.apiKey;
      if (apiKey) source = 'saved';
      else if (apiKey === '') source = undefined;
    }
    return Promise.resolve(undefined);
  });
}

const toasts = () => useToastStore.getState().toasts.map(({ type, message }) => ({ type, message }));

const callsOf = (action: string) => invokeDomainMock.mock.calls.filter(([, name]) => name === action);
const groqSetPayloads = () => callsOf('set').map(([, , payload]) => (payload as Partial<AppSettings>).models?.providers?.groq);

async function settleInitialGet() {
  await waitFor(() => expect(callsOf('get')).toHaveLength(1));
  await act(async () => {});
}

// 中文界面按设置页术语门（settingsTerms.json：API Key → 密钥）把 Groq 的「API Keys」页叫「密钥页面」，地址照写。
describe.each([
  { language: 'zh', t: zh, page: '密钥页面', overseas: '需要能访问海外网络' },
  { language: 'en', t: en, page: 'API Keys page', overseas: 'requires access to overseas networks' },
] as const)('VoiceInputSettings Groq key row ($language)', ({ language, t, page, overseas }) => {
  const copy = t.settings.voiceInput;
  const groq = copy.groqKey;
  const card = (mode: keyof typeof copy.modes) => screen.getByRole('button', {
    name: new RegExp(`^${copy.modes[mode].label}`),
  }).parentElement as HTMLElement;
  const fillButton = () => within(card('cloud-only')).queryByRole('button', { name: copy.fillGroqKey });
  const row = () => screen.getByTestId('voice-groq-key-row');
  const keyInput = () => within(row()).queryByLabelText(groq.title);
  const rowButton = (name: string) => within(row()).getByRole('button', { name });
  let scrolled: Element[];

  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset().mockResolvedValue(null);
    useAppStore.setState({ language });
    useToastStore.setState({ toasts: [] });
    scrolled = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  it('puts the fill-in button on the cloud-only card; click scrolls to the row and focuses the input', async () => {
    fakeHost(undefined);
    render(<VoiceInputSettings />);
    await settleInitialGet();

    const jump = within(card('cloud-only')).getByRole('button', { name: copy.fillGroqKey });
    expect(screen.getAllByRole('button', { name: copy.fillGroqKey })).toHaveLength(1);
    expect(jump.parentElement?.closest('button')).toBeNull();

    fireEvent.click(jump);

    expect(scrolled).toEqual([row()]);
    expect(document.activeElement).toBe(keyInput());
    expect(keyInput()?.getAttribute('type')).toBe('password');
    expect(callsOf('set')).toHaveLength(0);
    // 帮助行：console.groq.com 的密钥（API Keys）页 + 海外网络，纯文本，没有链接
    expect(row().textContent).toContain('console.groq.com/keys');
    expect(row().textContent).toContain(page);
    expect(row().textContent).toContain(overseas);
    expect(within(row()).queryByRole('link')).toBeNull();
  });

  it('Save sends settings set with models.providers.groq.apiKey, re-reads settings, then shows the mask', async () => {
    fakeHost(undefined);
    render(<VoiceInputSettings />);
    await settleInitialGet();

    expect(fillButton()).toBeTruthy();
    const input = keyInput() as HTMLInputElement;
    fireEvent.change(input, { target: { value: `  ${DUMMY_KEY}  ` } });
    fireEvent.click(rowButton(groq.save));

    await waitFor(() => expect(groqSetPayloads()).toEqual([{ apiKey: DUMMY_KEY }]));
    expect(callsOf('set')[0][0]).toBe(IPC_DOMAINS.SETTINGS);
    expect(await within(row()).findByText('gsk_test...')).toBeTruthy();
    expect(fillButton()).toBeNull();
    expect(callsOf('get')).toHaveLength(2);
    expect(keyInput()).toBeNull();
    expect(rowButton(groq.replace)).toBeTruthy();
    expect(rowButton(groq.remove)).toBeTruthy();
    expect(within(row()).getByText(groq.saved)).toBeTruthy();
    expect(document.body.textContent).not.toContain(DUMMY_KEY);
    expect(toasts()).toEqual([{ type: 'success', message: groq.savedToast }]);
  });

  it('a failed save shows the localized error toast (no raw error) and keeps the typed key for a retry', async () => {
    fakeHost(undefined, { failSet: true });
    render(<VoiceInputSettings />);
    await settleInitialGet();

    fireEvent.change(keyInput() as HTMLInputElement, { target: { value: DUMMY_KEY } });
    fireEvent.click(rowButton(groq.save));

    await waitFor(() => expect(toasts()).toEqual([{ type: 'error', message: groq.saveFailed }]));
    expect((keyInput() as HTMLInputElement).value).toBe(DUMMY_KEY);
    expect(within(row()).queryByTestId('voice-groq-key-masked')).toBeNull();
    expect(callsOf('get')).toHaveLength(1);
  });

  it('Remove asks first; only confirming sends models.providers.groq.apiKey: ""', async () => {
    fakeHost('saved');
    render(<VoiceInputSettings />);
    expect(await within(row()).findByText('••••••••')).toBeTruthy();
    expect(keyInput()).toBeNull();

    expect(fillButton()).toBeNull();
    fireEvent.click(rowButton(groq.remove));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(groq.removeTitle)).toBeTruthy();
    expect(callsOf('set')).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: t.common.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsOf('set')).toHaveLength(0);
    expect(within(row()).getByText('••••••••')).toBeTruthy();

    expect(fillButton()).toBeNull();
    fireEvent.click(rowButton(groq.remove));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: groq.remove }));

    await waitFor(() => expect(groqSetPayloads()).toEqual([{ apiKey: '' }]));
    expect(await within(row()).findByLabelText(groq.title)).toBeTruthy();
    expect(fillButton()).toBeTruthy();
    expect(within(row()).queryByText('••••••••')).toBeNull();
    expect(within(row()).queryByRole('button', { name: groq.remove })).toBeNull();
    expect(toasts()).toEqual([{ type: 'success', message: groq.removedToast }]);
  });

  it('keeps only the latest Groq confirmation during rapid remove, save and remove, preserving other notices', async () => {
    fakeHost('saved');
    const otherNotice = 'Other settings saved';
    useToastStore.getState().addToast('success', otherNotice, 0);
    render(<><VoiceInputSettings /><ToastContainer /></>);
    await within(row()).findByText('••••••••');

    const confirmRemoval = async () => {
      fireEvent.click(rowButton(groq.remove));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: groq.remove }));
      await within(row()).findByLabelText(groq.title);
      expect(fillButton()).toBeTruthy();
      expect(screen.getAllByText(groq.removedToast)).toHaveLength(1);
      expect(screen.queryByText(groq.savedToast)).toBeNull();
      expect(screen.getByText(otherNotice)).toBeTruthy();
    };

    await confirmRemoval();
    fireEvent.change(keyInput() as HTMLInputElement, { target: { value: DUMMY_KEY } });
    fireEvent.click(rowButton(groq.save));
    await within(row()).findByText('gsk_test...');
    expect(fillButton()).toBeNull();
    expect(screen.getByText(groq.savedToast)).toBeTruthy();
    expect(screen.queryByText(groq.removedToast)).toBeNull();
    expect(screen.getByText(otherNotice)).toBeTruthy();

    await confirmRemoval();
  });

  it('a saved key: hides the card button; Replace focuses the input and Cancel restores the mask', async () => {
    fakeHost('saved');
    render(<VoiceInputSettings />);
    await within(row()).findByText('••••••••');

    expect(fillButton()).toBeNull();
    fireEvent.click(rowButton(groq.replace));
    expect(fillButton()).toBeNull();
    expect(document.activeElement).toBe(keyInput());

    fireEvent.click(rowButton(t.common.cancel));
    expect(keyInput()).toBeNull();
    expect(within(row()).getByText('••••••••')).toBeTruthy();
    expect(fillButton()).toBeNull();
    expect(callsOf('set')).toHaveLength(0);
  });

  it('a key from the environment shows the unsaved state (input + Save, no mask, no Remove)', async () => {
    fakeHost('environment');
    render(<VoiceInputSettings />);
    await settleInitialGet();

    expect(fillButton()).toBeTruthy();
    expect(keyInput()).toBeTruthy();
    expect(rowButton(groq.save)).toBeTruthy();
    expect(within(row()).queryByText('••••••••')).toBeNull();
    expect(within(row()).queryByRole('button', { name: groq.remove })).toBeNull();
    expect(within(row()).queryByRole('button', { name: groq.replace })).toBeNull();
  });
});
