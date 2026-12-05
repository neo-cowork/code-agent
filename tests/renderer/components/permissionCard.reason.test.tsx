import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';
import type { PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';

// PermissionCard 是 store 连接型组件（无 props），mock 三个 store + ipcService
// 后用 renderToStaticMarkup 渲染，验证普通卡面不再泄出 decision trace / reason。
const storeState = vi.hoisted(() => ({
  request: null as ContractPermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({
      t: storeState.language === 'zh' ? zh : en,
      language: storeState.language,
    }),
  };
});

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: storeState.request,
    pendingPermissionSessionId: null,
    setPendingPermissionRequest: vi.fn(),
  }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (s: { currentSessionId: string | null }) => unknown) =>
    selector({ currentSessionId: null }),
}));

vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));

const { PermissionCard } = await import('../../../src/renderer/components/PermissionDialog/PermissionCard');

function baseRequest(overrides: Partial<ContractPermissionRequest>): ContractPermissionRequest {
  return {
    id: 'req-1',
    tool: 'Write',
    type: 'file_write',
    details: { path: '/Users/x/Desktop/out.txt' },
    timestamp: 1,
    ...overrides,
  };
}

function render(): string {
  return renderToStaticMarkup(React.createElement(PermissionCard));
}

describe('PermissionCard reason 开发者门控', () => {
  it('普通卡面不渲染 host reason 原文', () => {
    storeState.request = baseRequest({ reason: '调用 MCP 服务器 github', reasonCode: PermissionRequestReason.McpTool });
    const html = render();
    expect(html).not.toContain('调用 MCP 服务器 github');
  });

  it('普通卡面不渲染 reasonCode 枚举文案', () => {
    storeState.request = baseRequest({ reason: undefined, reasonCode: PermissionRequestReason.FileWriteOutsideWorkspace });
    const html = render();
    expect(html).not.toContain('写入工作区外的文件');
  });

  it('reason 与 reasonCode 都缺失（旧序列化 request）不崩溃、不渲染原因段', () => {
    storeState.request = baseRequest({ reason: undefined, reasonCode: undefined });
    const html = render();
    expect(html).not.toContain('写入工作区外的文件');
    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
  });
});

describe('PermissionCard Full access reason line', () => {
  it.each([
    [PermissionRequestReason.ProtectedSettingsWrite,
      '这会更改关系到 Neo 设置和权限安全的文件。完全访问权限仍会在更改前询问你。',
      'This changes files that protect Neo’s settings and permissions. Full access still asks before changing them.'],
    [PermissionRequestReason.FileWriteOutsideHome,
      '这会写入你的个人文件夹以外的位置。完全访问权限仍会在写入前询问你。',
      'This writes outside your home folder. Full access still asks before writing there.'],
    [PermissionRequestReason.OutboundSend,
      '这会向他人或外部服务发送信息。完全访问权限仍会在发送前询问你。',
      'This sends information to someone or to an external service. Full access still asks before sending.'],
  ] as const)('shows the localized reason for %s', (reasonCode, zh, en) => {
    storeState.request = baseRequest({ reasonCode, forceConfirm: true, reason: 'Internal reason' });
    storeState.language = 'zh';
    expect(render()).toContain(`data-testid="permission-reason">${zh}</p>`);
    storeState.language = 'en';
    expect(render()).toContain(`data-testid="permission-reason">${en}</p>`);
  });
});
