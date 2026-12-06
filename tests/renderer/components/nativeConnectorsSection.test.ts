// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConnectorStatusSummary,
  NativeConnectorInventoryItem,
} from '../../../src/shared/ipc';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import {
  NativeConnectorsSection,
  NativeConnectorItems,
  RuntimeConnectorItems,
  buildNativeConnectorRows,
  buildRuntimeConnectorRows,
  getNativeConnectorLifecycleActions,
  getNativeConnectorLifecycleRequest,
  getNativeConnectorReadiness,
  getRuntimeConnectorLifecycleActions,
  getRuntimeConnectorLifecycleRequest,
  getRuntimeConnectorReadiness,
} from '../../../src/renderer/components/features/settings/sections/NativeConnectorsSection';

const { mockInvokeDomain, testLocale } = vi.hoisted(() => ({
  mockInvokeDomain: vi.fn(),
  testLocale: { value: 'zh' as 'zh' | 'en' },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => testLocale.value === 'zh'
    ? { t: zh, language: 'zh' }
    : { t: en, language: 'en' },
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: mockInvokeDomain },
}));

const inventory: NativeConnectorInventoryItem[] = [
  { id: 'calendar', label: 'Calendar', enabled: true },
  { id: 'mail', label: 'Mail', enabled: false },
];

const statuses: ConnectorStatusSummary[] = [
  {
    id: 'calendar',
    label: 'Calendar',
    connected: false,
    readiness: 'failed',
    detailCode: 'automation_not_authorized',
    actions: ['repair_permissions', 'disconnect', 'remove'],
    capabilities: ['list_events'],
    checkedAt: 1_713_456_000_000,
  },
  {
    id: 'browser-workbench',
    label: 'Browser Workbench',
    connected: true,
    readiness: 'ready',
    detail: 'Browser session available',
    actions: ['disconnect'],
    capabilities: ['open_page', 'screenshot'],
    checkedAt: 1_713_456_100_000,
  },
  {
    id: 'recipe-runner',
    label: 'Recipe Runner',
    connected: false,
    readiness: 'failed',
    error: 'Recipe runtime unavailable',
    capabilities: ['run_recipe'],
  },
];

describe('NativeConnectorsSection helpers', () => {
  it('joins native inventory with connector statuses and keeps disabled items visible', () => {
    const rows = buildNativeConnectorRows(inventory, statuses);

    expect(rows[0]).toMatchObject({
      id: 'calendar',
      enabled: true,
      status: {
        readiness: 'failed',
        detailCode: 'automation_not_authorized',
      },
    });
    expect(rows[1]).toMatchObject({
      id: 'mail',
      enabled: false,
      status: undefined,
    });
  });

  it('extracts runtime connector statuses that are not part of the native inventory', () => {
    const rows = buildRuntimeConnectorRows(inventory, statuses);

    expect(rows.map((row) => row.id)).toEqual(['browser-workbench', 'recipe-runner']);
    expect(rows[0]).toMatchObject({
      label: 'Browser Workbench',
      readiness: 'ready',
      capabilities: ['open_page', 'screenshot'],
    });
  });

  it('maps readiness and lifecycle actions for enabled native connectors', () => {
    const [calendar, mail] = buildNativeConnectorRows(inventory, statuses);

    expect(getNativeConnectorReadiness(calendar).label).toBe('检查失败');
    expect(getNativeConnectorLifecycleActions(calendar)).toEqual([
      'probe',
      'repair_permissions',
      'disconnect',
      'remove',
    ]);
    expect(getNativeConnectorReadiness(mail).label).toBe('已停用');
    expect(getNativeConnectorLifecycleActions(mail)).toEqual([]);
  });

  it('maps readiness and safe lifecycle actions for runtime connectors', () => {
    const [browser, recipe] = buildRuntimeConnectorRows(inventory, statuses);

    expect(getRuntimeConnectorReadiness(browser).label).toBe('可用');
    expect(getRuntimeConnectorLifecycleActions(browser)).toEqual(['retry', 'probe']);
    expect(getRuntimeConnectorReadiness(recipe).label).toBe('检查失败');
    expect(getRuntimeConnectorLifecycleActions(recipe)).toEqual(['retry', 'probe']);
  });

  it('does not expose native-only lifecycle actions for runtime connectors', () => {
    const rows = buildRuntimeConnectorRows(inventory, statuses);
    const actions = rows.flatMap((row) => getRuntimeConnectorLifecycleActions(row));

    expect(actions).toEqual(['retry', 'probe', 'retry', 'probe']);
    expect(actions).not.toContain('disconnect');
    expect(actions).not.toContain('remove');
  });

  it('only enables runtime safe actions when the status is actionable', () => {
    const idle: ConnectorStatusSummary = {
      id: 'idle',
      label: 'Idle Runtime',
      connected: false,
      readiness: 'ready',
      actions: [],
      capabilities: [],
    };

    expect(getRuntimeConnectorLifecycleActions(idle)).toEqual([]);
    expect(getRuntimeConnectorLifecycleActions({ ...idle, readiness: 'unchecked' })).toEqual(['retry', 'probe']);
  });

  it('maps UI lifecycle actions to existing connector IPC actions', () => {
    expect(getNativeConnectorLifecycleRequest('calendar', 'probe')).toEqual({
      ipcAction: 'probe',
      payload: { connectorId: 'calendar' },
    });
    expect(getNativeConnectorLifecycleRequest('calendar', 'repair_permissions')).toEqual({
      ipcAction: 'repairPermission',
      payload: { connectorId: 'calendar' },
    });
    expect(getNativeConnectorLifecycleRequest('calendar', 'disconnect')).toEqual({
      ipcAction: 'disconnect',
      payload: { connectorId: 'calendar' },
    });
    expect(getNativeConnectorLifecycleRequest('calendar', 'remove')).toEqual({
      ipcAction: 'remove',
      payload: { connectorId: 'calendar' },
    });
  });

  it('maps runtime lifecycle actions to retry/probe connector IPC actions', () => {
    expect(getRuntimeConnectorLifecycleRequest('browser-workbench', 'retry')).toEqual({
      ipcAction: 'retry',
      payload: { connectorId: 'browser-workbench' },
    });
    expect(getRuntimeConnectorLifecycleRequest('browser-workbench', 'probe')).toEqual({
      ipcAction: 'probe',
      payload: { connectorId: 'browser-workbench' },
    });
  });

  it('keeps disconnect/remove available when an enabled status has no native actions', () => {
    const [row] = buildNativeConnectorRows(
      [{ id: 'calendar', label: 'Calendar', enabled: true }],
      [{
        id: 'calendar',
        label: 'Calendar',
        connected: false,
        readiness: 'unavailable',
        actions: [],
        capabilities: [],
      }],
    );

    expect(getNativeConnectorLifecycleActions(row)).toEqual(['probe', 'disconnect', 'remove']);
  });
});

