import { randomInt } from 'node:crypto';
import {
  OAuthError,
  OAuthErrorCode,
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthTokens,
} from '@modelcontextprotocol/client';
import { applyMcpScopeUpgradeHint } from './mcpScopeUpgrade';
import { getSecureStorage, type SecureStorageService } from '../services/core/secureStorage';
import type { MCPHttpStreamableServerConfig } from './types';
import { getMcpOAuthCoordinator, type McpOAuthCallbackResult, type McpOAuthCoordinator, type McpOAuthFlow } from './mcpOAuthCoordinator';
import { MCP_OAUTH_CLIENT_METADATA_URL } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';
import { oauthLoopbackPortOf, oauthLoopbackRedirectUrl } from '../connectors/oauth/oauthCoordinator';
import { OAUTH_LOOPBACK_REDIRECT } from '../../shared/constants/oauthLoopback';

const PRODUCT_CLIENT_NAME = 'Agent Neo';
const logger = createLogger('McpOAuthProvider', { lane: 'mcp' });

// 旧版在回环流程建立前把这个占位地址当 redirect_uri 交给 SDK，SDK v2 在 auth() 入口就快照
// clientMetadata，动态注册于是登记了它；之后授权用真实 127.0.0.1:<port>/callback，严格比对的
// 授权方（Atlassian 500、Notion 400 Invalid redirect URI）一律拒绝。现在只用它识别旧登记。
const LEGACY_PENDING_REDIRECT_URL = 'http://127.0.0.1/oauth-flow-pending';
// 首次登记时预选的回环端口区间（IANA 动态端口）；之后按已登记的端口固定监听。
const PINNED_LOOPBACK_PORT_MIN = 49152;
const PINNED_LOOPBACK_PORT_MAX = 65535;

type McpOAuthStorageKind = 'tokens' | 'client-info' | 'code-verifier' | 'discovery';
type McpOAuthStorageKey = `mcp-oauth:${string}:${string}`;
type McpOAuthCredentialScope = 'all' | 'client' | 'tokens' | 'verifier' | 'discovery';
type NativeOAuthClientMetadata = OAuthClientMetadata & { application_type: 'native' };

interface RegistrationAttempt {
  key: McpOAuthStorageKey;
  previous: string;
  tokens: string | undefined;
  client?: OAuthClientInformationMixed;
  /** Listener still waiting for this attempt's callback; cleared once it settles. */
  flowId?: string;
}

// A transport retry can join the same listener while consent is still pending. Holds only
// attempts whose new client is already stored: a failed registration must not block the retry.
const pendingRegistrations = new Map<string, RegistrationAttempt>();

export interface McpOAuthProviderOptions {
  serverIdentity: string;
  serverName: string;
  redirectUrl: () => string;
  state: () => string | Promise<string>;
  onRedirectToAuthorization: (authUrl: URL) => void | Promise<void>;
  allowInteractiveRedirect?: () => boolean;
  beforeClientMetadata?: () => void | Promise<void>;
  onSaveTokens?: (tokens: OAuthTokens) => void;
  onInvalidateTokens?: () => void;
}

export class McpOAuthProvider implements OAuthClientProvider {
  // SDK v2 shallow-copies metadata before discovery. Keep the array shared until
  // clientInformation has bound the listener and registration can actually run.
  private readonly redirects: string[] = [];
  private readonly allowInteractiveRedirect: () => boolean;
  private replacement: RegistrationAttempt | undefined;
  private cancelled = false;
  private rejectedTokens: string | undefined;
  private readonly serverIdentity: string;
  private readonly redirectUrlResolver: () => string;
  private readonly stateResolver: () => string | Promise<string>;
  private readonly redirectHandler: (authUrl: URL) => void | Promise<void>;
  private readonly beforeClientMetadata?: () => void | Promise<void>;
  private readonly onSaveTokens?: (tokens: OAuthTokens) => void;
  private readonly onInvalidateTokens?: () => void;
  private readonly secureStorage: SecureStorageService;

  constructor(options: McpOAuthProviderOptions, secureStorage: SecureStorageService = getSecureStorage()) {
    if (!options.serverIdentity.trim()) {
      throw new Error('MCP OAuth serverIdentity is required');
    }

    this.allowInteractiveRedirect = options.allowInteractiveRedirect ?? (() => true);
    this.serverIdentity = options.serverIdentity;
    this.redirectUrlResolver = options.redirectUrl;
    this.stateResolver = options.state;
    this.redirectHandler = options.onRedirectToAuthorization;
    this.beforeClientMetadata = options.beforeClientMetadata;
    this.onSaveTokens = options.onSaveTokens;
    this.onInvalidateTokens = options.onInvalidateTokens;
    this.secureStorage = secureStorage;
  }

