import express from 'express';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { registerSettingsHandlers } from '../../../src/host/ipc/settings.ipc';
import { authMiddleware, SERVER_AUTH_TOKEN } from '../../../src/web/middleware/auth';
import { createDomainRouter } from '../../../src/web/routes/domain';
import type { WebRouteHandler } from '../../../src/web/routes/routeTypes';

vi.mock('../../../src/host/ipc/adminGuard', () => ({
  isCurrentUserAdmin: () => true,
  getAdminAccessIpcError: () => null,
  assertAdminAccess: vi.fn(),
}));

it('rejects both plaintext settings reads from a second page-token client on an admin host', async () => {
  const secret = 'neo-test-secret-7f3a91';
  const keys = new Map<string, string>();
  const integrations = new Map<string, Record<string, string>>();
  const config = {
    setServiceApiKey: (id: string, value: string) => keys.set(id, value),
    getServiceApiKey: (id: string) => keys.get(id),
    setIntegration: (id: string, value: Record<string, string>) => integrations.set(id, value),
    getIntegration: (id: string) => integrations.get(id),
  };
  const handlers = new Map<string, WebRouteHandler>();
  registerSettingsHandlers({
    handle: (channel: string, handler: WebRouteHandler) => handlers.set(channel, handler),
  } as never, () => config as never);
  const app = express();
  app.use('/api', authMiddleware, express.json(), createDomainRouter({
    handlers, logger: { warn: vi.fn(), error: vi.fn() },
  }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    const base = `http://127.0.0.1:${address.port}/api/`;
    const client = (page: string) => (path: string, body: unknown) => fetch(base + path, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${SERVER_AUTH_TOKEN}`,
        'content-type': 'application/json',
        'user-agent': page,
      },
      body: JSON.stringify(body),
    });
    const owner = client('owner');
    const other = client('second');
    for (const service of ['brave', 'neo-cron-cloud']) {
      for (const apiKey of ['initial-value', secret]) {
        const saved = await owner('domain/settings/setServiceApiKey', { payload: { service, apiKey } });
        expect(await saved.json()).toMatchObject({ success: true });
        expect(keys.get(service)).toBe(apiKey);
      }
    }
    const status = await owner('domain/settings/getAllServiceKeys', {});
    expect(await status.json()).toMatchObject({
      success: true, data: { brave: 'neo-test...', 'neo-cron-cloud': 'neo-test...' },
    });
    const saved = await owner('settings/set-integration', [{ integration: 'mailbox', config: { authCode: secret } }]);
    expect(saved.ok).toBe(true);
    expect(integrations.get('mailbox')?.authCode).toBe(secret);

    const domain = await other('domain/settings/getServiceApiKey', { payload: { service: 'brave' } });
    // Send the actual positional argument so the old handler would find the stored secret.
    const legacy = await other('settings/get-integration', ['mailbox']);
    const responses = [await domain.text(), await legacy.text()];
    for (const body of responses) {
      expect(body).not.toMatch(/neo|test|secret|7f3a91/);
    }
    expect(JSON.parse(responses[0])).toEqual({
      success: false, error: { code: 'INVALID_ACTION', message: 'Unknown action: getServiceApiKey' },
    });
    expect(legacy.status).toBe(404);
    expect(JSON.parse(responses[1])).toEqual({ error: 'Unknown channel: settings:get-integration' });
  } finally {
    server.close();
  }
});
