// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type ConnectorStatusSummary } from '../../../src/shared/ipc';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { CronMailEventFields } from '../../../src/renderer/components/features/cron/CronMailEventFields';
import { NativeConnectorsSection } from '../../../src/renderer/components/features/settings/sections/NativeConnectorsSection';
import { WorkbenchConnectorRecoverySheet } from '../../../src/renderer/components/workbench/WorkbenchConnectorRecoverySheet';
import { buildWorkbenchCapabilityRegistry } from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import { getWorkbenchCapabilityQuickActions } from '../../../src/renderer/utils/workbenchQuickActions';

const { invokeDomain, listMailSources } = vi.hoisted(() => ({
  invokeDomain: vi.fn(),
  listMailSources: vi.fn(),
}));

vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const ipcService = { ...original.ipcService, invokeDomain };
  return { ...original, ipcService, default: ipcService };
});
vi.mock('../../../src/renderer/services/cronClient', () => ({ cronClient: { listMailSources } }));

const CATALOGUE = zh.settings.nativeConnectors;
const statuses: ConnectorStatusSummary[] = [
  { id: 'mail', label: 'Mail', connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] },
  { id: 'calendar', label: 'Calendar', connected: false, readiness: 'unchecked', settingsPane: 'calendars', capabilities: [] },
  { id: 'reminders', label: 'Reminders', connected: false, readiness: 'failed', errorCode: 'not_authorized', capabilities: [] },
];

function workbenchConnector(status: ConnectorStatusSummary, selected: boolean) {
  return buildWorkbenchCapabilityRegistry({
    mountedSkills: [],
    availableSkills: [],
    selectedSkillIds: [],
    connectorStatuses: [status],
    selectedConnectorIds: selected ? [status.id] : [],
    mcpServerStates: [],
    selectedMcpServerIds: [],
  }).connectors[0];
}

function* rendererFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* rendererFiles(path);
    else if (/\.[cm]?[jt]sx?$/.test(path)) yield path;
  }
}

function isWorkbenchProjection(file: string, node: ts.Identifier | ts.StringLiteral): boolean {
  if (file !== 'src/renderer/hooks/useWorkbenchCapabilities.ts') return false;
  if (ts.isStringLiteral(node)) {
    return ts.isLiteralTypeNode(node.parent)
      && node.parent.parent.getText() === "'errorCode' | 'settingsPane' | 'detailCode'";
  }
  const parent = node.parent;
  const property = ts.isPropertyAccessExpression(parent) ? parent.parent : parent;
  return ts.isPropertyAssignment(property) && property.getText() === 'settingsPane: connector?.settingsPane';
}

