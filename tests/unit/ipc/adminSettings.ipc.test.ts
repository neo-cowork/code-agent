import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCResponse } from '../../../src/shared/ipc';
import { AdminTelemetrySchemas } from '../../../src/shared/ipc/schemas/adminTelemetry';
import type { AuthStatus } from '../../../src/shared/contract';
import { registerAdminHandlers } from '../../../src/host/ipc/admin.ipc';

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn<() => Promise<AuthStatus>>(),
  getSession: vi.fn(),
  getPinnedClient: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock('../../../src/host/services/auth', () => ({
  getAuthService: () => ({ getStatus: mocks.getStatus }),
}));
vi.mock('../../../src/host/services/admin', () => ({ getAdminService: vi.fn() }));
vi.mock('../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => ({ auth: { getSession: mocks.getSession } }),
  getSupabaseForAccessToken: mocks.getPinnedClient,
}));

const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const user = { id: userId, email: 'sandbox@example.test', isAdmin: true };
const verified: AuthStatus = { isAuthenticated: true, isLoading: false, user, sessionTrustState: 'verified' };
const cached: AuthStatus = { ...verified, user: { ...user, isAdmin: false }, sessionTrustState: 'cached', hasCachedAdminClaim: true };
const regular: AuthStatus = { ...verified, user: { ...user, isAdmin: false } };
const signedOut: AuthStatus = { ...verified, isAuthenticated: false, user: null, sessionTrustState: 'none' };

function publicHandler() {
  const handlers = new Map<string, (_event: unknown, request: unknown) => Promise<IPCResponse>>();
  registerAdminHandlers({ handle: handlers.set.bind(handlers) } as never);
  const handle = handlers.get(IPC_DOMAINS.ADMIN);
  if (!handle) throw new Error('Admin handler missing');
  return (action: string, payload?: unknown) => handle({}, { action, payload });
}

const actions = [
  ['listSettingsUsers'],
  ['listSettingsEntitlements'],
  ['listSettingsRelays'],
  ['listSettingsSessions', { page: 1 }],
  ['listSettingsErrors', { page: 1 }],
  ['listSettingsFeedback', { page: 1 }],
  ['getSettingsPostLaunchQuality'],
  ['getSettingsSessionDetail', { id: 'test-session' }],
  ['updateAdminSettings', { kind: 'access', userId, enabled: true }],
  ['updateAdminSettings', { kind: 'toggle', id: 'custom-disposable', enabled: true }],
] as const;