describe('NativeConnectorItems', () => {
  it('renders readiness, available actions and lifecycle buttons', () => {
    const rows = buildNativeConnectorRows(inventory, statuses);
    const html = renderToStaticMarkup(React.createElement(NativeConnectorItems, {
      rows,
      locale: 'zh-CN',
      busyKey: null,
      onToggle: vi.fn(),
      onLifecycleAction: vi.fn(),
    }));

    expect(html).toContain('日历');
    expect(html).toContain('检查失败');
    expect(html).toContain('可用动作: 检查、修复权限、断开、移除');
    expect(html).toContain(zh.settings.nativeConnectors.grid.detailCode.automation_not_authorized.replaceAll('{name}', '日历').replaceAll('>', '&gt;'));
    expect(html).toContain('检查');
    expect(html).toContain('修复权限');
    expect(html).toContain('断开');
    expect(html).toContain('移除');
    expect(html).toContain('邮件');
    expect(html).toContain('已停用');
  });

  it('marks the active action as loading and disables controls for the same connector', () => {
    const [row] = buildNativeConnectorRows([inventory[0]], statuses);
    const html = renderToStaticMarkup(React.createElement(NativeConnectorItems, {
      rows: [row],
      locale: 'zh-CN',
      busyKey: 'calendar:probe',
      onToggle: vi.fn(),
      onLifecycleAction: vi.fn(),
    }));

    expect(html).toContain('检查中');
    expect(html).toContain('disabled=""');
  });

  it('does not render lifecycle buttons for disabled connectors', () => {
    const rows = buildNativeConnectorRows([inventory[1]], []);
    const view = render(React.createElement(NativeConnectorItems, {
      rows,
      locale: 'zh-CN',
      busyKey: null,
      onToggle: vi.fn(),
      onLifecycleAction: vi.fn(),
    }));

    expect(view.container.textContent).toContain('邮件');
    expect(view.container.textContent).toContain('已停用');
    const presets = view.getByRole('button', { name: zh.settings.connectorPresets.title });
    expect(presets.getAttribute('aria-expanded')).toBe('false');
    expect(view.getAllByRole('button')).toEqual([presets]);
  });
});

