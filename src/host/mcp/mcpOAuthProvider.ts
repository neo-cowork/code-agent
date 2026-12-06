import { randomInt } from 'node:crypto';
import {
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

export interface McpOAuthProviderOptions {
  serverIdentity: string;
  serverName: string;
  redirectUrl: () => string;
  state: () => string | Promise<string>;
  onRedirectToAuthorization: (authUrl: URL) => void | Promise<void>;
  beforeClientMetadata?: () => void | Promise<void>;
  onSaveTokens?: (tokens: OAuthTokens) => void;
  onInvalidateTokens?: () => void;
}

export class McpOAuthProvider implements OAuthClientProvider {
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
    return {
      redirect_uris: [this.redirectUrl],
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
    const clientInformation = this.readUsableClientInformation();
    if (clientInformation || !this.beforeClientMetadata) return clientInformation;

    return Promise.resolve(this.beforeClientMetadata()).then(() => this.readUsableClientInformation());
  }

  /**
   * 已登记客户端的回环回调地址（带端口）。严格比对 redirect_uri 的授权方要求之后每次授权都用它，
   * 所以回环监听要固定在这个端口上。CIMD 客户端与旧占位登记没有可用值，返回 undefined。
   */
  registeredLoopbackRedirectUrl(): string | undefined {
    const clientInformation = this.readClientInformation();
    const redirectUris = clientInformation && 'redirect_uris' in clientInformation
      ? clientInformation.redirect_uris
      : undefined;
    return Array.isArray(redirectUris)
      ? redirectUris.find((uri): uri is string => typeof uri === 'string' && oauthLoopbackPortOf(uri) !== undefined)
      : undefined;
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    const issuer = this.authorizationServerIssuer();
    if (!issuer) {
      throw new Error('MCP OAuth authorization server issuer is not available');
    }
    const registration =
      clientInformation.client_id === this.clientMetadataUrl
        ? 'client-metadata-document'
        : this.readClientInformation() !== undefined
          ? 'stored-reused'
          : 'dynamic-registration';
    logger.info('Saving MCP OAuth client information', { issuer, registration });
    this.secureStorage.set(this.clientInformationKey(issuer), JSON.stringify(clientInformation));
  }

  tokens(): OAuthTokens | undefined {
    return this.readJson<OAuthTokens>('tokens');
  }

  saveTokens(tokens: OAuthTokens): void {
    this.writeJson('tokens', tokens);
    this.onSaveTokens?.(tokens);
  }

  redirectToAuthorization(authorizationUrl: URL): void | Promise<void> {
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

  /**
   * 旧占位地址登记的客户端一走交互授权就会被严格比对的授权方拒绝：丢掉它，让 SDK 按真实回调地址重新登记。
   * SDK 只在令牌被拒（401/403）、没有令牌或回调换码时才读客户端信息；令牌仍有效的普通重连根本不走到这里。
   * 只有带 refresh_token 时 SDK 会先静默刷新（不带 redirect_uri，旧登记仍可用），所以只在这时保留它；
   * 否则下一步必然是 /authorize——过期或被撤销的旧令牌还在存储里也一样。
   */
  private readUsableClientInformation(): OAuthClientInformationMixed | undefined {
    const clientInformation = this.readClientInformation();
    const redirectUris = clientInformation && 'redirect_uris' in clientInformation
      ? clientInformation.redirect_uris
      : undefined;
    if (!Array.isArray(redirectUris) || !redirectUris.includes(LEGACY_PENDING_REDIRECT_URL) || this.tokens()?.refresh_token) {
      return clientInformation;
    }
    const issuer = this.authorizationServerIssuer();
    logger.warn('Discarding MCP OAuth client registered with the legacy pending redirect; registering again', {
      issuer,
      reason: 'legacy-pending-redirect',
    });
    if (issuer) this.secureStorage.delete(this.clientInformationKey(issuer));
    return undefined;
  }

  private readClientInformation(): OAuthClientInformationMixed | undefined {
    const issuer = this.authorizationServerIssuer();
    if (!issuer) return undefined;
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
      // 端口被别的程序占了：退回随机端口能继续，但与已登记地址不一致，严格比对的授权方会拒绝。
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
    return activeFlow;
  };

  const provider: McpOAuthProvider = new McpOAuthProvider({
    serverIdentity,
    serverName: config.name,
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
      return (await ensureFlow(provider.authorizationServerIssuer())).state;
    },
    onRedirectToAuthorization: async (authUrl) => {
      if (options?.allowInteractiveRedirect && !options.allowInteractiveRedirect()) {
        throw new UnauthorizedError('Interactive OAuth authorization deferred until user initiates sign-in');
      }
      const flow = await ensureFlow(provider.authorizationServerIssuer());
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
      await ensureFlow(provider.authorizationServerIssuer());
    },
    ...(options?.onSaveTokens ? { onSaveTokens: options.onSaveTokens } : {}),
    ...(options?.onInvalidateTokens ? { onInvalidateTokens: options.onInvalidateTokens } : {}),
  });
  return provider;
}
