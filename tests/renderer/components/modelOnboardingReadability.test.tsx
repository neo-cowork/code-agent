// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODEL, getProviderInfo } from '../../../src/shared/constants';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { onboardingEn, onboardingZh } from '../../../src/renderer/i18n/onboarding';
import { ModelOnboardingModal } from '../../../src/renderer/components/onboarding/ModelOnboardingModal';
import { ONBOARDING_OFFICIAL_PROVIDERS } from '../../../src/renderer/components/onboarding/modelOnboarding';

const models = [
  { id: 'draft-a', label: 'draft-a' },
  { id: 'draft-b', label: 'Writing' },
  { id: 'draft-c', label: 'Writing' },
  { id: 'draft-d', label: 'Draft-D' },
];
const now = 1800000000000;
const address = 'https://service.invalid/v1';
const dummy = 'fixture';
const app = { language: 'zh', cloudUIStrings: null, modelConfig: { model: 'existing' } };
const invoke = vi.fn();
const complete = vi.fn();
const unexpected: string[] = [];
const ok = { success: true, latencyMs: 1 };
let failure: { code: string; message: string; suggestion?: string } | undefined;
let discovered = models;

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (select?: (state: typeof app) => unknown) => select ? select(app) : app,
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (select: (state: object) => unknown) => select({ currentSessionId: null }),
}));
vi.mock('../../../src/renderer/stores/bundledCapabilityStore', () => ({
  useBundledCapabilityStore: (select: (state: object) => unknown) => select({ installed: {} }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: (...args: unknown[]) => invoke(...args) },
}));

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.stubGlobal('fetch', () => { unexpected.push('fetch'); throw new Error('Offline'); });
  complete.mockReset();
  failure = undefined;
  discovered = models;
  invoke.mockReset().mockImplementation(async (domain: string, action: string) => {
    const { AGENT_ENGINE, PROVIDER, SETTINGS } = IPC_DOMAINS;
    if (domain === AGENT_ENGINE && action === 'listSources') {
      const source = { credentialOwner: 'official_client', detected: true, selectable: true };
      return [
        { ...source, manifestId: 'codex_cli', kind: 'codex_cli', label: 'Catalog', modelSelection: 'runtime_catalog' },
        { ...source, manifestId: 'claude_code', kind: 'claude_code', label: 'Managed', modelSelection: 'client_default' },
      ];
    }
    if (domain === AGENT_ENGINE && action === 'listModels') {
      return { catalog: { engines: [{ kind: 'codex_cli', defaultModel: 'draft-a', models }] } };
    }
    if (domain === PROVIDER && action === 'test_connection') {
      return failure ? { success: false, latencyMs: 1, error: failure } : ok;
    }
    if (domain === PROVIDER && action === 'discover_models') return { ...ok, models: discovered };
    if (domain === SETTINGS && action === 'get') return {};
    if (domain === SETTINGS && action === 'set') return;
    unexpected.push(action);
    throw new Error('Unexpected IPC');
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(unexpected.splice(0)).toEqual([]);
});

async function mount() {
  render(<ModelOnboardingModal onComplete={complete} />);
  await screen.findByText('Catalog');
}

async function api() {
  await mount();
  fireEvent.click(screen.getByTestId('onboarding-route-api'));
  return screen.getByTestId('onboarding-api-source');
}

function selectCustom(protocol: string) {
  fireEvent.click(document.querySelector(`[data-api-compatibility="${protocol}-compatible"]`)!);
  fireEvent.change(screen.getByPlaceholderText('https://example.com/v1'), { target: { value: address + '/' } });
}

function checkCards() {
  const cards = Array.from(document.querySelectorAll('[data-onboarding-model]'));
  expect(cards.map(card => card.getAttribute('data-onboarding-model'))).toEqual(models.map(m => m.id));
  expect(cards[0].textContent).toBe('draft-a');
  expect(cards.slice(1).map(card => Array.from(card.children, span => span.textContent))).toEqual([
    ['Writing', 'draft-b'], ['Writing', 'draft-c'], ['Draft-D', 'draft-d'],
  ]);
  for (const index of [2, 3, 0, 1]) {
    fireEvent.click(cards[index]);
    expect(cards.filter(card => card.querySelector('svg'))).toEqual([cards[index]]);
  }
}