  get redirectUrl(): string {
    return this.redirectUrlResolver();
  }

  get clientMetadata(): NativeOAuthClientMetadata {
    this.redirects[0] = this.redirectUrl;
    return {
      redirect_uris: this.redirects,
      client_name: PRODUCT_CLIENT_NAME,
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    };
  }

  get clientMetadataUrl(): string {
    return MCP_OAUTH_CLIENT_METADATA_URL;
  }

  state(): string | Promise<string> {
    return this.stateResolver();
  }

  clientInformation(): OAuthClientInformationMixed | undefined | Promise<OAuthClientInformationMixed | undefined> {
    const clientInformation = this.readClientInformation();
    if (!this.beforeClientMetadata || (clientInformation && !this.rejectedTokens)) return clientInformation;

    return Promise.resolve(this.beforeClientMetadata()).then(() => {
      this.redirects[0] = this.redirectUrl;
      if (this.rejectedTokens) {
        const key = this.keyFor('tokens');
        if (this.secureStorage.get(key) !== this.rejectedTokens) throw new UnauthorizedError('OAuth credentials changed during refresh');
        if (!this.replacement) this.secureStorage.delete(key);
        this.rejectedTokens = undefined;
      }
      return this.readClientInformation();
    });
  }

  /**
   * 已登记客户端的回环回调地址（带端口）。严格比对 redirect_uri 的授权方要求之后每次授权都用它，
   * 所以回环监听要固定在这个端口上。CIMD 客户端与旧占位登记没有可用值，返回 undefined。
   */
  registeredLoopbackRedirectUrl(): string | undefined {
    return this.registeredRedirects().find(uri => oauthLoopbackPortOf(uri) !== undefined);
  }

  private registeredRedirects(): string[] {
    const client = this.readClientInformation();
    const uris = client && 'redirect_uris' in client ? client.redirect_uris : undefined;
    return Array.isArray(uris) ? uris : [];
  }

  checkRegistration(flow: McpOAuthFlow, coordinator: McpOAuthCoordinator, phase: 'registration' | 'authorize'): void {
    const key = this.clientInformationKey(flow.authorizationServerIssuer);
    const pending = pendingRegistrations.get(flow.flowId);
    if (!this.replacement && pending) {
      if (pending.key !== key || !pending.client || this.secureStorage.get(key) !== JSON.stringify(pending.client)) {
        throw new UnauthorizedError('OAuth replacement registration unavailable');
      }
      this.trackRegistration(flow, coordinator, pending);
    }
    const uris = this.registeredRedirects();
    if (!uris.length || uris.includes(flow.redirectUrl) || uris.includes(OAUTH_LOOPBACK_REDIRECT.address())) return;
    if (this.replacement || this.cancelled) throw new UnauthorizedError('OAuth redirect URI mismatch after registration');

    const previous = this.secureStorage.get(key);
    if (!previous) throw new UnauthorizedError('OAuth registration changed during sign-in');
    const legacy = uris.includes(LEGACY_PENDING_REDIRECT_URL);
    logger.warn(legacy
      ? 'Discarding MCP OAuth client registered with the legacy pending redirect; registering again'
      : 'Re-registering MCP OAuth client for bound loopback port', {
      reason: legacy ? 'legacy-pending-redirect' : 'pinned-loopback-port-unavailable',
    });

    // Hide the old pair from the SDK retry without deleting it during network I/O.
    const attempt: RegistrationAttempt = { key, previous, tokens: this.secureStorage.get(this.keyFor('tokens')) };
    this.trackRegistration(flow, coordinator, attempt);
    if (phase === 'authorize') throw new OAuthError(OAuthErrorCode.InvalidClient, 'OAuth redirect URI mismatch');
  }

  private trackRegistration(flow: McpOAuthFlow, coordinator: McpOAuthCoordinator, attempt: RegistrationAttempt): void {
    this.replacement = attempt;
    const callback = coordinator.waitForCallback?.(flow.flowId);
    if (!callback) return;
    attempt.flowId = flow.flowId;
    const restore = () => {
      attempt.flowId = undefined;
      if (pendingRegistrations.get(flow.flowId) === attempt) pendingRegistrations.delete(flow.flowId);
      this.restoreRegistration(attempt);
    };
    // Even a successful callback can fail at token exchange. Keep the replacement
    // in memory for finishAuth, and commit it only when saveTokens succeeds.
    void callback.then(
      restore,
      () => {
        restore();
        if (this.replacement === attempt) {
          this.replacement = undefined;
          this.cancelled = true;
        }
      },
    );
  }

