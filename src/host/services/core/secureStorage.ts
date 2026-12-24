// ============================================================================
// Secure Storage Service
// Encrypted storage for sensitive data like tokens
// Uses Electron safeStorage for OS-level encryption
// ============================================================================

import crypto from 'crypto';
import { app } from '../../platform';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getUserConfigDir } from '../../config/configPaths';
import { devSlotFromBundleId } from '../../../shared/devSlot';
import type { SavedCredentialsSummary } from '../../../shared/ipc/schemas/auth';
import { loadKeytar } from './keytarAdapter';
import { getFreshUserChannelName } from './freshUserChannel';
import { warnSessionStorageTrace } from '../auth/sessionStorageTrace';

// 降级后 Keychain 功能不可用，但本槽的加密 secure store 仍可用。
const keytar = loadKeytar();

import { createLogger } from '../infra/logger';
import {
  registerGlobalSecretTaint,
  removeGlobalSecretTaint,
  replaceGlobalSecretTaints,
} from '../../security/secretTaintRegistry';

const logger = createLogger('SecureStorage');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Keychain constants for persistent storage (survives app reinstall)
const KEYCHAIN_SERVICE = 'code-agent';
const KEYCHAIN_ACCOUNT_SESSION = 'supabase-session';
const KEYCHAIN_ACCOUNT_SETTINGS = 'user-settings';
let loggedSessionRead = false;

function getKeychainSessionAccount(bundleId = process.env.CODE_AGENT_BUNDLE_ID): string {
  const normalizedBundleId = bundleId?.trim();
  const freshUserName = getFreshUserChannelName();
  if (freshUserName && normalizedBundleId) {
    return `${KEYCHAIN_ACCOUNT_SESSION}:${normalizedBundleId}:fresh-${freshUserName}`;
  }
  return devSlotFromBundleId(normalizedBundleId) !== null
    ? `${KEYCHAIN_ACCOUNT_SESSION}:${normalizedBundleId}`
    : KEYCHAIN_ACCOUNT_SESSION;
}

// 桌面 Web 后端此前因 CLI guard 完全不加载 keytar，因而从未读写全局 settings
// account。启用 session Keychain 后继续保持这一边界，避免启动时触碰历史的全局
// user-settings 条目；本单只恢复并分格登录 session。
function canUseSettingsKeychain(): boolean {
  return !process.env.CODE_AGENT_CLI_MODE && process.env.CODE_AGENT_WEB_MODE !== 'true';
}

// Storage keys use dot notation by design (e.g., 'supabase.session')
 
interface SecureStorageData {
  // Auth tokens
  'supabase.access_token'?: string;
  'supabase.refresh_token'?: string;
  'supabase.session'?: string;
  // Device info
  'device.id'?: string;
  'device.name'?: string;
  // Quick login
  'auth.quick_token'?: string;
  // User info cache
  'auth.user'?: string;
  'auth.dataDirHash'?: string;
  // Saved login credentials (remember password)
  'auth.saved_email'?: string;
  'auth.saved_password'?: string;
  'auth.remember_enabled'?: string;
  // Developer settings (persisted across data clears)
  'settings.devModeAutoApprove'?: string;
  // API Keys - now stored encrypted via safeStorage
  'apikey.deepseek'?: string;
  'apikey.claude'?: string;
  'apikey.openai'?: string;
  'apikey.groq'?: string;
  'apikey.zhipu'?: string;
  'apikey.qwen'?: string;
  'apikey.moonshot'?: string;
  'apikey.perplexity'?: string;
  'apikey.openrouter'?: string;
  // Service API Keys (non-model)
  'apikey.brave'?: string;
  'apikey.github'?: string;
  'apikey.langfuse_public'?: string;
  'apikey.langfuse_secret'?: string;
  // Service base URLs (non-secret, but kept with managed service metadata)
  'serviceBaseUrl.openai'?: string;
  [key: `serviceBaseUrl.${string}`]: string | undefined;
  // Integration configs (stored as JSON strings)
  'integration.jira'?: string;
  // Allow arbitrary integration keys
  [key: `integration.${string}`]: string | undefined;
  // MCP OAuth credentials, isolated per server identity.
  [key: `mcp-oauth:${string}`]: string | undefined;
  // SaaS connector OAuth credentials, isolated per connected account.
  [key: `connector-oauth:${string}`]: string | undefined;
}

