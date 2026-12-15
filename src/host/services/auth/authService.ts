// ============================================================================
// Auth Service
// Handles user authentication with Supabase
// ============================================================================

import { shell } from '../../platform';
import crypto from 'crypto';
import {
  ensureSupabaseInitialized,
  getSupabase,
  isAuthBackendReachable,
  isSupabaseInitialized,
  type ProfileRow,
  type InviteCodeRow,
} from '../infra/supabaseService';
import { isAuthRetryableFetchError, type User as SupabaseUser } from '@supabase/supabase-js';
import path from 'path';
import { getUserConfigDir } from '../../config/configPaths';
import { getConfigService, getSecureStorage } from '../core';
import { bindCloudRunAccountSource } from '../cloudRun/cloudRunLedger';
import type { AuthUser, AuthStatus } from '../../../shared/contract';
import { createLogger } from '../infra/logger';
import { devFaultOverrideCurrentUser } from '../infra/devFaultLoader';
import { withTimeout } from '../infra/timeoutController';
import { AUTH_TIMEOUTS } from '../../../shared/constants';

function isAuthRateLimitError(error: unknown): boolean {
  const code = readStringProperty(error, 'code');
  const status = isUnknownRecord(error) && typeof error.status === 'number' ? error.status : undefined;
  return code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || status === 429;
}

const logger = createLogger('AuthService');
const AUTH_BACKEND_UNAVAILABLE_ERROR = 'AUTH_BACKEND_UNAVAILABLE';
const AUTH_RESET_CODE_INVALID_ERROR = 'AUTH_RESET_CODE_INVALID';
const AUTH_RESET_RATE_LIMITED_ERROR = 'AUTH_RESET_RATE_LIMITED';
const RESET_NETWORK_ERROR_RE = /fetch failed|failed to fetch|networkerror|network request failed|timeout|timed out|aborted|econn|enotfound|eai_again|epipe|socket hang up|proxy|tls handshake|service unavailable/i;
const EXPLICIT_SIGN_OUT_EVENT_WINDOW_MS = 10_000;

export type SessionValidationOutcome = 'verified' | 'expired' | 'deferred' | 'no-session';

export interface AuthResult {
  success: boolean;
  user?: AuthUser;
  error?: string;
}

type AuthChangeCallback = (user: AuthUser | null, status: AuthStatus) => void;
type SessionTrustState = 'none' | 'cached' | 'verified';

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function readStringProperty(value: unknown, key: string): string | undefined {
  if (!isUnknownRecord(value)) return undefined;
  return optionalString(value[key]);
}

// ---------------------------------------------------------------------------
// Restored-login degrade trace（FB 03 / realrun66）：登录态在冷启动后丢失时，
// 日志必须能直接回答“为什么”。每条“缓存身份存在却被降级为未登录”的分支统一走
// 这个 warn，用 reason 区分根因。字段只允许非敏感诊断值（event / 布尔标记 /
// 错误消息 / 数值 status / 信任态）——绝不打 token / email / 用户 id / 原始
// session JSON。
// ---------------------------------------------------------------------------
type AuthRestoreDegradeReason =
  | 'data_dir_mismatch'
  | 'refresh_network_failed'
  | 'empty_session_event'
  | 'session_not_restorable'
  | 'get_session_error'
  | 'cached_user_missing'
  | 'cached_user_invalid'
  | 'cached_user_read_error'
  | 'auth_backend_unavailable';

interface AuthRestoreDegradeFields {
  cachedDataDirHash?: string;
  currentDataDirHash?: string;
  event?: string;
  explicitSignOut?: boolean;
  hadCachedIdentity?: boolean;
  errorMessage?: string;
  status?: number;
  sessionTrustState?: SessionTrustState;
  sessionExpired?: boolean;
}

function warnAuthRestoreDegraded(
  reason: AuthRestoreDegradeReason,
  fields: AuthRestoreDegradeFields = {},
): void {
  logger.warn('Auth restored login degraded to signed-out', { reason, ...fields });
}