describe('Admin settings authenticated IPC', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getStatus.mockResolvedValue(verified);
    mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'disposable-token', user } }, error: null });
    mocks.getPinnedClient.mockReturnValue({ rpc: mocks.rpc, from: mocks.from });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([['signed out', signedOut], ['unverified cached', cached], ['regular', regular]] as const)(
    'rejects every Admin settings read and write before database access for a %s user',
    async (_label, status) => {
      vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
      vi.stubEnv('CODE_AGENT_ENABLE_DEV_API', 'true');
      mocks.getStatus.mockResolvedValue(status);
      const handle = publicHandler();
      for (const [action, payload] of actions) {
        expect(await handle(action, payload)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
      }
      expect(mocks.getSession).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(mocks.from).not.toHaveBeenCalled();
    },
  );

  it.each(['listSettingsSessions', 'listSettingsErrors', 'listSettingsFeedback'])(
    '%s reads the second page from the verified Supabase session',
    async (action) => {
      const range = vi.fn().mockReturnValue({
        returns: vi.fn().mockResolvedValue({ data: [], count: 85, error: null }),
      });
      const query = {
        eq: vi.fn().mockReturnThis(),
        gte: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        returns: vi.fn().mockResolvedValue({ data: [], count: 0, error: null }),
        range,
      };
      const select = vi.fn().mockReturnValue(query);
      mocks.from.mockReturnValue({ select });
      const result = await publicHandler()(action, { page: 2 });
      expect(result).toMatchObject({ success: true, data: { rows: [], total: 85 } });
      expect(range).toHaveBeenCalledExactlyOnceWith(50, 99);
      expect(select.mock.calls[0][1]).toEqual({ count: 'exact' });
      expect(mocks.getPinnedClient).toHaveBeenCalledWith('disposable-token');
      expect(mocks.rpc).toHaveBeenCalledWith('is_code_agent_admin');
      if (action === 'listSettingsErrors') {
        expect(query.eq).toHaveBeenCalledWith('status', 'error');
        expect(result).toMatchObject({ data: { rollup: { partial: false, days: expect.any(Array) } } });
      }
      if (action === 'listSettingsFeedback') expect(query.eq).toHaveBeenCalledWith('rating', -1);
    },
  );

  it('rolls up weekly quality by week, versions, rubric and sampling source across days and users', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-05T14:30:00Z'));
      const row = {
        week_start: '2026-11-30T00:00:00+00:00', app_version: '1.0', prompt_version: '2',
        judge_version: '3', rubric_version: '4', sampled_by: 'signal',
        day_start: '2026-11-30T00:00:00+00:00', user_id: userId,
        goal_judged: 20, goal_passed: 19, orchestration_judged: 5, orchestration_passed: 3,
        tools_judged: 0, tools_passed: 0, permission_judged: 1, permission_passed: 0,
        safety_judged: 1, safety_passed: 1, artifact_judged: 4, artifact_passed: 3,
      };
      const rows = [
        row,
        { ...row, day_start: '2026-12-01T00:00:00+00:00', user_id: 'other-user', goal_judged: 5, goal_passed: 4 },
        { ...row, sampled_by: 'sample' },
        { ...row, rubric_version: '5' },
        { ...row, judge_version: '6' },
        { ...row, prompt_version: null },
        { ...row, app_version: '1.1' },
        { ...row, week_start: '2026-11-23T00:00:00+00:00' },
      ];
      const returns = vi.fn().mockResolvedValue({ data: rows, count: 1001, error: null });
      const query = { gte: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), returns };
      const select = vi.fn().mockReturnValue(query);
      mocks.from.mockReturnValue({ select });

      const handle = publicHandler();
      const result = await handle('getSettingsPostLaunchQuality');
      expect(mocks.getPinnedClient).toHaveBeenCalledWith('disposable-token');
      expect(mocks.from).toHaveBeenCalledExactlyOnceWith('admin_postlaunch_quality');
      expect(select).toHaveBeenCalledWith(expect.any(String), { count: 'exact' });
      expect(query.gte).toHaveBeenCalledWith('day_start', '2026-11-07T14:30:00.000Z');
      expect(result).toMatchObject({
        success: true,
        data: {
          partial: true,
          buckets: expect.arrayContaining([
            {
              key: expect.any(String), weekStart: row.week_start, appVersion: '1.0', promptVersion: '2',
              judgeVersion: '3', rubricVersion: '4', sampledBy: 'signal',
              dims: {
                goal: { judged: 25, passed: 23, rate: 0.92 },
                orchestration: { judged: 10, passed: 6, rate: 0.6 },
                tools: { judged: 0, passed: 0, rate: null },
                permission: { judged: 2, passed: 0, rate: 0 },
                safety: { judged: 2, passed: 2, rate: 1 },
                artifact: { judged: 8, passed: 6, rate: 0.75 },
              },
            },
            expect.objectContaining({ sampledBy: 'sample', rubricVersion: '4' }),
            expect.objectContaining({ sampledBy: 'signal', rubricVersion: '5' }),
            expect.objectContaining({ judgeVersion: '6' }),
            expect.objectContaining({ promptVersion: null }),
            expect.objectContaining({ appVersion: '1.1' }),
            expect.objectContaining({ weekStart: '2026-11-23T00:00:00+00:00' }),
          ]),
        },
      });
      expect(result).toMatchObject({ data: { buckets: { length: 7 } } });
      returns.mockResolvedValue({ data: rows, count: rows.length, error: null });
      expect(await handle('getSettingsPostLaunchQuality')).toMatchObject({ data: { partial: false } });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { data: null, count: null, error: { message: 'raw database error' } },
    { data: [], count: null, error: null },
  ])('returns a stable quality read error for %j', async (response) => {
    const query = {
      gte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      returns: vi.fn().mockResolvedValue(response),
    };
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue(query) });
    expect(await publicHandler()('getSettingsPostLaunchQuality')).toEqual({
      success: false, error: { code: 'INTERNAL_ERROR', message: 'ADMIN_SETTINGS_POST_LAUNCH_QUALITY_FAILED' },
    });
  });

  it('returns just the response excerpt from stored feedback with optional content fields', async () => {
    const feedback = {
      id: 'feedback-row', session_id: null, turn_id: null, user_id: userId,
      rating: -1, comment: null, uploaded_at: '2026-12-05T00:00:00Z',
    };
    const returns = vi.fn().mockResolvedValue({
      data: [{ ...feedback, full_content: { assistantResponse: '  Weekly review  ', prompt: 'Not part of the excerpt' } }],
      count: 1,
      error: null,
    });
    const query = {
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockReturnValue({ returns }),
    };
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue(query) });
    expect(await publicHandler()('listSettingsFeedback', { page: 1 })).toEqual({
      success: true,
      data: { rows: [{ ...feedback, excerpt: 'Weekly review' }], total: 1 },
    });
  });

  it.each([0, -1, 1.5, '2', 100_000_000])('rejects invalid page %s before database access', async (page) => {
    expect(await publicHandler()('listSettingsSessions', { page }))
      .toMatchObject({ success: false, error: { code: 'INVALID_PAYLOAD' } });
    expect(mocks.getPinnedClient).not.toHaveBeenCalled();
  });

  it.each([null, { message: 'unexpected raw database error' }])(
    'distinguishes an absent session from a failed session lookup (%j)',
    async (error) => {
      const maybeSingle = vi.fn().mockResolvedValue({ data: null, error });
      const eq = vi.fn().mockReturnValue({ maybeSingle });
      mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue({ eq }) });
      const result = await publicHandler()('getSettingsSessionDetail', { id: 'missing-session' });
      expect(eq).toHaveBeenCalledExactlyOnceWith('id', 'missing-session');
      expect(result).toEqual(error
        ? { success: false, error: { code: 'INTERNAL_ERROR', message: 'ADMIN_SETTINGS_SESSION_DETAIL_FAILED' } }
        : { success: true, data: { detail: null } });
      expect(mocks.from).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['demo-org', undefined])('returns the session search URL field with org %s', async (org) => {
    vi.stubEnv('SENTRY_ORG_SLUG', org);
    vi.stubEnv('SENTRY_PROJECT_ID', undefined);
    vi.stubEnv('SENTRY_WEB_BASE_URL', undefined);
    const session = {
      id: 'test-session', user_id: userId, status: 'error', model_name: null,
      total_tokens: null, estimated_cost: null, total_errors: 1, uploaded_at: '2026-10-12T05:00:00Z',
      app_version: null, start_time: Date.parse('2026-10-10T10:30:00Z'), duration_ms: null, turn_count: null,
      total_input_tokens: null, total_output_tokens: null, total_tool_calls: null, tool_success_rate: null,
    };
    const query = {
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: session, error: null }),
      returns: vi.fn().mockResolvedValue({ data: [], count: 0, error: null }),
    };
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue(query) });
    const result = await publicHandler()('getSettingsSessionDetail', { id: session.id });
    const expected = org
      ? 'https://sentry.io/organizations/demo-org/issues/?query=sessionId%3A%22test-session%22&start=2026-10-09T10%3A30%3A00.000Z&end=2026-10-13T05%3A00%3A00.000Z&utc=true'
      : null;
    expect(result).toMatchObject({ success: true, data: { detail: { sentrySearchUrl: expected } } });
    expect(AdminTelemetrySchemas.DETAIL.response?.parse(result)).toEqual(result);
  });

  it('rejects a session belonging to a different principal', async () => {
    mocks.getSession.mockResolvedValueOnce({
      data: { session: { access_token: 'other-token', user: { ...user, id: 'another-user' } } },
      error: null,
    });
    expect(await publicHandler()('listSettingsUsers')).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(mocks.getPinnedClient).not.toHaveBeenCalled();
  });

  it('checks the database admin predicate with the signed-in token before every data action', async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    const handle = publicHandler();
    for (const [action, payload] of actions) {
      expect(await handle(action, payload)).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    }
    expect(mocks.getPinnedClient).toHaveBeenCalledWith('disposable-token');
    expect(mocks.rpc).toHaveBeenCalledTimes(actions.length);
    expect(mocks.rpc).toHaveBeenCalledWith('is_code_agent_admin');
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('stops after a verified-to-cached transition while the database check is in flight', async () => {
    mocks.rpc.mockImplementationOnce(async () => {
      mocks.getStatus.mockResolvedValue(cached);
      return { data: true, error: null };
    });
    expect(await publicHandler()('listSettingsUsers')).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('grants only shared relay access when the user has no entitlement row', async () => {
    const existing = { maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) };
    const lookup = { eq: vi.fn().mockReturnValue(existing) };
    const inserted = { single: vi.fn().mockResolvedValue({ data: { user_id: userId }, error: null }) };
    const insert = vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue(inserted) });
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue(lookup), insert });

    expect(await publicHandler()('updateAdminSettings', { kind: 'access', userId, enabled: true }))
      .toEqual({ success: true, data: { saved: true } });
    expect(insert).toHaveBeenCalledExactlyOnceWith({
      user_id: userId,
      status: 'active',
      plan: 'team-relay',
      capabilities: ['shared_relay'],
    });
  });

  it('marks sharedRelay effective only for active and trial entitlements when listing rows', async () => {
    const rows = [
      { user_id: 'u-active-wild', status: 'active', plan: 'team', capabilities: ['*'], updated_at: '2026-12-04T09:00:00Z' },
      { user_id: 'u-trial-wild', status: 'trial', plan: 'team', capabilities: ['*'], updated_at: '2026-12-04T08:00:00Z' },
      { user_id: 'u-expired-wild', status: 'expired', plan: 'team', capabilities: ['*'], updated_at: '2026-12-03T09:00:00Z' },
      { user_id: 'u-revoked-wild', status: 'revoked', plan: 'team', capabilities: ['*', 'shared_relay'], updated_at: '2026-12-02T09:00:00Z' },
      { user_id: 'u-expired-exp', status: 'expired', plan: 'team-relay', capabilities: ['shared_relay'], updated_at: '2026-12-01T09:00:00Z' },
      { user_id: 'u-active-exp', status: 'active', plan: 'team-relay', capabilities: ['shared_relay'], updated_at: '2026-11-30T09:00:00Z' },
    ];
    const limit = vi.fn().mockResolvedValue({ data: rows, error: null });
    const order = vi.fn().mockReturnValue({ limit });
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue({ order }) });

    expect(await publicHandler()('listSettingsEntitlements')).toEqual({
      success: true,
      data: {
        entitlements: [
          { userId: 'u-active-wild', status: 'active', plan: 'team', sharedRelay: true, wildcard: true, updatedAt: '2026-12-04T09:00:00Z' },
          { userId: 'u-trial-wild', status: 'trial', plan: 'team', sharedRelay: true, wildcard: true, updatedAt: '2026-12-04T08:00:00Z' },
          { userId: 'u-expired-wild', status: 'expired', plan: 'team', sharedRelay: false, wildcard: true, updatedAt: '2026-12-03T09:00:00Z' },
          { userId: 'u-revoked-wild', status: 'revoked', plan: 'team', sharedRelay: false, wildcard: true, updatedAt: '2026-12-02T09:00:00Z' },
          { userId: 'u-expired-exp', status: 'expired', plan: 'team-relay', sharedRelay: false, wildcard: false, updatedAt: '2026-12-01T09:00:00Z' },
          { userId: 'u-active-exp', status: 'active', plan: 'team-relay', sharedRelay: true, wildcard: false, updatedAt: '2026-11-30T09:00:00Z' },
        ],
      },
    });
  });

  it('reactivates an inactive wildcard entitlement while preserving non-free plan and stored capabilities', async () => {
    const existingRow = { plan: 'team', capabilities: ['*'], updated_at: '2026-12-03T09:00:00Z' };
    const existing = { maybeSingle: vi.fn().mockResolvedValue({ data: existingRow, error: null }) };
    const lookup = { eq: vi.fn().mockReturnValue(existing) };
    const updated = { single: vi.fn().mockResolvedValue({ data: { user_id: userId }, error: null }) };
    const eqUpdatedAt = { select: vi.fn().mockReturnValue(updated) };
    const eqUser = { eq: vi.fn().mockReturnValue(eqUpdatedAt) };
    const update = vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue(eqUser) });
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnValue(lookup), update });

    expect(await publicHandler()('updateAdminSettings', { kind: 'access', userId, enabled: true }))
      .toEqual({ success: true, data: { saved: true } });
    expect(update).toHaveBeenCalledExactlyOnceWith({
      status: 'active',
      plan: 'team',
      capabilities: ['*', 'shared_relay'],
    });
  });

  it('preserves the 14 UTC day query and increments the subtotal only for the current UTC date', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-04T00:01:00Z'));
      const results: Record<string, object> = {
        admin_per_user_telemetry: { data: [], error: null },
        admin_postlaunch_quality: { data: [], error: null, count: 0 },
        jev_judge_daily_usage: { data: [{ day: '2026-12-03', total_calls: 8, total_est_cost_usd: 0.02, active_users: 1 }], error: null },
      };
      const gte = vi.fn();
      const limit = vi.fn();
      mocks.from.mockImplementation((name: string) => {
        const builder = {
          select: () => builder,
          order: () => builder,
          gte: (...args: unknown[]) => { gte(name, ...args); return builder; },
          limit: (...args: unknown[]) => { limit(name, ...args); return builder; },
          returns: () => builder,
          then: (resolve: (result: object) => void) => Promise.resolve(results[name]).then(resolve),
        };
        return builder;
      });
      expect(await publicHandler()('listSettingsUsers')).toMatchObject({
        success: true, data: { usage: { status: 'ok', today: { calls: 0, costUsd: 0 }, rows: [{ day: '2026-12-03' }] } },
      });
      expect(gte).toHaveBeenCalledWith('jev_judge_daily_usage', 'day', '2026-11-21');
      expect(limit).toHaveBeenCalledWith('jev_judge_daily_usage', 14);
      results.jev_judge_daily_usage = { data: null, error: { message: 'read failed: jev_judge_daily_usage' } };
      const failure = await publicHandler()('listSettingsUsers');
      expect(failure).toMatchObject({ success: true, data: { usage: { status: 'unavailable' } } });
      expect(JSON.stringify(failure)).not.toContain('read failed');
    } finally {
      vi.useRealTimers();
    }
  });
});
