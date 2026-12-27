// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { ComputerSurfaceFailureKind } from '../../../src/shared/contract/desktop';
import type { MCPServerStateSummary } from '../../../src/renderer/hooks/useMcpServerStates';

const registryServers = vi.hoisted(() => ({ current: [] as MCPServerStateSummary[] }));

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  getFrontmostDesktopContext: vi.fn(async () => null),
  getNativeDesktopCapabilities: vi.fn(async () => null),
  getNativeDesktopCollectorStatus: vi.fn(async () => null),
  getNativeDesktopPermissionStatus: vi.fn(async () => null),
  isNativeDesktopAvailable: vi.fn(() => true),
  listComputerSurfaceElements: vi.fn(async () => ({ success: true, data: { metadata: { elementCount: 0, elements: [] } } })),
  listRecentNativeDesktopEvents: vi.fn(async () => []),
  observeComputerSurface: vi.fn(async () => ({ success: false, error: { code: 'TEST', message: 'test' } })),
  openNativeDesktopSystemSettings: vi.fn(async () => true),
  readComputerSurfaceState: vi.fn(async () => ({ success: false, error: { code: 'TEST', message: 'test' } })),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', async () => {
  const { buildWorkbenchCapabilityRegistry } = await import('../../../src/renderer/utils/workbenchCapabilityRegistry');
  return {
    useWorkbenchCapabilityRegistry: () => buildWorkbenchCapabilityRegistry({
      mountedSkills: [],
      availableSkills: [],
      selectedSkillIds: [],
      connectorStatuses: [],
      selectedConnectorIds: [],
      mcpServerStates: registryServers.current,
      selectedMcpServerIds: registryServers.current.map((s) => s.config.name),
    }),
  };
});

vi.mock('../../../src/renderer/hooks/useCurrentTurnCapabilityScope', () => ({
  useCurrentTurnCapabilityScope: () => null,
}));

const ipcMocks = vi.hoisted(() => ({
  invokeDomain: vi.fn(async (_domain: string, _action: string, _payload?: unknown): Promise<unknown> => []),
  on: vi.fn(() => () => undefined),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: ipcMocks,
}));

vi.mock('../../../src/renderer/stores/cronStore', () => ({
  useCronStore: () => ({
    jobs: [],
    stats: null,
    latestExecutions: {},
    isEditorOpen: false,
    editingJobId: null,
    isLoading: false,
    error: null,
    refresh: vi.fn(async () => undefined),
    triggerJob: vi.fn(async () => undefined),
    openCreateEditor: vi.fn(),
    closeEditor: vi.fn(),
  }),
}));

import { ComputerUseContent } from '../../../src/renderer/components/features/computerUse/ComputerUseContent';
import { setComputerUseSnapshot, type ComputerUseSnapshot } from '../../../src/renderer/stores/computerUseStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { localOpsEn, localOpsZh } from '../../../src/renderer/i18n/localOps';
import { explainFailureKind } from '../../../src/renderer/utils/computerUseWorkbench';
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';
import TimeCapabilityPanel, { getCalendarCapabilityRows } from '../../../src/renderer/components/features/timeCapability/TimeCapabilityPanel';
import { WorkbenchCapabilitySheetLite } from '../../../src/renderer/components/workbench/WorkbenchCapabilitySheetLite';
import {
  __resetWorkbenchCapabilityQuickActionStateForTests,
  useWorkbenchCapabilityQuickActionRunner,
} from '../../../src/renderer/hooks/useWorkbenchCapabilityQuickActionRunner';
import {
  buildWorkbenchCapabilityRegistry,
  buildWorkbenchMcpRegistryItem,
} from '../../../src/renderer/utils/workbenchCapabilityRegistry';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

const ALL_FAILURE_KINDS: ComputerSurfaceFailureKind[] = [
  'permission_denied',
  'target_app_not_running',
  'target_not_frontmost',
  'target_window_not_found',
  'ax_unavailable',
  'ax_tree_poor',
  'locator_missing',
  'locator_ambiguous',
  'coordinate_untrusted',
  'action_execution_failed',
  'evidence_unavailable',
];

