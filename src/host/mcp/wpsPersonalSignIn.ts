// ============================================================================
// wpsPersonalSignIn - browser sign-in for connectors with `auth: 'wps-personal'`
// ============================================================================
// Open the WPS page with a one-time code, poll until WPS returns a token for it,
// keep `Bearer <token>` in secure storage under `mcp_<server>`. The config file only
// ever holds the `secureref:` value. The token, the code and the full page address
// must never reach a log line.
// ============================================================================

import { randomUUID } from 'node:crypto';
import type { ToolResult } from '../../shared/contract';
import {
  WPS_PERSONAL,
  WPS_PERSONAL_AUTH_MODE,
  WPS_PERSONAL_EXCHANGE_CODES,
  WPS_PERSONAL_SIGN_IN_ERRORS,
  WPS_PERSONAL_SIGN_IN_REQUIRED_CODE,
} from '../../shared/constants';
import { MCP_SIGN_IN_REQUIRED_ERROR_PREFIX } from '../../shared/ipc/schemas/mcp';
import { openExternal } from '../platform/nativeShell';
import { getConfigService } from '../services/core/configService';
import { createLogger } from '../services/infra/logger';
import type { MCPClient } from './mcpClient';
import { encodeSecretRef } from './secretRef';
import { isHttpStreamableConfig, type MCPHttpStreamableServerConfig, type MCPServerConfig, type MCPServerState } from './types';

const logger = createLogger('WpsPersonalSignIn', { lane: 'mcp' });
const AUTHORIZATION_HEADER = 'Authorization';

type WpsPersonalServerConfig = MCPHttpStreamableServerConfig & { auth: typeof WPS_PERSONAL_AUTH_MODE };

type WpsPersonalSignInStatus = 'signed_in' | 'cancelled' | 'timed_out' | 'enterprise_account' | 'failed';

type PollResult =
  | { status: 'signed_in'; token: string }
  | { status: Exclude<WpsPersonalSignInStatus, 'signed_in'>; reason: string };

/** At most one sign-in per connector, from opening the page until the connection is up. */
const activeSignIns = new Map<string, { controller: AbortController; settled: Promise<void> }>();

/** How to close each connection that carries a connector's token, from the moment it is being opened. */
const openConnections = new Map<string, Set<() => Promise<void>>>();

/** The service rejected the token, or none is stored. `status` 401 routes it to the existing re-login card. */
class WpsPersonalSignInRequiredError extends Error {
  readonly status = 401;

  constructor() {
    super('Unauthorized: the WPS account sign-in is missing or no longer valid; the user has to sign in again');
    this.name = 'WpsPersonalSignInRequiredError';
  }
}

export function isWpsPersonalServer(config: MCPServerConfig | undefined): config is WpsPersonalServerConfig {
  return !!config && isHttpStreamableConfig(config) && config.auth === WPS_PERSONAL_AUTH_MODE;
}

export function supportsBrowserSignIn(config: MCPServerConfig | undefined): boolean {
  return !!config && isHttpStreamableConfig(config) && (config.auth === 'oauth' || isWpsPersonalServer(config));
}

/** The token goes wherever the entry points, so nothing but the official address is accepted. */
export function assertWpsPersonalEndpoint(serverUrl: string): void {
  if (serverUrl !== WPS_PERSONAL.MCP_ENDPOINT) {
    throw new Error(`'${WPS_PERSONAL_AUTH_MODE}' sign-in only works with ${WPS_PERSONAL.MCP_ENDPOINT}`);
  }
}

function integrationIdOf(serverName: string): string {
  return `mcp_${serverName}`;
}

/** Replace any Authorization header with the reference to this connector's own stored token. */
export function withWpsPersonalAuthorization(
  serverName: string,
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const others = Object.entries(headers ?? {}).filter(([key]) => !isWpsPersonalManagedHeader(key));
  return {
    ...Object.fromEntries(others),
    [AUTHORIZATION_HEADER]: encodeSecretRef(integrationIdOf(serverName), AUTHORIZATION_HEADER),
  };
}

