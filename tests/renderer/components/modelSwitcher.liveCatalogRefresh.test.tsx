// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, ModelConfig } from '../../../src/shared/contract';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { en, zh } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useLiveModelCatalogStore } from '../../../src/renderer/stores/liveModelCatalogStore';
import { ModelSwitcher } from '../../../src/renderer/components/StatusBar/ModelSwitcher';
import { ModelSettings } from '../../../src/renderer/components/features/settings/tabs/ModelSettings';

const mocks = vi.hoisted(() => ({
  webMode: false,
  hostDefault: { provider: 'custom-loopback', model: 'catalog-current' },
  hostOverride: null as null | { provider: string; model: string; adaptive?: boolean },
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

vi.mock('../../../src/renderer/utils/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/utils/platform')>()),
  isWebMode: () => mocks.webMode,
}));

function makeModel(id: string, pricing: { input: number; output: number } | null = null) {
  return {
    id,
    label: id,
    capabilities: ['general' as const],
    supportsTool: true,
    supportsVision: false,
    supportsStreaming: true,
    pricing,
  };
}

function makeBaseSettings(overrides?: Partial<AppSettings['models']>): AppSettings {
  return {
    models: {
      default: 'custom-loopback',
      defaultProvider: 'custom-loopback',
      routing: {},
      providers: {
        'custom-loopback': {
          enabled: true,
          displayName: 'Loopback Gateway',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:4999/v1',
          apiKeyConfigured: true,
          apiKeySource: 'saved',
          model: 'catalog-current',
          updatedAt: 1000,
          models: {
            'catalog-current': { enabled: true, label: 'catalog-current' },
            'catalog-disabled': { enabled: false, label: 'catalog-disabled' },
          },
        },
        // Unconfigured provider (no saved key) must never be refreshed
        openai: {
          enabled: true,
          apiKeyConfigured: false,
        },
      },
      ...overrides,
    },
  } as AppSettings;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type DomainHandler = (domain: string, action: string, payload?: unknown) => Promise<{ success: boolean; data?: unknown; error?: { code: string; message: string } }>;

function installDomainBridge(handler: DomainHandler) {
  const invoke = vi.fn(handler);
  (window as unknown as { domainAPI?: { invoke: typeof invoke } }).domainAPI = { invoke };
  return invoke;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  mocks.webMode = false;
  mocks.hostDefault = { provider: 'custom-loopback', model: 'catalog-current' };
  mocks.hostOverride = null;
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

describe('ModelSwitcher & ModelSettings live catalog refresh regressions', () => {
  it('skips unconfigured providers, shows cached snapshot while search works, replaces in place with unknown-price copy, and honors disabled exclusions', async () => {
    const settings = makeBaseSettings();
    const backgroundDeferred = createDeferred<{
      success: boolean;
      models: ReturnType<typeof makeModel>[];
      latencyMs: number;
      source: 'live';
    }>();

    const discoverCalls: Array<Record<string, unknown>> = [];
    const switchCalls: unknown[] = [];
    const settingsSetCalls: unknown[] = [];

    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.SETTINGS && action === 'set') {
        settingsSetCalls.push(payload);
        return { success: true, data: settings };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: mocks.hostOverride };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { ...mocks.hostDefault, adaptive: false } };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'switchModel') {
        switchCalls.push(payload);
        return { success: true, data: {} };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        discoverCalls.push(p);
        if (p.snapshotOnly) {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-current'), makeModel('catalog-spare'), makeModel('catalog-disabled')],
              latencyMs: 0,
              source: 'cache',
              stale: true,
            },
          };
        }
        return { success: true, data: await backgroundDeferred.promise };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    render(<ModelSwitcher currentModel="catalog-current" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.triggerAria });
    fireEvent.click(trigger);

    // Cached snapshot appears while background live fetch is still pending
    await waitFor(() => {
      expect(document.querySelector('[data-model-option-id="catalog-spare"]')).toBeTruthy();
    });
    // Explicitly disabled model must stay hidden
    expect(document.querySelector('[data-model-option-id="catalog-disabled"]')).toBeNull();
    // Unconfigured provider (openai) must never be requested
    expect(discoverCalls.some((call) => call.provider === 'openai')).toBe(false);
    expect(discoverCalls).toContainEqual(expect.objectContaining({
      provider: 'custom-loopback',
      liveCatalog: true,
      snapshotOnly: true,
    }));
    expect(discoverCalls).toContainEqual(expect.objectContaining({
      provider: 'custom-loopback',
      liveCatalog: true,
    }));

    // Search remains usable while background fetch is in flight
    const searchInput = document.querySelector<HTMLInputElement>('[data-model-search-input]')!;
    fireEvent.change(searchInput, { target: { value: 'catalog-' } });
    expect(searchInput.value).toBe('catalog-');

    // Release background live result with newly added unknown-price model
    await act(async () => {
      backgroundDeferred.resolve({
        success: true,
        models: [
          makeModel('catalog-current'),
          makeModel('catalog-spare'),
          makeModel('catalog-added', null),
          makeModel('catalog-disabled'),
        ],
        latencyMs: 12,
        source: 'live',
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      const addedRow = document.querySelector('[data-model-option-id="catalog-added"]');
      expect(addedRow).toBeTruthy();
      expect(addedRow?.textContent).toContain('暂无权威刊例价');
    });
    expect(searchInput.value).toBe('catalog-');
    expect(document.querySelector('[data-model-option-id="catalog-disabled"]')).toBeNull();
    expect(switchCalls).toHaveLength(0);
    expect(settingsSetCalls).toHaveLength(0);
  });

  it('drops failed and superseded refreshes (both previous-connection late results and slower earlier fetches)', async () => {
    const slowOldConn = createDeferred<{
      success: boolean;
      models: ReturnType<typeof makeModel>[];
      latencyMs: number;
      source: 'live';
    }>();
    const slowSameConn = createDeferred<{
      success: boolean;
      models: ReturnType<typeof makeModel>[];
      latencyMs: number;
      source: 'live';
    }>();

    let callIndex = 0;
    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.snapshotOnly) {
          return { success: true, data: { success: false, models: [], latencyMs: 0, source: 'cache' } };
        }
        if (p.baseUrl === 'http://127.0.0.1:4111/v1') {
          return { success: true, data: await slowOldConn.promise };
        }
        if (p.forceRefresh) {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('fresh-new-conn-model')],
              latencyMs: 5,
              source: 'live',
            },
          };
        }
        callIndex += 1;
        if (callIndex === 1) {
          return { success: true, data: await slowSameConn.promise };
        }
        return {
          success: true,
          data: {
            success: false,
            models: [],
            latencyMs: 8,
            source: 'live',
            error: { code: 'NETWORK_ERROR', message: 'offline', suggestion: 'retry' },
          },
        };
      }
      return { success: true, data: {} };
    });

    const store = useLiveModelCatalogStore.getState();
    const oldTarget = {
      provider: 'custom-loopback' as const,
      baseUrl: 'http://127.0.0.1:4111/v1',
      protocol: 'openai' as const,
      connectionKey: 'custom-loopback|http://127.0.0.1:4111/v1|openai|1:saved|1000',
    };
    const newTarget = {
      provider: 'custom-loopback' as const,
      baseUrl: 'http://127.0.0.1:4222/v1',
      protocol: 'openai' as const,
      connectionKey: 'custom-loopback|http://127.0.0.1:4222/v1|openai|1:saved|2000',
    };

    const oldSync = store.syncProviderOnOpen(oldTarget);
    const newSlowSync = store.syncProviderOnOpen(newTarget);
    const forced = await store.refreshProvider(newTarget);
    expect(forced.status).toBe('updated');
    expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.models?.map((m) => m.id)).toEqual([
      'fresh-new-conn-model',
    ]);

    // Resolve late previous-connection result and slower same-connection result: neither may replace the fresh list
    slowOldConn.resolve({
      success: true,
      models: [makeModel('stale-old-conn-model')],
      latencyMs: 100,
      source: 'live',
    });
    slowSameConn.resolve({
      success: true,
      models: [makeModel('stale-slow-same-conn-model')],
      latencyMs: 100,
      source: 'live',
    });
    await Promise.all([oldSync, newSlowSync]);

    expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.models?.map((m) => m.id)).toEqual([
      'fresh-new-conn-model',
    ]);

    // Subsequent failed background sync retains the previous list and sets confirmed=false
    await useLiveModelCatalogStore.getState().syncProviderOnOpen(newTarget);
    const afterFail = useLiveModelCatalogStore.getState().entries['custom-loopback'];
    expect(afterFail?.models?.map((m) => m.id)).toEqual(['fresh-new-conn-model']);
    expect(afterFail?.confirmed).toBe(false);
  });

  it('requires host confirmation before showing retirement and opens the picker same-provider-first for explicit replacement', async () => {
    const settings = makeBaseSettings({
      providers: {
        ...makeBaseSettings().models.providers,
        'custom-other': {
          enabled: true,
          displayName: 'Other Gateway',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:4888/v1',
          apiKeyConfigured: true,
          apiKeySource: 'saved',
          model: 'other-model',
          updatedAt: 1000,
          models: { 'other-model': { enabled: true, label: 'other-model' } },
        },
      },
    });

    let phase: 'initial' | 'stale' | 'pendingRecheck' | 'confirmed' = 'initial';
    const switchCalls: Array<Record<string, unknown>> = [];

    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: mocks.hostOverride };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { ...(mocks.hostOverride ?? mocks.hostDefault), adaptive: false } };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'switchModel') {
        const p = payload as { provider: string; model: string; adaptive?: boolean };
        switchCalls.push(p);
        mocks.hostOverride = { provider: p.provider, model: p.model, adaptive: p.adaptive };
        return { success: true, data: {} };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.provider === 'custom-other') {
          return {
            success: true,
            data: { success: true, models: [makeModel('other-model')], latencyMs: 2, source: 'live' },
          };
        }
        if (p.snapshotOnly) {
          return { success: true, data: { success: false, models: [], latencyMs: 0, source: 'cache' } };
        }
        if (phase === 'initial') {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-current'), makeModel('catalog-spare')],
              latencyMs: 5,
              source: 'live',
            },
          };
        }
        if (phase === 'stale') {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-spare')],
              latencyMs: 0,
              source: 'cache',
              stale: true,
            },
          };
        }
        if (phase === 'pendingRecheck') {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-spare')],
              latencyMs: 5,
              source: 'live',
              pendingRecheck: true,
            },
          };
        }
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-spare')],
            latencyMs: 5,
            source: 'live',
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    render(<ModelSwitcher currentModel="catalog-current" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.triggerAria });

    // Initial confirmed list includes catalog-current -> no retirement
    fireEvent.click(trigger);
    await waitFor(() => expect(document.querySelector('[data-model-option-id="catalog-spare"]')).toBeTruthy());
    expect(screen.queryByTestId('model-retired-banner')).toBeNull();
    fireEvent.click(trigger);

    // Stale shorter list -> must NOT show retirement
    phase = 'stale';
    fireEvent.click(trigger);
    await waitFor(() => expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.stale).toBe(true));
    expect(screen.queryByTestId('model-retired-banner')).toBeNull();
    fireEvent.click(trigger);
    expect(screen.queryByTestId('model-retired-notice')).toBeNull();

    // Unconfirmed shorter list (pendingRecheck: true) -> must NOT show retirement
    phase = 'pendingRecheck';
    fireEvent.click(trigger);
    await waitFor(() => expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.pendingRecheck).toBe(true));
    expect(screen.queryByTestId('model-retired-banner')).toBeNull();
    fireEvent.click(trigger);
    expect(screen.queryByTestId('model-retired-notice')).toBeNull();

    // Confirmed absence -> shows retired model name and localized replacement button without auto-switching
    phase = 'confirmed';
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByTestId('model-retired-banner')).toBeTruthy());
    expect(screen.getByTestId('model-retired-banner').textContent).toContain('catalog-current');
    expect(switchCalls).toHaveLength(0);

    // Close picker -> inline notice + button remain visible; clicking opens picker with same provider first
    fireEvent.click(trigger);
    const inlineNotice = await screen.findByTestId('model-retired-notice');
    expect(inlineNotice.textContent).toContain('catalog-current');
    const chooseBtn = screen.getByTestId('model-retired-choose-button');
    expect(chooseBtn.textContent).toBe(zh.settings.model.models.switcherPanel.chooseAvailableModel);

    fireEvent.click(chooseBtn);
    await waitFor(() => {
      const firstOption = document.querySelector('[data-model-option-index="1"]');
      expect(firstOption?.getAttribute('data-model-option-id')).toBe('catalog-spare');
      expect(firstOption?.getAttribute('data-model-option-provider')).toBe('custom-loopback');
    });

    // Explicit click switches session override once and clears retirement notice
    fireEvent.click(document.querySelector('[data-model-option-id="catalog-spare"]')!);
    await waitFor(() => expect(switchCalls).toHaveLength(1));
    expect(switchCalls[0]).toEqual({
      sessionId: 'session-live-1',
      provider: 'custom-loopback',
      model: 'catalog-spare',
      adaptive: false,
    });
    await waitFor(() => {
      expect(screen.queryByTestId('model-retired-notice')).toBeNull();
      expect(screen.queryByTestId('model-retired-banner')).toBeNull();
    });
  });

  it('wires saved-provider Model Settings refresh to liveCatalog + forceRefresh with localized feedback without dirtying staged form', async () => {
    mocks.webMode = true;
    useAppStore.setState({ language: 'en' });
    const settings = makeBaseSettings();
    const discoverCalls: Array<Record<string, unknown>> = [];
    const dirtyReports: boolean[] = [];

    let forceCallCount = 0;
    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_thinking_capabilities') {
        return { success: true, data: { fallback: { mode: 'none' }, models: {} } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.provider === 'local') {
          return { success: true, data: { success: false, models: [], latencyMs: 1 } };
        }
        discoverCalls.push(p);
        if (p.snapshotOnly) {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-current'), makeModel('catalog-spare')],
              latencyMs: 0,
              source: 'cache',
            },
          };
        }
        if (p.forceRefresh) {
          forceCallCount += 1;
          if (forceCallCount === 1) {
            return {
              success: true,
              data: {
                success: true,
                models: [makeModel('catalog-current'), makeModel('catalog-spare'), makeModel('catalog-added')],
                latencyMs: 9,
                source: 'live',
              },
            };
          }
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-current'), makeModel('catalog-spare'), makeModel('catalog-added')],
              latencyMs: 9,
              source: 'cache',
              stale: true,
              error: { code: 'NETWORK_ERROR', message: 'timeout', suggestion: 'retry' },
            },
          };
        }
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-current'), makeModel('catalog-spare')],
            latencyMs: 5,
            source: 'cache',
          },
        };
      }
      return { success: true, data: {} };
    });

    function SettingsHarness() {
      const [config, setConfig] = useState<ModelConfig>({
        provider: 'custom-loopback',
        model: 'catalog-current',
        temperature: 0.7,
      });
      return (
        <ModelSettings
          config={config}
          onChange={setConfig}
          onDirtyChange={(dirty) => dirtyReports.push(dirty)}
        />
      );
    }

    render(<SettingsHarness />);
    const refreshButton = await screen.findByTestId('provider-models-refresh') as HTMLButtonElement;
    expect(refreshButton.disabled).toBe(false);
    expect(refreshButton.textContent).toContain(en.settings.model.models.refreshModels);

    await waitFor(() => {
      expect(discoverCalls).toContainEqual(expect.objectContaining({
        provider: 'custom-loopback',
        liveCatalog: true,
      }));
    });

    // Click refresh while fresh -> sends forceRefresh: true and updates rows with completion feedback
    fireEvent.click(refreshButton);
    await waitFor(() => {
      expect(discoverCalls).toContainEqual(expect.objectContaining({
        provider: 'custom-loopback',
        liveCatalog: true,
        forceRefresh: true,
      }));
      expect(screen.getByTestId('provider-models-refresh-status').textContent).toBe(
        'Refreshed: 3 models available',
      );
    });
    expect(dirtyReports.every((flag) => flag === false)).toBe(true);

    // Click refresh when host returns retained cached list -> localized retained-list feedback
    fireEvent.click(refreshButton);
    await waitFor(() => {
      expect(screen.getByTestId('provider-models-refresh-status').textContent).toBe(
        en.settings.model.toast.liveModelsRetainedCache,
      );
    });
    expect(dirtyReports.every((flag) => flag === false)).toBe(true);
  });

  it('does not show a false retirement notice for an active model that was never previously listed in the host live snapshot', async () => {
    const settings = makeBaseSettings();
    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-current', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.snapshotOnly) {
          return { success: true, data: { success: false, models: [], latencyMs: 0, source: 'cache' } };
        }
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-spare')],
            latencyMs: 5,
            source: 'live',
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    render(<ModelSwitcher currentModel="catalog-current" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.triggerAria });
    fireEvent.click(trigger);

    await waitFor(() => expect(document.querySelector('[data-model-option-id="catalog-spare"]')).toBeTruthy());
    expect(screen.queryByTestId('model-retired-banner')).toBeNull();
    fireEvent.click(trigger);
    expect(screen.queryByTestId('model-retired-notice')).toBeNull();
  });

  it('shows retirement and replacement button in a fresh renderer store when host confirmedRemovedIds records an equal-length replacement [A,B] -> [B,C]', async () => {
    const settings = makeBaseSettings();
    const switchCalls: unknown[] = [];
    const settingsSetCalls: unknown[] = [];

    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.SETTINGS && action === 'set') {
        settingsSetCalls.push(payload);
        return { success: true, data: settings };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-current', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'switchModel') {
        switchCalls.push(payload);
        return { success: true, data: {} };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-spare'), makeModel('catalog-replacement')],
            latencyMs: 0,
            source: 'cache',
            confirmedRemovedIds: ['catalog-current'],
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    // Fresh renderer store has empty seenModelIds (simulating page reload)
    expect(useLiveModelCatalogStore.getState().entries).toEqual({});

    render(<ModelSwitcher currentModel="catalog-current" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.triggerAria });
    fireEvent.click(trigger);

    await waitFor(() => expect(screen.getByTestId('model-retired-banner')).toBeTruthy());
    expect(screen.getByTestId('model-retired-banner').textContent).toContain('catalog-current');
    expect(screen.getByTestId('model-retired-choose-button').textContent).toBe(
      zh.settings.model.models.switcherPanel.chooseAvailableModel,
    );
    expect(document.querySelector('[data-model-option-id="catalog-spare"]')).toBeTruthy();
    expect(document.querySelector('[data-model-option-id="catalog-replacement"]')).toBeTruthy();
    expect(switchCalls).toHaveLength(0);
    expect(settingsSetCalls).toHaveLength(0);
  });

  it('retains existing/fallback models when host returns an initial unconfirmed empty list (pendingRecheck: true)', async () => {
    const settings = makeBaseSettings();
    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-current', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        return {
          success: true,
          data: {
            success: true,
            models: [],
            latencyMs: p.snapshotOnly ? 0 : 6,
            source: p.snapshotOnly ? 'cache' : 'live',
            pendingRecheck: true,
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    render(<ModelSwitcher currentModel="catalog-current" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.triggerAria });
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.pendingRecheck).toBe(true);
    });
    // Fallback model from settings must remain selectable (not wiped by unconfirmed empty [])
    expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.models).toBeNull();
    expect(document.querySelector('[data-model-option-id="catalog-current"]')).toBeTruthy();
    expect(screen.queryByTestId('model-retired-banner')).toBeNull();

    // Explicit refresh returning pendingRecheck empty also keeps fallback and reports retained_fallback
    const outcome = await useLiveModelCatalogStore.getState().refreshProvider({
      provider: 'custom-loopback',
      baseUrl: 'http://127.0.0.1:4999/v1',
      protocol: 'openai',
      connectionKey: 'custom-loopback|http://127.0.0.1:4999/v1|openai|1:saved|1000',
    });
    expect(outcome.status).toBe('retained_fallback');
    expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.models).toBeNull();
  });

  it('keeps newly discovered live models visible in Model Settings after saving config bumps updatedAt', async () => {
    useAppStore.setState({ language: 'en' });
    let currentSettings = makeBaseSettings();
    const discoverCalls: Array<Record<string, unknown>> = [];

    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: currentSettings };
      if (domain === IPC_DOMAINS.SETTINGS && action === 'set') {
        const patch = payload as { models?: Partial<AppSettings['models']> };
        const nextProvider = patch.models?.providers?.['custom-loopback'];
        currentSettings = {
          ...currentSettings,
          models: {
            ...currentSettings.models,
            ...patch.models,
            providers: {
              ...currentSettings.models.providers,
              ...(nextProvider
                ? {
                  'custom-loopback': {
                    ...currentSettings.models.providers['custom-loopback'],
                    ...nextProvider,
                    updatedAt: Date.now() + 5000,
                  },
                }
                : {}),
            },
          },
        } as AppSettings;
        return { success: true, data: currentSettings };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_thinking_capabilities') {
        return { success: true, data: { fallback: { mode: 'none' }, models: {} } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.provider === 'local') {
          return { success: true, data: { success: false, models: [], latencyMs: 1 } };
        }
        discoverCalls.push(p);
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-current'), makeModel('catalog-fresh-saved')],
            latencyMs: p.snapshotOnly ? 0 : 4,
            source: p.snapshotOnly ? 'cache' : 'live',
          },
        };
      }
      return { success: true, data: {} };
    });

    function SettingsHarness() {
      const [config, setConfig] = useState<ModelConfig>({
        provider: 'custom-loopback',
        model: 'catalog-current',
        temperature: 0.7,
      });
      return <ModelSettings config={config} onChange={setConfig} />;
    }

    const view = render(<SettingsHarness />);
    await screen.findByTestId('provider-models-refresh');
    const summary = view.container.querySelector('[data-testid="provider-models-unverified"] > summary')!;
    fireEvent.click(summary);
    await waitFor(() => expect(screen.getByText('catalog-fresh-saved')).toBeTruthy());

    // Click "Set default" on catalog-fresh-saved (or save config) which updates settings & updatedAt
    const callsBeforeSave = discoverCalls.length;
    const setDefaultButtons = screen.getAllByRole('button', { name: en.settings.model.models.setDefault });
    fireEvent.click(setDefaultButtons[0]);

    // After settings reload with bumped updatedAt, live catalog re-syncs and keeps catalog-fresh-saved visible
    await waitFor(() => expect(discoverCalls.length).toBeGreaterThan(callsBeforeSave));
    await waitFor(() => expect(screen.getByText('catalog-fresh-saved')).toBeTruthy());
  });

  it('retains baseline configured models across stale snapshots and failed refreshes without hiding them', async () => {
    const settings = makeBaseSettings({
      providers: {
        'custom-loopback': {
          enabled: true,
          displayName: 'Loopback Gateway',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:4999/v1',
          apiKeyConfigured: true,
          apiKeySource: 'saved',
          model: 'catalog-current',
          updatedAt: 1000,
          models: {
            'catalog-current': { enabled: true, label: 'catalog-current' },
            'catalog-baseline-only': { enabled: true, label: 'catalog-baseline-only' },
            'catalog-disabled': { enabled: false, label: 'catalog-disabled' },
          },
        },
      },
    });

    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: settings };
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-current', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.snapshotOnly) {
          return {
            success: true,
            data: {
              success: true,
              models: [makeModel('catalog-current')],
              latencyMs: 0,
              source: 'cache',
              stale: true,
            },
          };
        }
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-current')],
            latencyMs: 5,
            source: 'cache',
            stale: true,
            error: { code: 'NETWORK_ERROR', message: 'offline', suggestion: 'retry' },
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    render(<ModelSwitcher currentModel="catalog-current" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.triggerAria });
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.stale).toBe(true);
    });
    // Baseline configured model must remain selectable when snapshot is stale / refresh fails,
    // while explicitly disabled model stays excluded.
    expect(document.querySelector('[data-model-option-id="catalog-current"]')).toBeTruthy();
    expect(document.querySelector('[data-model-option-id="catalog-baseline-only"]')).toBeTruthy();
    expect(document.querySelector('[data-model-option-id="catalog-disabled"]')).toBeNull();
  });

  it('dismisses configuration prompt when an enabled custom provider with all saved models disabled discovers a new enabled model, while keeping disabled and unconfigured guards', async () => {
    const disabledOnlySettings = makeBaseSettings({
      default: 'custom-loopback',
      providers: {
        'custom-loopback': {
          enabled: true,
          displayName: 'Loopback Gateway',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:4999/v1',
          apiKeyConfigured: true,
          apiKeySource: 'saved',
          model: 'catalog-disabled',
          updatedAt: 1000,
          models: {
            'catalog-disabled': { enabled: false, label: 'catalog-disabled' },
          },
        },
      },
    });
    const switchCalls: Array<Record<string, unknown>> = [];
    const settingsWrites: Array<Record<string, unknown>> = [];
    let resolveLiveDiscover!: (models: ReturnType<typeof makeModel>[]) => void;

    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: disabledOnlySettings };
      if (domain === IPC_DOMAINS.SETTINGS && action === 'set') {
        settingsWrites.push(payload as Record<string, unknown>);
        return { success: true, data: disabledOnlySettings };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-disabled', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.SESSION && action === 'switchModel') {
        switchCalls.push(payload as Record<string, unknown>);
        return { success: true, data: {} };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        if (p.snapshotOnly) {
          return { success: true, data: { success: false, models: [], latencyMs: 0 } };
        }
        const models = await new Promise<ReturnType<typeof makeModel>[]>((resolve) => {
          resolveLiveDiscover = resolve;
        });
        return {
          success: true,
          data: {
            success: true,
            models,
            latencyMs: 5,
            source: 'live',
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    const view = render(<ModelSwitcher currentModel="catalog-disabled" />);
    const trigger = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.configureModel });
    fireEvent.click(trigger);

    // Before live response arrives, configuration prompt is shown
    expect(await screen.findByText(zh.settings.model.models.switcherPanel.noModelTitle)).toBeTruthy();

    // Release live response containing the disabled ID plus a newly enabled ID
    resolveLiveDiscover([makeModel('catalog-disabled'), makeModel('catalog-new')]);

    // Prompt is dismissed in the open picker; new model is selectable while disabled model remains hidden
    await waitFor(() => {
      expect(screen.queryByText(zh.settings.model.models.switcherPanel.noModelTitle)).toBeNull();
      expect(document.querySelector('[data-model-option-id="catalog-new"]')).toBeTruthy();
    });
    expect(document.querySelector('[data-model-option-id="catalog-disabled"]')).toBeNull();

    // Selecting the newly discovered row switches the session override without writing settings
    const newOption = document.querySelector<HTMLButtonElement>('[data-model-option-id="catalog-new"]')!;
    fireEvent.click(newOption);
    await waitFor(() => expect(switchCalls).toHaveLength(1));
    expect(switchCalls[0]).toEqual({
      sessionId: 'session-live-1',
      provider: 'custom-loopback',
      model: 'catalog-new',
      adaptive: false,
    });
    expect(settingsWrites).toHaveLength(0);
    view.unmount();

    // Guard check 1: returning ONLY the explicitly disabled ID keeps the configuration prompt
    useLiveModelCatalogStore.setState({ entries: {} });
    installDomainBridge(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: disabledOnlySettings };
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-disabled', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        const p = payload as Record<string, unknown>;
        return {
          success: true,
          data: {
            success: true,
            models: [makeModel('catalog-disabled')],
            latencyMs: p.snapshotOnly ? 0 : 4,
            source: p.snapshotOnly ? 'cache' : 'live',
          },
        };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    const viewDisabledOnly = render(<ModelSwitcher currentModel="catalog-disabled" />);
    const trigger2 = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.configureModel });
    fireEvent.click(trigger2);
    await waitFor(() => {
      expect(useLiveModelCatalogStore.getState().entries['custom-loopback']?.models).toHaveLength(1);
    });
    expect(screen.getByText(zh.settings.model.models.switcherPanel.noModelTitle)).toBeTruthy();
    expect(document.querySelector('[data-model-option-id="catalog-disabled"]')).toBeNull();
    viewDisabledOnly.unmount();

    // Guard check 2: unconfigured provider (no API key) stays blocked on configuration prompt
    useLiveModelCatalogStore.setState({ entries: {} });
    const unconfiguredSettings = makeBaseSettings({
      default: 'custom-loopback',
      providers: {
        'custom-loopback': {
          enabled: true,
          displayName: 'Loopback Gateway',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:4999/v1',
          apiKeyConfigured: false,
          model: 'catalog-disabled',
          updatedAt: 1000,
          models: {
            'catalog-disabled': { enabled: false, label: 'catalog-disabled' },
          },
        },
      },
    });
    let discoverCount = 0;
    installDomainBridge(async (domain, action) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') return { success: true, data: unconfiguredSettings };
      if (domain === IPC_DOMAINS.SESSION && action === 'getModelOverride') return { success: true, data: null };
      if (domain === IPC_DOMAINS.SESSION && action === 'getEffectiveModel') {
        return { success: true, data: { provider: 'custom-loopback', model: 'catalog-disabled', adaptive: false } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'discover_models') {
        discoverCount += 1;
        return { success: true, data: { success: true, models: [makeModel('catalog-new')], latencyMs: 1, source: 'live' } };
      }
      if (domain === IPC_DOMAINS.PROVIDER && action === 'getHealthStatus') return { success: true, data: {} };
      if (domain === IPC_DOMAINS.PROVIDER && action === 'get_search_capabilities') {
        return { success: true, data: { modelsByProvider: {}, externalSearchAvailable: false } };
      }
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listSources') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.AGENT_ENGINE && action === 'listModels') return { success: true, data: { catalog: null } };
      return { success: true, data: {} };
    });

    render(<ModelSwitcher currentModel="catalog-disabled" />);
    const trigger3 = await screen.findByRole('button', { name: zh.settings.model.models.switcherPanel.configureModel });
    fireEvent.click(trigger3);
    expect(await screen.findByText(zh.settings.model.models.switcherPanel.noModelTitle)).toBeTruthy();
    expect(discoverCount).toBe(0);
    expect(document.querySelector('[data-model-option-id="catalog-new"]')).toBeNull();
  });
});