function seedLastActionFailure(failureKind: string): void {
  setComputerUseSnapshot({
    capturedAtMs: Date.now(),
    nativeAvailable: true,
    capabilities: { platform: 'darwin', supportsScreenCapture: true, supportsPermissionChecks: true, supportsFrontmostContext: true, supportsBrowserContext: true },
    permissionSnapshot: {
      schemaVersion: 1,
      platform: 'darwin',
      checkedAtMs: Date.now(),
      bundleId: 'com.neo.test',
      permissions: [
        { kind: 'accessibility', label: 'Accessibility', status: 'granted', required: true },
        { kind: 'screenCapture', label: 'Screen Recording', status: 'granted', required: false },
      ],
      summary: { granted: 2, denied: 0, needsRestart: 0, wrongBundleId: 0, unknown: 0, unsupported: 0 },
    },
    collectorStatus: { running: true },
    frontmost: { appName: 'Safari', windowTitle: 'Home', capturedAtMs: Date.now() },
    recentEvents: [],
    surface: {
      id: 's1',
      mode: 'foreground_fallback',
      platform: 'darwin',
      ready: true,
      background: false,
      approvalScope: 'approved',
      targetApp: 'Safari',
      approvedApps: [],
      deniedApps: [],
      lastAction: {
        id: 'trace-secret-9988',
        targetKind: 'computer',
        toolName: 'computer_use',
        action: 'click',
        mode: 'foreground_fallback',
        startedAtMs: 1000,
        failureKind: failureKind as ComputerSurfaceFailureKind,
        recommendedAction: 'RAW_RECOMMENDED_RUN_OBSERVE_FIRST',
      },
      lastSnapshot: null,
      failureKind: null,
      blockingReasons: [],
      evidenceSummary: [],
      axQuality: null,
    },
    observation: null,
    desktopProviderError: null,
    observeError: null,
  } as unknown as ComputerUseSnapshot);
}

beforeEach(() => {
  registryServers.current = [];
  ipcMocks.invokeDomain.mockReset();
  ipcMocks.invokeDomain.mockResolvedValue([]);
  __resetWorkbenchCapabilityQuickActionStateForTests();
  useAppStore.setState({ language: 'zh' });
});

afterEach(() => {
  cleanup();
  setComputerUseSnapshot(null);
  __resetWorkbenchCapabilityQuickActionStateForTests();
  useAppStore.setState({ language: 'zh' });
});

describe('Acceptance ⑤: ComputerUseContent last-action card hides internal identifiers', () => {
  it.each(['zh', 'en'] as const)(
    '%s: renders explained title & detail for every ComputerSurfaceFailureKind plus unknown, with no raw ids or trace line',
    async (language) => {
      const copy = (language === 'en' ? localOpsEn : localOpsZh).localOps.computerUse;
      const heading = copy.lastActionTitle;

      for (const kind of [...ALL_FAILURE_KINDS, 'unknown_custom_failure_kind']) {
        useAppStore.setState({ language });
        seedLastActionFailure(kind);
        await act(async () => { render(<ComputerUseContent />); });

        const card = screen.getByRole('heading', { name: heading }).closest('section');
        expect(card).toBeTruthy();
        const text = card?.textContent ?? '';
        const expected = explainFailureKind(kind, copy);

        expect(text, `${language}/${kind} title`).toContain(expected.title);
        expect(text, `${language}/${kind} detail`).toContain(expected.detail);
        expect(text, `${language}/${kind} raw kind`).not.toContain(kind);
        expect(text, `${language}/${kind} raw recommendedAction`).not.toContain('RAW_RECOMMENDED_RUN_OBSERVE_FIRST');
        expect(text, `${language}/${kind} trace word`).not.toMatch(/\btrace\b/i);
        expect(text, `${language}/${kind} trace id`).not.toContain('trace-secret-9988');
        expect(text, `${language}/${kind} raw mode`).not.toContain('foreground_fallback');
        expect(text, `${language}/${kind} raw scope`).not.toContain('desktop_surface');
        if (language === 'en') {
          expect(text, `${language}/${kind} no CJK`).not.toMatch(CJK);
        }
        cleanup();
      }
    },
  );
});

