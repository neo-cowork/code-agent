import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchJevJudgeUsage, todaySubtotal } from '../../../../admin-console/lib/jevJudgeUsage';
import { fetchQualityRows, overallPassRate, rollupByUser, type QualityBucket } from '../../../../admin-console/lib/postlaunch';
import type {
  AdminEntitlementsData,
  AdminRelaysData,
  AdminSettingsUpdate,
  AdminUsersData,
} from '../../../shared/ipc/schemas/adminSettings';
import { getAuthService } from '../auth';
import { getSupabase, getSupabaseForAccessToken, type Database } from '../infra/supabaseService';

const PAGE_LIMIT = 200;
const QUALITY_WINDOW_DAYS = 7;
const SHARED_RELAY = 'shared_relay';
type Client = SupabaseClient<Database>;

export class AdminSettingsDenied extends Error {
  constructor() {
    super('ADMIN_SETTINGS_FORBIDDEN');
  }
}

export async function withAdminSettingsSession<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const auth = getAuthService();
  const status = await auth.getStatus();
  if (status.sessionTrustState !== 'verified' || status.user?.isAdmin !== true) {
    throw new AdminSettingsDenied();
  }
  const userId = status.user.id;
  const checkCurrentAdmin = async () => {
    const current = await auth.getStatus();
    if (current.sessionTrustState !== 'verified' || current.user?.isAdmin !== true || current.user.id !== userId) {
      throw new AdminSettingsDenied();
    }
  };

  const { data, error } = await getSupabase().auth.getSession();
  if (error || !data.session?.access_token || data.session.user.id !== userId) {
    throw new AdminSettingsDenied();
  }
  await checkCurrentAdmin();
  const client = getSupabaseForAccessToken(data.session.access_token);
  const admin = await client.rpc('is_code_agent_admin');
  if (admin.error) throw new Error('ADMIN_SETTINGS_CHECK_FAILED');
  if (admin.data !== true) throw new AdminSettingsDenied();
  await checkCurrentAdmin();
  const result = await run(client);
  await checkCurrentAdmin();
  return result;
}

function qualityRate(bucket: QualityBucket | null | undefined) {
  return bucket ? { rate: overallPassRate(bucket), turns: bucket.turns } : null;
}

export async function listSettingsUsers(client: Client): Promise<AdminUsersData> {
  const now = new Date();
  const [users, quality, usage] = await Promise.all([
    client.from('admin_per_user_telemetry')
      .select('user_id,sessions,errors,total_tokens,total_cost,total_tool_calls,last_seen')
      .order('last_seen', { ascending: false })
      .limit(PAGE_LIMIT),
    fetchQualityRows(client, QUALITY_WINDOW_DAYS),
    fetchJevJudgeUsage(client, now),
  ]);
  if (users.error) throw new Error('ADMIN_SETTINGS_USERS_FAILED');
  const qualityByUser = rollupByUser(quality.rows);
  return {
    users: users.data.map((row) => ({
      userId: row.user_id,
      sessions: row.sessions,
      errors: row.errors,
      tokens: row.total_tokens,
      cost: row.total_cost,
      toolCalls: row.total_tool_calls,
      lastSeen: row.last_seen,
      signal: qualityRate(qualityByUser.get(row.user_id)?.signal),
      sample: qualityRate(qualityByUser.get(row.user_id)?.sample),
    })),
    qualityStatus: quality.error !== null ? 'unavailable' : quality.truncated ? 'partial' : 'ok',
    usage: usage.error !== null
      ? { status: 'unavailable' }
      : { status: 'ok', today: todaySubtotal(usage.rows, now), rows: usage.rows },
  };
}

