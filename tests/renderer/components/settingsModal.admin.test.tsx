// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminFeedbackData, AdminPostLaunchQualityData, AdminSessionDetailData } from '../../../src/shared/ipc/schemas/adminTelemetry';
import type { AdminUsersData } from '../../../src/shared/ipc/schemas/adminSettings';
import { buildSentrySearchLink } from '../../../src/host/services/admin/sentrySearchLink';
import { SettingsModal } from '../../../src/renderer/components/features/settings/SettingsModal';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAuthStore } from '../../../src/renderer/stores/authStore';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../src/renderer/slots/productSlotHosts', () => ({ SettingsSectionSlotHost: () => null }));
vi.mock('../../../src/renderer/components/features/settings/tabs/ModelSettings', () => ({ ModelSettings: () => null }));
vi.mock('../../../src/renderer/stores/externalImportStore', () => ({
  useExternalImportStore: (select: (state: object) => unknown) => select(externalImport),
}));
configure({ asyncUtilTimeout: 12_000 });

// Load the real lazy module before timing UI transitions in this suite. The
// settings shell still selects and renders it through its production entry.
beforeAll(async () => {
  await import('../../../src/renderer/components/features/settings/admin/AdminSettings');
}, 120_000);

const externalImport = { status: 'unavailable', ensureChecked: async () => {} };

const administrator = { id: 'admin', email: 'disposable@example.test', isAdmin: true };
const usageRows: AdminUsersData['usage'] = {
  status: 'ok',
  today: { calls: 27, costUsd: 0.0924 },
  rows: [
    { day: '2026-12-04', total_calls: 27, total_est_cost_usd: 0.0924, active_users: 2 },
    { day: '2026-12-03', total_calls: 28, total_est_cost_usd: 0.0977, active_users: 2 },
  ],
};
const emptyUsage: AdminUsersData['usage'] = { status: 'ok', today: { calls: 0, costUsd: 0 }, rows: [] };
const invoke = vi.fn();

function respondWithUsage(usage: AdminUsersData['usage']) {
  invoke.mockResolvedValueOnce({ success: true, data: { users: [], qualityStatus: 'ok', usage } });
}

