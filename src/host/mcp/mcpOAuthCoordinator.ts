import {
  OAuthCoordinator,
  OAUTH_FLOW_TIMEOUT_MS,
  type OAuthCallbackResult,
  type OAuthCoordinatorMessages,
  type OAuthFlow,
} from '../connectors/oauth/oauthCoordinator';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('McpOAuthCoordinator', { lane: 'mcp' });

export const MCP_OAUTH_FLOW_TIMEOUT_MS = OAUTH_FLOW_TIMEOUT_MS;

export interface BeginMcpOAuthFlowInput {
  serverName: string;
  serverIdentity: string;
  authorizationServerIssuer: string;
  serverUrl?: string;
  configSource?: string;
  /** 固定回环端口：与已登记（或即将登记）的 redirect_uri 一致；缺省为随机端口。 */
  loopbackPort?: number;
}

export interface McpOAuthFlow {
  flowId: string;
  serverName: string;
  serverIdentity: string;
  authorizationServerIssuer: string;
  serverUrl?: string;
  configSource?: string;
  state: string;
  redirectUrl: string;
  authorizationUrl?: string;
}

export interface McpOAuthCallbackResult {
  flowId: string;
  serverName: string;
  serverIdentity: string;
  state: string;
  code: string;
}

/**
 * The user clicked the chat card's sign-in button (ADR-090 §8 note): the issuer they already
 * consented to, read before the tokens were dropped, and the scope upgrade if any.
 */
interface CardReauthorization {
  storedIssuer: string | undefined;
  requiredScope: string | undefined;
}

export interface McpOAuthCoordinatorOptions {
  timeoutMs?: number;
  openAuthorization?: (authUrl: URL, flow: McpOAuthFlow, cardReauthorization?: CardReauthorization) => void | Promise<void>;
}

export class McpOAuthAuthorizationDeclinedError extends Error {
  readonly permissionDecision = 'deny' as const;
  readonly permissionDecisionReason: string;

  constructor(message = 'MCP OAuth authorization declined') {
    super(message);
    this.name = 'McpOAuthAuthorizationDeclinedError';
    this.permissionDecisionReason = message;
  }
}

const MCP_MESSAGES: OAuthCoordinatorMessages = {
  inactiveForAccount: (serverIdentity) => `MCP OAuth flow is not active for ${serverIdentity}`,
  inactiveFlow: (flowId) => `MCP OAuth flow is not active: ${flowId}`,
  cancelled: 'MCP OAuth flow cancelled',
  timedOut: 'MCP OAuth flow timed out',
  issuerMismatch: (expected, received) =>
    `MCP OAuth issuer mismatch: expected "${expected}", received "${received}"`,
  loopbackAddressUnavailable: 'MCP OAuth loopback server did not expose a TCP address',
};

export class McpOAuthCoordinator {
  private readonly coordinator: OAuthCoordinator;
  /** serverIdentity → one-shot chat-card marker; the next authorization page for that server consumes it. */
  private readonly cardReauthorizations = new Map<string, CardReauthorization>();

  constructor(options: McpOAuthCoordinatorOptions = {}) {
    const openAuthorization = options.openAuthorization ?? openAuthorizationWithConsent;
    this.coordinator = new OAuthCoordinator({
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      messages: MCP_MESSAGES,
      openAuthorization: (authUrl, flow) => {
        const mcpFlow = toMcpFlow(flow);
        const cardReauthorization = this.cardReauthorizations.get(mcpFlow.serverIdentity);
        this.cardReauthorizations.delete(mcpFlow.serverIdentity);
        return openAuthorization(authUrl, mcpFlow, cardReauthorization);
      },
    });
  }

  markCardReauthorization(serverIdentity: string, marker: CardReauthorization): void {
    this.cardReauthorizations.set(serverIdentity, marker);
  }

  clearCardReauthorization(serverIdentity: string): void {
    this.cardReauthorizations.delete(serverIdentity);
  }

  async beginFlow(input: BeginMcpOAuthFlowInput): Promise<McpOAuthFlow> {
    const flow = await this.coordinator.beginFlow({
      accountLabel: input.serverName,
      accountId: input.serverIdentity,
      authorizationServerIssuer: input.authorizationServerIssuer,
      redirect: input.loopbackPort !== undefined
        ? { mode: 'loopback-fixed', port: input.loopbackPort }
        : { mode: 'loopback-random' },
      ...(input.serverUrl !== undefined ? { resourceUrl: input.serverUrl } : {}),
      ...(input.configSource !== undefined ? { configSource: input.configSource } : {}),
    });
    return toMcpFlow(flow);
  }