/** Header names the sign-in owns; a value typed by hand is never stored. */
export function isWpsPersonalManagedHeader(key: string): boolean {
  return key.toLowerCase() === AUTHORIZATION_HEADER.toLowerCase();
}

function storedAuthorization(serverName: string): string | undefined {
  return getConfigService().getIntegration(integrationIdOf(serverName))?.[AUTHORIZATION_HEADER];
}

export function hasWpsPersonalToken(serverName: string): boolean {
  return Boolean(storedAuthorization(serverName)?.trim());
}

async function storeToken(serverName: string, token: string): Promise<void> {
  const service = getConfigService();
  const integrationId = integrationIdOf(serverName);
  await service.setIntegration(integrationId, {
    ...service.getIntegration(integrationId),
    [AUTHORIZATION_HEADER]: `Bearer ${token}`,
  });
}

/**
 * Delete the token and end every connection that carries it, including one a chat is still opening. The client
 * retries that one once after 400 ms and is refused, well before a new sign-in can finish (first poll after 2 s),
 * so it cannot disturb the next account's connection.
 */
async function dropToken(serverName: string): Promise<boolean> {
  if (!hasWpsPersonalToken(serverName)) return false;
  const service = getConfigService();
  const integrationId = integrationIdOf(serverName);
  const { [AUTHORIZATION_HEADER]: _token, ...rest } = service.getIntegration(integrationId) ?? {};
  if (Object.keys(rest).length > 0) await service.setIntegration(integrationId, rest);
  else await service.deleteIntegration(integrationId);

  const connections = [...(openConnections.get(serverName) ?? [])];
  openConnections.delete(serverName);
  await Promise.allSettled(connections.map((close) => close()));
  // One that already had its last answer registers within this turn, so the caller's disconnect still drops it.
  await new Promise<void>((resolve) => { setImmediate(resolve); });
  return true;
}

/**
 * Run a sign-in and the connection that follows as one cancellable step. A connection that is still being
 * opened already carries the token, so cancelling only the browser part would let it come up afterwards.
 */
export async function trackWpsPersonalSignIn<T>(
  serverName: string,
  run: (signal: AbortSignal) => Promise<T>,
  abortSignal?: AbortSignal,
): Promise<T> {
  // A newer sign-in replaces the page the user left behind.
  while (activeSignIns.has(serverName)) await cancelWpsPersonalSignIn(serverName);
  const controller = new AbortController();
  const work = run(abortSignal ? AbortSignal.any([controller.signal, abortSignal]) : controller.signal);
  const release = () => { activeSignIns.delete(serverName); };
  activeSignIns.set(serverName, { controller, settled: work.then(release, release) });
  return work;
}

/** Stop a sign-in or the connection after it, whoever started it, and wait until it has cleaned up. */
export async function cancelWpsPersonalSignIn(serverName: string): Promise<boolean> {
  const active = activeSignIns.get(serverName);
  active?.controller.abort();
  await active?.settled;
  return Boolean(active);
}

/** Stop a sign-in in progress and forget the token. Reports what was there. */
export async function forgetWpsPersonalSignIn(
  serverName: string,
): Promise<{ hadToken: boolean; cancelledSignIn: boolean }> {
  const cancelledSignIn = await cancelWpsPersonalSignIn(serverName);
  return { hadToken: await dropToken(serverName), cancelledSignIn };
}

/**
 * What the transport may use: official address only, own token only. A missing token is
 * reported as "sign in again", not as a credential the user should type into a form.
 */
export function prepareWpsPersonalConnection(config: WpsPersonalServerConfig): WpsPersonalServerConfig {
  assertWpsPersonalEndpoint(config.serverUrl);
  if (!hasWpsPersonalToken(config.name)) throw new WpsPersonalSignInRequiredError();
  return { ...config, headers: withWpsPersonalAuthorization(config.name, config.headers) };
}

/**
 * `config` is the resolved one: the transport holds its own copy of the token. That copy may only be sent while it
 * is still the stored one, not after signing out and not after signing in with another account. Checked right away
 * too: the client builds its second attempt from the same config, and there the plain error reaches the user.
 */
