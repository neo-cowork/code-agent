import type { Transport } from '@modelcontextprotocol/client';
import { MCP_OAUTH_REGISTRATION_REJECTED_ERROR, type McpEnableOutcome } from '../../shared/ipc/schemas/mcp';
import { createLogger } from '../services/infra/logger';
import { isAbortError } from './mcpClientHelpers';
import {
  describeMcpOAuthRegistrationRejection,
  isOAuthAuthorizationRequiredError,
  mcpOAuthRegistrationRejectionOf,
} from './mcpErrors';
import { cancelPendingMcpOAuthConsent } from './mcpOAuthConsent';
import { getMcpOAuthCoordinator, McpOAuthAuthorizationDeclinedError, type McpOAuthCallbackResult } from './mcpOAuthCoordinator';

const logger = createLogger('MCPClient', { lane: 'mcp' });

export async function enableOAuthMcpServer(
  serverName: string,
  serverIdentity: string,
  signal: AbortSignal,
  connect: () => Promise<void>,
  waitForAuthorization: () => Promise<void>,
  commitIfConnected: () => boolean,
  rollback: () => Promise<void>,
): Promise<McpEnableOutcome> {
  const coordinator = getMcpOAuthCoordinator();
  const cancelAuthorization = () => {
    coordinator.cancelFlowForServerIdentity(serverIdentity);
    cancelPendingMcpOAuthConsent(serverName, 'mcp');
  };
  signal.addEventListener('abort', cancelAuthorization, { once: true });
  let registrationRejected = false;
  try {
    try {
      await connect();
    } catch (error) {
      if (!isOAuthAuthorizationRequiredError(error)) throw error;
      await waitForAuthorization();
    }
    signal.throwIfAborted();
    if (commitIfConnected()) return { status: 'connected' };
  } catch (error) {
    const rejection = mcpOAuthRegistrationRejectionOf(error);
    if (rejection) {
      // 授权方拒绝自动登记：以前这里因回环流程已建立而被当成「未完成登录」吞掉，原因不留痕。
      registrationRejected = true;
      logger.warn(`MCP OAuth dynamic client registration rejected for ${serverName}`, {
        reason: MCP_OAUTH_REGISTRATION_REJECTED_ERROR,
        ...describeMcpOAuthRegistrationRejection(rejection),
      });
    } else if (!signal.aborted && !isAbortError(error) && !(error instanceof McpOAuthAuthorizationDeclinedError)
      && !coordinator.getFlowForServerIdentity(serverIdentity)) {
      await rollback();
      throw error;
    }
  } finally {
    signal.removeEventListener('abort', cancelAuthorization);
  }

  cancelAuthorization();
  // If the callback already arrived, let the signal-fenced completion release its
  // transport before retry is possible.
  await waitForAuthorization();
  await rollback();
  return { status: registrationRejected ? 'registration_rejected' : 'authorization_not_completed' };
}

export function trackMcpOAuthAuthorization(
  pending: Map<string, Promise<void>>,
  serverName: string,
  serverIdentity: string,
  transport: Transport,
  reconnect: () => Promise<unknown>,
  callback?: Promise<McpOAuthCallbackResult>,
  signal?: AbortSignal,
): boolean {
  const coordinator = getMcpOAuthCoordinator();
  const flow = coordinator.getFlowForServerIdentity(serverIdentity);
  if (!callback && !flow) return false;
  if (pending.has(serverName)) {
    void transport.close().catch(() => {});
    return true;
  }

  const pendingCallback = callback ?? (flow && coordinator.waitForCallback(flow.flowId));
  if (!pendingCallback) return false;
  const task = completeMcpOAuthAuthorization(serverName, serverIdentity, pendingCallback, transport, reconnect, signal);
  pending.set(serverName, task);
  void task.finally(() => pending.delete(serverName)).catch(() => {});
  return true;
}

async function completeMcpOAuthAuthorization(
  serverName: string,
  serverIdentity: string,
  callbackResult: Promise<McpOAuthCallbackResult>,
  transport: Transport,
  reconnect: () => Promise<unknown>,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const callback = await callbackResult;
    signal?.throwIfAborted();
    if (callback.serverIdentity !== serverIdentity) {
      throw new Error('MCP OAuth callback server identity mismatch');
    }

    const { finishAuth } = transport as Transport & { finishAuth?: (code: string) => Promise<void> };
    if (typeof finishAuth !== 'function') {
      throw new Error('MCP OAuth transport does not support finishAuth');
    }

    await finishAuth.call(transport, callback.code);
    await transport.close().catch(() => {});
    signal?.throwIfAborted();
    await reconnect();
  } catch (error) {
    logger.warn(`MCP OAuth authorization did not complete for ${serverName}`, {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    await transport.close().catch(() => {});
  }
}