  private restoreRegistration(attempt: RegistrationAttempt): void {
    if (this.replacement === attempt && attempt.client && this.secureStorage.get(attempt.key) === JSON.stringify(attempt.client)
      && this.secureStorage.get(this.keyFor('tokens')) === undefined) {
      this.secureStorage.set(attempt.key, attempt.previous);
      if (attempt.tokens !== undefined) this.secureStorage.set(this.keyFor('tokens'), attempt.tokens);
    }
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    const issuer = this.authorizationServerIssuer();
    if (!issuer) {
      throw new Error('MCP OAuth authorization server issuer is not available');
    }
    if (this.cancelled) throw new UnauthorizedError('OAuth registration cancelled');
    const registration =
      clientInformation.client_id === this.clientMetadataUrl
        ? 'client-metadata-document'
        : this.readClientInformation() !== undefined
          ? 'stored-reused'
          : 'dynamic-registration';
    // The SDK stamps pre-upgrade registrations on read. Leave the original
    // bytes intact while the pending redirect may still be refreshed or replaced.
    if (registration === 'stored-reused' && this.beforeClientMetadata && this.registeredRedirects().length
      && this.readClientInformation()?.client_id === clientInformation.client_id) return;
    logger.info('Saving MCP OAuth client information', { issuer, registration });
    if (this.replacement) {
      if (this.replacement.key !== this.clientInformationKey(issuer)) throw new UnauthorizedError('OAuth issuer changed');
      this.replacement.client = clientInformation;
      return;
    }
    if (!this.allowInteractiveRedirect()) return;
    this.secureStorage.set(this.clientInformationKey(issuer), JSON.stringify(clientInformation));
  }

  tokens(): OAuthTokens | undefined {
    return this.replacement || this.rejectedTokens ? undefined : this.readJson<OAuthTokens>('tokens');
  }

  saveTokens(tokens: OAuthTokens): void {
    if (this.cancelled) throw new UnauthorizedError('OAuth registration cancelled');
    // SDK issuer stamping is not a refresh or a completed sign-in.
    const existing = this.beforeClientMetadata && this.tokens();
    if (existing && !('issuer' in existing) && 'issuer' in tokens
      && JSON.stringify({ ...existing, issuer: tokens.issuer }) === JSON.stringify(tokens)) return;
    this.publishRegistration();
    try {
      this.writeJson('tokens', tokens);
    } catch (error) {
      if (this.replacement) this.restoreRegistration(this.replacement);
      throw error;
    }
    this.replacement = undefined;
    this.rejectedTokens = undefined;
    this.onSaveTokens?.(tokens);
  }

  private publishRegistration(): void {
    const attempt = this.replacement;
    if (!attempt) return;
    const issuer = this.authorizationServerIssuer();
    if (!attempt.client || !issuer || attempt.key !== this.clientInformationKey(issuer)) {
      throw new UnauthorizedError('OAuth replacement registration missing or issuer changed');
    }
    const stored = this.secureStorage.get(attempt.key);
    const next = JSON.stringify(attempt.client);
    const tokensKey = this.keyFor('tokens');
    const tokens = this.secureStorage.get(tokensKey);
    if (stored === next && tokens === undefined) return;
    if (stored !== attempt.previous || tokens !== attempt.tokens) {
      throw new UnauthorizedError('OAuth credentials changed during sign-in');
    }
    this.secureStorage.set(attempt.key, next);
    if (tokens !== undefined) this.secureStorage.delete(tokensKey);
    if (attempt.flowId) pendingRegistrations.set(attempt.flowId, attempt);
  }

  redirectToAuthorization(authorizationUrl: URL): void | Promise<void> {
    this.publishRegistration();
    return this.redirectHandler(authorizationUrl);
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.secureStorage.set(this.keyFor('code-verifier'), codeVerifier);
  }

