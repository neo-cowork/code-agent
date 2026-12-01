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

const PRODUCT_CLIENT_NAME = 'Agent Neo';
const logger = createLogger('McpOAuthProvider', { lane: 'mcp' });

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
    const clientInformation = this.readClientInformation();
    if (clientInformation || !this.beforeClientMetadata) return clientInformation;

    return Promise.resolve(this.beforeClientMetadata()).then(() => this.readClientInformation());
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

// SDK auth() 在入口处只对 redirectUrl 做真值判断（判定 interactive flow），
// 真正取值发生在 state() 之后与 finishAuth 阶段——那时 flow 已由 ensureFlow 建立。
// 占位值必须真值且永不进入真实授权 URL / token 交换。
const OAUTH_REDIRECT_URL_PENDING = 'http://127.0.0.1/oauth-flow-pending';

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
  const ensureFlow = async (issuer: string | undefined) => {
    options?.enableSignal?.throwIfAborted();
    if (!issuer) {
      throw new Error('MCP OAuth authorization server issuer is not available');
    }
    activeFlow = await coordinator.beginFlow({
      serverName: config.name,
      serverIdentity,
      authorizationServerIssuer: issuer,
      serverUrl: new URL(config.serverUrl).toString(),
      ...(config.scope !== undefined ? { configSource: config.scope } : {}),
    });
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
        OAUTH_REDIRECT_URL_PENDING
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
