import { expect, it, vi } from 'vitest';
import { ConnectorAuth } from '../../../../src/host/connectors/oauth/connectorAuth';
import { OAuthCoordinator } from '../../../../src/host/connectors/oauth/oauthCoordinator';
import { saveCustomOAuthProviderDescriptor } from '../../../../src/host/connectors/oauth/providerRegistry';
import { OAUTH_LOOPBACK_REDIRECT } from '../../../../src/shared/constants/oauthLoopback';

vi.mock('../../../../src/host/services/core/secureStorage', () => {
  const storage = new Map<string, string>();
  return { getSecureStorage: () => storage };
});

it('sends the registered custom return address with a dynamically assigned port', async () => {
  const descriptor = saveCustomOAuthProviderDescriptor({
    authorizeUrl: 'https://accounts.example.com/authorize',
    tokenUrl: 'https://accounts.example.com/credentials',
    clientId: 'example-app',
    requiresClientSecret: false,
    loopbackRedirectUriSupport: 'confirmed',
  });
  expect(descriptor.redirect).toEqual({ mode: 'loopback-random' });
  const openAuthorization = vi.fn((_url: URL) => {});
  const coordinator = new OAuthCoordinator({ openAuthorization });
  const auth = new ConnectorAuth({ coordinator });
  const result = auth.beginFlow({
    descriptor,
    accountId: descriptor.id,
    accountLabel: descriptor.displayName,
    action: 'http.request',
  }).catch((error: unknown) => error);

  try {
    await vi.waitFor(() => expect(openAuthorization).toHaveBeenCalledOnce());
    const [authorizeUrl] = openAuthorization.mock.calls[0];
    const redirect = new URL(authorizeUrl.searchParams.get('redirect_uri') ?? '');
    expect(Number(redirect.port)).toBeGreaterThan(0);
    console.log('custom redirect_uri', redirect.href);
    redirect.port = '';
    expect(redirect.href).toBe(OAUTH_LOOPBACK_REDIRECT.address());
  } finally {
    coordinator.cancelAll();
  }
  expect(await result).toMatchObject({ message: 'OAuth flow cancelled' });
});
