// ============================================================================
// Supabase Service
// Singleton client for Supabase backend
// ============================================================================

import {
  createClient,
  SupabaseClient,
  User,
  Session,
  type RealtimeClientOptions,
} from '@supabase/supabase-js';
import WebSocket from 'ws';
import { getSecureStorage } from '../core';
import { warnSessionStorageTrace } from '../auth/sessionStorageTrace';
import { createLogger } from './logger';
import { isNeoLoopback, isNeoProduction } from '../../../shared/constants/network';
import { DEFAULT_SUPABASE_ANON_KEY, DEFAULT_SUPABASE_URL } from '../../../shared/constants';
import { createSupabaseFetch, supabaseAuthUrl } from './supabaseFetch';

const logger = createLogger('SupabaseService');
const realtimeTransport = WebSocket as unknown as NonNullable<RealtimeClientOptions['transport']>;

type SharedProviderFields = {
  id: string;
  display_name: string;
  base_url: string;
  protocol: 'openai' | 'claude';
  billing_mode: 'unknown' | 'payg' | 'plan' | 'free';
  models: Array<{ id: string; label?: string }>;
  required_capability: string | null;
  api_key_env: string;
  enabled: boolean;
};

// Database types for type-safe queries
export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          username: string | null;
          nickname: string | null;
          avatar_url: string | null;
          quick_login_token: string | null;
          last_sync_at: string | null;
          is_admin: boolean;
          status: 'active' | 'suspended' | 'deleted';
          signup_source: string | null;
          invite_code: string | null;
          last_active_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          username?: string | null;
          nickname?: string | null;
          avatar_url?: string | null;
          quick_login_token?: string | null;
          is_admin?: boolean;
          status?: 'active' | 'suspended' | 'deleted';
          signup_source?: string | null;
          invite_code?: string | null;
          last_active_at?: string | null;
        };
        Update: {
          username?: string | null;
          nickname?: string | null;
          avatar_url?: string | null;
          quick_login_token?: string | null;
          last_sync_at?: string | null;
          is_admin?: boolean;
          status?: 'active' | 'suspended' | 'deleted';
          signup_source?: string | null;
          invite_code?: string | null;
          last_active_at?: string | null;
        };
        Relationships: [];
      };
      control_plane_entitlements: {
        Row: {
          user_id: string;
          status: 'active' | 'trial' | 'expired' | 'revoked';
          plan: string;
          capabilities: string[];
          expires_at: string | null;
          reason: string | null;
          created_at: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          user_id: string;
          status?: 'active' | 'trial' | 'expired' | 'revoked';
          plan?: string;
          capabilities?: string[];
          expires_at?: string | null;
          reason?: string | null;
          updated_by?: string | null;
        };
        Update: {
          status?: 'active' | 'trial' | 'expired' | 'revoked';
          plan?: string;
          capabilities?: string[];
          expires_at?: string | null;
          reason?: string | null;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      control_plane_shared_providers: {
        Row: SharedProviderFields & { updated_at: string };
        Insert: SharedProviderFields;
        Update: Partial<SharedProviderFields>;
        Relationships: [];
      };
      devices: {
        Row: {
          id: string;
          user_id: string;
          device_id: string;
          device_name: string | null;
          platform: string | null;
          sync_cursor: number;
          last_active_at: string;
          created_at: string;
        };
        Insert: {
          user_id: string;
          device_id: string;
          device_name?: string | null;
          platform?: string | null;
          last_active_at?: string;
        };
        Update: {
          device_name?: string | null;
          sync_cursor?: number;
          last_active_at?: string;
        };
        Relationships: [];
      };
      collab_projects: {
        Row: {
          id: string;
          owner_user_id: string;
          name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          owner_user_id: string;
          name: string;
          created_at?: string;
        };
        Update: {
          name?: string;
        };
        Relationships: [];
      };
      project_members: {
        Row: {
          project_id: string;
          user_id: string;
          role: 'owner' | 'member';
          display_name: string | null;
          avatar_url: string | null;
          joined_at: string;
        };
        Insert: {
          project_id: string;
          user_id: string;
          role: 'owner' | 'member';
          display_name?: string | null;
          avatar_url?: string | null;
          joined_at?: string;
        };
        Update: {
          role?: 'owner' | 'member';
          display_name?: string | null;
          avatar_url?: string | null;
        };
        Relationships: [];
      };
      project_invites: {
        Row: {
          code: string;
          project_id: string;
          created_by: string;
          expires_at: string;
          max_uses: number;
          used_count: number;
          revoked_at: string | null;
        };
        Insert: {
          code: string;
          project_id: string;
          created_by: string;
          expires_at: string;
          max_uses: number;
          used_count?: number;
          revoked_at?: string | null;
        };
        Update: {
          expires_at?: string;
          max_uses?: number;
          used_count?: number;
          revoked_at?: string | null;
        };
        Relationships: [];
      };
      collab_cards: {
        Row: {
          id: string;
          project_id: string;
          source_user_id: string;
          local_card_id: string;
          title: string;
          status: string;
          priority: string;
          due_at: string | null;
          requester_user_id: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          project_id: string;
          source_user_id: string;
          local_card_id: string;
          title: string;
          status: string;
          priority: string;
          due_at?: string | null;
          requester_user_id: string;
          updated_at: string;
        };
        Update: {
          title?: string;
          status?: string;
          priority?: string;
          due_at?: string | null;
          requester_user_id?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      sessions: {
        Row: {
          id: string;
          user_id: string;
          title: string;
          model_provider: string | null;
          model_name: string | null;
          working_directory: string | null;
          is_deleted: boolean;
          created_at: number;
          updated_at: number;
          source_device_id: string | null;
        };
        Insert: {
          id: string;
          user_id: string;
          title: string;
          model_provider?: string | null;
          model_name?: string | null;
          working_directory?: string | null;
          is_deleted?: boolean;
          created_at: number;
          updated_at: number;
          source_device_id?: string | null;
        };
        Update: {
          title?: string;
          model_provider?: string | null;
          model_name?: string | null;
          working_directory?: string | null;
          is_deleted?: boolean;
          updated_at?: number;
          source_device_id?: string | null;
        };
        Relationships: [];
      };
      messages: {
        Row: {
          id: string;
          session_id: string;
          user_id: string;
          role: string;
          content: string;
          timestamp: number;
          tool_calls: unknown | null;
          tool_results: unknown | null;
          is_deleted: boolean;
          visibility: string;
          hidden_by_rewind_id: string | null;
          hidden_at: number | null;
          updated_at: number;
          source_device_id: string | null;
        };
        Insert: {
          id: string;
          session_id: string;
          user_id: string;
          role: string;
          content: string;
          timestamp: number;
          tool_calls?: unknown | null;
          tool_results?: unknown | null;
          visibility?: string;
          hidden_by_rewind_id?: string | null;
          hidden_at?: number | null;
          updated_at: number;
          source_device_id?: string | null;
        };
        Update: {
          content?: string;
          tool_calls?: unknown | null;
          tool_results?: unknown | null;
          is_deleted?: boolean;
          visibility?: string;
          hidden_by_rewind_id?: string | null;
          hidden_at?: number | null;
          updated_at?: number;
          source_device_id?: string | null;
        };
        Relationships: [];
      };
      user_preferences: {
        Row: {
          id: string;
          user_id: string;
          key: string;
          value: unknown;
          updated_at: number;
          source_device_id: string | null;
        };
        Insert: {
          user_id: string;
          key: string;
          value: unknown;
          updated_at: number;
          source_device_id?: string | null;
        };
        Update: {
          value?: unknown;
          updated_at?: number;
          source_device_id?: string | null;
        };
        Relationships: [];
      };
      project_knowledge: {
        Row: {
          id: string;
          user_id: string;
          project_path: string;
          key: string;
          value: unknown;
          source: string;
          confidence: number;
          is_deleted: boolean;
          updated_at: number;
          source_device_id: string | null;
        };
        Insert: {
          id: string;
          user_id: string;
          project_path: string;
          key: string;
          value: unknown;
          source: string;
          confidence?: number;
          updated_at: number;
          source_device_id?: string | null;
        };
        Update: {
          value?: unknown;
          source?: string;
          confidence?: number;
          is_deleted?: boolean;
          updated_at?: number;
          source_device_id?: string | null;
        };
        Relationships: [];
      };
      todos: {
        Row: {
          id: string;
          user_id: string;
          session_id: string;
          content: string;
          status: string;
          active_form: string;
          is_deleted: boolean;
          updated_at: number;
          source_device_id: string | null;
        };
        Insert: {
          id: string;
          user_id: string;
          session_id: string;
          content: string;
          status: string;
          active_form: string;
          updated_at: number;
          source_device_id?: string | null;
        };
        Update: {
          content?: string;
          status?: string;
          active_form?: string;
          is_deleted?: boolean;
          updated_at?: number;
          source_device_id?: string | null;
        };
        Relationships: [];
      };
      invite_codes: {
        Row: {
          id: string;
          code: string;
          max_uses: number;
          use_count: number;
          expires_at: string | null;
          is_active: boolean;
          label: string | null;
          created_by: string | null;
          updated_at: string | null;
          last_used_at: string | null;
          created_at: string;
        };
        Insert: {
          code: string;
          max_uses?: number;
          expires_at?: string | null;
          label?: string | null;
          created_by?: string | null;
        };
        Update: {
          use_count?: number;
          is_active?: boolean;
          max_uses?: number;
          expires_at?: string | null;
          label?: string | null;
          updated_at?: string | null;
          last_used_at?: string | null;
        };
        Relationships: [];
      };
      vector_documents: {
        Row: {
          id: string;
          user_id: string;
          content: string;
          embedding: number[] | null;
          source: string;
          project_path: string | null;
          file_path: string | null;
          session_id: string | null;
          is_deleted: boolean;
          created_at: number;
          updated_at: number;
          source_device_id: string | null;
        };
        Insert: {
          id: string;
          user_id: string;
          content: string;
          embedding?: number[] | null;
          source: string;
          project_path?: string | null;
          file_path?: string | null;
          session_id?: string | null;
          created_at: number;
          updated_at: number;
          source_device_id?: string | null;
        };
        Update: {
          content?: string;
          embedding?: number[] | null;
          source?: string;
          project_path?: string | null;
          file_path?: string | null;
          session_id?: string | null;
          is_deleted?: boolean;
          updated_at?: number;
          source_device_id?: string | null;
        };
        Relationships: [];
      };
      cloud_tasks: {
        Row: {
          id: string;
          user_id: string;
          session_id: string | null;
          project_id: string | null;
          type: string;
          title: string;
          description: string;
          encrypted_prompt: Record<string, unknown> | null;
          encryption_key_id: string | null;
          priority: string;
          location: string;
          max_iterations: number;
          timeout_ms: number;
          status: string;
          progress: number;
          current_step: string | null;
          encrypted_result: Record<string, unknown> | null;
          error: string | null;
          metadata: Record<string, unknown>;
          created_at: string;
          started_at: string | null;
          completed_at: string | null;
          updated_at: string;
        };
        Insert: {
          id: string;
          user_id?: string;
          session_id?: string | null;
          project_id?: string | null;
          type: string;
          title: string;
          description?: string;
          encrypted_prompt?: Record<string, unknown> | null;
          encryption_key_id?: string | null;
          priority?: string;
          location?: string;
          max_iterations?: number;
          timeout_ms?: number;
          status?: string;
          progress?: number;
          metadata?: Record<string, unknown>;
        };
        Update: {
          status?: string;
          progress?: number;
          current_step?: string | null;
          encrypted_result?: Record<string, unknown> | null;
          error?: string | null;
          metadata?: Record<string, unknown>;
          started_at?: string | null;
          completed_at?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      evolution_strategies: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          description: string;
          steps: string[];
          success_rate: number;
          usage_count: number;
          last_used: number;
          tags: string[];
          project_path: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          user_id: string;
          name: string;
          description: string;
          steps: string[];
          success_rate: number;
          usage_count: number;
          last_used: number;
          tags?: string[];
          project_path?: string | null;
          created_at: string;
          updated_at: string;
        };
        Update: {
          name?: string;
          description?: string;
          steps?: string[];
          success_rate?: number;
          usage_count?: number;
          last_used?: number;
          tags?: string[];
          project_path?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      evolution_patterns: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          type: 'success' | 'failure' | 'optimization' | 'anti_pattern';
          context: string;
          pattern: string;
          solution: string | null;
          confidence: number;
          occurrences: number;
          last_seen: number;
          tags: string[];
          project_path: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          user_id: string;
          name: string;
          type: 'success' | 'failure' | 'optimization' | 'anti_pattern';
          context: string;
          pattern: string;
          solution?: string | null;
          confidence: number;
          occurrences: number;
          last_seen: number;
          tags?: string[];
          project_path?: string | null;
          created_at: string;
          updated_at: string;
        };
        Update: {
          name?: string;
          type?: 'success' | 'failure' | 'optimization' | 'anti_pattern';
          context?: string;
          pattern?: string;
          solution?: string | null;
          confidence?: number;
          occurrences?: number;
          last_seen?: number;
          tags?: string[];
          project_path?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      admin_per_user_telemetry: {
        Row: {
          user_id: string;
          sessions: number;
          errors: number;
          total_tokens: number | string;
          total_cost: number | string;
          total_tool_calls: number | string;
          last_seen: string;
        };
        Relationships: [];
      };
    };
    Functions: {
      is_code_agent_admin: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      redeem_project_invite: {
        Args: { code: string };
        Returns: {
          collab_project_id: string;
          project_name: string;
          member_role: 'owner' | 'member';
        }[];
      };
      revoke_project_invite: {
        Args: { code: string };
        Returns: void;
      };
      enqueue_cloud_task: {
        Args: { p_task_id: string };
        Returns: void;
      };
      increment_invite_code_usage: {
        Args: { code_value: string };
        Returns: void;
      };
      admin_list_users: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          email: string;
          username: string | null;
          nickname: string | null;
          avatar_url: string | null;
          is_admin: boolean;
          status: 'active' | 'suspended' | 'deleted';
          signup_source: string | null;
          invite_code: string | null;
          provider: string | null;
          created_at: string;
          last_sign_in_at: string | null;
          last_active_at: string | null;
          last_sync_at: string | null;
          last_session_updated_at: number | null;
          device_count: number;
          session_count: number;
          message_count: number;
        }[];
      };
      admin_list_invite_codes: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          code: string;
          label: string | null;
          max_uses: number;
          use_count: number;
          expires_at: string | null;
          is_active: boolean;
          created_at: string;
          updated_at: string | null;
          last_used_at: string | null;
          created_by: string | null;
          created_by_email: string | null;
        }[];
      };
      admin_create_invite_code: {
        Args: {
          p_code: string;
          p_max_uses?: number;
          p_expires_at?: string | null;
          p_label?: string | null;
        };
        Returns: string;
      };
      admin_update_invite_code: {
        Args: {
          p_id: string;
          p_label?: string | null;
          p_max_uses?: number | null;
          p_expires_at?: string | null;
          p_is_active?: boolean | null;
        };
        Returns: void;
      };
      admin_set_user_admin: {
        Args: {
          p_user_id: string;
          p_is_admin: boolean;
        };
        Returns: void;
      };
      admin_list_control_plane_audit_events: {
        Args: { p_limit?: number };
        Returns: {
          id: string;
          created_at: string;
          artifact_kind: 'cloud_config' | 'capability_registry' | 'agent_engine_model_catalog' | 'prompt_registry' | 'update_manifest' | 'runtime_assets_manifest' | 'renderer_bundle' | 'renderer_bundle_rollout';
          payload_version: string | null;
          release_channel: 'stable' | 'beta' | 'canary' | null;
          key_id: string | null;
          content_hash: string | null;
          outcome: 'served' | 'not_modified' | 'head' | 'error';
          status_code: number;
          error_code: string | null;
          subject_id: string | null;
          subject_source: string | null;
          entitlement_status: string | null;
          entitlement_plan: string | null;
          entitlement_reason: string | null;
        }[];
      };
      admin_control_plane_rollout_summary: {
        Args: Record<string, never>;
        Returns: {
          artifact_kind: 'cloud_config' | 'capability_registry' | 'agent_engine_model_catalog' | 'prompt_registry' | 'update_manifest' | 'runtime_assets_manifest' | 'renderer_bundle' | 'renderer_bundle_rollout';
          payload_version: string | null;
          release_channel: 'stable' | 'beta' | 'canary' | null;
          key_id: string | null;
          content_hash: string | null;
          last_seen_at: string | null;
          served_count: number;
          error_count: number;
        }[];
      };
      match_vectors: {
        Args: {
          query_embedding: number[];
          match_user_id: string;
          match_project_path?: string | null;
          match_threshold?: number;
          match_count?: number;
        };
        Returns: {
          id: string;
          content: string;
          source: string;
          project_path: string | null;
          file_path: string | null;
          session_id: string | null;
          similarity: number;
        }[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

let supabaseInstance: SupabaseClient<Database> | null = null;
let supabaseConfig: { url: string; anonKey: string } | null = null;
let supabaseFetch: typeof globalThis.fetch | null = null;

export type SupabaseConfigSource = 'env' | 'settings' | 'default';

export interface SupabaseSettingsLike {
  supabase?: {
    url?: string | null;
    anonKey?: string | null;
  } | null;
}

export interface ResolvedSupabaseInitConfig {
  url: string;
  anonKey: string;
  urlSource: SupabaseConfigSource;
  anonKeySource: SupabaseConfigSource;
  ignored: string[];
}

function trimConfigValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isUsableSupabaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.host);
  } catch {
    return false;
  }
}

export function resolveSupabaseInitConfig(
  settings?: SupabaseSettingsLike,
  env: Record<string, string | undefined> = process.env,
): ResolvedSupabaseInitConfig {
  const ignored: string[] = [];
  const envUrl = trimConfigValue(env.SUPABASE_URL);
  const settingsUrl = trimConfigValue(settings?.supabase?.url);
  const envAnonKey = trimConfigValue(env.SUPABASE_ANON_KEY);
  const settingsAnonKey = trimConfigValue(settings?.supabase?.anonKey);

  let url = DEFAULT_SUPABASE_URL;
  let urlSource: SupabaseConfigSource = 'default';

  if (envUrl && isUsableSupabaseUrl(envUrl)) {
    url = envUrl;
    urlSource = 'env';
  } else {
    if (envUrl) {
      ignored.push('SUPABASE_URL');
    }
    if (settingsUrl && isUsableSupabaseUrl(settingsUrl)) {
      url = settingsUrl;
      urlSource = 'settings';
    } else if (settingsUrl) {
      ignored.push('settings.supabase.url');
    }
  }

  let anonKey = DEFAULT_SUPABASE_ANON_KEY;
  let anonKeySource: SupabaseConfigSource = 'default';

  if (envAnonKey) {
    anonKey = envAnonKey;
    anonKeySource = 'env';
  } else if (settingsAnonKey) {
    anonKey = settingsAnonKey;
    anonKeySource = 'settings';
  }

  return {
    url,
    anonKey,
    urlSource,
    anonKeySource,
    ignored,
  };
}

/**
 * 是否是 supabase-js 存放 auth session 的 storageKey。
 * 默认形如 'sb-<projectRef>-auth-token'（未显式设 storageKey 时）。storage adapter 的
 * Keychain 存活特例须据此匹配，否则永不触发（2b/ADR-030）。
 */
export function isSupabaseSessionKey(key: string): boolean {
  return key.startsWith('sb-') && key.endsWith('-auth-token');
}

export function initSupabase(url: string, anonKey: string): SupabaseClient<Database> {
  if (supabaseInstance) {
    return supabaseInstance;
  }

  const normalizedUrl = url.trim();
  const normalizedAnonKey = anonKey.trim();
  if (!isUsableSupabaseUrl(normalizedUrl)) {
    throw new Error('Invalid Supabase URL');
  }
  if (!normalizedAnonKey) {
    throw new Error('Missing Supabase anon key');
  }

  if (!isNeoProduction() && new URL(normalizedUrl).hostname.replace(/\.$/, '') === new URL(DEFAULT_SUPABASE_URL).hostname) {
    throw new Error('NEO_PRODUCTION_SUPABASE_DISABLED');
  }
  supabaseConfig = { url: normalizedUrl, anonKey: normalizedAnonKey };
  const fetchImpl = createSupabaseFetch(normalizedUrl);
  supabaseFetch = fetchImpl;
  const secureStorage = getSecureStorage();

  supabaseInstance = createClient<Database, 'public', 'public'>(normalizedUrl, normalizedAnonKey, {
    auth: {
      storage: {
        getItem: async (key) => {
          // 2b(ADR-030): Keychain 特例须匹配 supabase-js 实际用的 storageKey（默认
          // 'sb-<ref>-auth-token'），而非写死的 'supabase.session'——否则整段 Keychain
          // 存活逻辑是死代码。改用 isSupabaseSessionKey 匹配真实键，session 跨重装存活。
          if (isSupabaseSessionKey(key)) {
            const keychainSession = await secureStorage.getSessionFromKeychain({ forSessionRead: true });
            if (keychainSession) {
              // Sync to electron-store for faster subsequent reads（用真实 key）
              secureStorage.setItem(key, keychainSession);
              return keychainSession;
            }
          }
          const stored = await secureStorage.getItem(key);
          // 两级存储都是空 → 登录态无从恢复（每进程只报一次，getSession 调用很频繁）
          if (stored === null && isSupabaseSessionKey(key)) {
            warnSessionStorageTrace('session_storage_empty', 'Supabase session storage empty on read');
          }
          return stored;
        },
        setItem: async (key, value) => {
          secureStorage.setItem(key, value);
          // Also save session to Keychain for persistence across reinstalls
          if (isSupabaseSessionKey(key)) {
            await secureStorage.saveSessionToKeychain(value);
          }
        },
        removeItem: async (key) => {
          secureStorage.removeItem(key);
          // auth-js _removeSession：不可重试的 refresh 失败会 removeItem，宣告 session 已死。
          // 必须同时清 Keychain，否则下一次 getItem 会把失效 token 写回并再次刷新。
          if (isSupabaseSessionKey(key)) {
            await secureStorage.clearSessionFromKeychain();
            // 主动 signOut 也会走到这里（每进程只报一次；是否本机主动退出由
            // authService 的 empty_session_event/explicitSignOut 字段区分）
            warnSessionStorageTrace('refresh_rejected_session_removed', 'Auth restored login degraded to signed-out');
          }
        },
      },
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false, // We handle OAuth manually in Electron
    },
    realtime: {
      transport: realtimeTransport,
    },
    global: {
      fetch: fetchImpl,
      headers: {
        'X-Client-Info': 'code-agent-electron',
      },
    },
  });

  return supabaseInstance;
}

export function initSupabaseFromSettings(
  settings?: SupabaseSettingsLike,
  env: Record<string, string | undefined> = process.env,
): { client: SupabaseClient<Database>; config: ResolvedSupabaseInitConfig } {
  const config = resolveSupabaseInitConfig(settings, env);
  if (config.ignored.length > 0) {
    logger.warn('Ignored invalid Supabase config values', { ignored: config.ignored });
  }

  // Never attach the default production key to a local endpoint, either.
  if (!isNeoProduction() && (!isNeoLoopback(config.url) || config.anonKey === DEFAULT_SUPABASE_ANON_KEY)) {
    throw new Error('NEO_PRODUCTION_SUPABASE_DISABLED');
  }
  const client = initSupabase(config.url, config.anonKey);
  return { client, config };
}

export function ensureSupabaseInitialized(
  settings?: SupabaseSettingsLike,
  env: Record<string, string | undefined> = process.env,
): SupabaseClient<Database> {
  if (supabaseInstance) {
    return supabaseInstance;
  }
  return initSupabaseFromSettings(settings, env).client;
}

export function getSupabase(): SupabaseClient<Database> {
  if (!supabaseInstance) {
    throw new Error('Supabase not initialized. Call initSupabase first.');
  }
  return supabaseInstance;
}

/** Pin a REST client to the session that passed the privileged entry check. */
export function getSupabaseForAccessToken(accessToken: string): SupabaseClient<Database> {
  if (!supabaseConfig || !supabaseFetch) throw new Error('SUPABASE_UNAVAILABLE');
  return createClient<Database>(supabaseConfig.url, supabaseConfig.anonKey, {
    accessToken: async () => accessToken,
    realtime: { transport: realtimeTransport },
    global: { fetch: supabaseFetch },
  });
}

export function isSupabaseInitialized(): boolean {
  return supabaseInstance !== null;
}

export function getSupabaseConfig(): { url: string; anonKey: string } | null {
  return supabaseConfig;
}

/**
 * 认证后端此刻连不连得上：任何 HTTP 响应都算（401/404 也说明网络通）。直接发请求、不经过 auth-js 的
 * 会话锁；走 createSupabaseFetch，挂住时按 AUTH_BACKEND_PROBE_MS 截断。未初始化返回 null。
 */
export async function isAuthBackendReachable(): Promise<boolean | null> {
  if (!supabaseConfig || !supabaseFetch) return null;
  try {
    const res = await supabaseFetch(supabaseAuthUrl(supabaseConfig.url, 'health'), {
      headers: { apikey: supabaseConfig.anonKey },
    });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

// Helper types
export type { User as SupabaseUser, Session as SupabaseSession };

// Table row types for easier access
export type ProfileRow = Database['public']['Tables']['profiles']['Row'];
export type DeviceRow = Database['public']['Tables']['devices']['Row'];
export type SessionRow = Database['public']['Tables']['sessions']['Row'];
export type MessageRow = Database['public']['Tables']['messages']['Row'];
export type UserPreferenceRow = Database['public']['Tables']['user_preferences']['Row'];
export type InviteCodeRow = Database['public']['Tables']['invite_codes']['Row'];
export type VectorDocumentRow = Database['public']['Tables']['vector_documents']['Row'];
export type CloudTaskRow = Database['public']['Tables']['cloud_tasks']['Row'];
export type VectorMatchResult = Database['public']['Functions']['match_vectors']['Returns'][number];