export function requireStoredWpsPersonalToken(
  config: WpsPersonalServerConfig,
  send: typeof globalThis.fetch,
): typeof globalThis.fetch {
  const carried = config.headers?.[AUTHORIZATION_HEADER];
  const check = () => {
    if (!carried || carried !== storedAuthorization(config.name)) throw new WpsPersonalSignInRequiredError();
  };
  check();
  return async (input, init) => {
    check();
    return send(input, init);
  };
}

/** Close this connection when the token it was opened with is deleted. */
export function endWithWpsPersonalToken(serverName: string, transport: { close(): Promise<void> }): void {
  const connections = openConnections.get(serverName) ?? new Set();
  openConnections.set(serverName, connections);
  const close = transport.close.bind(transport);
  connections.add(close);
  transport.close = () => {
    connections.delete(close);
    return close();
  };
}

/** A rejected token comes back as an ordinary successful tool result; turn it into an authorization error. */
export function throwIfWpsPersonalSignInRequired(
  config: MCPServerConfig | undefined,
  result: ToolResult,
): ToolResult {
  if (!isWpsPersonalServer(config) || typeof result.output !== 'string') return result;
  let body: unknown;
  try {
    body = JSON.parse(result.output);
  } catch {
    return result; // Document text and other non-JSON output.
  }
  if ((body as { code?: unknown } | null)?.code === WPS_PERSONAL_SIGN_IN_REQUIRED_CODE) {
    logger.warn(`WPS rejected the stored sign-in for ${config.name}`, { code: WPS_PERSONAL_SIGN_IN_REQUIRED_CODE });
    throw new WpsPersonalSignInRequiredError();
  }
  return result;
}

/** No token, or the service already told us this one is dead (a dead token still connects). */
export function needsWpsPersonalSignIn(state: MCPServerState): boolean {
  return !hasWpsPersonalToken(state.config.name)
    || Boolean(state.error?.startsWith(MCP_SIGN_IN_REQUIRED_ERROR_PREFIX));
}

function waitForNextPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, WPS_PERSONAL.POLL_INTERVAL_MS);
    signal.addEventListener('abort', finish, { once: true });
  });
}

/** One exchange request. `undefined` = nothing decided yet, ask again. */
async function pollOnce(code: string, signal: AbortSignal): Promise<PollResult | undefined> {
  let httpStatus: number;
  let text: string;
  try {
    const response = await fetch(WPS_PERSONAL.TOKEN_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(WPS_PERSONAL.POLL_REQUEST_TIMEOUT_MS)]),
    });
    httpStatus = response.status;
    text = await response.text();
  } catch (error) {
    if (!signal.aborted) {
      logger.debug('WPS sign-in poll failed, will retry', { errorName: error instanceof Error ? error.name : typeof error });
    }
    return undefined;
  }
  if (httpStatus >= 500) return undefined;

  let body: { code?: unknown; token?: unknown; data?: { token?: unknown } | null } | null;
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return { status: 'failed', reason: `unreadable_response_http_${httpStatus}` };
  }
  const bodyCode = Number(body?.code);
  if (bodyCode === WPS_PERSONAL_EXCHANGE_CODES.WAITING || bodyCode >= 500) return undefined;
  if (bodyCode === WPS_PERSONAL_EXCHANGE_CODES.CANCELLED) return { status: 'cancelled', reason: 'declined_in_browser' };
  if (bodyCode === WPS_PERSONAL_EXCHANGE_CODES.ENTERPRISE_ACCOUNT) {
    return { status: 'enterprise_account', reason: 'enterprise_account' };
  }
  if (bodyCode === WPS_PERSONAL_EXCHANGE_CODES.SIGNED_IN) {
    const token = body?.data?.token ?? body?.token;
    if (typeof token === 'string' && token.trim()) return { status: 'signed_in', token: token.trim() };
    return { status: 'failed', reason: 'token_missing_in_response' };
  }
  return { status: 'failed', reason: `exchange_code_${Number.isFinite(bodyCode) ? bodyCode : 'missing'}_http_${httpStatus}` };
}