function searchAdmin() {
  const search = screen.getByPlaceholderText(en.settings.searchPlaceholder);
  fireEvent.focus(search);
  fireEvent.change(search, { target: { value: 'Cloud evaluator usage' } });
}

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal('codeAgentDomainAPI', { invoke });
  useAppStore.setState({ language: 'en', settingsInitialTab: null, showSettings: false });
  useAuthStore.setState({ user: null, sessionTrustState: 'none', hasCachedAdminClaim: false });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Admin settings access', () => {
  it('shows all seven Admin tabs and the usage search result for a verified administrator', async () => {
    respondWithUsage(usageRows);
    useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
    render(<SettingsModal />);
    const nav = within(screen.getByRole('navigation'));
    expect(nav.getByText('Admin')).toBeTruthy();
    for (const name of ['Users', 'Entitlements', 'Shared relays', 'Sessions', 'Post-launch quality', 'Errors', 'Feedback']) expect(nav.getByRole('button', { name })).toBeTruthy();
    searchAdmin();
    fireEvent.click(screen.getByText('Cloud evaluator usage'));
    expect(await screen.findByRole('heading', { name: 'Cloud evaluator usage' })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('domain:admin', 'listSettingsUsers', undefined);
  });

  it('shows the exact Chinese administrator label in navigation and beneath the page title', async () => {
    respondWithUsage(usageRows);
    useAppStore.setState({ language: 'zh' });
    useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
    render(<SettingsModal />);
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: /^用户$/ }));
    expect(await screen.findByRole('heading', { name: '云端评估用量' })).toBeTruthy();
    expect(nav.getByText('管理员', { exact: true })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByText('管理员', { exact: true })).toBeTruthy();
  });

  it.each([
    ['signed-out', null, 'none'],
    ['unverified', administrator, 'none'],
    ['cached', administrator, 'cached'],
    ['regular', { ...administrator, isAdmin: false }, 'verified'],
  ] as const)('hides Admin tabs and search and refuses direct or restored selection for %s users', (_name, user, sessionTrustState) => {
    useAuthStore.setState({ user, sessionTrustState });
    useAppStore.getState().openSettingsTab('adminUsers');
    useAppStore.getState().openSettingsWithReturn('adminRelays', 'chat');
    expect(useAppStore.getState().showSettings).toBe(false);
    useAppStore.getState().openSettingsTab('adminSessions');
    useAppStore.getState().openSettingsWithReturn('adminErrors', 'chat');
    useAppStore.getState().openSettingsTab('adminQuality');
    expect(useAppStore.getState().showSettings).toBe(false);
    useAppStore.setState({ settingsInitialTab: 'adminQuality' });
    render(<SettingsModal />);
    const nav = within(screen.getByRole('navigation'));
    expect(nav.queryByText('Admin')).toBeNull();
    for (const name of ['Users', 'Entitlements', 'Shared relays', 'Sessions', 'Post-launch quality', 'Errors', 'Feedback']) expect(nav.queryByRole('button', { name })).toBeNull();
    searchAdmin();
    expect(screen.getByText(en.settings.searchNoResults)).toBeTruthy();
    expect(screen.queryByText('Cloud evaluator usage')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(en.settings.searchPlaceholder), { target: { value: 'weekly pass rates' } });
    expect(screen.getByText(en.settings.searchNoResults)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('removes Admin content and pending results when a verified session becomes cached', async () => {
    let finish: (value: unknown) => void = () => {};
    invoke.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
    useAppStore.getState().openSettingsTab('adminUsers');
    render(<SettingsModal />);
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    act(() => useAuthStore.setState({ user: { ...administrator, isAdmin: false }, sessionTrustState: 'cached', hasCachedAdminClaim: true }));
    expect(screen.queryByText('Admin')).toBeNull();
    await act(async () => finish({ success: true, data: { users: [], qualityStatus: 'ok', usage: usageRows } }));
    expect(screen.queryByRole('heading', { name: 'Cloud evaluator usage' })).toBeNull();
    act(() => useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' }));
    expect(screen.getByText('Admin')).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  [
    'en', en,
    'Full access includes relay access. This control can only revoke separately granted access.',
    'Not granted. Granting makes this record active again, including full access.',
    'Not granted. Granting makes this record active again.',
  ],
  [
    'zh', zh,
    '全部权限已包含共享中转站访问权。这里只能撤销单独授予的访问权。',
    '未授权。授予后这条记录会恢复有效，包括全部权限。',
    '未授权。授予后这条记录会恢复有效。',
  ],
] as const)('Entitlement row access states in %s', (language, translations, explanation, inactiveFullAccess, inactiveRecord) => {
  it('distinguishes effective inherited access from expired and revoked wildcard rows alongside explicit grants', async () => {
    // Rows use the host's listSettingsEntitlements shape: sharedRelay is effective access, so inactive rows are false.
    const explicit = {
      userId: 'explicit-user', status: 'active' as const, plan: 'team-relay', sharedRelay: true,
      wildcard: false, updatedAt: '2026-12-04T09:00:00Z',
    };
    const fullAccess = { ...explicit, userId: 'full-access-user', wildcard: true };
    const trialFullAccess = { ...explicit, userId: 'trial-wild-user', status: 'trial' as const, wildcard: true };
    const expiredWildcard = {
      userId: 'exp-wild-account', status: 'expired' as const, plan: 'team', sharedRelay: false,
      wildcard: true, updatedAt: '2026-12-02T09:00:00Z',
    };
    const revokedWildcard = {
      userId: 'rev-wild-account', status: 'revoked' as const, plan: 'team', sharedRelay: false,
      wildcard: true, updatedAt: '2026-12-01T09:00:00Z',
    };
    const expiredExplicit = {
      userId: 'exp-only-account', status: 'expired' as const, plan: 'team-relay', sharedRelay: false,
      wildcard: false, updatedAt: '2026-11-30T09:00:00Z',
    };
    const reactivated = <Row extends object>(row: Row) => ({ ...row, status: 'active' as const, sharedRelay: true });
    const respondWithEntitlements = (...entitlements: object[]) => {
      invoke.mockResolvedValueOnce({ success: true, data: { entitlements } });
    };
    const respondSaved = () => invoke.mockResolvedValueOnce({ success: true, data: { saved: true } });
    respondWithEntitlements(fullAccess, trialFullAccess, expiredWildcard, revokedWildcard, expiredExplicit, explicit);
    respondSaved();
    respondWithEntitlements(fullAccess, trialFullAccess, reactivated(expiredWildcard), revokedWildcard, expiredExplicit, explicit);
    respondSaved();
    respondWithEntitlements(
      fullAccess, trialFullAccess, reactivated(expiredWildcard), reactivated(revokedWildcard), expiredExplicit, explicit,
    );
    respondSaved();
    respondWithEntitlements(
      fullAccess, trialFullAccess, reactivated(expiredWildcard), reactivated(revokedWildcard), expiredExplicit,
      { ...explicit, sharedRelay: false },
    );

    useAppStore.setState({ language });
    useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole('button', { name: translations.settings.tabs.adminEntitlements }));
    const labels = translations.settings.admin.entitlements;
    const table = await screen.findByRole('table', { name: labels.list });
    const row = (name: RegExp) => within(screen.getByRole('table', { name: labels.list })).getByRole('row', { name });

    for (const pattern of [/full-acc/, /trial-wi/]) {
      const inherited = within(table).getByRole('row', { name: pattern });
      expect(within(inherited).queryByRole('button')).toBeNull();
      expect(within(inherited).getByText(explanation, { exact: true })).toBeTruthy();
    }
    expect(within(table).getByRole('cell', { name: 'full-acc…user' }).getAttribute('title')).toBeNull();

    for (const [pattern, statusLabel, access] of [
      [/exp-wild/, labels.statuses.expired, inactiveFullAccess],
      [/rev-wild/, labels.statuses.revoked, inactiveFullAccess],
      [/exp-only/, labels.statuses.expired, inactiveRecord],
    ] as const) {
      const inactive = row(pattern);
      expect(within(inactive).getByText(statusLabel, { exact: true })).toBeTruthy();
      expect(within(inactive).getByText(access, { exact: true })).toBeTruthy();
      expect(within(inactive).queryByText(explanation)).toBeNull();
      expect(within(inactive).getByRole('button', { name: labels.grant })).toBeTruthy();
    }
    expect(within(row(/exp-wild/)).getByText(labels.plans.team, { exact: true })).toBeTruthy();
    expect(within(row(/explicit/)).getByText(labels.enabled, { exact: true })).toBeTruthy();
    expect(within(row(/explicit/)).getByRole('button', { name: labels.revoke })).toBeTruthy();
    expect(invoke.mock.calls.filter(([, action]) => action === 'updateAdminSettings')).toEqual([]);
    expect(screen.queryByText(translations.settings.admin.saved)).toBeNull();

    for (const [pattern, account] of [[/exp-wild/, expiredWildcard], [/rev-wild/, revokedWildcard]] as const) {
      fireEvent.click(within(row(pattern)).getByRole('button', { name: labels.grant }));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('domain:admin', 'updateAdminSettings', {
        kind: 'access', userId: account.userId, enabled: true,
      }));
      await waitFor(() => {
        expect(within(row(pattern)).getByText(labels.statuses.active, { exact: true })).toBeTruthy();
        expect(within(row(pattern)).getByText(explanation, { exact: true })).toBeTruthy();
        expect(within(row(pattern)).queryByRole('button')).toBeNull();
      });
      expect(screen.getByText(translations.settings.admin.saved, { exact: true })).toBeTruthy();
    }

    fireEvent.click(within(row(/explicit/)).getByRole('button', { name: labels.revoke }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('domain:admin', 'updateAdminSettings', {
      kind: 'access', userId: explicit.userId, enabled: false,
    }));
    await waitFor(() => {
      expect(within(row(/explicit/)).getByText(labels.disabled, { exact: true })).toBeTruthy();
      expect(within(row(/explicit/)).getByRole('button', { name: labels.grant })).toBeTruthy();
    });
    expect(within(row(/explicit/)).queryByText(inactiveRecord)).toBeNull();
    expect(invoke.mock.calls.filter(([, action]) => action === 'updateAdminSettings')).toHaveLength(3);
  });
});

describe.each([['en', en], ['zh', zh]] as const)('Cloud evaluator usage in %s', (language, translations) => {
  const text = translations.settings.admin.usage;

  function openUsers() {
    useAppStore.setState({ language });
    useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
    render(<SettingsModal />);
    fireEvent.click(screen.getByRole('button', { name: translations.settings.tabs.adminUsers }));
  }

  it('renders UTC subtotal and daily rows', async () => {
    respondWithUsage(usageRows);
    openUsers();
    expect(await screen.findByRole('heading', { name: text.title })).toBeTruthy();
    const todayCalls = screen.getByText(text.todayCalls);
    expect(todayCalls.nextElementSibling?.textContent).toBe('27');
    const todayCost = screen.getByText(text.todayCost);
    expect(todayCost.nextElementSibling?.textContent).toBe('$0.0924');
    const daily = screen.getByRole('table', { name: text.daily.replace('{days}', '14') });
    expect(within(daily).getByRole('cell', { name: '2026-12-03' })).toBeTruthy();
    expect(within(daily).getByRole('cell', { name: '$0.0977' })).toBeTruthy();
  });

  it('shows empty usage without a subtotal when the read succeeds with no rows', async () => {
    respondWithUsage(emptyUsage);
    openUsers();
    expect(await screen.findByText(text.empty.replace('{days}', '14'))).toBeTruthy();
    expect(screen.queryByText(text.todayCalls)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a plain-language read failure and retry instead of empty usage', async () => {
    respondWithUsage({ status: 'unavailable' });
    respondWithUsage(usageRows);
    openUsers();
    expect((await screen.findByRole('alert')).textContent).toBe(text.unavailable);
    expect(screen.queryByText(text.empty.replace('{days}', '14'))).toBeNull();
    expect(screen.queryByText(/read failed|jev_judge_daily_usage/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: translations.settings.admin.retry }));
    expect(await screen.findByText(text.todayCalls)).toBeTruthy();
  });
});

const session = {
  id: 'disposable-private-session-id',
  user_id: 'disposable-private-account-id',
  status: 'error',
  model_name: 'MiMo',
  total_tokens: 100,
  estimated_cost: 0.004,
  total_errors: 2,
  uploaded_at: '2026-12-04T09:00:00Z',
};
const feedback: AdminFeedbackData['rows'][number] = {
  id: 'private-feedback-id',
  session_id: session.id,
  turn_id: 'private-turn-id',
  user_id: session.user_id,
  rating: -1,
  comment: 'The summary missed a meeting.',
  excerpt: null,
  uploaded_at: session.uploaded_at,
};
const detail: { detail: NonNullable<AdminSessionDetailData['detail']> } = {
  detail: {
    session: {
      ...session, app_version: '1.0', start_time: 1, duration_ms: 1200, turn_count: 1,
      total_input_tokens: 66, total_output_tokens: 34, total_tool_calls: 2, tool_success_rate: 0.5,
    },
    sentrySearchUrl: null,
    turns: [{
      id: 'private-turn-id', turn_number: 1, outcome_status: 'failure', duration_ms: 1200,
      total_input_tokens: 66, total_output_tokens: 34, tool_call_count: 2, error_count: 2,
      modelCalls: [], toolCalls: [],
    }],
    feedback: [feedback],
    scores: [{
      turn_id: 'private-turn-id', sampled_by: 'signal', reason_redacted: null, redacted: null, cost_usd: 0.001,
      dim_goal: 0, dim_orchestration: 1, dim_tools: 1, dim_permission: null, dim_safety: null, dim_artifact: null,
    }],
    scoresPartial: false,
    turnsPartial: false,
    feedbackPartial: false,
  },
};

function openTelemetry(language: 'en' | 'zh', label: string) {
  useAppStore.setState({ language });
  useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
  render(<SettingsModal />);
  fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: label }));
}

