// ============================================================================
// Auth Store - Frontend authentication state management
// ============================================================================

import { create } from 'zustand';
import { languages } from '../i18n';
import { useAppStore } from './appStore';
import type { AuthSessionTrustState, AuthStatus, AuthUser, SyncStatus } from '../../shared/contract';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../shared/ipc';
import type { SignInWithSavedCredentialsPayload } from '../../shared/ipc/schemas/auth';
import { createLogger } from '../utils/logger';
import { registerSettingsAccessSubjectReader } from '../utils/settingsTabs';
import ipcService from '../services/ipcService';
import { reloadSessionsForAuthChange } from './sessionStore';
import { identifyRenderer, resetRendererIdentity } from '../observability/posthogRenderer';

const logger = createLogger('AuthStore');

async function invokeDomain<T>(domain: string, action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(domain, action, payload);
  if (!response?.success) {
    throw new Error(response?.error?.message || `${domain}:${action} failed`);
  }
  return response.data as T;
}

interface AuthActionResult {
  success: boolean;
  user?: AuthUser;
  error?: unknown;
}

// 登录错误文案随 UI 语言取值：store 在 React 外也会被调用（deep-link 回调等），
// 不能用 hook，只能在调用时读 languages[当前语言]（同 sessionCreate.ts 先例）。
function authErrorCopy() {
  return languages[useAppStore.getState().language].auth.errors;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readErrorLikeMessage(error: unknown, depth = 0): string | undefined {
  if (depth > 2) return undefined;
  if (typeof error === 'string') return error;
  if (error instanceof Error) {
    return error.message || readErrorLikeMessage((error as Error & { cause?: unknown }).cause, depth + 1);
  }
  if (!isRecord(error)) return undefined;

  for (const key of ['message', 'error_description', 'error', 'details', 'hint', 'code']) {
    const value = error[key];
    if (typeof value === 'string' && value.trim()) {
      return value;
    }
    const nested = readErrorLikeMessage(value, depth + 1);
    if (nested) return nested;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return undefined;
  }
}

function getErrorMessage(error: unknown): string {
  return readErrorLikeMessage(error) ?? String(error);
}

function formatKnownAuthErrorMessage(rawMessage: string): string | null {
  const copy = authErrorCopy();
  if (/^(?:\{\}|\[object Object\])$/i.test(rawMessage)) {
    return copy.backendReachability;
  }
  if (/invalid login credentials/i.test(rawMessage)) {
    return copy.invalidCredentials;
  }
  if (/email not confirmed/i.test(rawMessage)) {
    return copy.emailNotConfirmed;
  }
  if (/user already registered|already been registered/i.test(rawMessage)) {
    return copy.emailAlreadyRegistered;
  }
  if (/auth_reset_code_invalid|otp_expired|token has expired or is invalid/i.test(rawMessage)) {
    return copy.resetCodeInvalid;
  }
  if (/auth_reset_rate_limited|over_email_send_rate_limit|over_request_rate_limit|email rate limit exceeded/i.test(rawMessage)) {
    return copy.resetRateLimited;
  }
  if (/same_password|different from the old password/i.test(rawMessage)) {
    return copy.passwordSameAsOld;
  }
  if (/weak_password|password is too weak|password should be at least|password.*weak/i.test(rawMessage)) {
    return copy.passwordTooWeak;
  }
  if (/auth_request_failed|fetch failed|failed to fetch|networkerror|network request failed|timeout|timed out|aborted|econn|enotfound|eai_again|epipe|socket hang up|proxy|tls handshake|service unavailable/i.test(rawMessage)) {
    return copy.backendReachability;
  }
  if (/supabase not initialized|auth_backend_unavailable|invalid supabase url|missing supabase anon key/i.test(rawMessage)) {
    return copy.backendStartup;
  }
  return null;
}

export function formatAuthErrorMessage(message: unknown): string {
  const copy = authErrorCopy();
  const rawMessage = getErrorMessage(message).trim();
  if (!rawMessage) return copy.operationFailed;
  return formatKnownAuthErrorMessage(rawMessage) ?? rawMessage;
}

function formatLocalizedAuthErrorMessage(message: unknown, fallback: string): string {
  const rawMessage = getErrorMessage(message).trim();
  if (!rawMessage) return fallback;
  return formatKnownAuthErrorMessage(rawMessage) ?? fallback;
}

function getDisplayErrorMessage(error: unknown): string {
  return formatAuthErrorMessage(getErrorMessage(error));
}

function getResultErrorMessage(result: AuthActionResult | null | undefined, fallback: string): string {
  return formatAuthErrorMessage(result?.error || fallback);
}

let sessionReloadForAuthPromise: Promise<void> | null = null;

async function reloadSessionsForAuthenticatedUser(options?: { principalChanged?: boolean }): Promise<void> {
  const principalChanged = options?.principalChanged ?? true;
  if (!principalChanged) {
    // 同主体状态确认（如启动时缓存用户→验证完成的重复 signed_in）：静默刷新，
    // 不清会话态、不参与全量重载的去重锁（本身幂等且签名去重）。
    try {
      await reloadSessionsForAuthChange({ principalChanged: false });
    } catch (error) {
      logger.warn('Failed to refresh sessions after auth confirmation', { error: getErrorMessage(error) });
    }
    return;
  }
  if (!sessionReloadForAuthPromise) {
    sessionReloadForAuthPromise = (async () => {
      try {
        await reloadSessionsForAuthChange({ principalChanged: true });
      } catch (error) {
        logger.warn('Failed to reload sessions after auth change', { error: getErrorMessage(error) });
      } finally {
        sessionReloadForAuthPromise = null;
      }
    })();
  }
  await sessionReloadForAuthPromise;
}

interface AuthState {
  // Auth state
  isAuthenticated: boolean;
  statusLoadFailed: boolean;
  /** consecutive failed getStatus reads; reset by setUser */
  statusLoadFailureCount: number;
  user: AuthUser | null;
  isLoading: boolean;
  /** false until the first host getStatus settles (ok or failed): identity is unknown, not signed out */
  hasResolvedStatus: boolean;
  error: string | null;
  sessionTrustState: AuthSessionTrustState;
  authBackendAvailable: boolean | null;
  hasCachedAdminClaim: boolean;

  // Sync state
  syncStatus: SyncStatus;

  // UI state
  showAuthModal: boolean;
  signInSkipped: boolean;
  resetFlowActive: boolean;
  showPasswordResetModal: boolean;
  passwordResetTokens: { accessToken: string; refreshToken: string } | null;

  // Setters
  setUser: (user: AuthUser | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setAuthStatusMeta: (status: Pick<AuthStatus, 'sessionTrustState' | 'authBackendAvailable' | 'hasCachedAdminClaim'>) => void;
  setSyncStatus: (status: SyncStatus) => void;
  setShowAuthModal: (show: boolean) => void;
  setSignInSkipped: (skipped: boolean) => void;
  setShowPasswordResetModal: (show: boolean) => void;
  setPasswordResetTokens: (tokens: { accessToken: string; refreshToken: string } | null) => void;

  // Auth actions
  signInWithEmail: (email: string, password: string) => Promise<boolean>;
  /** 桌面壳：用本机已存密码登录（密码只在 host 里，渲染端只送邮箱） */
  signInWithSavedCredentials: (email: string) => Promise<boolean>;
  signUpWithEmail: (
    email: string,
    password: string,
    inviteCode?: string
  ) => Promise<boolean>;
  signInWithOAuth: (provider: 'github' | 'google') => Promise<void>;
  signInWithToken: (token: string) => Promise<boolean>;
  signOut: () => Promise<void>;
  updateProfile: (updates: Partial<AuthUser>) => Promise<boolean>;
  generateQuickToken: () => Promise<string | null>;
  resetPassword: (email: string) => Promise<boolean>;
  verifyResetCode: (email: string, code: string) => Promise<boolean>;
  updatePassword: (newPassword: string) => Promise<boolean>;
  handlePasswordResetCallback: (accessToken: string, refreshToken: string) => Promise<boolean>;

  // Sync actions
  startSync: () => Promise<void>;
  stopSync: () => Promise<void>;
  forceFullSync: () => Promise<boolean>;
}

type AuthStoreSet = (partial: Partial<AuthState>) => void;

// 邮箱密码登录与「用本机已存密码登录」共用：同一回包形状、同一成功态与失败文案。
async function signInThroughHost(
  set: AuthStoreSet,
  action: 'signInEmail' | 'signInWithSavedCredentials',
  payload: { email: string; password: string } | SignInWithSavedCredentialsPayload,
): Promise<boolean> {
  set({ isLoading: true, error: null });
  try {
    const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, action, payload);
    if (result?.success && result.user) {
      set({
        user: result.user,
        isAuthenticated: true,
        signInSkipped: false,
        isLoading: false,
        showAuthModal: false,
        sessionTrustState: 'verified',
        authBackendAvailable: true,
        hasCachedAdminClaim: false,
      });
      await reloadSessionsForAuthenticatedUser();
      return true;
    }
    set({ error: getResultErrorMessage(result, languages[useAppStore.getState().language].authModal.signInFailed), isLoading: false });
    return false;
  } catch (error) {
    set({ error: getDisplayErrorMessage(error), isLoading: false });
    return false;
  }
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  // Initial state
  isAuthenticated: false,
  statusLoadFailed: false,
  statusLoadFailureCount: 0,
  user: null,
  isLoading: true,
  hasResolvedStatus: false,
  error: null,
  sessionTrustState: 'none',
  authBackendAvailable: null,
  hasCachedAdminClaim: false,
  syncStatus: {
    isEnabled: false,
    isSyncing: false,
    lastSyncAt: null,
    pendingChanges: 0,
  },
  showAuthModal: false,
  signInSkipped: false,
  resetFlowActive: false,
  showPasswordResetModal: false,
  passwordResetTokens: null,

  // Setters
  setUser: (user) =>
    set((state) => ({
      user,
      isAuthenticated: !!user,
      signInSkipped: !user && state.signInSkipped,
      statusLoadFailed: false,
      statusLoadFailureCount: 0,
      error: null,
    })),
  setLoading: (isLoading) => set({ isLoading }),
  setError: (error) => set({ error }),
  setAuthStatusMeta: (status) => set({
    sessionTrustState: status.sessionTrustState ?? 'none',
    authBackendAvailable: status.authBackendAvailable ?? null,
    hasCachedAdminClaim: status.hasCachedAdminClaim ?? false,
  }),
  setSyncStatus: (syncStatus) => set({ syncStatus }),
  setShowAuthModal: (showAuthModal) => set({
    showAuthModal,
    ...(showAuthModal ? {} : { resetFlowActive: false }),
  }),
  setSignInSkipped: (signInSkipped) => set({ signInSkipped }),
  setShowPasswordResetModal: (showPasswordResetModal) => set({ showPasswordResetModal }),
  setPasswordResetTokens: (passwordResetTokens) => set({ passwordResetTokens }),

  // Auth actions
  signInWithEmail: (email, password) => signInThroughHost(set, 'signInEmail', { email, password }),

  signInWithSavedCredentials: (email) => signInThroughHost(set, 'signInWithSavedCredentials', { email }),

  signUpWithEmail: async (email, password, inviteCode) => {
    set({ isLoading: true, error: null });
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'signUpEmail', { email, password, inviteCode });
      if (result?.success && result.user) {
        set({
          user: result.user,
          isAuthenticated: true,
          signInSkipped: false,
          isLoading: false,
          showAuthModal: false,
          sessionTrustState: 'verified',
          authBackendAvailable: true,
          hasCachedAdminClaim: false,
        });
        await reloadSessionsForAuthenticatedUser();
        return true;
      }
      set({ error: getResultErrorMessage(result, languages[useAppStore.getState().language].authModal.signUpFailed), isLoading: false });
      return false;
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false });
      return false;
    }
  },

  signInWithOAuth: async (provider) => {
    set({ isLoading: true, error: null });
    try {
      await invokeDomain(IPC_DOMAINS.AUTH, 'signInOAuth', { provider });
      // OAuth flow opens external browser, auth state will be updated via event
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false });
    }
  },

  signInWithToken: async (token) => {
    set({ isLoading: true, error: null });
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'signInToken', { token });
      if (result?.success && result.user) {
        set({
          user: result.user,
          isAuthenticated: true,
          signInSkipped: false,
          isLoading: false,
          showAuthModal: false,
          sessionTrustState: 'verified',
          authBackendAvailable: true,
          hasCachedAdminClaim: false,
        });
        await reloadSessionsForAuthenticatedUser();
        return true;
      }
      set({ error: getResultErrorMessage(result, languages[useAppStore.getState().language].auth.errors.quickLoginFailed), isLoading: false });
      return false;
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false });
      return false;
    }
  },

  signOut: async () => {
    try {
      await invokeDomain(IPC_DOMAINS.AUTH, 'signOut');
      set({
        user: null,
        isAuthenticated: false,
        sessionTrustState: 'none',
        hasCachedAdminClaim: false,
        syncStatus: { ...get().syncStatus, isEnabled: false },
      });
      await reloadSessionsForAuthenticatedUser();
    } catch (error) {
      logger.error('Sign out failed', error);
    }
  },

  updateProfile: async (updates) => {
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'updateProfile', { updates });
      if (result?.success && result.user) {
        set({ user: result.user });
        return true;
      }
      return false;
    } catch (error) {
      logger.error('Update profile failed', error);
      return false;
    }
  },

  generateQuickToken: async () => {
    try {
      const token = await invokeDomain<string | null>(IPC_DOMAINS.AUTH, 'generateQuickToken');
      return token ?? null;
    } catch (error) {
      logger.error('Generate quick token failed', error);
      return null;
    }
  },

  resetPassword: async (email) => {
    set({ isLoading: true, error: null });
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'resetPassword', { email });
      set({ isLoading: false });
      if (result?.success) {
        return true;
      }
      set({ error: getResultErrorMessage(result, languages[useAppStore.getState().language].auth.errors.sendResetMailFailed) });
      return false;
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false });
      return false;
    }
  },

  verifyResetCode: async (email, code) => {
    set({ isLoading: true, error: null, resetFlowActive: true });
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'verifyResetCode', { email, code });
      if (result?.success) {
        if (result.user) {
          set({
            user: result.user,
            isAuthenticated: true,
            signInSkipped: false,
            sessionTrustState: 'verified',
            authBackendAvailable: true,
            hasCachedAdminClaim: false,
          });
          await reloadSessionsForAuthenticatedUser();
        }
        set({ isLoading: false });
        return true;
      }
      set({
        error: getResultErrorMessage(result, languages[useAppStore.getState().language].auth.errors.verifyResetCodeFailed),
        isLoading: false,
        resetFlowActive: false,
      });
      return false;
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false, resetFlowActive: false });
      return false;
    }
  },

  updatePassword: async (newPassword) => {
    set({ isLoading: true, error: null });
    const fallback = languages[useAppStore.getState().language].auth.errors.updatePasswordFailed;
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'updatePassword', { password: newPassword });
      if (result?.success) {
        set({
          isLoading: false,
          showPasswordResetModal: false,
          passwordResetTokens: null,
        });
        return true;
      }
      set({ error: formatLocalizedAuthErrorMessage(result?.error, fallback), isLoading: false });
      return false;
    } catch (error) {
      set({ error: formatLocalizedAuthErrorMessage(error, fallback), isLoading: false });
      return false;
    }
  },

  handlePasswordResetCallback: async (accessToken, refreshToken) => {
    set({ isLoading: true, error: null });
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'passwordResetCallback', {
        accessToken,
        refreshToken,
      });
      if (result?.success) {
        // Session set successfully, show password reset modal
        set({
          isLoading: false,
          showPasswordResetModal: true,
          passwordResetTokens: { accessToken, refreshToken },
        });
        return true;
      }
      set({ error: getResultErrorMessage(result, languages[useAppStore.getState().language].auth.errors.verifyResetLinkFailed), isLoading: false });
      return false;
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false });
      return false;
    }
  },

  // Sync actions
  startSync: async () => {
    try {
      await invokeDomain(IPC_DOMAINS.SYNC, 'start');
      set((state) => ({
        syncStatus: { ...state.syncStatus, isEnabled: true },
      }));
    } catch (error) {
      logger.error('Start sync failed', error);
    }
  },

  stopSync: async () => {
    try {
      await invokeDomain(IPC_DOMAINS.SYNC, 'stop');
      set((state) => ({
        syncStatus: { ...state.syncStatus, isEnabled: false },
      }));
    } catch (error) {
      logger.error('Stop sync failed', error);
    }
  },

  forceFullSync: async () => {
    try {
      const result = await invokeDomain<{ success: boolean; error?: string }>(IPC_DOMAINS.SYNC, 'forceFull');
      return result?.success ?? false;
    } catch (error) {
      logger.error('Force full sync failed', error);
      return false;
    }
  },
}));