function dataDirHash(): string {
  return crypto.createHash('sha256')
    .update(path.resolve(process.env.CODE_AGENT_DATA_DIR || getUserConfigDir()))
    .digest('hex').slice(0, 12);
}

function parseCachedAuthUser(serializedUser: string): AuthUser | null {
  const parsed: unknown = JSON.parse(serializedUser);
  if (!isUnknownRecord(parsed)) {
    return null;
  }

  if (typeof parsed.id !== 'string' || typeof parsed.email !== 'string') {
    return null;
  }

  return {
    id: parsed.id,
    email: parsed.email,
    username: optionalString(parsed.username),
    nickname: optionalString(parsed.nickname),
    avatarUrl: optionalString(parsed.avatarUrl),
    isAdmin: optionalBoolean(parsed.isAdmin),
  };
}

class AuthService {
  private currentUser: AuthUser | null = null;
  private sessionTrustState: SessionTrustState = 'none';
  private revalidateInFlight: Promise<SessionValidationOutcome> | null = null;
  private onAuthChangeCallbacks: AuthChangeCallback[] = [];
  private initialized: boolean = false;
  private sessionExpired: boolean = false; // 2c(ADR-030): 曾登录但 session 不可恢复
  private dataDirMismatchWarned = false;
  private refreshNetworkWarned = false;
  private authEventVersion = 0;
  private explicitSignOutRequestedAt: number | null = null;

  constructor() {}

  addAuthChangeCallback(callback: AuthChangeCallback): () => void {
    this.onAuthChangeCallbacks.push(callback);
    return () => {
      const index = this.onAuthChangeCallbacks.indexOf(callback);
      if (index > -1) {
        this.onAuthChangeCallbacks.splice(index, 1);
      }
    };
  }

  private notifyAuthChange(user: AuthUser | null): void {
    // 任何带真实用户的通知都意味着不在"过期待重连"态，清旗
    if (user) this.sessionExpired = false;
    const publicUser = this.getPublicUserForCurrentTrust(user);
    const status = this.buildStatus();
    this.onAuthChangeCallbacks.forEach((callback) => {
      try {
        callback(publicUser, status);
      } catch (err) {
        logger.error('Auth change callback error:', err);
      }
    });
  }

  private getPublicUserForCurrentTrust(user: AuthUser | null): AuthUser | null {
    if (!user) return null;
    if (this.hasVerifiedSession()) return user;
    if (user.isAdmin !== true) return user;
    return {
      ...user,
      isAdmin: false,
    };
  }

  private isExplicitSignOutEvent(event: string): boolean {
    return (
      event === 'SIGNED_OUT' &&
      this.explicitSignOutRequestedAt !== null &&
      Date.now() - this.explicitSignOutRequestedAt <= EXPLICIT_SIGN_OUT_EVENT_WINDOW_MS
    );
  }

  private ensureSupabaseReady(operation: string): boolean {
    if (isSupabaseInitialized()) return true;

    try {
      const settings = getConfigService().getSettings();
      ensureSupabaseInitialized(settings);
      logger.info('Supabase initialized lazily for auth operation', { operation });
      return true;
    } catch (error) {
      logger.error('Auth backend initialization failed', { operation, error: String(error) });
      return false;
    }
  }

  private authBackendUnavailable(): AuthResult {
    return { success: false, error: AUTH_BACKEND_UNAVAILABLE_ERROR };
  }