describe.each([['en', en], ['zh', zh]] as const)('Admin telemetry in %s', (language, translations) => {
  const copy = translations.settings.admin.telemetry;
  const tabs = translations.settings.tabs;
  it('renders the Sentry link with its session scope when configured', async () => {
    const href = 'https://sentry.io/organizations/demo-org/issues/?query=sessionId%3A%22test-session%22';
    invoke.mockResolvedValueOnce({ success: true, data: { rows: [session], total: 1 } })
      .mockResolvedValueOnce({ success: true, data: { detail: { ...detail.detail, sentrySearchUrl: href } } });
    openTelemetry(language, tabs.adminSessions);
    fireEvent.click(await screen.findByRole('button', { name: copy.view }));
    expect(await screen.findByRole('heading', { name: copy.errorReports })).toBeTruthy();
    const link = screen.getByRole('link', { name: copy.searchInSentry });
    expect(link.getAttribute('href')).toBe(href);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
    expect(screen.getByText(copy.sentrySearchHint)).toBeTruthy();
    expect(screen.queryByText(copy.sentryNotConfigured)).toBeNull();
  });

  it('keeps the Sentry button absent when the organization is unset', async () => {
    const record = detail.detail;
    const sentrySearchUrl = buildSentrySearchLink({}, record.session);
    invoke.mockResolvedValueOnce({ success: true, data: { rows: [session], total: 1 } })
      .mockResolvedValueOnce({ success: true, data: { detail: { ...record, sentrySearchUrl } } });
    openTelemetry(language, tabs.adminSessions);
    fireEvent.click(await screen.findByRole('button', { name: copy.view }));
    expect(await screen.findByRole('heading', { name: copy.errorReports })).toBeTruthy();
    expect(screen.queryByRole('link', { name: copy.searchInSentry })).toBeNull();
    expect(screen.getAllByText(copy.sentryNotConfigured)).toHaveLength(1);
    expect(screen.queryByText(copy.sentrySearchHint)).toBeNull();
  });
  it('shows weekly pass rates, judged counts, unscored cells and partial coverage', async () => {
    const bucket: AdminPostLaunchQualityData['buckets'][number] = {
      key: 'nov-30-signal', weekStart: '2026-11-30T00:00:00+00:00',
      appVersion: '1.0', promptVersion: '2', judgeVersion: '3', rubricVersion: '4', sampledBy: 'signal',
      dims: {
        goal: { judged: 25, passed: 23, rate: 0.92 },
        orchestration: { judged: 10, passed: 8, rate: 0.8 },
        tools: { judged: 0, passed: 0, rate: null },
        permission: { judged: 2, passed: 0, rate: 0 },
        safety: { judged: 2, passed: 2, rate: 1 },
        artifact: { judged: 8, passed: 6, rate: 0.75 },
      },
    };
    invoke.mockResolvedValueOnce({ success: true, data: {
      partial: true,
      buckets: [
        bucket,
        { ...bucket, key: 'nov-30-sample', sampledBy: 'sample', rubricVersion: '5' },
      ],
    } });
    openTelemetry(language, tabs.adminQuality);
    const table = await screen.findByRole('table', { name: tabs.adminQuality });
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent))
      .toEqual([copy.weeklyQuality.week, ...Object.values(copy.dimensions)]);
    const [, signal, sample] = within(table).getAllByRole('row');
    const signalCells = within(signal);
    expect(signalCells.getByText(language === 'zh' ? '2026年11月30日' : 'Nov 30, 2026')).toBeTruthy();
    expect(signalCells.getByText(copy.weeklyQuality.signal)).toBeTruthy();
    expect(signalCells.getByText('3 · 4')).toBeTruthy();
    expect(within(sample).getByText(copy.weeklyQuality.sample)).toBeTruthy();
    expect(within(sample).getByText('3 · 5')).toBeTruthy();
    for (const label of ['92%', '23/25', '—', '0%', '0/2']) expect(signalCells.getByText(label)).toBeTruthy();
    expect(signalCells.getByText('0%').classList.contains('text-badge-danger')).toBe(true);
    expect(signalCells.getByText('80%').classList.contains('text-badge-danger')).toBe(false);
    expect(screen.getByText(copy.weeklyQuality.partial)).toBeTruthy();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('domain:admin', 'getSettingsPostLaunchQuality', undefined);
  });

  it('shows the standard Retry state for a quality read error and recovers to empty', async () => {
    invoke.mockResolvedValueOnce({ success: false, error: { code: 'INTERNAL_ERROR', message: 'RAW_SQL_ERROR' } })
      .mockResolvedValueOnce({ success: true, data: { buckets: [], partial: false } });
    openTelemetry(language, tabs.adminQuality);
    expect((await screen.findByRole('alert')).textContent).toContain(translations.settings.admin.loadError);
    expect(screen.queryByText(/RAW_SQL_ERROR|INTERNAL_ERROR/)).toBeNull();
    expect(screen.queryByText(copy.weeklyQuality.empty)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: translations.settings.admin.retry }));
    expect(await screen.findByText(copy.weeklyQuality.empty)).toBeTruthy();
    expect(screen.queryByText(copy.weeklyQuality.partial)).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  const paging = [
    ['listSettingsSessions', tabs.adminSessions, copy.sessionsEmpty, { rows: [], total: 0 }],
    ['listSettingsErrors', tabs.adminErrors, copy.errorsEmpty, { rows: [], total: 0, rollup: { days: [], partial: false } }],
    ['listSettingsFeedback', tabs.adminFeedback, copy.feedbackEmpty, { rows: [], total: 0 }],
  ] as const;

  it.each(paging)('renders plain read failure and Retry leading to empty for %s', async (action, label, empty, data) => {
    invoke.mockResolvedValueOnce({ success: false, error: { code: 'INTERNAL_ERROR', message: 'RAW_SQL_ERROR' } })
      .mockResolvedValueOnce({ success: true, data });
    openTelemetry(language, label);
    expect((await screen.findByRole('alert')).textContent).toContain(translations.settings.admin.loadError);
    expect(screen.queryByText(/RAW_SQL_ERROR|INTERNAL_ERROR/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: translations.settings.admin.retry }));
    expect(await screen.findByText(empty)).toBeTruthy();
    expect(invoke).toHaveBeenNthCalledWith(2, 'domain:admin', action, { page: 1 });
  });

  it('opens a trimmed typed session ID outside the current list, handles an unknown ID, and returns', async () => {
    invoke.mockImplementation((_channel, action, payload) => Promise.resolve({
      success: true,
      data: action === 'getSettingsSessionDetail'
        ? (payload.id === session.id ? detail : { detail: null })
        : { rows: [], total: 0 },
    }));
    openTelemetry(language, tabs.adminSessions);
    const input = () => screen.getByRole('textbox', { name: copy.sessionLookupLabel });
    const open = () => screen.getByRole('button', { name: copy.openSession }) as HTMLButtonElement;
    const back = () => fireEvent.click(screen.getByRole('button', { name: copy.back.replace('{list}', tabs.adminSessions) }));

    expect(await screen.findByText(copy.sessionsEmpty)).toBeTruthy();
    fireEvent.change(input(), { target: { value: '   ' } });
    expect(open().disabled).toBe(true);
    fireEvent.click(open());
    expect(invoke).toHaveBeenCalledExactlyOnceWith('domain:admin', 'listSettingsSessions', { page: 1 });

    fireEvent.change(input(), { target: { value: `  ${session.id}  ` } });
    fireEvent.click(open());
    expect(await screen.findByRole('table', { name: copy.quality })).toBeTruthy();
    expect(invoke).toHaveBeenLastCalledWith('domain:admin', 'getSettingsSessionDetail', { id: session.id });
    back();
    expect(await screen.findByText(copy.sessionsEmpty)).toBeTruthy();

    fireEvent.change(input(), { target: { value: 'unknown-session' } });
    fireEvent.click(open());
    expect(await screen.findByText(copy.deleted)).toBeTruthy();
    expect(invoke).toHaveBeenLastCalledWith('domain:admin', 'getSettingsSessionDetail', { id: 'unknown-session' });
    back();
    expect(await screen.findByText(copy.sessionsEmpty)).toBeTruthy();
  });

  it('opens a deleted session and returns from its localized message', async () => {
    invoke.mockImplementation((_channel, action) => Promise.resolve({
      success: true,
      data: action === 'getSettingsSessionDetail' ? { detail: null } : { rows: [session], total: 55 },
    }));
    openTelemetry(language, tabs.adminSessions);
    fireEvent.click(await screen.findByRole('button', { name: copy.view }));
    expect(await screen.findByText(copy.deleted)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy.back.replace('{list}', tabs.adminSessions) }));
    expect(await screen.findByRole('table', { name: tabs.adminSessions })).toBeTruthy();
  });

  it.each([
    ['listSettingsSessions', tabs.adminSessions, { rows: [session], total: 55 }],
    ['listSettingsErrors', tabs.adminErrors, { rows: [session], total: 55, rollup: { days: [], partial: false } }],
    ['listSettingsFeedback', tabs.adminFeedback, { rows: [feedback], total: 55 }],
  ] as const)('keeps page 2 on row → detail → back for %s', async (action, label, data) => {
    invoke.mockImplementation((_channel, method) => Promise.resolve({
      success: true, data: method === 'getSettingsSessionDetail' ? detail : data,
    }));
    openTelemetry(language, label);
    fireEvent.click(await screen.findByRole('button', { name: copy.next }));
    const pageTwo = copy.page.replace('{page}', '2').replace('{total}', '2');
    expect(await screen.findByText(pageTwo)).toBeTruthy();
    expect(invoke).toHaveBeenLastCalledWith('domain:admin', action, { page: 2 });
    const table = screen.getByRole('table', { name: label });
    fireEvent.click(within(table).getAllByRole('row')[1]);
    expect(await screen.findByRole('heading', { name: copy.detail })).toBeTruthy();
    expect(await screen.findByRole('table', { name: copy.quality })).toBeTruthy();
    expect(screen.getByRole('table', { name: copy.sessionFeedback })).toBeTruthy();
    expect(screen.getByText(copy.turn.replace('{number}', '1'))).toBeTruthy();
    expect(screen.queryByRole('table', { name: label })).toBeNull();
    expect(screen.getByRole('main').textContent).not.toMatch(/disposable-private-session-id|disposable-private-account-id|private-turn-id/);
    expect(screen.getByRole('main').textContent).toContain('disposab…t-id');
    expect(invoke).toHaveBeenLastCalledWith('domain:admin', 'getSettingsSessionDetail', { id: session.id });
    fireEvent.click(screen.getByRole('button', { name: copy.back.replace('{list}', label) }));
    expect(await screen.findByText(pageTwo)).toBeTruthy();
    expect(invoke).toHaveBeenLastCalledWith('domain:admin', action, { page: 2 });
  });
});