  codeVerifier(): string {
    const codeVerifier = this.secureStorage.get(this.keyFor('code-verifier'));
    if (!codeVerifier) {
      throw new Error('MCP OAuth code verifier is not available');
    }
    return codeVerifier;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    const issuer = this.issuerFromDiscoveryState(state);
    this.writeJson('discovery', state);
    this.secureStorage.set(this.issuerKey(), issuer);
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    const state = this.readJson<OAuthDiscoveryState>('discovery');
    if (state) {
      this.secureStorage.set(this.issuerKey(), this.issuerFromDiscoveryState(state));
    }
    return state;
  }

  authorizationServerIssuer(): string | undefined {
    return this.secureStorage.get(this.issuerKey());
  }

  invalidateCredentials(scope: McpOAuthCredentialScope): void {
    if (scope === 'client' || scope === 'tokens') {
      if (!this.allowInteractiveRedirect()) {
        if (scope === 'tokens') this.onInvalidateTokens?.();
        throw new UnauthorizedError('Interactive OAuth recovery deferred');
      }
      if (this.replacement || this.cancelled) return;
      // invalid_grant consumes the SDK's only retry. On that pass bind and
      // validate before returning clientInformation, while DCR is still possible.
      if (scope === 'tokens' && this.beforeClientMetadata && this.tokens()?.refresh_token && this.readClientInformation()) {
        this.rejectedTokens = this.secureStorage.get(this.keyFor('tokens'));
        this.onInvalidateTokens?.();
        return;
      }
    }
    const issuer = this.authorizationServerIssuer();
    const kinds = scope === 'all' ? ['tokens', 'client-info', 'code-verifier', 'discovery'] as const : [this.kindForScope(scope)];
    for (const kind of kinds) {
      if (kind === 'client-info') {
        if (issuer) {
          this.secureStorage.delete(this.clientInformationKey(issuer));
        }
        // 旧版本把 client-info 写在不带 issuer 前缀的键上。升级用户那份必须无条件一并删除，
        // 否则「退出登录」之后凭据仍残留在 SecureStorage 里；issuer 取不到时这也是唯一能删的键。
        this.secureStorage.delete(this.keyFor(kind));
      } else {
        this.secureStorage.delete(this.keyFor(kind));
      }
    }
    if (scope === 'all' || scope === 'discovery') {
      this.secureStorage.delete(this.issuerKey());
    }
    if (scope === 'all' || scope === 'tokens') {
      this.onInvalidateTokens?.();
    }
  }

  private kindForScope(scope: Exclude<McpOAuthCredentialScope, 'all'>): McpOAuthStorageKind {
    switch (scope) {
      case 'client':
        return 'client-info';
      case 'verifier':
        return 'code-verifier';
      case 'tokens':
      case 'discovery':
        return scope;
    }
  }

  private keyFor(kind: McpOAuthStorageKind): McpOAuthStorageKey {
    return `mcp-oauth:${this.serverIdentity}:${kind}`;
  }

  private issuerKey(): McpOAuthStorageKey {
    return `mcp-oauth:${this.serverIdentity}:issuer`;
  }

  private clientInformationKey(issuer: string): McpOAuthStorageKey {
    return `mcp-oauth:${this.serverIdentity}:issuer:${encodeURIComponent(issuer)}:client-info`;
  }

  private readClientInformation(): OAuthClientInformationMixed | undefined {
    const issuer = this.authorizationServerIssuer();
    if (!issuer) return undefined;
    if (this.replacement?.key === this.clientInformationKey(issuer)) return this.replacement.client;
    const raw = this.secureStorage.get(this.clientInformationKey(issuer));
    if (!raw) return undefined;

    try {
      return JSON.parse(raw) as OAuthClientInformationMixed;
    } catch {
      return undefined;
    }
  }

  private issuerFromDiscoveryState(state: OAuthDiscoveryState): string {
    const issuer = state.authorizationServerMetadata?.issuer ?? state.authorizationServerUrl;
    if (!issuer.trim()) {
      throw new Error('MCP OAuth authorization server issuer is empty');
    }
    return issuer;
  }

