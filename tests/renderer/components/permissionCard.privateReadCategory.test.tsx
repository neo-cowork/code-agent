// @vitest-environment jsdom
// ============================================================================
// 私人内容读取卡把请求自带的类别写在 data-private-read 上：自动化脚本凭它认卡，不受卡上文字影响。
// ============================================================================
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { decisionCardZh } from '../../../src/renderer/i18n/decisionCard';
import type { PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';

// PermissionCard 是 store 连接型组件（无 props），mock 三个 store + ipcService
// 后用 renderToStaticMarkup 渲染（与 permissionCard.calendarRead.test.tsx 同一模式）。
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


type PrivateRead = NonNullable<ContractPermissionRequest['privateRead']>;

function card(privateRead: PrivateRead | undefined, overrides: Partial<ContractPermissionRequest> = {}) {
  storeState.request = {
    id: 'req-private-1', tool: privateRead?.category ?? 'Bash', type: 'command', forceConfirm: true, details: {}, timestamp: 1, privateRead, ...overrides,
  };
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(React.createElement(PermissionCard));
  const element = host.querySelector('[data-testid="permission-card"]');
  if (!element) throw new Error('permission card did not render');
  return element;
}

const { privateRead: copy } = decisionCardZh.decisionCard.permission;

describe('private-read category on the approval card', () => {
  it.each(['mail', 'calendar', 'reminders', 'meeting_records'] as const)('a %s request carries its own category in both languages', (category) => {
    for (const language of ['zh', 'en'] as const) {
      storeState.language = language;
      expect(card({ category }).getAttribute('data-private-read')).toBe(category);
    }
  });

  it('a mailbox named like the meeting question still says mail', () => {
    storeState.language = 'zh';
    const element = card({ category: 'mail', account: copy.meeting_records.question });

    expect(element.textContent).toContain(copy.meeting_records.question);
    expect(element.getAttribute('data-private-read')).toBe('mail');
  });

  it('an ordinary command card has no category, even when its command names one', () => {
    storeState.language = 'zh';
    const element = card(undefined, { details: { command: 'echo meeting_records', purpose: copy.meeting_records.question } });

    expect(element.hasAttribute('data-private-read')).toBe(false);
  });
});
