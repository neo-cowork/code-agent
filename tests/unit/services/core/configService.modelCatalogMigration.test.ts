import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PROVIDER_MODELS,
  getModelDisplayLabel,
} from '../../../../src/shared/constants';

const secureStorageMock = {
  getSettingsFromKeychain: vi.fn(async () => null),
  saveSettingsToKeychain: vi.fn(async () => undefined),
  getApiKey: vi.fn(() => undefined),
  setApiKey: vi.fn(),
  getStoredApiKeyProviders: vi.fn(() => []),
};

async function loadConfigServiceForDataDir(dataDir: string) {
  vi.resetModules();
  secureStorageMock.getSettingsFromKeychain.mockClear();
  secureStorageMock.saveSettingsToKeychain.mockClear();

  vi.doMock('../../../../src/host/platform', () => ({
    app: { isPackaged: false, getPath: () => dataDir },
  }));
  vi.doMock('../../../../src/host/services/core/secureStorage', () => ({
    getSecureStorage: () => secureStorageMock,
  }));
  vi.doMock('../../../../src/host/services/infra/logger', () => ({
    createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  }));
  vi.doMock('../../../../src/host/permissions/policyEngine', () => ({
    getPolicyEngine: () => ({ loadUserRules: vi.fn() }),
  }));
  vi.doMock('../../../../src/host/model/concurrencyLimiter', () => ({
    setProviderConcurrencyOverrides: vi.fn(),
  }));
  vi.doMock('../../../../src/host/model/providers/shared', () => ({
    setProviderProxyOverrides: vi.fn(),
  }));

  return import('../../../../src/host/services/core/configService');
}