  async initialize(): Promise<void> {
    logger.info(' initialize() called');
    if (this.initialized) {
      logger.info(' Already initialized');
      return;
    }

    // 1. 先从本地缓存读取用户信息，立即展示（无网络延迟）
    const cachedUser = this.loadCachedUser();
    if (cachedUser) {
      // 不打 email：启动日志不是凭据该去的地方（degrade warn 只带非敏感字段）
      logger.info(' Loaded cached user');
      this.currentUser = cachedUser;
      this.sessionTrustState = 'cached';
      this.notifyAuthChange(cachedUser);
    }

    if (!this.ensureSupabaseReady('initialize')) {
      logger.info(' Supabase not ready, keeping cached user until auth action retries');
      // 后端不可用时缓存身份无法被验证/续期，后续受信操作都会 401——留一条可分辨的痕迹
      warnAuthRestoreDegraded('auth_backend_unavailable', {
        hadCachedIdentity: this.currentUser !== null,
      });
      this.initialized = true;
      return;
    }

    const supabase = getSupabase();
    logger.info(' Got Supabase client');

    // Listen for auth state changes
    supabase.auth.onAuthStateChange(async (event, session) => {
      logger.info(' Auth state changed:', event);

      const eventVersion = ++this.authEventVersion;
      if (session?.user) {
        // Profile REST queries read auth headers via getSession. Awaiting them in
        // this callback deadlocks auth-js's session lock (including TOKEN_REFRESHED).
        void this.fetchUserProfile(session.user).then((user) => {
          if (eventVersion !== this.authEventVersion) return;
          this.currentUser = user;
          this.sessionTrustState = 'verified';
          this.refreshNetworkWarned = false;
          this.cacheUser(user);
          this.notifyAuthChange(user);
        });
      } else {
        // 2c(ADR-030): 真实 supabase 在启动时会以 INITIAL_SESSION + 空 session 触发本分支，
        // 这是"默默清零"的主路径（validateSessionInBackground 往往慢一步、那时 user 已被清）。
        // 曾有登录身份却收到空 session（过期/失效，非本机主动 SIGNED_OUT）→ 标记过期以弹重连。
        const cachedIdentity = this.currentUser;
        if (event === 'INITIAL_SESSION' && cachedIdentity
          && await getSecureStorage().hasStoredSupabaseSession()) {
          // auth-js keeps storage on retryable refresh failures; its ticker will retry.
          if (this.currentUser === cachedIdentity) this.deferRefreshNetworkFailure(event);
          return;
        }
        const wasAuthenticated = this.currentUser !== null;
        const explicitSignOut = this.isExplicitSignOutEvent(event);
        this.currentUser = null;
        this.sessionTrustState = 'none';
        this.clearCachedUser();
        if (explicitSignOut) {
          this.sessionExpired = false;
        }
        if (wasAuthenticated && !explicitSignOut) {
          this.sessionExpired = true;
          logger.info(` Session expired (empty session on ${event}, had cached identity) → 提示重连（非默默清零）`);
        } else if (wasAuthenticated && explicitSignOut) {
          logger.info(' Explicit sign-out confirmed by auth state change');
        }
        if (wasAuthenticated) {
          warnAuthRestoreDegraded('empty_session_event', {
            event,
            explicitSignOut,
            hadCachedIdentity: true,
            sessionExpired: this.sessionExpired,
          });
        }
        logger.info(' Auth session cleared:', {
          event,
          hadCachedIdentity: wasAuthenticated,
          explicitSignOut,
          sessionExpired: this.sessionExpired,
        });
        this.notifyAuthChange(null);
      }
    });
    logger.info(' Auth state change listener registered');

    // 2. 后台验证 session 有效性（不阻塞 UI）
    logger.info(' Validating session in background...');
    this.validateSessionInBackground();

    this.initialized = true;
    logger.info(' Initialization complete');
  }