  getRedirectUrl(serverIdentity: string): string {
    return this.coordinator.getRedirectUrl(serverIdentity);
  }

  getFlowForServerIdentity(serverIdentity: string): McpOAuthFlow | undefined {
    const flow = this.coordinator.getFlowForAccountId(serverIdentity);
    return flow ? toMcpFlow(flow) : undefined;
  }

  handleAuthorizationRedirect(input: {
    serverIdentity: string;
    flowId?: string;
    authUrl: URL;
  }): Promise<void> {
    return this.coordinator.handleAuthorizationRedirect({
      accountId: input.serverIdentity,
      ...(input.flowId !== undefined ? { flowId: input.flowId } : {}),
      authUrl: input.authUrl,
    });
  }

  async waitForCallback(flowId: string): Promise<McpOAuthCallbackResult> {
    return toMcpCallbackResult(await this.coordinator.waitForCallback(flowId));
  }

  cancelFlow(flowId: string): boolean {
    return this.coordinator.cancelFlow(flowId);
  }

  cancelFlowForServerIdentity(serverIdentity: string): boolean {
    return this.coordinator.cancelFlowForAccountId(serverIdentity);
  }

  cancelAll(): void {
    this.coordinator.cancelAll();
  }
}

function toMcpFlow(flow: OAuthFlow): McpOAuthFlow {
  return {
    flowId: flow.flowId,
    serverName: flow.accountLabel,
    serverIdentity: flow.accountId,
    authorizationServerIssuer: flow.authorizationServerIssuer,
    ...(flow.resourceUrl !== undefined ? { serverUrl: flow.resourceUrl } : {}),
    ...(flow.configSource !== undefined ? { configSource: flow.configSource } : {}),
    state: flow.state,
    redirectUrl: flow.redirectUrl,
    ...(flow.authorizationUrl !== undefined ? { authorizationUrl: flow.authorizationUrl } : {}),
  };
}

function toMcpCallbackResult(result: OAuthCallbackResult): McpOAuthCallbackResult {
  return {
    flowId: result.flowId,
    serverName: result.accountLabel,
    serverIdentity: result.accountId,
    state: result.state,
    code: result.code,
  };
}

/** Why a chat-card re-login still needs the in-app consent dialog; undefined = open the browser directly. */
function cardConsentReason(flow: McpOAuthFlow, card: CardReauthorization): string | undefined {
  if (card.requiredScope !== undefined) return 'scope_upgrade';
  if (!card.storedIssuer) return 'issuer_unknown';
  return card.storedIssuer === flow.authorizationServerIssuer ? undefined : 'issuer_changed';
}

async function openAuthorizationWithConsent(authUrl: URL, flow: McpOAuthFlow, cardReauthorization?: CardReauthorization): Promise<void> {
  const [{ requestMcpOAuthConsent }, { openExternal }] = await Promise.all([
    import('./mcpOAuthConsent'),
    import('../platform/nativeShell'),
  ]);
  if (cardReauthorization) {
    // Same server URL (serverIdentity) and the issuer the user already consented to: the card click is the consent.
    const reason = cardConsentReason(flow, cardReauthorization);
    if (!reason) {
      logger.info('Opening MCP sign-in page directly from the chat card', { serverName: flow.serverName, reason: 'card_relogin_same_issuer' });
      await openExternal(authUrl.toString());
      return;
    }
    logger.info('Chat-card MCP sign-in still asks for consent', { serverName: flow.serverName, reason });
  }
  const redirectHost = new URL(flow.redirectUrl).host;
  const consent = await requestMcpOAuthConsent({
    serverName: flow.serverName,
    serverUrl: flow.serverUrl ?? '',
    configSource: flow.configSource,
    scope: authUrl.searchParams.get('scope') ?? '',
    authorizationServer: authUrl.origin,
    redirectHost,
  });

  if (!consent.granted) {
    throw new McpOAuthAuthorizationDeclinedError(consent.permissionDecisionReason);
  }
  await openExternal(authUrl.toString());
}

let mcpOAuthCoordinator: McpOAuthCoordinator | undefined;

export function getMcpOAuthCoordinator(): McpOAuthCoordinator {
  if (!mcpOAuthCoordinator) mcpOAuthCoordinator = new McpOAuthCoordinator();
  return mcpOAuthCoordinator;
}