/**
 * File-stored encryption key (`~/.code-agent/.secure-key`).
 *
 * 2026-04-15 修复：原实现从 hostname+userDataPath 派生 key，看似稳定但 bundled
 * webServer 下 `app.getPath('userData')` 可能 resolve 不同值，导致 decrypt 失败；
 * 配合 `clearInvalidConfig: true` 就是每次重装/重启都静默清空 session 的地狱组合。
 *
 * 新方案：首次运行随机生成 32 字节，写入用户数据目录的 .secure-key 文件，之后
 * 永久复用。文件权限 0o600（仅用户可读）。重装 app 不会动用户数据目录 → 彻底稳定。
 */
function loadPersistentEncryptionKey(): string {
  const dataDir = resolveStoreBaseDir();
  const keyFile = path.join(dataDir, '.secure-key');

  try {
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile, 'utf-8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
  } catch (err) {
    logger.warn('Failed to read persistent secure-key file, regenerating', { err });
  }

  // 首次运行（或文件损坏）: 生成新 key 并落盘
  fs.mkdirSync(dataDir, { recursive: true });
  const fresh = crypto.randomBytes(32).toString('hex'); // 64 hex chars
  fs.writeFileSync(keyFile, fresh, { encoding: 'utf-8', mode: 0o600 });
  logger.info('Generated fresh persistent encryption key', { keyFile });
  return fresh;
}

/**
 * Legacy hostname-based key — 仅用于从旧格式迁移已有的 secure-storage.json。
 * 新写入永远使用 loadPersistentEncryptionKey()。
 */
function deriveLegacyEncryptionKey(): string {
  const userDataPath = (() => {
    try {
      return app?.getPath?.('userData') || '';
    } catch {
      return os.homedir();
    }
  })();
  const machineId = `${os.hostname()}-${os.userInfo().username}-${userDataPath}`;
  return crypto.createHash('sha256').update(machineId).digest('hex').slice(0, 32);
}

interface LocalEncryptedStoreOptions {
  name: string;
  encryptionKey: string;
  /**
   * 存储文件所在目录。缺省 = 本进程自己的数据目录（resolveStoreBaseDir）。
   * 只有 dev 槽首启动导入生产模型凭据时才显式传别的目录（只读，见 readModelCredentialsFromDataDir）。
   */
  baseDir?: string;
  /**
   * Legacy 密钥（可选）。用于从旧的派生 key 平滑迁移：
   * 如果用新 key decrypt 失败，会回退用 legacy key 再试；成功后用新 key 重写文件。
   * 永远不会因 decrypt 失败而清空文件。
   */
  legacyEncryptionKey?: string;
}

interface EncryptedStorePayload {
  iv: string;
  tag: string;
  data: string;
}

