// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminUsersData } from '../../../src/shared/ipc/schemas/adminSettings';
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
  it('shows exactly the three Admin tabs and the usage search result for a verified administrator', async () => {
    respondWithUsage(usageRows);
    useAuthStore.setState({ user: administrator, sessionTrustState: 'verified' });
    render(<SettingsModal />);
    const nav = within(screen.getByRole('navigation'));
    expect(nav.getByText('Admin')).toBeTruthy();
    for (const name of ['Users', 'Entitlements', 'Shared relays']) expect(nav.getByRole('button', { name })).toBeTruthy();
    searchAdmin();
    fireEvent.click(screen.getByText('Cloud evaluator usage'));
    expect(await screen.findByRole('heading', { name: 'Cloud evaluator usage' })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('domain:admin', 'listSettingsUsers', undefined);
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
    useAppStore.setState({ settingsInitialTab: 'adminEntitlements' });
    render(<SettingsModal />);
    const nav = within(screen.getByRole('navigation'));
    expect(nav.queryByText('Admin')).toBeNull();
    for (const name of ['Users', 'Entitlements', 'Shared relays']) expect(nav.queryByRole('button', { name })).toBeNull();
    searchAdmin();
    expect(screen.getByText(en.settings.searchNoResults)).toBeTruthy();
    expect(screen.queryByText('Cloud evaluator usage')).toBeNull();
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
