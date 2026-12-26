// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorStatusSummary, NativeConnectorInventoryItem } from '../../../src/shared/ipc';
import { CapabilityHubPage } from '../../../src/renderer/components/features/capabilityHub/CapabilityHubPage';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const { mockInvokeDomain } = vi.hoisted(() => ({
  mockInvokeDomain: vi.fn<(domain: string, action: string, payload?: unknown) => Promise<unknown>>(),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: mockInvokeDomain },
}));

vi.mock('../../../src/renderer/components/features/expert/ExpertPanel', () => ({
  ExpertPanel: () => React.createElement('div', { 'data-testid': 'experts-panel' }),
}));

vi.mock('../../../src/renderer/hooks/useMcpStatus', () => ({
  requestMcpStatusReload: vi.fn(),
  useMcpStatus: () => ({
    status: { connectedServers: [], toolCount: 0, resourceCount: 0 },
    isLoading: false,
    reload: vi.fn(),
  }),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({ mcpServers: [] }),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchInsights', () => ({
  useWorkbenchInsights: () => ({ history: [] }),
}));

const copy = zh.settings.nativeConnectors;
const cardId = 'native-connector-card-calendar';
const inventory: NativeConnectorInventoryItem[] = [{ id: 'calendar', label: 'Calendar', enabled: true }];
const unchecked: ConnectorStatusSummary = {
  id: 'calendar',
  label: 'Calendar',
  connected: false,
  readiness: 'unchecked',
  detailCode: 'unchecked',
  capabilities: ['list_events'],
  actions: ['repair_permissions', 'disconnect', 'remove'],
};
const denied: ConnectorStatusSummary = {
  ...unchecked,
  detailCode: 'calendar_denied',
  settingsPane: 'calendars',
  checkedAt: 1_700_000_000_000,
};
const granted: ConnectorStatusSummary = {
  ...unchecked,
  connected: true,
  readiness: 'ready',
  detailCode: 'ready',
  actions: ['disconnect', 'remove'],
  checkedAt: 1_700_000_000_000,
};

function mount(probedStatus: ConnectorStatusSummary) {
  let current = unchecked;
  mockInvokeDomain.mockImplementation(async (domain, action) => {
    if (domain !== 'domain:connector') return undefined;
    switch (action) {
      case 'listNativeInventory': return inventory;
      case 'listStatuses': return [current];
      case 'probe':
        current = probedStatus;
        return [current];
      case 'openCalendarSettings': return { opened: true };
      default: return undefined;
    }
  });

  useAppStore.setState({ capabilityHubTab: 'connectors', language: 'zh' });
  render(React.createElement(CapabilityHubPage));
  // The first render waits for the production lazy tab to load in the Vitest worker.
  return screen.findByTestId(cardId, {}, { timeout: 8_000 });
}

async function check(card: HTMLElement) {
  const button = within(card).getByRole<HTMLButtonElement>('button', { name: copy.actions.probe.label });
  expect(button.disabled).toBe(false);
  const beforeCheck = mockInvokeDomain.mock.calls.length;
  await act(async () => {
    fireEvent.click(button);
  });
  expect(button.disabled).toBe(false);
  // Check renders its own status response; only a later remount should request statuses again.
  expect(mockInvokeDomain.mock.calls.slice(beforeCheck)).toEqual([
    ['domain:connector', 'probe', { connectorId: 'calendar' }],
  ]);
}

async function switchAwayAndBack(original: HTMLElement, printEvidence = false) {
  const expertsTab = screen.getByTestId('capability-hub-tab-experts');
  fireEvent.click(expertsTab);
  const experts = await screen.findByTestId('experts-panel');
  const hiddenCard = screen.queryByTestId(cardId);
  expect(expertsTab.getAttribute('aria-selected')).toBe('true');
  expect(hiddenCard).toBeNull();
  expect(original.isConnected).toBe(false);
  if (printEvidence) {
    process.stdout.write(`Experts tab DOM: ${experts.outerHTML}; Calendar card: ${hiddenCard}\n`);
  }

  const beforeRemount = mockInvokeDomain.mock.calls.length;
  fireEvent.click(screen.getByTestId('capability-hub-tab-connectors'));
  const remounted = await screen.findByTestId(cardId);
  expect(remounted).not.toBe(original);
  expect(mockInvokeDomain.mock.calls.slice(beforeRemount)).toContainEqual(['domain:connector', 'listStatuses']);
  return remounted;
}

function expectDenied(card: HTMLElement) {
  expect(card.querySelector('span.text-badge-danger')?.textContent).toBe(copy.readiness.failed);
  expect(card.querySelector('p')?.textContent).toBe(copy.grid.detailCode.calendar_denied);
  expect(card.textContent).not.toMatch(/osascript|not_authorized|settingsPane|calendar_denied|denied/i);
  return within(card).getByRole('button', { name: copy.openAutomationSettings });
}

function expectGranted(card: HTMLElement) {
  expect(within(card).getByText(copy.readiness.ready, { exact: true })).toBeTruthy();
  expect(within(card).queryByRole('button', { name: copy.openAutomationSettings })).toBeNull();
}

function expectProbes(count: number) {
  expect(mockInvokeDomain.mock.calls.filter(([, action]) => action === 'probe')).toEqual(
    Array.from({ length: count }, () => ['domain:connector', 'probe', { connectorId: 'calendar' }]),
  );
}

describe('CapabilityHubPage Calendar checks across tab switches', () => {
  const initialAppState = useAppStore.getState();

  afterEach(() => {
    cleanup();
    mockInvokeDomain.mockReset();
    useAppStore.setState(initialAppState, true);
  });

  it('keeps the denied reason and Calendar settings button after a second Check', async () => {
    const card = await mount(denied);
    expect(within(card).getByText(copy.readiness.unchecked, { exact: true })).toBeTruthy();
    await check(card);
    expectDenied(card);
    expectProbes(1);
    process.stdout.write(`Denied before leaving: ${card.textContent}\n`);

    const remounted = await switchAwayAndBack(card, true);
    expectDenied(remounted);
    await check(remounted);
    const settingsButton = expectDenied(remounted);
    expectProbes(2);
    process.stdout.write(`Denied after returning and re-checking: ${remounted.textContent}\n`);

    await act(async () => {
      fireEvent.click(settingsButton);
    });
    expect(mockInvokeDomain).toHaveBeenCalledWith('domain:connector', 'openCalendarSettings');
    process.stdout.write(`invokeDomain calls: ${JSON.stringify(mockInvokeDomain.mock.calls)}\n`);
  });

  it('shows Calendar as connected after a granted Check and again after switching tabs', async () => {
    const card = await mount(granted);
    expect(within(card).getByText(copy.readiness.unchecked, { exact: true })).toBeTruthy();
    await check(card);
    expectGranted(card);

    const remounted = await switchAwayAndBack(card);
    expectGranted(remounted);
    await check(remounted);
    expectGranted(remounted);
    expectProbes(2);
    process.stdout.write(`Granted after returning and re-checking: ${remounted.textContent}\n`);
  });
});