describe.each(['zh', 'en'] as const)('first run %s', language => {
  const zh = language === 'zh';
  const text = (zh ? onboardingZh : onboardingEn).onboarding;
  const reason = zh ? '密钥无效' : 'Invalid key';
  const advice = zh ? '检查密钥' : 'Check the key';
  const reasonLabel = zh ? '原因' : 'Reason';
  const adviceLabel = zh ? '下一步' : 'Next step';
  beforeEach(() => { app.language = language; });

  function verify() {
    const field = screen.getByPlaceholderText(text.apiKeyPlaceholder);
    expect(field.getAttribute('type')).toBe('password');
    fireEvent.change(field, { target: { value: ' ' + dummy + ' ' } });
    fireEvent.click(screen.getByText(text.verifyAndSelectModelButton));
  }

  async function finish() {
    for (const action of [text.nextButton, text.connectorsSkip, text.voiceHotkeySkip]) {
      fireEvent.click(await screen.findByRole('button', { name: action }));
    }
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
  }

  it('renders an identical API label once and keeps distinct variants selectable', async () => {
    await api();
    verify();
    await screen.findByTestId('onboarding-model-step');
    checkCards();
  });

  it('keeps addresses and protocol choices inside closed details', async () => {
    const panel = await api();
    const technical = /https?:|new-api|Messages|Token Plan|兼容接口|compatible endpoint/;
    const visible = panel.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('details').forEach(detail => detail.remove());
    expect(visible.textContent).not.toMatch(technical);
    const details = panel.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(visible.textContent).toContain(text.serviceHint);
    expect(details.textContent).toContain(getProviderInfo('deepseek')!.endpoint);
    for (const id of ONBOARDING_OFFICIAL_PROVIDERS) {
      expect(details.textContent).toContain(text.providerCards[id].description);
      const card = Array.from(visible.querySelectorAll('button')).find(
        button => button.firstElementChild?.textContent === text.providerCards[id].name,
      );
      expect(card?.textContent).toContain(text.serviceGuide[id]);
      expect(details.textContent).toContain(getProviderInfo(id)!.endpoint);
    }
    for (const id of ['openai-compatible', 'anthropic-compatible'] as const) {
      expect(visible.querySelector(`[data-api-compatibility="${id}"]`)?.textContent).toContain(text.customGuide[id].hint);
      const choice = text.providerCards.compatibility[id];
      expect(details.textContent).toContain(choice.description);
      fireEvent.click(details.querySelector('summary')!);
      expect(details.open).toBe(true);
      fireEvent.click(screen.getByText(choice.label));
      expect(screen.getByRole('heading', { name: choice.label })).toBeTruthy();
      expect(screen.getByPlaceholderText('https://example.com/v1')).toBeTruthy();
      fireEvent.click(details.querySelector('summary')!);
      expect(details.open).toBe(false);
    }
  });

  it.each([
    ['401', reason, advice],
    ['500', zh ? '服务暂不可用' : 'Service unavailable', zh ? '稍后重试' : 'Try again later'],
    ['reason only', reason, ''],
    ['blank suggestion', reason, '   '],
    ['blank reason', '   ', advice],
    ['suggestion only', '', advice],
    ['whitespace', '  ', '  '],
    ['neither', '', ''],
  ])('separates nonblank fields and clears on retry (%s)', async (code, message, suggestion) => {
    failure = { code, message, suggestion };
    await api();
    verify();
    expect(screen.getByText(text.testingConnection)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(text.testingConnection)).toBeNull());
    const expected = [
      ...(message.trim() ? [[reasonLabel, message]] : []),
      ...(suggestion.trim() ? [[adviceLabel, suggestion]] : []),
    ];
    const alert = screen.queryByRole('alert');
    expect(alert?.querySelectorAll('p').length ?? 0).toBe(expected.length);
    if (!expected.length) {
      expect(screen.getByText(text.connectionFailedFallback)).toBeTruthy();
      expect(alert).toBeNull();
    }
    expected.forEach(([label, value], index) => {
      const block = alert!.querySelectorAll('p')[index];
      expect(block.querySelector('strong')?.textContent).toBe(label);
      expect(block.textContent?.trim()).toBe(label + value);
    });
    expect(invoke.mock.calls.map(call => call[1])).toEqual(['listSources', 'listModels', 'test_connection']);
    expect(complete).not.toHaveBeenCalled();
    failure = undefined;
    verify();
    await screen.findByTestId('onboarding-model-step');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(text.keyStaysLocal)).toBeTruthy();
  });

  it('clears both failure fields on a service change', async () => {
    failure = { code: '401', message: reason, suggestion: advice };
    await api();
    verify();
    await screen.findByRole('alert');
    selectCustom('anthropic');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(text.keyStaysLocal)).toBeTruthy();
  });

  it('keeps empty custom discovery separate from a connection error', async () => {
    await api();
    selectCustom('openai');
    discovered = [];
    verify();
    expect(await screen.findByText(text.relayNoModels)).toBeTruthy();
    expect(complete).not.toHaveBeenCalled();
  });

  it('uses the same card rules for the subscription catalog', async () => {
    await mount();
    fireEvent.click(screen.getByText('Catalog'));
    checkCards();
    await finish();
    expect(invoke).toHaveBeenLastCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
      onboarding: { completedAt: now, defaultEngine: 'codex_cli' },
      models: { agentEngines: { codex_cli: { defaultModel: 'draft-b', updatedAt: now } } },
    });
    expect(complete).toHaveBeenCalledWith(app.modelConfig);
  });

  it('leaves the client default unchanged', async () => {
    await mount();
    fireEvent.click(screen.getByText('Managed'));
    fireEvent.click(screen.getByText(text.clientDefaultModelTitle));
    expect(document.querySelector('[data-onboarding-model]')).toBeNull();
    await finish();
    expect(invoke).toHaveBeenLastCalledWith(IPC_DOMAINS.SETTINGS, 'set', {
      onboarding: { completedAt: now, defaultEngine: 'claude_code' },
    });
    expect(complete).toHaveBeenCalledWith(app.modelConfig);
  });

  it.each(['official', 'openai', 'anthropic'])('preserves %s probe, discovery, settings and completion', async route => {
    const panel = await api();
    const custom = route !== 'official';
    if (custom) selectCustom(route);
    expect(panel.querySelector('details[open]')).toBeNull();
    verify();
    await screen.findByTestId('onboarding-model-step');
    fireEvent.click(document.querySelector('[data-onboarding-model="draft-b"]')!);
    await finish();
    const provider = custom ? 'custom' : 'deepseek';
    const protocol = route === 'anthropic' ? 'claude' : 'openai';
    const baseUrl = custom ? address : getProviderInfo('deepseek')!.endpoint;
    const probe = { provider, apiKey: dummy, baseUrl, protocol: custom ? protocol : undefined };
    const config = {
      apiKey: dummy, baseUrl, model: 'draft-b', temperature: MODEL.DEFAULT_TEMPERATURE,
      ...(custom ? { protocol } : {}),
    };
    const entries = Object.fromEntries(models.map(({ id, label }) => [id, { enabled: true, label, discoveredAt: now }]));
    const { AGENT_ENGINE, SETTINGS, PROVIDER } = IPC_DOMAINS;
    expect(invoke.mock.calls).toEqual([
      [AGENT_ENGINE, 'listSources'], [AGENT_ENGINE, 'listModels'],
      [PROVIDER, 'test_connection', probe], [PROVIDER, 'discover_models', probe],
      [SETTINGS, 'get'],
      [SETTINGS, 'set', {
        models: {
          default: provider, defaultProvider: provider,
          providers: { [provider]: {
            ...config, enabled: true, models: entries, ...(custom ? { displayName: 'service.invalid' } : {}),
          } },
        },
        onboarding: { completedAt: now, defaultEngine: 'native' },
      }],
    ]);
    expect(complete.mock.calls).toEqual([[{ provider, ...config }]]);
  });
});
