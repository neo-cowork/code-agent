import { createLogger } from '../host/services/infra/logger';
import { LOCAL_WEB_TEST_USER_ID } from '../shared/constants/webServer';
import type { IPCResponse } from '../shared/ipc/domains';
import type { HandlerFn } from '../host/platform';
import type { AuthStatus, AuthUser } from '../shared/contract';
import { IPC_DOMAINS } from '../shared/ipc';
import { shouldRefusePackagedDevMode } from '../shared/security/packagedDevModeGuard';

const logger = createLogger('WebLocalAuth');

const LOCAL_WEB_AUTH_TEST_USER: AuthUser = {
  id: LOCAL_WEB_TEST_USER_ID,
  email: 'local-web-test-user@code-agent.local',
  username: 'local-web-test-user',
  nickname: 'Local Web Test User',
  isAdmin: true,
};

type DomainIpcRequest = {
  action: string;
  payload?: unknown;
  requestId?: string;
};

type DomainAuthHandler = (event: unknown, request?: DomainIpcRequest) => unknown | Promise<unknown>;

export function shouldUseLocalWebAuthStatus(env: NodeJS.ProcessEnv = process.env): boolean {
  return !shouldRefusePackagedDevMode(env)
    && (env.CODE_AGENT_E2E === '1' || env.CODE_AGENT_ENABLE_DEV_API === 'true');
}

export function getLocalWebAuthStatus(): AuthStatus {
  return {
    isAuthenticated: true,
    user: { ...LOCAL_WEB_AUTH_TEST_USER },
    isLoading: false,
    sessionTrustState: 'verified',
    authBackendAvailable: true,
    hasCachedAdminClaim: false,
  };
}

export function installLocalWebAuthStatusHandler(
  handlerMap: Map<string, HandlerFn>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!shouldUseLocalWebAuthStatus(env)) {
    return false;
  }

  const originalAuthHandler = handlerMap.get(IPC_DOMAINS.AUTH) as DomainAuthHandler | undefined;
  handlerMap.set(IPC_DOMAINS.AUTH, async (event: unknown, request?: DomainIpcRequest) => {
    if (request?.action === 'getStatus') {
      if (env.CODE_AGENT_E2E !== '1' && originalAuthHandler) {
        try {
          const response = await originalAuthHandler(event, request) as IPCResponse<AuthStatus> | undefined;
          if (!response?.success) {
            logger.warn('getStatus unsuccessful, using local web test account');
          } else if (response.data?.isAuthenticated === true && response.data.user) {
            return response;
          }
        } catch {
          logger.warn('getStatus threw, using local web test account');
        }
      }
      return {
        success: true,
        data: getLocalWebAuthStatus(),
      };
    }

    if (originalAuthHandler) {
      return originalAuthHandler(event, request);
    }

    return {
      success: false,
      error: {
        code: 'AUTH_HANDLER_UNAVAILABLE',
        message: 'Auth handler unavailable in local web auth mode',
      },
    };
  });

  return true;
}