export async function listSettingsEntitlements(client: Client): Promise<AdminEntitlementsData> {
  const { data, error } = await client.from('control_plane_entitlements')
    .select('user_id,status,plan,capabilities,updated_at')
    .order('updated_at', { ascending: false })
    .limit(PAGE_LIMIT);
  if (error) throw new Error('ADMIN_SETTINGS_ENTITLEMENTS_FAILED');
  return {
    entitlements: data.map((row) => {
      const capabilities = row.capabilities ?? [];
      const effective = row.status === 'active' || row.status === 'trial';
      const wildcard = capabilities.includes('*');
      return {
        userId: row.user_id,
        plan: row.plan,
        status: row.status,
        sharedRelay: effective && (capabilities.includes(SHARED_RELAY) || wildcard),
        wildcard,
        updatedAt: row.updated_at,
      };
    }),
  };
}

export async function listSettingsRelays(client: Client): Promise<AdminRelaysData> {
  const { data, error } = await client.from('control_plane_shared_providers')
    .select('id,display_name,base_url,protocol,billing_mode,models,required_capability,api_key_env,enabled')
    .order('updated_at', { ascending: false });
  if (error) throw new Error('ADMIN_SETTINGS_RELAYS_FAILED');
  return {
    relays: data.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      baseUrl: row.base_url,
      protocol: row.protocol,
      billing: row.billing_mode,
      models: row.models ?? [],
      requiredCapability: row.required_capability ?? '',
      credentialName: row.api_key_env,
      enabled: row.enabled,
    })),
  };
}

async function updateRelayAccess(client: Client, { userId, enabled }: Extract<AdminSettingsUpdate, { kind: 'access' }>) {
  const table = client.from('control_plane_entitlements');
  const existing = await table.select('plan,capabilities,updated_at').eq('user_id', userId).maybeSingle();
  if (existing.error || (!existing.data && !enabled)) throw new Error('ADMIN_SETTINGS_ACCESS_FAILED');
  // Match admin-console/app/entitlements/actions.ts. A missing row already
  // denies capabilities in the Supabase control plane. Grant preserves stored
  // capabilities and adds shared relay access.
  const capabilities = existing.data?.capabilities ?? [];
  const patch = enabled
    ? {
        status: 'active' as const,
        plan: existing.data?.plan && existing.data.plan !== 'free' ? existing.data.plan : 'team-relay',
        capabilities: [...new Set([...capabilities, SHARED_RELAY])],
      }
    : { capabilities: capabilities.filter((item) => item !== SHARED_RELAY) };

  // A concurrent edit must not be overwritten by this read/modify/write.
  const updated = existing.data
    ? await table.update(patch).eq('user_id', userId).eq('updated_at', existing.data.updated_at).select('user_id').single()
    : await table.insert({ user_id: userId, ...patch }).select('user_id').single();
  if (updated.error) throw new Error('ADMIN_SETTINGS_ACCESS_FAILED');
}

export async function updateAdminSettings(client: Client, input: AdminSettingsUpdate): Promise<void> {
  if (input.kind === 'access') return updateRelayAccess(client, input);
  const table = client.from('control_plane_shared_providers');
  if (input.kind === 'save') {
    const models = input.models.split('\n').flatMap((line) => {
      const [id, label] = line.split('|').map((part) => part.trim());
      return id ? [label ? { id, label } : { id }] : [];
    });
    if (!models.length) throw new Error('ADMIN_SETTINGS_MODELS_REQUIRED');
    const { error } = await table.upsert({
      id: input.id,
      display_name: input.displayName,
      base_url: input.baseUrl,
      protocol: input.protocol,
      billing_mode: input.billing,
      api_key_env: input.credentialName,
      required_capability: input.requiredCapability || null,
      models,
      enabled: true,
    }, { onConflict: 'id' }).select('id').single();
    if (error) throw new Error('ADMIN_SETTINGS_SAVE_FAILED');
    return;
  }
  const result = input.kind === 'toggle'
    ? await table.update({ enabled: !input.enabled }).eq('id', input.id).eq('enabled', input.enabled).select('id').single()
    : await table.delete().eq('id', input.id).select('id').single();
  if (result.error) throw new Error('ADMIN_SETTINGS_RELAY_WRITE_FAILED');
}