describe('Acceptance ⑤: registered connector names, catalog names, action errors, and calendar cells', () => {
  const SERVER_CASES: Array<[string, string, string]> = [
    ['filesystem', '本机文件', 'Local files'],
    ['git', 'Git', 'Git'],
    ['sqlite', 'SQLite', 'SQLite'],
    ['docker', 'Docker', 'Docker'],
    ['custom-unregistered-srv', 'custom-unregistered-srv', 'custom-unregistered-srv'],
  ];

  const CATALOG_CASES: Array<[string, string, string]> = [
    ['exa', 'Exa AI 搜索', 'Exa AI Search'],
    ['tavily', 'Tavily 搜索', 'Tavily Search'],
    ['github', 'GitHub', 'GitHub'],
    ['brave-search', 'Brave 搜索', 'Brave Search'],
    ['memory', '知识图谱记忆', 'Knowledge graph memory'],
    ['sequential-thinking', '分步推理', 'Sequential thinking'],
  ];

  const ALL_SERVICE_CASES = [...SERVER_CASES, ...CATALOG_CASES];

  it.each(['zh', 'en'] as const)(
    '%s: blocked sentences use registered names for filesystem, git, sqlite, docker and raw name for unknown',
    (language) => {
      useAppStore.setState({ language });
      const registry = buildWorkbenchCapabilityRegistry({
        mountedSkills: [],
        availableSkills: [],
        selectedSkillIds: [],
        connectorStatuses: [],
        selectedConnectorIds: [],
        mcpServerStates: SERVER_CASES.map(([id]) => ({
          config: { name: id, type: 'stdio', enabled: false },
          status: 'disconnected',
          toolCount: 0,
          resourceCount: 0,
        })),
        selectedMcpServerIds: SERVER_CASES.map(([id]) => id),
      });

      for (const [id, zhName, enName] of SERVER_CASES) {
        const expected = language === 'zh' ? zhName : enName;
        const item = registry.mcpServers.find((s) => s.id === id);
        expect(item?.blockedReason?.detail, id).toContain(expected);
        if (expected !== id) {
          expect(item?.blockedReason?.detail, id).not.toContain(id);
        }
        if (language === 'en') {
          expect(item?.blockedReason?.detail, id).not.toMatch(CJK);
          expect(item?.blockedReason?.hint, id).not.toMatch(CJK);
        }
      }
    },
  );

  it.each(['zh', 'en'] as const)(
    '%s: TimeCapabilityPanel fix list shows display names in each row heading, blocked sentence, and reconnect error for registered and catalog services',
    async (language) => {
      // Split into two batches so slice(0, 8) renders every service case
      for (const batch of [SERVER_CASES, CATALOG_CASES]) {
        useAppStore.setState({ language });
        registryServers.current = batch.map(([id]) => ({
          config: { name: id, type: 'stdio', enabled: true },
          status: 'disconnected',
          toolCount: 0,
          resourceCount: 0,
        }));
        ipcMocks.invokeDomain.mockImplementation(async (_domain: string, action: string) => {
          if (action === 'reconnectServer') return { success: false };
          return [];
        });

        render(<TimeCapabilityPanel />);
        const panel = await screen.findByTestId('time-capability-panel');

        for (const [id, zhName, enName] of batch) {
          const expected = language === 'zh' ? zhName : enName;
          const headingEl = screen.getByText(expected, { exact: true });
          const row = headingEl.closest('div.border-t') as HTMLElement;
          expect(row, `${language}/${id} row`).toBeTruthy();

          // Trigger reconnect action on this row to verify fallback error uses display name while IPC sends raw id
          const reconnectBtn = row.querySelector('button');
          if (reconnectBtn) {
            await act(async () => { fireEvent.click(reconnectBtn); });
          }

          const rowText = row.textContent ?? '';
          expect(rowText, `${language}/${id} blocked sentence`).toContain(
            language === 'zh'
              ? `${expected} 当前状态为 未连接，本轮不会调用。`
              : `${expected} is not connected, so this message will not use it.`,
          );
          expect(rowText, `${language}/${id} reconnect error`).toContain(
            language === 'zh' ? `${expected} 重连失败` : `Failed to reconnect ${expected}`,
          );
          if (expected !== id) {
            expect(rowText.replaceAll(expected, ''), `${language}/${id} raw leak`).not.toContain(id);
          }
          expect(ipcMocks.invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.MCP, 'reconnectServer', { serverName: id });
        }
        if (language === 'en') {
          expect(panel.textContent ?? '').not.toMatch(CJK);
        }
        cleanup();
        __resetWorkbenchCapabilityQuickActionStateForTests();
      }
    },
  );

  it('quick-action runner re-formats stored error message when UI language switches', async () => {
    let latest: ReturnType<typeof useWorkbenchCapabilityQuickActionRunner> | null = null;
    function Probe() {
      latest = useWorkbenchCapabilityQuickActionRunner();
      return <div data-testid="qa-err">{latest.actionErrors['mcp:exa'] ?? ''}</div>;
    }

    ipcMocks.invokeDomain.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'reconnectServer') return { success: false };
      return [];
    });

    useAppStore.setState({ language: 'en' });
    render(<Probe />);
    const item = buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id: 'exa',
      label: 'exa',
      selected: true,
      status: 'disconnected',
      enabled: true,
      transport: 'stdio',
      toolCount: 0,
      resourceCount: 0,
    });

    await act(async () => {
      await latest?.runQuickAction(item, { kind: 'retry_mcp', label: 'Reconnect', emphasis: 'primary' });
    });
    expect(screen.getByTestId('qa-err').textContent).toBe('Failed to reconnect Exa AI Search');

    await act(async () => useAppStore.setState({ language: 'zh' }));
    expect(screen.getByTestId('qa-err').textContent).toBe('Exa AI 搜索 重连失败');
  });

  it.each(['zh', 'en'] as const)(
    '%s: WorkbenchCapabilitySheetLite shows display name for registered and catalog services (selected and unselected)',
    (language) => {
      useAppStore.setState({ language });
      for (const selected of [false, true]) {
        for (const [id, zhName, enName] of ALL_SERVICE_CASES) {
          const expected = language === 'zh' ? zhName : enName;
          const cap = buildWorkbenchMcpRegistryItem({
            kind: 'mcp',
            id,
            label: id,
            selected,
            status: 'disconnected',
            enabled: false,
            transport: 'stdio',
            toolCount: 0,
            resourceCount: 0,
          });
          render(
            <WorkbenchCapabilitySheetLite
              isOpen
              capability={cap}
              runningActionKey={null}
              onQuickAction={vi.fn(async () => undefined)}
              onClose={vi.fn()}
            />,
          );
          const dialog = screen.getByRole('dialog', { name: expected });
          const text = dialog.textContent ?? '';
          expect(text, `${language}/${id}/selected=${String(selected)} blocked sentence`).toContain(
            language === 'zh'
              ? `${expected} 已停用，本轮不会调用。`
              : `${expected} is turned off, so this message will not use it.`,
          );
          if (expected !== id) {
            expect(text.replaceAll(expected, ''), `${language}/${id}/selected=${String(selected)} raw leak`).not.toContain(id);
          }
          cleanup();
        }
      }
    },
  );

  it.each(['zh', 'en'] as const)(
    '%s: InputAddMenu "+" connectors submenu shows display names for registered and catalog services',
    async (language) => {
      useAppStore.setState({ language });
      registryServers.current = ALL_SERVICE_CASES.map(([id]) => ({
        config: { name: id, type: 'stdio', enabled: true },
        status: 'connected',
        toolCount: 2,
        resourceCount: 0,
      }));

      render(
        <InputAddMenu
          onFileSelect={() => undefined}
          onSelectCapability={() => undefined}
        />,
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: language === 'zh' ? '更多输入选项' : 'More input options',
        }),
      );
      const connectorsEntry = await screen.findByText(language === 'zh' ? '连接器' : 'Connectors');
      fireEvent.click(connectorsEntry.closest('button') ?? connectorsEntry, { detail: 1 });

      const menuText = document.body.textContent ?? '';
      for (const [id, zhName, enName] of ALL_SERVICE_CASES) {
        const expected = language === 'zh' ? zhName : enName;
        expect(menuText, `${language}/${id}`).toContain(expected);
      }
      expect(menuText).not.toContain('filesystem');
    },
  );

  it('getCalendarCapabilityRows respects enabled/connected/readiness and never shows raw tool ids', () => {
    const readyCalendar = {
      inventory: { id: 'calendar', label: 'Calendar', enabled: true, platformSupported: true },
      status: {
        id: 'calendar',
        label: 'Calendar',
        connected: true,
        readiness: 'ready' as const,
        capabilities: ['list_events'],
      },
    };

    const zhRows = getCalendarCapabilityRows(readyCalendar, 'zh');
    expect(zhRows.map((r) => [r.label, r.ready, r.detail])).toEqual([
      ['读取事件', true, '可用'],
      ['创建事件', false, '当前不可用'],
      ['更新事件', false, '当前不可用'],
    ]);

    const enRows = getCalendarCapabilityRows(readyCalendar, 'en');
    expect(enRows.map((r) => [r.label, r.ready, r.detail])).toEqual([
      ['Read events', true, 'Available'],
      ['Create events', false, 'Currently unavailable'],
      ['Update events', false, 'Currently unavailable'],
    ]);

    // When connector is unauthorized/failed, full static capabilities list must still render as unavailable
    const failedCalendar = {
      inventory: { id: 'calendar', label: 'Calendar', enabled: true, platformSupported: true },
      status: {
        id: 'calendar',
        label: 'Calendar',
        connected: false,
        readiness: 'failed' as const,
        capabilities: ['list_events', 'create_event', 'update_event'],
      },
    };
    for (const row of getCalendarCapabilityRows(failedCalendar, 'zh')) {
      expect(row.ready).toBe(false);
      expect(row.detail).toBe('当前不可用');
    }
    for (const row of getCalendarCapabilityRows(failedCalendar, 'en')) {
      expect(row.ready).toBe(false);
      expect(row.detail).toBe('Currently unavailable');
    }
  });
});