  /**
   * 后台验证 session，不阻塞启动。backendReachable 只由按需重校验传入：见下方超时分支。
   */
  private async validateSessionInBackground(
    backendReachable?: Promise<boolean | null>,
  ): Promise<SessionValidationOutcome> {
    try {
      const supabase = getSupabase();
      const sessionFetch = supabase.auth.getSession();
      let rawResult: unknown;
      try {
        // withTimeout 自动清理 timer，避免胜者侧 leak
        rawResult = await withTimeout(sessionFetch, AUTH_TIMEOUTS.SESSION_FETCH_MS, 'Session fetch timeout');
      } catch (error) {
        // auth-js 在会话锁里按退避重试刷新，网络刚恢复时的「重试」可能正落在退避里：
        // 超时且认证后端连得上就再等同一个 getSession() 一会儿；连不上或不是超时照旧按 deferred 处理。
        const timedOut = error instanceof Error && error.message === 'Session fetch timeout';
        if (!timedOut || (await backendReachable) !== true) throw error;
        logger.info(' Session fetch over budget but auth backend is reachable; waiting for the auth refresh');
        rawResult = await withTimeout(sessionFetch, AUTH_TIMEOUTS.REVALIDATE_REACHABLE_EXTRA_MS, 'Session fetch timeout');
      }
      const result = rawResult as {
        data: { session: { user?: SupabaseUser } | null };
        error?: { message?: unknown; status?: unknown };
      } | null;
      const session = result?.data?.session;
      const sessionError = result?.error;
      logger.info(' Background validation result:', session ? 'valid' : 'invalid');

      if (session?.user) {
        // Session 有效，更新用户信息
        const freshUser = await this.fetchUserProfile(session.user);
        this.currentUser = freshUser;
        this.sessionTrustState = 'verified';
        this.cacheUser(freshUser);
        this.notifyAuthChange(freshUser);
        return 'verified';
      } else if (this.currentUser) {
        if (isAuthRetryableFetchError(sessionError)) {
          this.deferRefreshNetworkFailure();
          return 'deferred';
        }
        // Session 无效但有缓存用户：曾登录但 session 不可恢复（过期/失效）。
        // 2c(ADR-030): 仍清除无效会话（避免下游拿 null-JWT 去写 RLS 表失败），但置 sessionExpired，
        // 让前端弹「登录已过期，点一下重连」非阻塞提示——取代过去的"默默清零"。
        if (sessionError) {
          warnAuthRestoreDegraded('get_session_error', {
            hadCachedIdentity: true,
            sessionTrustState: this.sessionTrustState,
            ...(typeof sessionError.message === 'string' ? { errorMessage: sessionError.message } : {}),
            ...(typeof sessionError.status === 'number' ? { status: sessionError.status } : {}),
          });
        } else {
          warnAuthRestoreDegraded('session_not_restorable', {
            hadCachedIdentity: true,
            sessionTrustState: this.sessionTrustState,
          });
        }
        logger.info(' Session expired with cached identity → 提示重连（非默默清零）');
        this.currentUser = null;
        this.sessionTrustState = 'none';
        this.clearCachedUser();
        this.sessionExpired = true;
        this.notifyAuthChange(null);
        return 'expired';
      }
      return 'no-session';
    } catch (error) {
      // 网络错误时保持缓存用户，不清除
      if (this.currentUser) {
        logger.debug(' Background session validation deferred; keeping cached user', {
          errorMessage: error instanceof Error ? error.message : String(error),
          timeout: error instanceof Error && error.message === 'Session fetch timeout',
        });
      } else {
        logger.warn(' Background session validation failed:', error);
      }
      return 'deferred';
    }
  }

  private deferRefreshNetworkFailure(event?: string): void {
    this.sessionTrustState = 'cached';
    this.sessionExpired = false;
    if (this.refreshNetworkWarned) return;
    this.refreshNetworkWarned = true;
    warnAuthRestoreDegraded('refresh_network_failed', {
      hadCachedIdentity: true, sessionTrustState: 'cached', ...(event ? { event } : {}),
    });
  }

  /**
   * 按需重校验 session（single-flight）：启动后台校验超时后信任态会一直停在 'cached'，
   * 需要已验证身份的操作（如开启完全访问）调用它补一次，而不必重启应用。
   */
  revalidateSession(): Promise<SessionValidationOutcome> {
    if (!this.revalidateInFlight) {
      this.revalidateInFlight = this.validateSessionInBackground(isAuthBackendReachable())
        .then((outcome) => {
          logger.info(' Session revalidation finished:', { outcome, trust: this.sessionTrustState });
          return outcome;
        })
        .finally(() => { this.revalidateInFlight = null; });
    }
    return this.revalidateInFlight;
  }