function resolveStoreBaseDir(): string {
  try {
    const userDataPath = app?.getPath?.('userData');
    if (userDataPath) return userDataPath;
  } catch {
    // Electron app path is unavailable in CLI mode.
  }

  const dataDir = process.env.CODE_AGENT_DATA_DIR || getUserConfigDir();
  fs.mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

class LocalEncryptedStore<T extends object> {
  private filePath: string;
  private key: Buffer;
  private legacyKey: Buffer | null;
  private data: Partial<T>;

  constructor(options: LocalEncryptedStoreOptions) {
    this.filePath = path.join(options.baseDir ?? resolveStoreBaseDir(), `${options.name}.json`);
    this.key = crypto.createHash('sha256').update(options.encryptionKey).digest();
    this.legacyKey = options.legacyEncryptionKey
      ? crypto.createHash('sha256').update(options.legacyEncryptionKey).digest()
      : null;
    this.data = this.load();
  }

  get<K extends keyof T>(key: K): T[K] | undefined {
    return this.data[key] as T[K] | undefined;
  }

  set<K extends keyof T>(key: K, value: T[K]): void {
    this.data[key] = value;
    this.save();
  }

  delete<K extends keyof T>(key: K): void {
    delete this.data[key];
    this.save();
  }

  has<K extends keyof T>(key: K): boolean {
    return this.data[key] !== undefined;
  }

  keys(): string[] {
    return Object.keys(this.data);
  }

  private load(): Partial<T> {
    if (!fs.existsSync(this.filePath)) {
      return {};
    }

    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8').trim();
    } catch (error) {
      logger.warn('Failed to read secure storage file', { error });
      return {};
    }
    if (!raw) return {};

    // 优先用新 key
    try {
      const decrypted = this.decryptWith(raw, this.key);
      return JSON.parse(decrypted) as Partial<T>;
    } catch (primaryErr) {
      // Fallback: 从旧派生 key 迁移
      if (this.legacyKey) {
        try {
          const decrypted = this.decryptWith(raw, this.legacyKey);
          const parsed = JSON.parse(decrypted) as Partial<T>;
          logger.info('Decrypted secure storage with legacy key, re-encrypting with new key');
          // 立即用新 key 重写，下次就走主路径
          this.data = parsed;
          this.save();
          return parsed;
        } catch (legacyErr) {
          logger.warn('Both new and legacy keys failed to decrypt secure storage — file will NOT be wiped', {
            primaryErr: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
            legacyErr: legacyErr instanceof Error ? legacyErr.message : String(legacyErr),
          });
        }
      } else {
        logger.warn('Failed to decrypt secure storage and no legacy key available — file will NOT be wiped', {
          error: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        });
      }
      // 关键：decrypt 失败时返回空 Partial，但绝不覆盖磁盘上的文件
      // 这样下次启动还能再试一次，用户数据不会静默丢失
      return {};
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const encrypted = this.encrypt(JSON.stringify(this.data));
    fs.writeFileSync(this.filePath, encrypted, { encoding: 'utf-8', mode: 0o600 });
  }

  private encrypt(value: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    const payload: EncryptedStorePayload = {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: data.toString('base64'),
    };

    return JSON.stringify(payload);
  }

  private decryptWith(value: string, key: Buffer): string {
    const payload = JSON.parse(value) as EncryptedStorePayload;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.data, 'base64')),
      decipher.final(),
    ]);

    return decrypted.toString('utf-8');
  }
}

const SECURE_STORAGE_SECRET_KEY_SET = new Set([
  'supabase.access_token',
  'supabase.refresh_token',
  'auth.quick_token',
  'auth.saved_password',
]);
const OAUTH_TOKEN_FIELDS = new Set(['access_token', 'refresh_token', 'id_token']);
const OAUTH_CLIENT_INFO_FIELDS = new Set(['client_secret', 'registration_access_token']);
const SUPABASE_SESSION_FIELDS = new Set(['access_token', 'refresh_token', 'provider_token', 'provider_refresh_token']);
const INTEGRATION_SECRET_FIELDS = new Set([
  'apiToken', 'api_token', 'apiKey', 'api_key',
  'accessToken', 'access_token', 'refreshToken', 'refresh_token',
  'clientSecret', 'client_secret', 'appSecret', 'app_secret',
  'botToken', 'bot_token', 'secret', 'password', 'passwd',
  'token', 'cookie', 'privateKey', 'private_key',
]);