async function runBrowserSignIn(signal: AbortSignal): Promise<PollResult> {
  const code = randomUUID();
  const page = new URL(WPS_PERSONAL.AUTH_GUIDE_URL);
  page.searchParams.set('auth_code', code);
  const deadline = Date.now() + WPS_PERSONAL.SIGN_IN_TIMEOUT_MS;
  try {
    await openExternal(page.href);
  } catch {
    return { status: 'failed', reason: 'browser_not_opened' };
  }
  while (Date.now() < deadline) {
    await waitForNextPoll(signal);
    if (signal.aborted) break;
    const result = await pollOnce(code, signal);
    if (signal.aborted) break;
    if (result) return result;
  }
  return signal.aborted
    ? { status: 'cancelled', reason: 'cancelled_in_neo' }
    : { status: 'timed_out', reason: 'timed_out' };
}

/** Run the browser sign-in for one connector and store its token. Never connects by itself. */
export async function signInWpsPersonalServer(
  config: WpsPersonalServerConfig,
  signal: AbortSignal,
): Promise<WpsPersonalSignInStatus> {
  assertWpsPersonalEndpoint(config.serverUrl);
  const { name } = config;
  // The user may pick another account in the browser, so nothing of the previous one stays usable.
  await dropToken(name);
  logger.info(`WPS sign-in started: ${name}`);
  const result = await runBrowserSignIn(signal);
  if (result.status !== 'signed_in') {
    logger.warn(`WPS sign-in did not complete: ${name}`, { status: result.status, reason: result.reason });
    return result.status;
  }
  await storeToken(name, result.token);
  logger.info(`WPS signed in: ${name}`);
  return 'signed_in';
}

/** `client.reconnect` cannot be cancelled, so this does the same two steps with a signal. */
async function connectWpsPersonalServer(
  client: MCPClient,
  serverName: string,
  signal: AbortSignal,
): Promise<{ success: boolean; error?: string }> {
  // Read again: the config may have been reloaded while the user was in the browser.
  const config = client.getServerState(serverName)?.config;
  if (!config?.enabled) return { success: false, error: `Server ${serverName} is disabled` };
  try {
    await client.disconnect(serverName);
    await client.connect(config, signal);
    signal.throwIfAborted();
    return { success: true };
  } catch (error) {
    if (!signal.aborted) return { success: false, error: error instanceof Error ? error.message : String(error) };
    await client.disconnect(serverName);
    logger.warn(`WPS connection cancelled: ${serverName}`);
    return { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED };
  }
}

/** Reconnect with the stored sign-in, or run a new one when there is none that works. */
export async function reconnectWpsPersonalServer(
  client: MCPClient,
  state: MCPServerState,
): Promise<{ success: boolean; error?: string }> {
  const { name } = state.config;
  return needsWpsPersonalSignIn(state)
    ? reauthorizeWpsPersonalServer(client, name)
    : trackWpsPersonalSignIn(name, (signal) => connectWpsPersonalServer(client, name, signal));
}

/** "Sign in again": drop the old token, sign in through the browser, reconnect. */
export async function reauthorizeWpsPersonalServer(
  client: MCPClient,
  serverName: string,
): Promise<{ success: boolean; error?: string }> {
  const config = client.getServerState(serverName)?.config;
  if (!isWpsPersonalServer(config)) {
    return { success: false, error: `MCP server "${serverName}" does not sign in with a WPS account` };
  }
  // Reconnecting a switched-off connector fails, so do not send the user to the browser for nothing.
  if (!config.enabled) return { success: false, error: `Server ${serverName} is disabled` };
  await forgetWpsPersonalSignIn(serverName);
  return trackWpsPersonalSignIn(serverName, async (signal) => {
    await client.disconnect(serverName);
    const status = await signInWpsPersonalServer(config, signal);
    if (status === 'enterprise_account') return { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.ENTERPRISE_ACCOUNT };
    if (status !== 'signed_in') return { success: false, error: WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED };
    return connectWpsPersonalServer(client, serverName, signal);
  });
}