  private readJson<T>(kind: McpOAuthStorageKind): T | undefined {
    const raw = this.secureStorage.get(this.keyFor(kind));
    if (!raw) return undefined;

    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  private writeJson(kind: McpOAuthStorageKind, value: unknown): void {
    this.secureStorage.set(this.keyFor(kind), JSON.stringify(value));
  }
}

export function createOAuthProviderForServer(
  config: MCPHttpStreamableServerConfig,
  serverIdentity: string,
  coordinator: McpOAuthCoordinator = getMcpOAuthCoordinator(),
  options?: {
    enableSignal?: AbortSignal;
    onAuthorizationStarted?: (callback: Promise<McpOAuthCallbackResult>) => void;
    allowInteractiveRedirect?: () => boolean;
    onSaveTokens?: (tokens: OAuthTokens) => void;
    onInvalidateTokens?: () => void;
  },
): McpOAuthProvider {
  let activeFlow: McpOAuthFlow | undefined;
  // SDK v2 auth() 入口就快照 clientMetadata（含 redirect_uris），早于 ensureFlow 建立回环流程。
  // 所以回调地址必须在流程建立前就确定：沿用已登记客户端的端口，否则预选一个，之后固定监听它，
  // 让动态注册登记的 redirect_uri 与授权请求完全一致（Atlassian 这类授权方连端口都严格比对）。
  let pinnedRedirectUrl: string | undefined;
  const pinnedRedirect = (): string => {
    pinnedRedirectUrl ??= provider.registeredLoopbackRedirectUrl()
      ?? oauthLoopbackRedirectUrl(randomInt(PINNED_LOOPBACK_PORT_MIN, PINNED_LOOPBACK_PORT_MAX + 1));
    return pinnedRedirectUrl;
  };
  const ensureFlow = async (issuer: string | undefined) => {
    options?.enableSignal?.throwIfAborted();
    if (!issuer) {
      throw new Error('MCP OAuth authorization server issuer is not available');
    }
    const flowInput = {
      serverName: config.name,
      serverIdentity,
      authorizationServerIssuer: issuer,
      serverUrl: new URL(config.serverUrl).toString(),
      ...(config.scope !== undefined ? { configSource: config.scope } : {}),
    };
    const loopbackPort = oauthLoopbackPortOf(pinnedRedirect());
    try {
      activeFlow = await coordinator.beginFlow({ ...flowInput, loopbackPort });
    } catch (error) {
      // Keep the random listener open across the SDK retry.
      logger.warn('MCP OAuth pinned loopback port is unavailable; falling back to a random port', {
        serverName: config.name,
        loopbackPort,
        reason: 'pinned-loopback-port-unavailable',
        error: error instanceof Error ? error.message : String(error),
      });
      activeFlow = await coordinator.beginFlow(flowInput);
    }
    if (options?.enableSignal?.aborted) {
      coordinator.cancelFlow(activeFlow.flowId);
      options.enableSignal.throwIfAborted();
    }
    pinnedRedirectUrl = activeFlow.redirectUrl;
    return activeFlow;
  };

  const provider: McpOAuthProvider = new McpOAuthProvider({
    serverIdentity,
    serverName: config.name,
    ...(options?.allowInteractiveRedirect ? { allowInteractiveRedirect: options.allowInteractiveRedirect } : {}),
    redirectUrl: () => {
      return (
        activeFlow?.redirectUrl ??
        coordinator.getFlowForServerIdentity(serverIdentity)?.redirectUrl ??
        pinnedRedirect()
      );
    },
    state: async () => {
      if (options?.allowInteractiveRedirect && !options.allowInteractiveRedirect()) {
        throw new UnauthorizedError('Interactive OAuth authorization deferred until user initiates sign-in');
      }
      const flow = await ensureFlow(provider.authorizationServerIssuer());
      provider.checkRegistration(flow, coordinator, 'authorize');
      return flow.state;
    },
    onRedirectToAuthorization: async (authUrl) => {
      if (options?.allowInteractiveRedirect && !options.allowInteractiveRedirect()) {
        throw new UnauthorizedError('Interactive OAuth authorization deferred until user initiates sign-in');
      }
      const flow = activeFlow ?? await ensureFlow(provider.authorizationServerIssuer());
      options?.onAuthorizationStarted?.(coordinator.waitForCallback(flow.flowId));
      await coordinator.handleAuthorizationRedirect({
        serverIdentity,
        flowId: flow.flowId,
        authUrl: applyMcpScopeUpgradeHint(serverIdentity, authUrl),
      });
    },
    beforeClientMetadata: async () => {
      if (options?.allowInteractiveRedirect && !options.allowInteractiveRedirect()) {
        throw new UnauthorizedError('Interactive OAuth registration deferred until user initiates sign-in');
      }
      const flow = await ensureFlow(provider.authorizationServerIssuer());
      provider.checkRegistration(flow, coordinator, 'registration');
    },
    ...(options?.onSaveTokens ? { onSaveTokens: options.onSaveTokens } : {}),
    ...(options?.onInvalidateTokens ? { onInvalidateTokens: options.onInvalidateTokens } : {}),
  });
  return provider;
}
