import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WorkbenchCapabilitySheetLite } from '../../../src/renderer/components/workbench/WorkbenchCapabilitySheetLite';
import { buildWorkbenchMcpRegistryItem } from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import type { WorkbenchMcpCapability } from '../../../src/renderer/hooks/useWorkbenchCapabilities';

function renderMcpSheet(overrides: Partial<WorkbenchMcpCapability>): string {
  return renderToStaticMarkup(
    React.createElement(WorkbenchCapabilitySheetLite, {
      isOpen: true,
      capability: buildWorkbenchMcpRegistryItem({
        kind: 'mcp',
        id: 'github',
        label: 'github',
        selected: true,
        status: 'lazy',
        enabled: true,
        transport: 'stdio',
        toolCount: 0,
        resourceCount: 0,
        ...overrides,
      }),
      historyItem: null,
      runningActionKey: null,
      actionError: null,
      completedAction: null,
      onQuickAction: vi.fn(async () => undefined),
      onClose: vi.fn(),
    }),
  );
}

describe('WorkbenchCapabilitySheetLite', () => {
  it('shows the web purpose for disabled Brave Search without the files purpose', () => {
    const html = renderMcpSheet({ id: 'brave-search', label: 'Brave 搜索', enabled: false });
    expect(html).toContain('适合搜索网页、查找最新的公开信息。');
    expect(html).not.toContain('适合读取、查找和总结文件内容。');
  });

  it('renders one shared capability detail sheet with current state, blocked reason, actions, and recent usage', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkbenchCapabilitySheetLite, {
        isOpen: true,
        capability: {
          kind: 'skill',
          key: 'skill:draft-skill',
          id: 'draft-skill',
          label: 'draft-skill',
          selected: true,
          mounted: false,
          installState: 'available',
          description: 'Draft release notes',
          source: 'library',
          libraryId: 'community',
          available: false,
          turnReadiness: 'needs_config',
          autoAllowed: false,
          blocked: true,
          visibleInWorkbench: true,
          health: 'inactive',
          lifecycle: {
            installState: 'installed',
            mountState: 'unmounted',
            connectionState: 'not_applicable',
          },
          blockedReason: {
            code: 'skill_not_mounted',
            detail: 'Skill draft-skill 已安装但未挂载，本轮不会调用。',
            hint: '去 TaskPanel/Skills 把它挂到当前会话。',
            severity: 'warning',
          },
        },
        historyItem: {
          kind: 'skill',
          id: 'draft-skill',
          label: 'draft-skill',
          count: 2,
          lastUsed: 100,
          topActions: [{ label: 'draft', count: 2 }],
        },
        runningActionKey: null,
        actionError: null,
        completedAction: null,
        onQuickAction: vi.fn(async () => undefined),
        onClose: vi.fn(),
      }),
    );

    expect(html).toContain('draft-skill');
    expect(html).toContain('概览');
    expect(html).toContain('当前状态');
    expect(html).toContain('阻塞原因');
    expect(html).toContain('快速动作');
    expect(html).toContain('最近使用');
    expect(html).toContain('挂载');
    expect(html).toContain('本会话调用 2 次');
    expect(html).toContain('最近动作: draft 2x');
  });

  it('shows authorization probe, openApp, and settings quick actions for an enabled unchecked connector', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkbenchCapabilitySheetLite, {
        isOpen: true,
        capability: {
          kind: 'connector',
          key: 'connector:calendar',
          id: 'calendar',
          label: 'Calendar',
          selected: false,
          connected: false,
          readiness: 'unchecked',
          detail: 'enabled, not checked',
          actions: ['repair_permissions', 'disconnect', 'remove'],
          capabilities: ['list_events'],
          available: false,
          turnReadiness: 'needs_permission',
          autoAllowed: false,
          blocked: false,
          visibleInWorkbench: false,
          health: 'inactive',
          lifecycle: {
            installState: 'not_applicable',
            mountState: 'not_applicable',
            connectionState: 'lazy',
          },
        },
        historyItem: null,
        runningActionKey: null,
        actionError: null,
        completedAction: null,
        onQuickAction: vi.fn(async () => undefined),
        onClose: vi.fn(),
      }),
    );

    expect(html).toContain('Calendar');
    expect(html).toContain('阻塞原因');
    expect(html).toContain('Calendar已启用，等待检查授权。');
    expect(html).not.toContain('打开系统设置');
    expect(html).toContain('快速动作');
    expect(html).toContain('修复权限');
    expect(html).toContain('打开本地应用');
    expect(html).toContain('断开');
    expect(html).toContain('移除');
    expect(html).toContain('打开连接器设置');
  });

  it('shows 已停用 in overview, current status, connection row and blocked reason for a disabled MCP server', () => {
    const html = renderMcpSheet({ enabled: false, status: 'lazy' });

    expect(html).toContain('当前已停用');
    expect(html).toContain('已停用');
    expect(html).toContain('github 已停用，本轮不会调用。');
    expect(html).toContain('在连接器页重新启用后再试。');
    expect(html).not.toContain('懒加载');
    expect(html).not.toContain('需要时自动连接');
    expect(html).not.toContain('当前已启用');
  });

  it('shows 已停用 for a disabled MCP server left at status=disconnected', () => {
    const html = renderMcpSheet({ enabled: false, status: 'disconnected' });

    expect(html).toContain('当前已停用');
    expect(html).toContain('github 已停用，本轮不会调用。');
    expect(html).not.toContain('懒加载');
    expect(html).not.toContain('未连接');
  });

  it('shows 需要时自动连接 only for an enabled, never-connected MCP server', () => {
    const html = renderMcpSheet({ enabled: true, status: 'lazy' });

    expect(html).toContain('当前已启用');
    expect(html).toContain('需要时自动连接');
    expect(html).toContain('github 需要时自动连接，目前还没连上。');
    expect(html).not.toContain('懒加载');
    expect(html).not.toContain('已停用');
  });
});