  /**
   * 缓存用户信息到本地存储
   */
  private cacheUser(user: AuthUser): void {
    try {
      const storage = getSecureStorage();
      storage.set('auth.user', JSON.stringify(user));
      storage.set('auth.dataDirHash', dataDirHash());
    } catch (e) {
      logger.error(' Failed to cache user:', e);
    }
  }

  /**
   * 从本地存储读取缓存的用户信息
   */
  private loadCachedUser(): AuthUser | null {
    try {
      const storage = getSecureStorage();
      const userJson = storage.get('auth.user');
      if (!userJson) {
        // “没有 auth.user”可能只是这台机器从未登录过；只有存储里还留有其他登录
        // 痕迹（历史 session 键 / 记住密码 / 快捷 token）时，缓存缺失才值得告警——
        // 否则每次全新安装的冷启动都会误报。
        if (storage.hasAnyPastLoginTrace()) {
          warnAuthRestoreDegraded('cached_user_missing');
        }
        return null;
      }
      const parsed = parseCachedAuthUser(userJson);
      if (!parsed) {
        warnAuthRestoreDegraded('cached_user_invalid');
        return null;
      }
      const currentHash = dataDirHash();
      const cachedHash = storage.get('auth.dataDirHash');
      if (!cachedHash) {
        storage.set('auth.dataDirHash', currentHash);
      } else if (cachedHash !== currentHash && !this.dataDirMismatchWarned) {
        this.dataDirMismatchWarned = true;
        warnAuthRestoreDegraded('data_dir_mismatch', {
          hadCachedIdentity: true,
          cachedDataDirHash: /^[a-f0-9]{12}$/.test(cachedHash) ? cachedHash : 'invalid',
          currentDataDirHash: currentHash,
        });
      }
      return parsed;
    } catch (e) {
      logger.error(' Failed to load cached user:', e);
      warnAuthRestoreDegraded('cached_user_read_error', {
        errorMessage: e instanceof Error ? e.message : String(e),
      });
      return null;
    }
  }

  /**
   * 清除缓存的用户信息
   */
  private clearCachedUser(): void {
    try {
      const storage = getSecureStorage();
      storage.delete('auth.user');
      storage.delete('auth.dataDirHash');
    } catch (e) {
      logger.error(' Failed to clear cached user:', e);
    }
  }

  private buildStatus(): AuthStatus {
    const authBackendAvailable = isSupabaseInitialized();
    const hasCachedAdminClaim = this.currentUser?.isAdmin === true && !this.hasVerifiedSession();

    return {
      isAuthenticated: this.currentUser !== null,
      user: this.getPublicUserForCurrentTrust(this.currentUser),
      isLoading: false,
      sessionTrustState: this.sessionTrustState,
      authBackendAvailable,
      hasCachedAdminClaim,
      sessionExpired: this.sessionExpired,
    };
  }

  async getStatus(): Promise<AuthStatus> {
    return this.buildStatus();
  }

  /**
   * 获取当前 session 的 access token（用于云端 API 调用）
   */
  async getAccessToken(): Promise<string | null> {
    if (!this.ensureSupabaseReady('getAccessToken')) {
      return null;
    }

    try {
      const supabase = getSupabase();
      const { data } = await supabase.auth.getSession();
      return data.session?.access_token || null;
    } catch (error) {
      logger.error('Failed to get access token:', error);
      return null;
    }
  }

  async signInWithEmail(email: string, password: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('signInWithEmail')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      logger.warn('Email sign-in failed', { error: error.message });
      return { success: false, error: error.message };
    }

    if (data.user) {
      await this.touchUserLastActive(data.user.id);
      this.currentUser = await this.fetchUserProfile(data.user);
      this.sessionTrustState = 'verified';
      this.cacheUser(this.currentUser); // 缓存用户信息
      return { success: true, user: this.currentUser };
    }