function collectAllowlistedJsonSecrets(
  value: unknown,
  allowedFields: ReadonlySet<string>,
  out: string[],
  key?: string,
  depth = 0,
): void {
  if (depth > 6 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (key && allowedFields.has(key) && value.trim().length >= 8) {
      out.push(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllowlistedJsonSecrets(item, allowedFields, out, key, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      collectAllowlistedJsonSecrets(childValue, allowedFields, out, childKey, depth + 1);
    }
  }
}

export function collectSecureStorageTaintSecrets(key: string, value: string | undefined): string[] {
  if (!value) return [];
  if (key.startsWith('apikey.') && !key.endsWith('_public')) {
    return [value];
  }
  if (SECURE_STORAGE_SECRET_KEY_SET.has(key)) {
    return [value];
  }
  const isOAuthKey = key.startsWith('mcp-oauth:') || key.startsWith('connector-oauth:');
  if (isOAuthKey) {
    // Only explicit credential entries may enter the global taint registry.
    // Public metadata (:issuer, :discovery, :descriptor) must never be tainted.
    if (key.endsWith(':client-secret') || key.endsWith(':code-verifier')) {
      return [value];
    }
    const allowedFields = key.endsWith(':tokens')
      ? OAUTH_TOKEN_FIELDS
      : key.endsWith(':client-info')
        ? OAUTH_CLIENT_INFO_FIELDS
        : null;
    if (!allowedFields) return [];
    const secrets: string[] = [];
    try {
      collectAllowlistedJsonSecrets(JSON.parse(value), allowedFields, secrets);
    } catch {
      return [];
    }
    return secrets;
  }
  const allowedFields = key === 'supabase.session'
    ? SUPABASE_SESSION_FIELDS
    : key.startsWith('integration.')
      ? INTEGRATION_SECRET_FIELDS
      : null;
  if (!allowedFields) return [];
  const secrets: string[] = [];
  try {
    collectAllowlistedJsonSecrets(JSON.parse(value), allowedFields, secrets);
  } catch {
    return [];
  }
  return secrets;
}

function syncSecureStorageKeyToTaint(key: string, value: string | undefined): void {
  const sourceKey = `secure-storage:${key}`;
  const secrets = collectSecureStorageTaintSecrets(key, value);
  if (secrets.length === 0) {
    removeGlobalSecretTaint(sourceKey);
    return;
  }
  if (secrets.length === 1) {
    registerGlobalSecretTaint(sourceKey, secrets[0]);
    return;
  }
  replaceGlobalSecretTaints(sourceKey, secrets);
}

class SecureStorageService {
  private store: LocalEncryptedStore<SecureStorageData>;
  private encryptionKey: string;

  constructor() {
    // 新方案：从 ~/.code-agent/.secure-key 读取持久化 key（首次运行自动生成）
    this.encryptionKey = loadPersistentEncryptionKey();

    this.store = new LocalEncryptedStore<SecureStorageData>({
      name: 'secure-storage',
      encryptionKey: this.encryptionKey,
      // legacyKey：用旧的 hostname 派生方案，把历史加密文件平滑迁移到新 key
      legacyEncryptionKey: deriveLegacyEncryptionKey(),
    });
    for (const key of this.store.keys()) {
      syncSecureStorageKeyToTaint(key, this.store.get(key as keyof SecureStorageData));
    }
  }

  // Get value
  get(key: keyof SecureStorageData): string | undefined {
    return this.store.get(key);
  }

  // Set value
  set(key: keyof SecureStorageData, value: string): void {
    this.store.set(key, value);
    syncSecureStorageKeyToTaint(String(key), value);
  }

  // Delete value
  delete(key: keyof SecureStorageData): void {
    this.store.delete(key);
    syncSecureStorageKeyToTaint(String(key), undefined);
  }

  // Check if key exists
  has(key: keyof SecureStorageData): boolean {
    return this.store.has(key);
  }

  // Clear all auth data (for logout)
  // Note: Does NOT clear saved credentials (remember password)
  clearAuthData(): void {
    for (const key of [
      'supabase.access_token',
      'supabase.refresh_token',
      'supabase.session',
      'auth.quick_token',
      'auth.user',
      'auth.dataDirHash',
    ] as const) {
      this.store.delete(key);
      syncSecureStorageKeyToTaint(key, undefined);
    }
  }

  /**
   * 是否留有「曾经登录过」的其他痕迹（auth.user 之外）：历史 session 键、
   * 记住密码的凭据、快捷登录 token。authService 用它判断 “auth.user 缺失”
   * 是登录态丢失还是这台机器从未登录过（后者不值得告警，否则每次全新安装
   * 的冷启动都会误报）。
   */
  hasAnyPastLoginTrace(): boolean {
    return this.store.keys().some((key) =>
      key === 'supabase.session'
      || key === 'supabase.access_token'
      || key === 'supabase.refresh_token'
      || key === 'auth.quick_token'
      || key === 'auth.saved_email'
      || key === 'auth.remember_enabled'
      || (key.startsWith('sb-') && key.endsWith('-auth-token')),
    );
  }

  // ========== Saved Login Credentials (Remember Password) ==========

  /**
   * Save login credentials for quick re-login
   * @param email User's email
   * @param password User's password (will be encrypted)
   */
  saveLoginCredentials(email: string, password: string): void {
    this.store.set('auth.saved_email', email);
    this.store.set('auth.saved_password', password);
    this.store.set('auth.remember_enabled', 'true');
    logger.info(' Saved login credentials for:', email);
  }

  /**
   * Get a summary of the saved login credentials: the email and a flag, never the password.
   * The store lives in the instance data dir and every client holding the page token can
   * reach this read (FB-3585), so the password must not leave the host.
   * @returns { email, hasSavedPassword: true } or null if not saved
   */
  getSavedCredentials(): SavedCredentialsSummary | null {
    const saved = this.readSavedLogin();
    return saved ? { email: saved.email, hasSavedPassword: true } : null;
  }

  /**
   * Host-only lookup for "sign in with the saved password": returns the stored password
   * only when `email` equals the saved email exactly, otherwise null.
   */
  getSavedPasswordFor(email: string): string | null {
    const saved = this.readSavedLogin();
    return saved?.email === email ? saved.password : null;
  }

  private readSavedLogin(): { email: string; password: string } | null {
    if (this.store.get('auth.remember_enabled') !== 'true') return null;
    const email = this.store.get('auth.saved_email');
    const password = this.store.get('auth.saved_password');
    return email && password ? { email, password } : null;
  }

  /**
   * Clear saved login credentials
   */
  clearSavedCredentials(): void {
    this.store.delete('auth.saved_email');
    this.store.delete('auth.saved_password');
    this.store.delete('auth.remember_enabled');
    syncSecureStorageKeyToTaint('auth.saved_password', undefined);
    logger.info(' Cleared saved login credentials');
  }

  /**
   * Check if remember password is enabled
   */
  isRememberEnabled(): boolean {
    return this.store.get('auth.remember_enabled') === 'true';
  }

  // ========== API Key Management (Keychain + safeStorage) ==========

  // API key cache to avoid frequent Keychain access
  private apiKeyCache: Map<string, string> = new Map();

  /**
   * Set API key for a provider
   * Stores in both Keychain (persistent) and local cache
   */
  setApiKey(provider: string, apiKey: string): void {
    // Update cache immediately
    this.apiKeyCache.set(provider, apiKey);

    // Persist to the per-data-dir encrypted store (single source of truth on restart).
    const key = `apikey.${provider}` as keyof SecureStorageData;
    this.store.set(key, apiKey);
    syncSecureStorageKeyToTaint(String(key), apiKey);
  }

  /**
   * Get API key for a provider
   * Checks cache first, then Keychain, then electron-store
   */
  getApiKey(provider: string): string | undefined {
    // Check cache first
    const cached = this.apiKeyCache.get(provider);
    if (cached) return cached;

    // Check electron-store (backup)
    const key = `apikey.${provider}` as keyof SecureStorageData;
    const stored = this.store.get(key);
    if (stored) {
      this.apiKeyCache.set(provider, stored);
      return stored;
    }

    return undefined;
  }

  /**
   * Delete API key for a provider
   */
  deleteApiKey(provider: string): void {
    this.apiKeyCache.delete(provider);

    const key = `apikey.${provider}` as keyof SecureStorageData;
    this.store.delete(key);
    syncSecureStorageKeyToTaint(String(key), undefined);
  }

  /**
   * Check if API key exists for a provider
   */
  hasApiKey(provider: string): boolean {
    return this.apiKeyCache.has(provider) || this.store.has(`apikey.${provider}` as keyof SecureStorageData);
  }

  /**
   * Get all stored API key providers
   */
  getStoredApiKeyProviders(): string[] {
    const providers: string[] = [];
    // Model providers + service API keys
    const allKeys = [
      // Model providers
      'deepseek', 'claude', 'openai', 'groq', 'zhipu', 'qwen', 'moonshot', 'perplexity', 'openrouter',
      // Service API keys
      'brave', 'github', 'langfuse_public', 'langfuse_secret',
    ];
    for (const provider of allKeys) {
      if (this.hasApiKey(provider)) {
        providers.push(provider);
      }
    }
    return providers;
  }

  // API keys 不再镜像到全局 Keychain：真持久化是按数据目录隔离的加密库（this.store）。
  // 全局 Keychain 会破坏 dev/prod 数据目录隔离，且整包覆盖写入存在 last-writer 串档问题，
  // 而读取（旧 loadApiKeysFromKeychain）从未接入——故整条 API key Keychain 路径已移除。
  // 注意：session / 用户设置仍走 Keychain（见下方 saveSessionToKeychain / getSettingsFromKeychain）。

  // Get or generate device ID
  getDeviceId(): string {
    let deviceId = this.store.get('device.id');
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      this.store.set('device.id', deviceId);
    }
    return deviceId;
  }

  // Get or generate device name
  getDeviceName(): string {
    let deviceName = this.store.get('device.name');
    if (!deviceName) {
      deviceName = `${os.hostname()} (${os.platform()})`;
      this.store.set('device.name', deviceName);
    }
    return deviceName;
  }

  /** Read only: auth-js removes both stores on non-retryable refresh failures. */
  async hasStoredSupabaseSession(): Promise<boolean> {
    const local = this.store.keys().some((key) =>
      key.startsWith('sb-') && key.endsWith('-auth-token') && Boolean(this.store.get(key as keyof SecureStorageData)),
    );
    return local || Boolean(await this.getSessionFromKeychain({ forSessionRead: true }));
  }

  // For Supabase auth storage adapter
  async getItem(key: string): Promise<string | null> {
    const value = this.store.get(key as keyof SecureStorageData);
    return value ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key as keyof SecureStorageData, value);
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key as keyof SecureStorageData);
  }

  // ========== Keychain Methods (for persistent auth across reinstalls) ==========

  // Save session to Keychain (survives app reinstall)
  async saveSessionToKeychain(session: string): Promise<void> {
    if (!keytar) return;
    try {
      await keytar.setPassword(KEYCHAIN_SERVICE, getKeychainSessionAccount(), session);
    } catch (e) {
      logger.error('Failed to save session to Keychain:', e);
    }
  }

  // Get session from Keychain
  async getSessionFromKeychain(opts?: { forSessionRead?: boolean }): Promise<string | null> {
    if (!keytar) {
      // keytar 不可用是本机已知降级（见 keytarAdapter），但读取路径必须留下可分辨的
      // 痕迹——否则“模块缺失 / 无条目 / 读取失败”在日志里长得一样（FB 03）。
      warnSessionStorageTrace('keychain_module_unavailable', 'Supabase session Keychain unavailable');
      return null;
    }
    try {
      const account = getKeychainSessionAccount();
      if (!loggedSessionRead) {
        loggedSessionRead = true;
        logger.info('First session Keychain read', {
          account,
          pid: process.pid,
          bundleIdSet: Boolean(process.env.CODE_AGENT_BUNDLE_ID?.trim()),
        });
      }
      const value = await keytar.getPassword(KEYCHAIN_SERVICE, account);
      if (value === null && opts?.forSessionRead) {
        // session 读每进程会走很多次：条目缺失只告警一次
        warnSessionStorageTrace('keychain_entry_missing', 'Supabase session Keychain entry missing on read');
      }
      return value;
    } catch (e) {
      logger.error('Failed to get session from Keychain:', { reason: 'keychain_read_error', error: e });
      return null;
    }
  }

  // Clear session from Keychain (called when clearing cache)
  async clearSessionFromKeychain(): Promise<void> {
    if (!keytar) return;
    try {
      await keytar.deletePassword(KEYCHAIN_SERVICE, getKeychainSessionAccount());
    } catch (e) {
      logger.error('Failed to clear session from Keychain:', e);
    }
  }

  // ========== User Settings Keychain Methods (persist across reinstalls) ==========

  // Save user settings to Keychain
  async saveSettingsToKeychain(settings: Record<string, unknown>): Promise<void> {
    if (!keytar || !canUseSettingsKeychain()) return;
    try {
      await keytar.setPassword(
        KEYCHAIN_SERVICE,
        KEYCHAIN_ACCOUNT_SETTINGS,
        JSON.stringify(settings)
      );
    } catch (e) {
      logger.error('Failed to save settings to Keychain:', e);
    }
  }

  // Get user settings from Keychain
  async getSettingsFromKeychain(): Promise<Record<string, unknown> | null> {
    if (!keytar || !canUseSettingsKeychain()) return null;
    try {
      const settingsJson = await keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_SETTINGS);
      if (settingsJson) {
        return parseJsonRecord(settingsJson);
      }
      return null;
    } catch (e) {
      logger.error('Failed to get settings from Keychain:', e);
      return null;
    }
  }

  // Clear settings from Keychain (called when clearing cache)
  async clearSettingsFromKeychain(): Promise<void> {
    if (!keytar || !canUseSettingsKeychain()) return;
    try {
      await keytar.deletePassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_SETTINGS);
    } catch (e) {
      logger.error('Failed to clear settings from Keychain:', e);
    }
  }
}