registerSettingsAccessSubjectReader(() => {
  const { user, sessionTrustState } = useAuthStore.getState();
  return { isAdmin: user?.isAdmin, sessionTrustState };
});

let authSubscriptions: Array<(() => void) | undefined> = [];
/** 每应用一次带身份的 auth 事件（signed_in / signed_out / user_updated）就 +1 */
let appliedAuthEventGeneration = 0;

// Initialize auth store: load status and set up event listeners
export async function initializeAuthStore(): Promise<void> {
  const store = useAuthStore.getState();

  // 先订阅、后读状态。SSE 不重放：旧顺序是「读完 AUTH / SYNC getStatus 才订阅」，冷启动时 host
  // 恰在这两次读在途期间把过期登录降级成 signed_out（refresh_rejected_session_removed）的话，
  // 那次广播就落在缝里丢了——过期提示照弹（SessionExpiredNotice 挂载即订阅），侧栏却一直挂着
  // 已失效的账号，「登录」要先点「退出登录」才出现（N-AUTH-SIGNOUT-LOOP-FU1）。
  authSubscriptions.forEach((unsubscribe) => unsubscribe?.());
  authSubscriptions = [];

  // Listen for auth events
  authSubscriptions.push(ipcService.on(IPC_CHANNELS.AUTH_EVENT, (event) => {
    if (event.type === 'signed_in' && event.user) {
      // 启动时 host 会对同一用户重复推 signed_in（缓存用户 → profile 验证完成）。
      // 只有登录主体真的变了才允许破坏性的会话清空重载，否则窗口可见后会闪。
      // 订阅先于首次 getStatus：身份也可能先由事件落地，这「第一次」同上不算主体变化。
      const state = useAuthStore.getState();
      const wasResolved = state.hasResolvedStatus;
      const prevUserId = state.user?.id ?? null;
      const keepModalOpen = state.resetFlowActive;
      appliedAuthEventGeneration += 1;
      if (keepModalOpen) {
        useAuthStore.setState({
          user: event.user,
          isAuthenticated: true,
          signInSkipped: false,
          statusLoadFailed: false,
          statusLoadFailureCount: 0,
          hasResolvedStatus: true,
        });
      } else {
        store.setUser(event.user);
        store.setLoading(false);
        useAuthStore.setState({ hasResolvedStatus: true });
        store.setShowAuthModal(false);
      }
      store.setAuthStatusMeta({
        sessionTrustState: event.sessionTrustState ?? 'verified',
        authBackendAvailable: event.authBackendAvailable ?? true,
        hasCachedAdminClaim: event.hasCachedAdminClaim ?? false,
      });
      void reloadSessionsForAuthenticatedUser({
        principalChanged: prevUserId !== event.user.id && (wasResolved || prevUserId !== null),
      });
    } else if (event.type === 'signed_out') {
      const prevUserId = useAuthStore.getState().user?.id ?? null;
      appliedAuthEventGeneration += 1;
      store.setUser(null);
      useAuthStore.setState({ hasResolvedStatus: true });
      store.setAuthStatusMeta({
        sessionTrustState: 'none',
        authBackendAvailable: event.authBackendAvailable,
        hasCachedAdminClaim: false,
      });
      void reloadSessionsForAuthenticatedUser({ principalChanged: prevUserId !== null });
    } else if (event.type === 'user_updated' && event.user) {
      // 也计代：事件带的资料比在途的那次 getStatus 新，读回来会把旧资料盖回去。这条事件不带
      // 信任态（sessionTrustState 等），host 目前也不发它（webServer 只把 auth 变化映成
      // signed_in / signed_out），所以作废读不会漏掉信任态。
      appliedAuthEventGeneration += 1;
      store.setUser(event.user);
    }
  }));

  // Listen for sync events
  authSubscriptions.push(ipcService.on(IPC_CHANNELS.SYNC_EVENT, (status) => {
    store.setSyncStatus(status);
  }));

  // Listen for password reset callback (from deep link)
  authSubscriptions.push(ipcService.on(
    IPC_CHANNELS.AUTH_PASSWORD_RESET_CALLBACK,
    (data: { accessToken: string; refreshToken: string }) => {
      logger.info('Received password reset callback');
      store.handlePasswordResetCallback(data.accessToken, data.refreshToken);
    }
  ));

  // Load current auth status
  const statusGeneration = appliedAuthEventGeneration;
  try {
    const status = await invokeDomain<AuthStatus>(IPC_DOMAINS.AUTH, 'getStatus');
    // 这份快照早于在途期间应用的事件（订阅先于请求，事件一定更新）：采纳它会把刚被 signed_out
    // 清掉的账号写回来。状态以事件为准，这次读作废。作废时下面的 identifyRenderer /
    // resetRendererIdentity 也一并不跑：埋点身份不靠这里兜，host 在登录态变化时广播
    // posthog:identity（webStartupServices 的 wirePostHogIdentity），由 index.tsx 装的
    // installPostHogIdentityListener 统一落地。
    if (appliedAuthEventGeneration === statusGeneration && status) {
      const wasResolved = useAuthStore.getState().hasResolvedStatus;
      const prevUserId = useAuthStore.getState().user?.id ?? null;
      store.setUser(status.user);
      store.setAuthStatusMeta(status);
      if (status.user) {
        if (status.analyticsDistinctId) identifyRenderer(status.analyticsDistinctId);
        void reloadSessionsForAuthenticatedUser({
          principalChanged: wasResolved ? prevUserId !== status.user.id : false,
        });
      } else {
        resetRendererIdentity();
      }
    }
  } catch (error) {
    // 失败若已被其后的事件越过，身份其实已知（事件带来的），不算「账号服务不可达」。
    if (appliedAuthEventGeneration === statusGeneration) {
      useAuthStore.setState((state) => ({
        statusLoadFailed: true,
        statusLoadFailureCount: state.statusLoadFailureCount + 1,
      }));
    }
    logger.error('Failed to load auth status', error);
  } finally {
    store.setLoading(false);
    useAuthStore.setState({ hasResolvedStatus: true });
  }

  // Load sync status
  try {
    const syncStatus = await invokeDomain<SyncStatus>(IPC_DOMAINS.SYNC, 'getStatus');
    if (syncStatus) {
      store.setSyncStatus(syncStatus);
    }
  } catch (error) {
    logger.error('Failed to load sync status', error);
  }
}