describe('RuntimeConnectorItems', () => {
  it('renders readiness, details, capabilities and safe lifecycle buttons', () => {
    const rows = buildRuntimeConnectorRows(inventory, statuses);
    const html = renderToStaticMarkup(React.createElement(RuntimeConnectorItems, {
      rows,
      locale: 'zh-CN',
      busyKey: null,
      onLifecycleAction: vi.fn(),
    }));

    expect(html).toContain('Browser Workbench');
    expect(html).toContain('可用');
    expect(html).toContain('已连接');
    expect(html).toContain('能力: open_page、screenshot');
    expect(html).toContain('Browser session available');
    expect(html).toContain('Recipe Runner');
    expect(html).toContain('检查失败');
    expect(html).toContain('Recipe runtime unavailable');
    expect(html).toContain('可用动作: 重试、检查');
    expect(html).toContain('重试');
    expect(html).toContain('检查');
  });

  it('does not render disconnect or remove buttons for runtime connectors', () => {
    const rows = buildRuntimeConnectorRows(inventory, statuses);
    const html = renderToStaticMarkup(React.createElement(RuntimeConnectorItems, {
      rows,
      locale: 'zh-CN',
      busyKey: null,
      onLifecycleAction: vi.fn(),
    }));

    expect(html).not.toContain('断开');
    expect(html).not.toContain('移除');
  });

  it('marks runtime actions as loading and disables controls for the same connector', () => {
    const [row] = buildRuntimeConnectorRows(inventory, statuses);
    const html = renderToStaticMarkup(React.createElement(RuntimeConnectorItems, {
      rows: [row],
      locale: 'zh-CN',
      busyKey: 'browser-workbench:retry',
      onLifecycleAction: vi.fn(),
    }));

    expect(html).toContain('重试中');
    expect(html).toContain('disabled=""');
  });
});

describe('NativeConnectorsSection diagnostic presentation', () => {
  const diagnosticInventory: NativeConnectorInventoryItem[] = [
    { id: 'calendar', label: 'Calendar', enabled: false },
    { id: 'mail', label: 'Mail', enabled: false },
  ];
  const diagnosticStatuses: ConnectorStatusSummary[] = [
    {
      id: 'calendar',
      label: 'Calendar',
      connected: false,
      readiness: 'ready',
      capabilities: [],
    },
    {
      id: 'mail',
      label: 'Mail',
      connected: false,
      readiness: 'ready',
      capabilities: [],
    },
    {
      id: 'reminders',
      label: 'Reminders',
      connected: false,
      readiness: 'ready',
      capabilities: [],
    },
  ];

  beforeEach(() => {
    mockInvokeDomain.mockImplementation((_domain: string, action: string) => {
      if (action === 'listNativeInventory') return Promise.resolve(diagnosticInventory);
      if (action === 'listStatuses') return Promise.resolve(diagnosticStatuses);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    cleanup();
    mockInvokeDomain.mockReset();
  });

  it('uses localized Chinese labels for both diagnostic row types without internal ids', async () => {
    testLocale.value = 'zh';
    render(React.createElement(NativeConnectorsSection));

    expect(await screen.findByText('日历')).toBeTruthy();
    expect(screen.getByText('邮件')).toBeTruthy();
    expect(screen.getByText('提醒事项')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/id:\s*(calendar|mail|reminders)/i);
  });

  it('uses English labels for both diagnostic row types without internal ids', async () => {
    testLocale.value = 'en';
    render(React.createElement(NativeConnectorsSection));

    expect(await screen.findByText('Calendar')).toBeTruthy();
    expect(screen.getByText('Mail')).toBeTruthy();
    expect(screen.getByText('Reminders')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/id:\s*(calendar|mail|reminders)/i);
  });

  for (const language of ['zh', 'en'] as const) {
    it(`list checkbox shows a state word and an opposite action aria-label in ${language}`, async () => {
      testLocale.value = language;
      mockInvokeDomain.mockImplementation((_domain: string, action: string) => {
        if (action === 'listNativeInventory') {
          return Promise.resolve([
            { id: 'calendar', label: 'Calendar', enabled: true },
            { id: 'mail', label: 'Mail', enabled: false },
          ]);
        }
        if (action === 'listStatuses') return Promise.resolve(diagnosticStatuses);
        return Promise.resolve(undefined);
      });
      const t = (language === 'zh' ? zh : en).settings.nativeConnectors;
      render(React.createElement(NativeConnectorsSection));

      await screen.findByText(t.grid.labels.calendar);
      const boxes = screen.getAllByRole('checkbox');
      const off = boxes.find((b) => !(b as HTMLInputElement).checked) as HTMLInputElement;
      const on = boxes.find((b) => (b as HTMLInputElement).checked) as HTMLInputElement;
      expect(off.closest('label')?.querySelector('span')?.textContent).toBe(t.disabled);
      expect(on.closest('label')?.querySelector('span')?.textContent).toBe(t.enabled);
      expect(off.getAttribute('aria-label')).toBe(`${t.enableAction} ${t.grid.labels.mail}`);
      expect(on.getAttribute('aria-label')).toBe(`${t.disableAction} ${t.grid.labels.calendar}`);
      expect(t.enabled).not.toBe(t.enableAction);
    });
  }
});
