import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../../../src/host/services/core/configService';
import { app } from '../../../src/host/platform';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../../src/shared/contract';
import type { ContextCompressionChannelState } from '../../../src/shared/contract/contextHealth';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';

const ipcMocks = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  const state = {
    settings: {} as AppSettings,
    apiKeys: {} as Record<string, string | undefined>,
  };
  const configService = {
    getSettings: vi.fn(() => state.settings),
    updateSettings: vi.fn<(updates: Partial<AppSettings>) => Promise<void>>(),
    getApiKey: vi.fn((provider: string) => state.apiKeys[provider]),
  };
  return {
    handlers,
    state,
    configService,
    ipcHost: {
      handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, handler);
      }),
    },
    sessionManager: {
      getCurrentSessionId: vi.fn(() => null),
      getMessages: vi.fn(async () => []),
      getSession: vi.fn(async () => null),
      replaceMessages: vi.fn(async () => undefined),
    },
    database: {
      getDb: vi.fn(() => null),
      getSession: vi.fn(() => null),
      getMessages: vi.fn(() => []),
      getRecentMessages: vi.fn(() => []),
      saveSessionRuntimeState: vi.fn(),
      getSessionRuntimeState: vi.fn(() => null),
    },
  };
});

vi.mock('../../../src/host/platform', () => ({
  ipcHost: ipcMocks.ipcHost,
  AppWindow: class MockBrowserWindow {},
  app: {
    getPath: vi.fn(() => '/tmp/test-userdata'),
    getVersion: vi.fn(() => '0.0.0-test'),
    getName: vi.fn(() => 'code-agent-test'),
    getAppPath: vi.fn(() => '/tmp/test-app'),
    getLocale: vi.fn(() => 'en-US'),
    isReady: vi.fn(() => true),
    isPackaged: false,
    commandLine: { appendSwitch: vi.fn() },
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn(),
    emit: vi.fn(() => false),
    quit: vi.fn(),
    exit: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    setAppUserModelId: vi.fn(),
    setAsDefaultProtocolClient: vi.fn(() => false),
    setPath: vi.fn(),
    whenReady: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock('../../../src/host/services/core/secureStorage', () => ({
  getSecureStorage: () => ({ saveSettingsToKeychain: vi.fn() }),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ipcMocks.sessionManager,
  getConfigService: () => ipcMocks.configService,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ipcMocks.database,
}));

import { registerContextHealthHandlers } from '../../../src/host/ipc/contextHealth.ipc';
import { resetCompactModel } from '../../../src/host/context/compactModel';

function createFreshXiaomiSettings(): AppSettings {
  const base = structuredClone(DEFAULT_SETTINGS);
  base.model = {
    provider: 'xiaomi',
    model: 'neohorse-1.5-flash-preview',
    temperature: 0.7,
    maxTokens: 4096,
  };
  base.models.default = 'xiaomi';
  base.models.providers.xiaomi = {
    enabled: true,
    model: 'neohorse-1.5-flash-preview',
    baseUrl: 'https://tokenrhythm.studio/v1',
  };
  return base;
}

describe('contextHealth IPC live compact model state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.handlers.clear();
    resetCompactModel();
    ipcMocks.state.settings = createFreshXiaomiSettings();
    ipcMocks.state.apiKeys = { xiaomi: 'xiaomi-key' };
    delete process.env.KIMI_K25_API_KEY;
    registerContextHealthHandlers({
      getAppService: () => null,
      getTaskManager: () => null,
      getSystemPromptForSession: () => '',
    });
  });

  it('omits moonshot/kimi from fresh defaults and resolves the user provider live', async () => {
    expect(DEFAULT_SETTINGS.contextCompression?.compactProvider).toBeUndefined();
    expect(DEFAULT_SETTINGS.contextCompression?.compactModel).toBeUndefined();

    const get = ipcMocks.handlers.get('context:compression-config:get')!;
    const channel = await get({}) as ContextCompressionChannelState;

    expect(channel.config.compactProvider).toBeUndefined();
    expect(channel.config.compactModel).toBeUndefined();
    expect(channel.compactModel).toEqual({
      provider: 'xiaomi',
      model: 'neohorse-1.5-flash-preview',
      configured: true,
    });
  });

  it('reports the resolved user model even when legacy moonshot/kimi-k2.5 is persisted with a Moonshot key', async () => {
    ipcMocks.state.apiKeys.moonshot = 'moonshot-key';
    ipcMocks.state.apiKeys.zhipu = 'zhipu-key';
    ipcMocks.state.settings.contextCompression = {
      enabled: true,
      warningThreshold: 0.75,
      preserveRecentCount: 10,
      compactProvider: 'moonshot',
      compactModel: 'kimi-k2.5',
      auditEnabled: true,
    };

    const get = ipcMocks.handlers.get('context:compression-config:get')!;
    const channel = await get({}) as ContextCompressionChannelState;

    expect(channel.config.compactProvider).toBe('moonshot');
    expect(channel.config.compactModel).toBe('kimi-k2.5');
    expect(channel.compactModel).toEqual({
      provider: 'xiaomi',
      model: 'neohorse-1.5-flash-preview',
      configured: true,
    });
  });

  it('reports same-provider fast, explicit choices, cleared choices, and unavailable state through IPC', async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'compact-ipc-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    vi.mocked(app.getPath).mockReturnValueOnce(dir);
    const service = new ConfigService();
    // Resolve against the actual merged file, retaining isolated provider fixtures.
    ipcMocks.configService.updateSettings.mockImplementation(async (updates) => {
      await service.updateSettings(updates);
      const saved = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')) as AppSettings;
      ipcMocks.state.settings.contextCompression = saved.contextCompression;
    });

    const get = ipcMocks.handlers.get('context:compression-config:get')!;
    const set = ipcMocks.handlers.get('context:compression-config:set')!;

    // Same-provider fast route overrides main model without explicit compact config.
    ipcMocks.state.settings.models.routing.fast = { provider: 'xiaomi', model: 'mimo-v2-flash' };
    const withFast = await get({}) as ContextCompressionChannelState;
    expect(withFast.compactModel).toEqual({
      provider: 'xiaomi',
      model: 'mimo-v2-flash',
      configured: true,
    });

    // Explicit cross-provider choice via IPC set takes priority.
    ipcMocks.state.apiKeys.zhipu = 'zhipu-key';
    const explicit = await set({}, {
      compactProvider: 'zhipu',
      compactModel: 'glm-5.3-flash',
    }) as ContextCompressionChannelState;
    expect(explicit.config.compactProvider).toBe('zhipu');
    expect(explicit.config.compactModel).toBe('glm-5.3-flash');
    expect(explicit.compactModel).toEqual({
      provider: 'zhipu',
      model: 'glm-5.3-flash',
      configured: true,
    });

    const unrelated = await set({}, { preserveRecentCount: 12 }) as ContextCompressionChannelState;
    expect(unrelated.compactModel).toEqual(explicit.compactModel);

    // Clearing compactProvider/compactModel returns undefined config fields and resumes automatic resolution.
    const cleared = await set({}, { compactProvider: ' ', compactModel: '' }) as ContextCompressionChannelState;
    expect(cleared.config.compactProvider).toBeUndefined();
    expect(cleared.config.compactModel).toBeUndefined();
    expect(cleared.compactModel).toEqual({
      provider: 'xiaomi',
      model: 'mimo-v2-flash',
      configured: true,
    });

    const reread = await get({}) as ContextCompressionChannelState;
    expect(reread.config).toEqual(cleared.config);
    expect(reread.config.preserveRecentCount).toBe(12);
    expect(reread.compactModel).toEqual(cleared.compactModel);

    // Without keys, compactModel is unavailable with no moonshot/kimi fallback fields.
    ipcMocks.state.apiKeys = {};
    const unconfigured = await get({}) as ContextCompressionChannelState;
    expect(unconfigured.compactModel).toEqual({
      provider: undefined,
      model: undefined,
      configured: false,
    });
  });
});