describe('retired catalog model migration at settings read', () => {
  afterEach(() => {
    vi.doUnmock('../../../../src/host/platform');
    vi.doUnmock('../../../../src/host/services/core/secureStorage');
    vi.doUnmock('../../../../src/host/services/infra/logger');
    vi.doUnmock('../../../../src/host/permissions/policyEngine');
    vi.doUnmock('../../../../src/host/model/concurrencyLimiter');
    vi.doUnmock('../../../../src/host/model/providers/shared');
    vi.resetModules();
  });

  it('migrates retired stored picks (kimi-k2.5, MiniMax-M2.7, mimo-v2-omni) while preserving old session labels and contextCompression', async () => {
    // Retired ids have left the picker
    const moonshotIds = PROVIDER_MODELS.find((p) => p.id === 'moonshot')?.models.map((m) => m.id) ?? [];
    expect(moonshotIds).not.toContain('kimi-k2.5');
    expect(moonshotIds).toContain('kimi-k3.1-pro');

    // Old sessions still show friendly display labels for retired ids
    expect(getModelDisplayLabel('kimi-k2.5')).toBe('Kimi K2.5');
    expect(getModelDisplayLabel('MiniMax-M2.7')).toBe('MiniMax M2.7');
    expect(getModelDisplayLabel('mimo-v2-omni')).toBe('MiMo v2 Omni');
    expect(getModelDisplayLabel('doubao-seed-1-6')).toBe('Doubao Seed 1.6');
    expect(getModelDisplayLabel('grok-4-1-fast-non-reasoning')).toBe('Grok 4.1 Fast');

    const dataDir = await mkdtemp(join(tmpdir(), 'code-agent-retire-migrate-'));
    await writeFile(join(dataDir, 'config.json'), JSON.stringify({
      models: {
        default: 'moonshot',
        providers: {
          moonshot: {
            enabled: true,
            model: 'kimi-k2.5',
            models: {
              'kimi-k2.5': { enabled: true, label: 'Kimi K2.5', maxTokens: 32768 },
            },
          },
          minimax: {
            enabled: true,
            model: 'MiniMax-M2.7',
          },
          xiaomi: {
            enabled: true,
            model: 'mimo-v2.5-pro',
          },
        },
        routing: {
          code: { provider: 'moonshot', model: 'kimi-k2.5' },
          vision: { provider: 'xiaomi', model: 'mimo-v2-omni' },
        },
        taskStrategy: {
          mode: 'manual',
          defaultProfile: 'main',
          profiles: {
            main: { provider: 'moonshot', model: 'kimi-k2.5', reasoningEffort: 'medium', maxTokens: 16384 },
            vision: { provider: 'xiaomi', model: 'mimo-v2-omni', reasoningEffort: 'medium', maxTokens: 4096 },
          },
          fallback: { enabled: true, preferSameProvider: true, allowCrossProvider: true },
          rules: [],
        },
      },
      // Overlap guard: contextCompression.compactModel must never be rewritten here
      contextCompression: {
        compactProvider: 'moonshot',
        compactModel: 'kimi-k2.5',
      },
    }));

    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    const settings = service.getSettings();

    expect(settings.models.providers.moonshot.model).toBe('kimi-k3.1-pro');
    expect(settings.models.providers.moonshot.models?.['kimi-k3.1-pro']).toMatchObject({ enabled: true, maxTokens: 32768 });
    expect(settings.models.providers.moonshot.models?.['kimi-k2.5']).toBeUndefined();
    expect(settings.models.providers.minimax.model).toBe('MiniMax-M4');
    expect(settings.models.providers.xiaomi.model).toBe('mimo-v2.6-pro');
    expect(settings.models.routing.code).toEqual({ provider: 'moonshot', model: 'kimi-k3.1-pro' });
    expect(settings.models.routing.vision).toEqual({ provider: 'xiaomi', model: 'mimo-v2.6-flash' });
    expect(settings.models.taskStrategy?.profiles.main).toMatchObject({ provider: 'moonshot', model: 'kimi-k3.1-pro' });
    expect(settings.models.taskStrategy?.profiles.vision).toMatchObject({ provider: 'xiaomi', model: 'mimo-v2.6-flash' });

    // Overlap guard: contextCompression stays untouched
    expect(settings.contextCompression?.compactProvider).toBe('moonshot');
    expect(settings.contextCompression?.compactModel).toBe('kimi-k2.5');
  });

  it('never alters user-chosen still-on-sale models (glm-5.1) or unlisted relay ids', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'code-agent-keep-onsale-'));
    await writeFile(join(dataDir, 'config.json'), JSON.stringify({
      models: {
        default: 'zhipu',
        providers: {
          zhipu: {
            enabled: true,
            model: 'glm-5.1',
            models: { 'glm-5.1': { enabled: true } },
          },
          xiaomi: {
            enabled: true,
            model: 'neohorse-1.5-flash-preview',
            models: { 'neohorse-1.5-flash-preview': { enabled: true } },
          },
          'custom-relay-gw': {
            enabled: true,
            model: 'kimi-k2.5',
            models: { 'kimi-k2.5': { enabled: true } },
          },
        },
        routing: {
          code: { provider: 'zhipu', model: 'glm-5.1' },
          fast: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
          memory: { provider: 'custom-relay-gw', model: 'relay-unlisted-model-v9' },
        },
      },
    }));

    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    const settings = service.getSettings();

    expect(settings.models.providers.zhipu.model).toBe('glm-5.1');
    expect(settings.models.providers.zhipu.models?.['glm-5.1']).toEqual({ enabled: true });
    expect(settings.models.providers.xiaomi.model).toBe('neohorse-1.5-flash-preview');
    expect(settings.models.providers['custom-relay-gw'].model).toBe('kimi-k2.5');
    expect(settings.models.routing.code).toEqual({ provider: 'zhipu', model: 'glm-5.1' });
    expect(settings.models.routing.fast).toEqual({ provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' });
    expect(settings.models.routing.memory).toEqual({ provider: 'custom-relay-gw', model: 'relay-unlisted-model-v9' });
  });

  it('scopes retirement migrations to the owning provider and leaves uncertain legacy models untouched', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'code-agent-provider-scoped-migrate-'));
    await writeFile(join(dataDir, 'config.json'), JSON.stringify({
      models: {
        default: 'qwen',
        providers: {
          // Same retired id (`kimi-k2.5`) configured on a DIFFERENT built-in provider (`qwen`) must stay untouched
          qwen: {
            enabled: true,
            model: 'kimi-k2.5',
            models: {
              'kimi-k2.5': { enabled: true },
              'qwen3-max': { enabled: true },
            },
          },
          // Uncertain legacy models without official retirement proof stay untouched
          volcengine: {
            enabled: true,
            model: 'doubao-seed-1-6',
            models: { 'doubao-seed-1-6': { enabled: true } },
          },
          moonshot: {
            enabled: true,
            model: 'kimi-k2.6',
            models: {
              'kimi-k2.6': { enabled: true },
              'kimi-k2-thinking': { enabled: true },
            },
          },
          // Deprecated by OpenAI with scheduled shutdown 2027-04-01 (still serving on 2026-12-15)
          openai: {
            enabled: true,
            model: 'gpt-5.4-nano',
            models: {
              'gpt-5.4-nano': { enabled: true },
              'gpt-5.3-codex': { enabled: true },
            },
          },
        },
        routing: {
          code: { provider: 'openrouter', model: 'kimi-k2.5' },
          memory: { provider: 'qwen', model: 'qwen3-max' },
          fast: { provider: 'volcengine', model: 'doubao-seed-1-6-flash' },
        },
      },
    }));

    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    const settings = service.getSettings();

    expect(settings.models.providers.qwen.model).toBe('kimi-k2.5');
    expect(settings.models.providers.qwen.models?.['kimi-k2.5']).toEqual({ enabled: true });
    expect(settings.models.providers.qwen.models?.['qwen3-max']).toEqual({ enabled: true });
    expect(settings.models.providers.volcengine.model).toBe('doubao-seed-1-6');
    expect(settings.models.providers.moonshot.model).toBe('kimi-k2.6');
    expect(settings.models.providers.moonshot.models?.['kimi-k2.6']).toEqual({ enabled: true });
    expect(settings.models.providers.moonshot.models?.['kimi-k2-thinking']).toEqual({ enabled: true });
    expect(settings.models.providers.openai.model).toBe('gpt-5.4-nano');
    expect(settings.models.providers.openai.models?.['gpt-5.4-nano']).toEqual({ enabled: true });
    expect(settings.models.providers.openai.models?.['gpt-5.3-codex']).toEqual({ enabled: true });
    expect(settings.models.routing.code).toEqual({ provider: 'openrouter', model: 'kimi-k2.5' });
    expect(settings.models.routing.memory).toEqual({ provider: 'qwen', model: 'qwen3-max' });
    expect(settings.models.routing.fast).toEqual({ provider: 'volcengine', model: 'doubao-seed-1-6-flash' });
  });

  it('never rewrites a built-in provider pointed at a custom relay baseUrl', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'code-agent-custom-baseurl-migrate-'));
    await writeFile(join(dataDir, 'config.json'), JSON.stringify({
      models: {
        default: 'openai',
        providers: {
          openai: {
            enabled: true,
            baseUrl: 'https://relay.internal.example/v1',
            model: 'gpt-4o',
            models: { 'gpt-4o': { enabled: true } },
          },
        },
        routing: {
          code: { provider: 'openai', model: 'gpt-4o' },
        },
      },
    }));

    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    const settings = service.getSettings();

    expect(settings.models.providers.openai.model).toBe('gpt-4o');
    expect(settings.models.providers.openai.models?.['gpt-4o']).toEqual({ enabled: true });
    expect(settings.models.routing.code).toEqual({ provider: 'openai', model: 'gpt-4o' });
  });
});