// Singleton
let secureStorageInstance: SecureStorageService | null = null;

/**
 * 只读地从**另一个**数据目录的 secure store 里取出模型凭据（`apikey.*` / `serviceBaseUrl.*`）。
 *
 * 唯一消费方是 dev 槽首启动的一次性导入（devSlotSeed.ts）。刻意只回这两类前缀：
 * 生产库里还躺着 `auth.*` / `supabase.session` / `settings.devModeAutoApprove` /
 * `mcp-oauth:*`，那些是会话与**审批策略**，按 U-1238 立的口径必须按数据目录隔离，
 * 一律不许跨槽流动（整文件拷贝 `.secure-key` + `secure-storage.json` 就会把它们一起带走，
 * 所以这里走选择性解密而不是拷文件）。
 *
 * 不传 legacyEncryptionKey：legacy 回退路径会**写回**源文件，而源是生产目录，只读操作不许写它。
 * 代价是极老的 legacy 加密文件读不出来 → 返回空对象（调用方照常继续，只是没导入到 key）。
 */
export function readModelCredentialsFromDataDir(dataDir: string): Record<string, string> {
  const keyFile = path.join(dataDir, '.secure-key');
  let encryptionKey: string;
  try {
    encryptionKey = fs.readFileSync(keyFile, 'utf-8').trim();
  } catch {
    return {};
  }
  if (encryptionKey.length < 32) return {};

  const store = new LocalEncryptedStore<SecureStorageData>({
    name: 'secure-storage',
    encryptionKey,
    baseDir: dataDir,
  });
  const out: Record<string, string> = {};
  for (const key of store.keys()) {
    if (!key.startsWith('apikey.') && !key.startsWith('serviceBaseUrl.')) continue;
    const value = store.get(key as keyof SecureStorageData);
    if (typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

export function getSecureStorage(): SecureStorageService {
  if (!secureStorageInstance) {
    secureStorageInstance = new SecureStorageService();
  }
  return secureStorageInstance;
}

export type { SecureStorageService };
