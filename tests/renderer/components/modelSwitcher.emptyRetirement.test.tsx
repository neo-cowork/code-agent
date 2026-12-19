// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useLiveModelCatalogStore } from '../../../src/renderer/stores/liveModelCatalogStore';
import { ModelSwitcher } from '../../../src/renderer/components/StatusBar/ModelSwitcher';
const mocks = vi.hoisted(() => ({
  sessionState: {
    currentSessionId: 'session-live-1',
    sessions: [
      {
        id: 'session-live-1',
        engine: { kind: 'native', permissionProfile: 'default', origin: 'manual' },
      },
    ],
    updateSessionEngine: vi.fn(),
  },
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: typeof mocks.sessionState) => unknown) => selector(mocks.sessionState),
}));

vi.mock('../../../src/renderer/stores/modeStore', () => {
  const modeState = {
    effortLevel: 'high',
    effortLevelExplicit: false,
    setEffortLevel: () => {},
    setAutomaticEffortLevel: () => {},
    thinkingEnabled: true,
    setThinkingEnabled: () => {},
    searchEnabled: true,
    setWebSearchEnabled: () => {},
  };
  return {
    useModeStore: (selector: (state: typeof modeState) => unknown) => selector(modeState),
  };
});

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  useLiveModelCatalogStore.setState({ entries: {} });
  useAppStore.setState({
    language: 'zh',
    showSettings: false,
    workingDirectory: null,
    settingsModelFocus: null,
    settingsMemoryFocus: null,
    modelConfig: {
      provider: 'custom-loopback',
      model: 'catalog-current',
      temperature: 0.7,
    },
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { domainAPI?: unknown }).domainAPI;
  vi.restoreAllMocks();
});

it('keeps the confirmed retirement actionable when only a disabled model remains', async () => {
  const provider = 'custom-loopback';
  const model = 'catalog-current';
  const disabled = 'catalog-disabled';
  const connection = {
    enabled: true, displayName: 'Loopback Gateway', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:4999/v1', apiKeyConfigured: true, model,
    models: { [model]: { enabled: true, label: model }, [disabled]: { enabled: false } },
  };
  const settings = { models: { default: provider, providers: { [provider]: connection } } };
  let round = 0;
  const invoke = vi.fn(async (domain: string, action: string, payload: { snapshotOnly?: boolean }) => {
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
    if (action === 'getModelOverride') return { success: true, data: null };
    if (action === 'getEffectiveModel') return { success: true, data: { provider, model, adaptive: false } };
    if (action === 'discover_models') {
      if (!payload.snapshotOnly) round++;
      const ids = round >= 3 ? [disabled] : [model, disabled];
      return { success: true, data: {
        success: true, source: payload.snapshotOnly ? 'cache' : 'live',
        models: ids.map(id => ({ id, label: id, capabilities: ['general'], pricing: null })),
        pendingRecheck: round === 2, confirmedRemovedIds: round >= 3 ? [model] : [],
      } };
    }
    if (action === 'get_search_capabilities') return { success: true, data: { modelsByProvider: {} } };
    if (action === 'listSources') return { success: true, data: [] };
    return { success: true, data: {} };
  });
  Object.assign(window, { domainAPI: { invoke } });
  render(<ModelSwitcher currentModel={model} />);
  const panel = zh.settings.model.models.switcherPanel;
  const trigger = await screen.findByRole('button', { name: panel.triggerAria });
  for (const expected of [1, 2]) {
    fireEvent.click(trigger);
    await waitFor(() => expect(round).toBe(expected));
    expect(document.querySelector('[data-model-option-id="catalog-current"]')).toBeTruthy();
    expect(document.querySelector('[data-model-option-id="catalog-disabled"]')).toBeNull();
    expect(screen.queryByTestId('model-retired-banner')).toBeNull();
    fireEvent.click(trigger);
  }
  fireEvent.click(trigger);
  expect((await screen.findByTestId('model-retired-banner')).textContent).toContain(model);
  expect(document.querySelector('[data-model-option-index]')).toBeNull();
  fireEvent.click(trigger);
  expect(screen.getByTestId('model-retired-notice').textContent).toContain(model);
  fireEvent.click(screen.getByRole('button', { name: panel.chooseAvailableModel }));
  expect(await screen.findByTestId('model-retired-banner')).toBeTruthy();
  fireEvent.click(screen.getByTestId('model-retired-choose-button'));
  expect(useAppStore.getState()).toMatchObject({
    showSettings: true, settingsInitialTab: 'model', settingsModelFocus: { provider },
  });
  expect(invoke.mock.calls.filter(([, action]) => ['switchModel', 'set'].includes(action))).toEqual([]);
});
