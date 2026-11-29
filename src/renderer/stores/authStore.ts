// ============================================================================
// Auth Store - Frontend authentication state management
// ============================================================================

import { create } from 'zustand';
import { languages } from '../i18n';
import { useAppStore } from './appStore';
import type { AuthSessionTrustState, AuthStatus, AuthUser, SyncStatus } from '../../shared/contract';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../shared/ipc';
import { createLogger } from '../utils/logger';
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

export function formatAuthErrorMessage(message: unknown): string {
  const copy = authErrorCopy();
  const rawMessage = getErrorMessage(message).trim();
  if (!rawMessage) return copy.operationFailed;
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
  if (/auth_request_failed|fetch failed|failed to fetch|networkerror|network request failed|timeout|timed out|aborted|econn|enotfound|eai_again|epipe|socket hang up|proxy|tls handshake|service unavailable/i.test(rawMessage)) {
    return copy.backendReachability;
  }
  if (/supabase not initialized|auth_backend_unavailable|invalid supabase url|missing supabase anon key/i.test(rawMessage)) {
    return copy.backendStartup;
  }
  return rawMessage;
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
  updatePassword: (newPassword: string) => Promise<boolean>;
  handlePasswordResetCallback: (accessToken: string, refreshToken: string) => Promise<boolean>;

  // Sync actions
  startSync: () => Promise<void>;
  stopSync: () => Promise<void>;
  forceFullSync: () => Promise<boolean>;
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
  setShowAuthModal: (showAuthModal) => set({ showAuthModal }),
  setSignInSkipped: (signInSkipped) => set({ signInSkipped }),
  setShowPasswordResetModal: (showPasswordResetModal) => set({ showPasswordResetModal }),
  setPasswordResetTokens: (passwordResetTokens) => set({ passwordResetTokens }),

  // Auth actions
  signInWithEmail: async (email, password) => {
    set({ isLoading: true, error: null });
    try {
      const result = await invokeDomain<AuthActionResult>(IPC_DOMAINS.AUTH, 'signInEmail', { email, password });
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
  },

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

  updatePassword: async (newPassword) => {
    set({ isLoading: true, error: null });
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
      set({ error: getResultErrorMessage(result, languages[useAppStore.getState().language].auth.errors.updatePasswordFailed), isLoading: false });
      return false;
    } catch (error) {
      set({ error: getDisplayErrorMessage(error), isLoading: false });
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

let authSubscriptions: Array<(() => void) | undefined> = [];

// Initialize auth store: load status and set up event listeners
export async function initializeAuthStore(): Promise<void> {
  const store = useAuthStore.getState();

  // Load current auth status
  try {
    const status = await invokeDomain<AuthStatus>(IPC_DOMAINS.AUTH, 'getStatus');
    if (status) {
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
    useAuthStore.setState((state) => ({
      statusLoadFailed: true,
      statusLoadFailureCount: state.statusLoadFailureCount + 1,
    }));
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

  authSubscriptions.forEach((unsubscribe) => unsubscribe?.());
  authSubscriptions = [];

  // Listen for auth events
  authSubscriptions.push(ipcService.on(IPC_CHANNELS.AUTH_EVENT, (event) => {
    if (event.type === 'signed_in' && event.user) {
      // 启动时 host 会对同一用户重复推 signed_in（缓存用户 → profile 验证完成）。
      // 只有登录主体真的变了才允许破坏性的会话清空重载，否则窗口可见后会闪。
      const prevUserId = useAuthStore.getState().user?.id ?? null;
      store.setUser(event.user);
      store.setLoading(false);
      useAuthStore.setState({ hasResolvedStatus: true });
      store.setShowAuthModal(false);
      store.setAuthStatusMeta({
        sessionTrustState: event.sessionTrustState ?? 'verified',
        authBackendAvailable: event.authBackendAvailable ?? true,
        hasCachedAdminClaim: event.hasCachedAdminClaim ?? false,
      });
      void reloadSessionsForAuthenticatedUser({ principalChanged: prevUserId !== event.user.id });
    } else if (event.type === 'signed_out') {
      const prevUserId = useAuthStore.getState().user?.id ?? null;
      store.setUser(null);
      useAuthStore.setState({ hasResolvedStatus: true });
      store.setAuthStatusMeta({
        sessionTrustState: 'none',
        authBackendAvailable: event.authBackendAvailable,
        hasCachedAdminClaim: false,
      });
      void reloadSessionsForAuthenticatedUser({ principalChanged: prevUserId !== null });
    } else if (event.type === 'user_updated' && event.user) {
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
}
