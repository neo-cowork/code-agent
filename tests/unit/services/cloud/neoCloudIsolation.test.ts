import https from 'node:https';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_ENDPOINTS, DEFAULT_SUPABASE_URL, PRODUCTION_CLOUD_API_URL,
  getCloudApiUrl, isNeoProduction,
} from '../../../../src/shared/constants/network';
import { devSlotBundleId } from '../../../../src/shared/devSlot';
import { ensureUpdateServiceInitialized } from '../../../../src/host/app/updateServiceBootstrap';
import { initSupabaseFromSettings } from '../../../../src/host/services/infra/supabaseService';

const release = {
  CODE_AGENT_CLOUD_CHANNEL: 'production',
  CODE_AGENT_BUNDLE_ID: 'com.linchen.code-agent',
  CODE_AGENT_TAURI_BOOT_TOKEN: 'test-boot',
  NODE_ENV: 'production',
};
const legacy = 'https://code-agent-beta.vercel.app';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Neo cloud isolation', () => {
  it('requires release identity and fails closed for bare Node and tests', () => {
    expect(getCloudApiUrl(release)).toBe(PRODUCTION_CLOUD_API_URL);
    for (const env of [
      {}, { NODE_ENV: 'production' }, { ...release, CI: 'true' },
      { ...release, VITEST: 'true' }, { ...release, NODE_ENV: 'development' },
      { ...release, CODE_AGENT_CHANNEL: 'dev' }, { ...release, NEO_SLOT: '8' },
      { ...release, CODE_AGENT_DATA_DIR: '/tmp/.code-agent-dev8' },
      { ...release, CODE_AGENT_CLOUD_CHANNEL: 'isolated' },
    ]) {
      expect(isNeoProduction(env)).toBe(false);
      expect(getCloudApiUrl({ ...env, CLOUD_API_URL: legacy })).toBe('http://127.0.0.1:1');
    }
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])('slot %i ignores production overrides even in release builds', slot => {
    for (const value of [legacy, PRODUCTION_CLOUD_API_URL, 'http://127.0.0.1:1234@agentneo.vercel.app', 'invalid']) {
      const env = { ...release, CODE_AGENT_BUNDLE_ID: devSlotBundleId(slot), CLOUD_API_URL: value };
      expect(getCloudApiUrl(env)).toBe('http://127.0.0.1:1');
    }
  });

  it('blocks default, settings and env Supabase production initialization', () => {
    expect(() => initSupabaseFromSettings(undefined, {})).toThrow('NEO_PRODUCTION_SUPABASE_DISABLED');
    expect(() => initSupabaseFromSettings({ supabase: { url: DEFAULT_SUPABASE_URL } }, {})).toThrow('NEO_PRODUCTION_SUPABASE_DISABLED');
    expect(() => initSupabaseFromSettings(undefined, { SUPABASE_URL: DEFAULT_SUPABASE_URL })).toThrow('NEO_PRODUCTION_SUPABASE_DISABLED');
  });

  it('ignores a persisted production update URL and stops at a fixture redirect or failure', async () => {
    const paths: string[] = [];
    const server = createServer((req, res) => {
      paths.push(req.url ?? '');
      res.writeHead(paths.length === 1 ? 302 : 503, { Location: legacy });
      res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing fixture address');
      const base = 'http://127.0.0.1:' + address.port;
      vi.stubEnv('CLOUD_API_URL', base);
      expect(CLOUD_ENDPOINTS.config).toBe(base + '/api/v1/config');
      const outbound = vi.spyOn(https, 'request').mockImplementation(() => { throw new Error('unexpected HTTPS'); });
      vi.useFakeTimers();
      const service = ensureUpdateServiceInitialized({ getSettings: () => ({ cloudApi: { url: legacy } }) } as never);
      vi.clearAllTimers();
      vi.useRealTimers();
      await expect(service.checkForUpdates()).rejects.toThrow(/NEO_UPDATE_ENDPOINT_BLOCKED/);
      await expect(service.checkForUpdates()).rejects.toThrow(/503/);
      expect(paths.map(url => url.split('?')[0])).toEqual(['/api/update', '/api/update']);
      await expect(service.downloadUpdate(legacy)).rejects.toThrow('NEO_PRODUCTION_UPDATES_DISABLED');
      expect(outbound).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      server.close();
    }
  });
});
