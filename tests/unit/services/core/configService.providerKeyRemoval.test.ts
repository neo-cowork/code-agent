// ============================================================================
// ConfigService.updateSettings：provider 配置里显式 `apiKey: ''` = 删除已保存的 key
// （设置 → 语音转文字的 Groq 密钥行「移除」走 settings set，不走 admin 专属的 setServiceApiKey）。
// 不带 apiKey 字段的更新必须照旧保留 key；只删被点名的 provider。
// ============================================================================
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_ENV_KEY_MAP } from '../../../../src/host/services/core/configServiceInternal';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';
import type { AppSettings } from '../../../../src/shared/contract';

const state = vi.hoisted(() => ({ dataDir: '', keys: new Map<string, string>() }));
vi.mock('dotenv', () => ({ config: vi.fn(() => ({})) }));
vi.mock('../../../../src/host/platform', () => ({
  app: { getPath: () => state.dataDir, getAppPath: () => state.dataDir, isPackaged: false },
}));
vi.mock('../../../../src/host/services/core/secureStorage', () => ({
  getSecureStorage: () => ({
    getApiKey: (id: string) => state.keys.get(id),
    setApiKey: (id: string, key: string) => state.keys.set(id, key),
    deleteApiKey: (id: string) => state.keys.delete(id),
    getStoredApiKeyProviders: () => [...state.keys.keys()],
    getSettingsFromKeychain: async () => null,
    saveSettingsToKeychain: async () => undefined,
  }),
}));
vi.mock('../../../../src/host/permissions/policyEngine', () => ({
  getPolicyEngine: () => ({ loadUserRules: vi.fn() }),
}));
vi.mock('../../../../src/host/model/concurrencyLimiter', () => ({ setProviderConcurrencyOverrides: vi.fn() }));
vi.mock('../../../../src/host/model/providers/shared', () => ({ setProviderProxyOverrides: vi.fn() }));

import { ConfigService } from '../../../../src/host/services/core/configService';

const DUMMY_GROQ_KEY = 'gsk_test_dummy_0001';
const DUMMY_OPENAI_KEY = 'sk-test-dummy-0002';

function providerUpdate(provider: string, config: Record<string, unknown>): Partial<AppSettings> {
  return { models: { providers: { [provider]: config } } } as unknown as Partial<AppSettings>;
}

async function readDiskProviders(): Promise<Record<string, Record<string, unknown>>> {
  const onDisk = JSON.parse(await readFile(join(state.dataDir, 'config.json'), 'utf8')) as AppSettings;
  return onDisk.models.providers as unknown as Record<string, Record<string, unknown>>;
}

let service: ConfigService;
beforeEach(async () => {
  state.dataDir = await mkdtemp(join(tmpdir(), 'provider-key-removal-'));
  state.keys.clear();
  for (const name of [...Object.values(PROVIDER_ENV_KEY_MAP), 'KIMI_K25_API_KEY']) {
    if (name) vi.stubEnv(name, '');
  }
  service = new ConfigService();
});
afterEach(async () => {
  service.stopWatchingConfigFile();
  vi.unstubAllEnvs();
  await rm(state.dataDir, { recursive: true, force: true });
});

describe('ConfigService.updateSettings explicit empty apiKey', () => {
  it('deletes the saved key and writes no empty plaintext key', async () => {
    await service.initialize();
    await service.updateSettings(providerUpdate('groq', { apiKey: DUMMY_GROQ_KEY }));
    expect(state.keys.get('groq')).toBe(DUMMY_GROQ_KEY);
    expect(service.getSettings().models.providers.groq).toMatchObject({ apiKeyConfigured: true, apiKeySource: 'saved' });

    await service.updateSettings(providerUpdate('groq', { apiKey: '' }));

    expect(state.keys.has('groq')).toBe(false);
    expect(service.getApiKey('groq')).toBeUndefined();
    const groq = service.getSettings().models.providers.groq;
    expect(groq.apiKeyConfigured).toBe(false);
    expect(groq.apiKeySource).toBeUndefined();
    expect(groq).not.toHaveProperty('apiKey');
    expect((await readDiskProviders()).groq).not.toHaveProperty('apiKey');
  });

  it('keeps the saved key when the update has no apiKey field', async () => {
    await service.initialize();
    await service.updateSettings(providerUpdate('groq', { apiKey: DUMMY_GROQ_KEY }));

    await service.updateSettings(providerUpdate('groq', { enabled: true }));

    expect(state.keys.get('groq')).toBe(DUMMY_GROQ_KEY);
    expect(service.getApiKey('groq')).toBe(DUMMY_GROQ_KEY);
    expect(service.getSettings().models.providers.groq).toMatchObject({ enabled: true, apiKeySource: 'saved' });
  });

  it('removing one provider leaves other providers keys untouched', async () => {
    await service.initialize();
    await service.updateSettings(providerUpdate('groq', { apiKey: DUMMY_GROQ_KEY }));
    await service.updateSettings(providerUpdate('openai', { apiKey: DUMMY_OPENAI_KEY }));

    await service.updateSettings(providerUpdate('groq', { apiKey: '' }));

    expect(service.getApiKey('groq')).toBeUndefined();
    expect(state.keys.get('openai')).toBe(DUMMY_OPENAI_KEY);
    expect(service.getApiKey('openai')).toBe(DUMMY_OPENAI_KEY);
    expect(service.getSettings().models.providers.openai.apiKeySource).toBe('saved');
  });

  it('also removes a not-yet-migrated plaintext key from an old config file', async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models.providers.groq.apiKey = DUMMY_GROQ_KEY;
    await writeFile(join(state.dataDir, 'config.json'), JSON.stringify(settings));
    await service.initialize();

    await service.updateSettings(providerUpdate('groq', { apiKey: '' }));

    expect(service.getApiKey('groq')).toBeUndefined();
    expect(state.keys.has('groq')).toBe(false);
    expect((await readDiskProviders()).groq).not.toHaveProperty('apiKey');
  });

  it('only removes the saved key: an environment key still resolves afterwards', async () => {
    await service.initialize();
    vi.stubEnv('GROQ_API_KEY', 'dummy-env-groq-key');
    await service.updateSettings(providerUpdate('groq', { apiKey: DUMMY_GROQ_KEY }));
    expect(service.getSettings().models.providers.groq.apiKeySource).toBe('saved');

    await service.updateSettings(providerUpdate('groq', { apiKey: '' }));

    expect(service.getSettings().models.providers.groq.apiKeySource).toBe('environment');
    expect(service.getApiKey('groq')).toBe('dummy-env-groq-key');
  });
});
