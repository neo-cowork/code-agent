// @vitest-environment jsdom
// ============================================================================
// PermissionCard 参数预览块（N-PARKED-APPROVAL-SURVIVE-RESTART-PERSIST ④）
// 判据：request.argsPreview 在时渲染预览块（zh/en 两种词条都验证），不在时不渲染。
// 预览文本由 host parkApproval 脱敏 + 截断，renderer 只负责呈现，不再二次加工。
// ============================================================================

import React from 'react';
import { cleanup, fireEvent, render as mount } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';

// PermissionCard 是 store 连接型组件（无 props），mock 三个 store + ipcService
// 后用 renderToStaticMarkup 渲染（与 permissionCard.reason.test.tsx 同一模式）。
const storeState = vi.hoisted(() => ({
  request: null as ContractPermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({
      t: storeState.language === 'en' ? en : zh,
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
    id: 'req-preview-1',
    tool: 'custom_parked_tool',
    type: 'mcp',
    details: { server: 'local', toolName: 'sync' },
    timestamp: 1,
    ...overrides,
  };
}

function render(): string {
  return renderDetails();
}

describe('PermissionCard argsPreview 呈现', () => {
  it('无 command/path/filePath/url/changes 字段时，request.argsPreview 存在则渲染预览块与脱敏文本（zh）', () => {
    storeState.language = 'zh';
    storeState.request = baseRequest({
      argsPreview: 'curl https://api.example.com/v1 · Bearer ***REDACTED***',
    });
    const html = render();
    expect(html).toContain('data-testid="permission-args-preview"');
    expect(html).toContain('Bearer ***REDACTED***');
  });

  it('无 command/path/filePath/url/changes 字段时，request.argsPreview 存在则渲染预览块（en 词条）', () => {
    storeState.language = 'en';
    storeState.request = baseRequest({
      argsPreview: 'curl https://api.example.com/v1 · Bearer ***REDACTED***',
    });
    const html = render();
    expect(html).toContain('data-testid="permission-args-preview"');
    expect(html).toContain('Bearer ***REDACTED***');
  });

  it('RequestDetails 已展示 command/path/url/changes 时，抑制 argsPreview 避免同一命令出现两遍或三遍', () => {
    storeState.language = 'zh';
    const cmd = 'curl -s https://example.com/feed.xml';
    storeState.request = baseRequest({
      tool: 'Bash',
      type: 'command',
      details: {
        command: cmd,
        preview: { type: 'command', summary: cmd },
      },
      argsPreview: cmd,
    });
    const html = render();
    expect(html).not.toContain('data-testid="permission-args-preview"');
    // strip title attribute before counting visible text occurrences, or count visible occurrences
    const withoutTitle = html.replace(/title="[^"]*"/g, '');
    expect(withoutTitle.split(cmd).length - 1).toBe(1);
  });

  it('request.argsPreview 缺省（交互路径 / 旧事件）不渲染预览块', () => {
    storeState.language = 'zh';
    storeState.request = baseRequest({});
    const html = render();
    expect(html).not.toContain('permission-args-preview');
  });

  it.each(['zh', 'en'] as const)('separates a retained schedule from a daily wake on the role card (%s)', (language) => {
    storeState.language = language;
    const before = { level: 'realtime', cadence: '0 0 */3 * * *' };
    const card = (cadence: string, level = 'daily') => {
      const details = {
        roleId: '溯真', before, after: { level, cadence },
        preview: { type: 'generic' as const, summary: 'Host preview' },
      };
      storeState.request = baseRequest({ tool: 'set_role_proactivity', type: 'command', forceConfirm: true, details });
      cleanup();
      return mount(<PermissionCard />).container.textContent ?? '';
    };
    const en = language === 'en';
    const unchanged = en ? 'Scheduled wakes unchanged: Every 3 hours' : '定时唤醒不变：每 3 小时';
    const retained = card(before.cadence);
    expect(retained).toContain(en ? 'Real-time -> Daily brief' : '实时介入 -> 每日简报');
    expect(retained).toContain(unchanged);
    expect(retained).not.toContain('09:00');
    const daily = card('0 0 9 * * *');
    expect(daily).toContain(en ? 'Every 3 hours) -> Daily brief (at 09:00)' : '每 3 小时） -> 每日简报（09:00）');
    expect(daily).not.toContain(unchanged);
    expect(card(before.cadence, 'silent')).not.toContain(unchanged);
  });

  it('set_role_proactivity 默认展开旧->新复述，不允许藏进文件写入紧凑卡', () => {
    storeState.language = 'zh';
    storeState.request = baseRequest({
      tool: 'set_role_proactivity',
      type: 'command',
      forceConfirm: true,
      details: {
        preview: {
          type: 'generic',
          summary: '角色「研究员」主动性调整：\n打扰频率：实时介入 -> 每日简报（每天 09:00）\n永远别提：+ 天气',
        },
      },
    });
    const html = render();
    expect(html).toContain('实时介入 -&gt; 每日简报（每天 09:00）');
    expect(html).toContain('永远别提：+ 天气');
  });
});

it.each([
  ['en', 'Expand diff', 'Collapse'],
  ['zh', '展开 Diff', '收起'],
] as const)('toggles the Edit diff in %s', (language, expand, collapse) => {
  cleanup();
  storeState.language = language;
  storeState.request = baseRequest({
    tool: 'Edit',
    type: 'file_edit',
    details: {
      filePath: 'weekly-update.md',
      preview: { type: 'diff', before: 'A', after: 'B', summary: 'weekly-update.md' },
    },
  });
  const card = mount(<PermissionCard />);
  fireEvent.click(card.getByRole('button', { name: expand }));
  fireEvent.click(card.getByRole('button', { name: collapse }));
  expect(card.getByRole('button', { name: expand })).toBeTruthy();
});

function renderDetails(): string {
  cleanup();
  const { container } = mount(React.createElement(PermissionCard));
  return container.innerHTML;
}