    logger.warn('Email sign-in failed without a Supabase user');
    return { success: false, error: 'Unknown error' };
  }

  async signUpWithEmail(
    email: string,
    password: string,
    inviteCode?: string
  ): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('signUpWithEmail')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();
    const normalizedInviteCode = inviteCode?.trim().toUpperCase();

    // Validate invite code if provided
    if (normalizedInviteCode) {
      const { data: codeDataRaw, error: codeError } = await supabase
        .from('invite_codes')
        .select('*')
        .eq('code', normalizedInviteCode)
        .eq('is_active', true)
        .single();

      const codeData = codeDataRaw as InviteCodeRow | null;

      if (codeError || !codeData) {
        return { success: false, error: '无效的邀请码' };
      }

      if (codeData.use_count >= codeData.max_uses) {
        return { success: false, error: '邀请码已用完' };
      }

      if (codeData.expires_at && new Date(codeData.expires_at) < new Date()) {
        return { success: false, error: '邀请码已过期' };
      }
    } else {
      // Invite code required
      return { success: false, error: '需要邀请码才能注册' };
    }

    // Sign up
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    if (data.user) {
      // Update invite code usage
      if (normalizedInviteCode) {
        await supabase.rpc('increment_invite_code_usage', {
          code_value: normalizedInviteCode,
        });
      }

      // Create profile
      // username 由 handle_new_user() 触发器统一生成（撞了自动加后缀），这里不写：
      // 它带 UNIQUE 约束，客户端再按邮箱前缀填一遍会把触发器的去重结果覆盖掉。
      await supabase.from('profiles').upsert({
        id: data.user.id,
        quick_login_token: crypto.randomBytes(32).toString('hex'),
        signup_source: 'invite_code',
        invite_code: normalizedInviteCode,
        last_active_at: new Date().toISOString(),
      }, { onConflict: 'id' });

      this.currentUser = await this.fetchUserProfile(data.user);
      this.sessionTrustState = 'verified';
      this.cacheUser(this.currentUser); // 缓存用户信息
      return { success: true, user: this.currentUser };
    }

    return { success: false, error: 'Unknown error' };
  }

  async signInWithOAuth(provider: 'github' | 'google'): Promise<void> {
    if (!this.ensureSupabaseReady('signInWithOAuth')) {
      throw new Error(AUTH_BACKEND_UNAVAILABLE_ERROR);
    }

    const supabase = getSupabase();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: 'code-agent://auth/callback',
        skipBrowserRedirect: true,
      },
    });

    if (error) {
      throw error;
    }

    if (data.url) {
      await shell.openExternal(data.url);
    }
  }

  async handleOAuthCallback(code: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('handleOAuthCallback')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (error) {
      return { success: false, error: error.message };
    }

    if (data.user) {
      // Ensure profile exists
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .single();

      if (!profile) {
        const provider = typeof data.user.app_metadata?.provider === 'string'
          ? data.user.app_metadata.provider
          : 'oauth';
        const nickname = readStringProperty(data.user.user_metadata, 'full_name');
        const avatarUrl = readStringProperty(data.user.user_metadata, 'avatar_url');
        // 同上：username 归 handle_new_user() 管，这里只补触发器没覆盖到的字段
        await supabase.from('profiles').insert({
          id: data.user.id,
          nickname,
          avatar_url: avatarUrl,
          quick_login_token: crypto.randomBytes(32).toString('hex'),
          signup_source: provider,
          last_active_at: new Date().toISOString(),
        });
      } else {
        await this.touchUserLastActive(data.user.id);
      }

      this.currentUser = await this.fetchUserProfile(data.user);
      this.sessionTrustState = 'verified';
      this.cacheUser(this.currentUser); // 缓存用户信息
      return { success: true, user: this.currentUser };
    }

    return { success: false, error: 'Unknown error' };
  }

  async signInWithQuickToken(token: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('signInWithQuickToken')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();

    // Find user by quick login token
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('id')
      .eq('quick_login_token', token)
      .single();

    if (profileError || !profile) {
      return { success: false, error: '无效的快捷登录 Token' };
    }

    // Get user email from auth.users (via admin API or stored in profile)
    // Note: This requires storing email in profiles or using admin API
    // For now, we'll return an error indicating this feature needs server-side support
    return {
      success: false,
      error: '快捷登录需要服务端支持，请使用邮箱密码登录',
    };
  }

  async signOut(): Promise<void> {
    this.explicitSignOutRequestedAt = Date.now();
    logger.info(' Explicit sign-out requested');
    try {
      if (isSupabaseInitialized()) {
        await getSupabase().auth.signOut({ scope: 'local' });
      }
    } finally {
      const storage = getSecureStorage();
      await storage.clearSessionFromKeychain(); // Also clear from Keychain
      storage.clearAuthData();
      this.currentUser = null;
      this.sessionTrustState = 'none';
      this.sessionExpired = false; // 主动登出不是"过期"，不弹重连提示
      this.notifyAuthChange(null);
    }
  }

  getCurrentUser(): AuthUser | null {
    return devFaultOverrideCurrentUser(this.currentUser);
  }

  hasVerifiedSession(): boolean {
    return this.currentUser !== null && this.sessionTrustState === 'verified';
  }

  getSessionTrustState(): SessionTrustState {
    return this.sessionTrustState;
  }

  private async touchUserLastActive(userId: string): Promise<void> {
    if (!isSupabaseInitialized()) return;
    try {
      await getSupabase()
        .from('profiles')
        .update({ last_active_at: new Date().toISOString() })
        .eq('id', userId);
    } catch (error) {
      logger.debug('Failed to update last active timestamp:', error);
    }
  }

  // Clear current user without calling Supabase signOut (used when clearing cache)
  clearCurrentUser(): void {
    this.currentUser = null;
    this.sessionTrustState = 'none';
    this.notifyAuthChange(null);
  }

  async updateProfile(updates: Partial<AuthUser>): Promise<AuthResult> {
    if (!this.currentUser) {
      return { success: false, error: '未登录' };
    }

    if (!this.ensureSupabaseReady('updateProfile')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();
    const { error } = await supabase
      .from('profiles')
      .update({
        nickname: updates.nickname,
        avatar_url: updates.avatarUrl,
      })
      .eq('id', this.currentUser.id);

    if (error) {
      return { success: false, error: error.message };
    }

    this.currentUser = { ...this.currentUser, ...updates };
    this.notifyAuthChange(this.currentUser);
    return { success: true, user: this.currentUser };
  }

  async generateQuickLoginToken(): Promise<string | null> {
    if (!this.currentUser) {
      return null;
    }

    if (!this.ensureSupabaseReady('generateQuickLoginToken')) {
      return null;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const supabase = getSupabase();

    const { error } = await supabase
      .from('profiles')
      .update({ quick_login_token: token })
      .eq('id', this.currentUser.id);

    if (error) {
      logger.error('Failed to generate quick login token:', error);
      return null;
    }

    return token;
  }

  /**
   * 发送密码重置邮件
   */
  async resetPassword(email: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('resetPassword')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: 'code-agent://auth/reset-callback',
    });

    if (error) {
      logger.error('Failed to send password reset email:', error);
      if (isAuthRateLimitError(error)) {
        return { success: false, error: AUTH_RESET_RATE_LIMITED_ERROR };
      }
      return { success: false, error: error.message };
    }

    logger.info('Password reset email sent to:', email);
    return { success: true };
  }

  async verifyResetCode(email: string, code: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('verifyResetCode')) {
      return this.authBackendUnavailable();
    }
    const token = code.replace(/\s+/g, '');
    if (!token) return { success: false, error: AUTH_RESET_CODE_INVALID_ERROR };
    const supabase = getSupabase();
    const { data, error } = await supabase.auth.verifyOtp({ email: email.trim(), token, type: 'recovery' });
    if (error) {
      logger.error('Failed to verify password reset code:', error);
      if (isAuthRateLimitError(error)) return { success: false, error: AUTH_RESET_RATE_LIMITED_ERROR };
      const errCode = readStringProperty(error, 'code');
      const hasNetworkCause = errCode !== 'otp_expired'
        && (isAuthRetryableFetchError(error) || RESET_NETWORK_ERROR_RE.test(error.message || ''));
      return { success: false, error: hasNetworkCause ? (error.message || 'AUTH_REQUEST_FAILED') : AUTH_RESET_CODE_INVALID_ERROR };
    }
    if (data?.user) {
      this.currentUser = await this.fetchUserProfile(data.user);
      this.sessionTrustState = 'verified';
      this.cacheUser(this.currentUser);
      logger.info('Password reset code verified');
      return { success: true, user: this.currentUser };
    }
    return { success: false, error: AUTH_RESET_CODE_INVALID_ERROR };
  }

  /**
   * 更新密码（用户点击重置链接后调用）
   */
  async updatePassword(newPassword: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('updatePassword')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();
    const { error } = await supabase.auth.updateUser({
      password: newPassword,
    });

    if (error) {
      logger.error('Failed to update password:', error);
      return { success: false, error: error.message };
    }

    logger.info('Password updated successfully');
    return { success: true };
  }

  /**
   * 处理密码重置回调（从 deep link 调用）
   * Supabase 的重置链接会带有 access_token 和 refresh_token
   */
  async handlePasswordResetCallback(accessToken: string, refreshToken: string): Promise<AuthResult> {
    if (!this.ensureSupabaseReady('handlePasswordResetCallback')) {
      return this.authBackendUnavailable();
    }

    const supabase = getSupabase();

    // 使用 tokens 设置 session
    const { data, error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });

    if (error) {
      logger.error('Failed to set session from reset callback:', error);
      return { success: false, error: error.message };
    }

    if (data.user) {
      this.currentUser = await this.fetchUserProfile(data.user);
      this.sessionTrustState = 'verified';
      this.cacheUser(this.currentUser);
      logger.info('Session set from password reset callback');
      return { success: true, user: this.currentUser };
    }

    return { success: false, error: 'Failed to get user from session' };
  }

  private async fetchUserProfile(user: SupabaseUser): Promise<AuthUser> {
    logger.info(' fetchUserProfile started for:', user.id);
    if (!isSupabaseInitialized()) {
      logger.info(' Supabase not initialized, returning basic user');
      return {
        id: user.id,
        email: user.email || '',
      };
    }

    const supabase = getSupabase();

    // Add timeout to prevent hanging
    try {
      logger.info(' Fetching profile from database...');
      // withTimeout 自动清理 timer；Supabase Builder 是 thenable，用 Promise.resolve 转 Promise
      const { data: profileRaw } = await withTimeout(
        Promise.resolve(supabase.from('profiles').select('*').eq('id', user.id).single()),
        5000,
        'Profile fetch timeout',
      ) as { data: unknown };
      logger.info(' Profile fetched:', profileRaw ? 'found' : 'not found');

      const profile = profileRaw as ProfileRow | null;

      return {
        id: user.id,
        email: user.email || '',
        username: profile?.username || undefined,
        nickname: profile?.nickname || undefined,
        avatarUrl: profile?.avatar_url || undefined,
        isAdmin: profile?.is_admin || false,
      };
    } catch (error) {
      const memCached = this.currentUser;
      if (memCached?.id === user.id) {
        logger.debug(' Profile fetch failed; preserving in-memory profile');
        return memCached;
      }
      const diskCached = this.loadCachedUser();
      if (diskCached?.id === user.id) {
        logger.debug(' Profile fetch failed; preserving disk-cached profile');
        return diskCached;
      }
      logger.warn(' Failed to fetch profile, using basic user:', error);
      return {
        id: user.id,
        email: user.email || '',
      };
    }
  }
}

// Singleton
let authServiceInstance: AuthService | null = null;

export function getAuthService(): AuthService {
  if (!authServiceInstance) {
    authServiceInstance = new AuthService();
  }
  return authServiceInstance;
}

// 云端 run 账本（ADR-087）的账户事实源：本模块装载即注册。账本不能反向静态
// import 这里——那会把 core barrel 的 import 期副作用拉进账本消费方的导入图
// （见 cloudRunLedger.ts 头注释）；没注册时账本一律拒绝创建 run。
bindCloudRunAccountSource(getAuthService());

export type { AuthService };