describe('connector access recovery entry gate', () => {
  const originalLanguage = useAppStore.getState().language;
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    useAppStore.setState({ language: originalLanguage });
  });

  it('keeps connector status denial and System Settings IPC in the shared module', () => {
    const violations: string[] = [];
    for (const path of rendererFiles('src/renderer')) {
      if (path.startsWith('src/renderer/i18n/') || path === 'src/renderer/utils/connectorDeniedRecovery.ts') continue;
      const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      const scan = (node: ts.Node): void => {
        if (ts.isIdentifier(node) || ts.isStringLiteral(node)) {
          const token = node.text;
          // Tool execution metadata is a separate protocol and does not read ConnectorStatusSummary.
          const toolMetadataCode = path === 'src/renderer/utils/toolExecutionPresentation.ts'
            && token === 'not_authorized'
            && (ts.isLiteralTypeNode(node.parent)
              || (ts.isBinaryExpression(node.parent) && ['metadata?.code', 'rawCode'].includes(node.parent.left.getText())));
          if (token === 'openAutomationSettings' || token === 'openCalendarSettings'
            || (token === 'settingsPane' && !isWorkbenchProjection(path, node))
            || (token === 'not_authorized' && !toolMetadataCode)) {
            const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
            violations.push(`${path}:${line + 1}: ${token} must go through connectorDeniedRecovery`);
          }
        }
        ts.forEachChild(node, scan);
      };
      scan(file);
    }
    expect(violations).toEqual([]);
  });

  it.each(statuses)('workbench renders denied $id with System Settings first and Check second', async (status) => {
    useAppStore.setState({ language: 'zh' });
    const selected = workbenchConnector(status, true);
    expect(selected.blockedReason?.code).toBe('connector_auth_failed');
    const capability = workbenchConnector(status, false);
    expect(getWorkbenchCapabilityQuickActions(capability, { includeUnselected: true }).slice(0, 2)).toMatchObject([
      { kind: 'open_connector_system_settings', emphasis: 'primary' },
      { kind: 'probe_connector', emphasis: 'secondary' },
    ]);
    invokeDomain.mockResolvedValue({ opened: false });
    render(<WorkbenchConnectorRecoverySheet capability={capability} onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: CATALOGUE.openAutomationSettings, exact: true });
    expect(screen.getByRole('button', { name: CATALOGUE.actions.probe.label, exact: true })).toBeTruthy();
    fireEvent.click(button);
    const calendar = status.id === 'calendar';
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, calendar ? 'openCalendarSettings' : 'openAutomationSettings');
    expect((await screen.findByRole('alert')).textContent).toBe(
      zh.connectorRecovery.settingsUnavailable[calendar ? 'calendars' : 'automation'],
    );
  });

  it('workbench keeps the original repair action for a Calendar that has never been checked', () => {
    useAppStore.setState({ language: 'zh' });
    const capability = workbenchConnector({
      id: 'calendar', label: 'Calendar', connected: false, readiness: 'unchecked', capabilities: [],
    }, true);
    expect(capability.blockedReason?.code).toBe('connector_unverified');
    expect(getWorkbenchCapabilityQuickActions(capability)[0]).toMatchObject({
      kind: 'repair_connector_permission', emphasis: 'primary',
    });
    render(<WorkbenchConnectorRecoverySheet capability={capability} onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: CATALOGUE.openAutomationSettings, exact: true })).toBeNull();
  });

  it.each(['grid', 'diagnostic'] as const)('connectors %s shows a System Settings button for every denied connector', async (presentation) => {
    useAppStore.setState({ language: 'zh' });
    invokeDomain.mockImplementation(async (_domain, action: string) => {
      if (action === 'listStatuses') return statuses;
      if (action === 'listNativeInventory') return statuses.map(({ id, label }) => ({ id, label, enabled: true }));
      return { opened: false };
    });
    render(<NativeConnectorsSection presentation={presentation} />);
    const buttons = await screen.findAllByRole('button', { name: CATALOGUE.openAutomationSettings, exact: true });
    expect(buttons).toHaveLength(statuses.length);
    const calendarButton = presentation === 'grid'
      ? within(screen.getByTestId('native-connector-card-calendar')).getByRole('button', { name: CATALOGUE.openAutomationSettings })
      : buttons[1];
    fireEvent.click(calendarButton);
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, 'openCalendarSettings');
    expect((await screen.findByRole('alert')).textContent).toBe(zh.connectorRecovery.settingsUnavailable.calendars);
  });

  it('mail trigger editor renders the System Settings action and shows the path when opening fails', async () => {
    useAppStore.setState({ language: 'zh' });
    listMailSources.mockResolvedValue({ ok: false, reason: 'not-authorized' });
    invokeDomain.mockResolvedValue({ opened: false });
    render(<CronMailEventFields
      accountId="" mailbox="" maxRunBudget="" violation={null}
      onAccountChange={vi.fn()} onMailboxChange={vi.fn()} onBudgetChange={vi.fn()}
    />);
    const banner = await screen.findByTestId('cron-event-mail-unavailable');
    fireEvent.click(within(banner).getByRole('button', { name: CATALOGUE.openAutomationSettings, exact: true }));
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, 'openAutomationSettings');
    expect((await within(banner).findByRole('alert')).textContent).toBe(zh.connectorRecovery.settingsUnavailable.automation);
  });
});
