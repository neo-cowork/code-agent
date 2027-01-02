// @vitest-environment jsdom
// N-CUA-SCREEN-GUARDS-SENSITIVE-PROBE-FU2：ADR-088 交回卡渲染判据（规格 §3）。
// 真 PermissionCard（store mock 骨架照抄 permissionCard.sandboxEscalate.test.tsx）：
// 请求形状 = toolExecutor decorateSensitiveStepRequest 的产物（host 测试同一组字段断言）。
// 判据：asking/waiting/终态各状态的按钮组与文案；全卡不出现「本会话允许 / 始终允许」；
// 应答只发 allow/deny（无新应答值）；被键入文本不进卡片；停车单状态卡（收件箱行）。
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostReasonCode, type PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract/permission';

const storeState = vi.hoisted(() => ({
  request: null as ContractPermissionRequest | null,
  language: 'zh' as 'zh' | 'en',
}));

const ipcInvoke = vi.hoisted(() => vi.fn());
const memory = vi.hoisted(() => ({ check: vi.fn(() => 'session'), save: vi.fn() }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh: zhMessages }, { en: enMessages }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return {
    useI18n: () => ({
      t: storeState.language === 'en' ? enMessages : zhMessages,
      language: storeState.language,
    }),
  };
});

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: storeState.request,
    pendingPermissionSessionId: null,
    setPendingPermissionRequest: vi.fn(),
    dismissPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
    developerMode: false,
  }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (s: { currentSessionId: string | null }) => unknown) =>
    selector({ currentSessionId: null }),
}));

vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: memory.check, saveMemory: memory.save }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: ipcInvoke },
}));

const { PermissionCard } = await import('../../../src/renderer/components/PermissionDialog/PermissionCard');
afterEach(() => { cleanup(); memory.check.mockClear(); memory.save.mockClear(); });
describe('browser session card', () => {
  it.each(['zh', 'en'] as const)('%s shows earlier site in human language and never consumes old broad memory', (language) => {
    storeState.language = language;
    storeState.request = { id: `browser-${language}`, tool: 'Browser', type: 'command', timestamp: 1,
      details: { action: 'wait_for_download', browserSessionGrant: { target: 'wait_for_download@http://127.0.0.1:8123', previousOrigins: ['http://localhost:8123'] }, alwaysAllow: true } };
    const { container } = render(<PermissionCard />);
    expect(screen.getByText(language === 'en' ? 'Website action' : '网站操作')).toBeTruthy();
    const reason = screen.getByTestId('browser-session-reason');
    expect(reason.textContent).toContain('http://localhost:8123');
    expect(reason.textContent).toContain('http://127.0.0.1:8123');
    expect(container.textContent).not.toContain('wait_for_download');
    expect(container.textContent).not.toContain('Browser');
    expect(screen.queryByRole('button', { name: /24 小时内允许|Allow for 24 hours/ })).toBeNull();
    expect(memory.check).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^(始终允许|Always allow)$/ }));
    expect(memory.save).not.toHaveBeenCalled();
    expect(ipcInvoke).toHaveBeenCalledWith('agent:permission-response', `browser-${language}`, 'allow_standing', undefined);
  });
  it.each(['zh', 'en'] as const)('%s answers once for dialog, clipboard and unresolved sites, and per site for open and download', (language) => {
    storeState.language = language;
    for (const action of ['handle_dialog', 'read_clipboard', 'write_clipboard', 'wait_for_download', 'open']) {
      for (const target of [`${action}@https://reports.example`, null]) {
        const sameSite = Boolean(target && ['wait_for_download', 'open'].includes(action));
        const allow = sameSite ? /^(始终允许|Always allow)$/ : /^(允许|Allow)$/;
        storeState.request = { id: `${language}-${action}-${target}`, tool: 'Browser', type: 'command', timestamp: 1,
          details: { action, browserSessionGrant: { target, previousOrigins: [] }, ...(sameSite ? { alwaysAllow: true } : {}) } };
        render(<PermissionCard />);
        expect(screen.getByRole('button', { name: allow })).toBeTruthy();
        expect(screen.getByRole('button', { name: /^(不允许|Don't allow)$/ })).toBeTruthy();
        expect(screen.getAllByRole('button')).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: allow }));
        expect(ipcInvoke).toHaveBeenLastCalledWith('agent:permission-response', `${language}-${action}-${target}`, sameSite ? 'allow_standing' : 'allow', undefined);
        cleanup();
      }
    }
  });

  it.each(['zh', 'en'] as const)('%s explains detected POST form submission and destination without offering session grant', (language) => {
    storeState.language = language;
    storeState.request = {
      id: `browser-post-${language}`,
      tool: 'Browser',
      type: 'command',
      timestamp: 1,
      details: {
        action: 'click',
        browserSessionGrant: { target: null, previousOrigins: [] },
      },
      decisionTrace: {
        toolName: 'Browser',
        finalOutcome: 'ask',
        totalDurationMs: 36,
        steps: [
          {
            layer: 'permission_classifier',
            rule: 'browser_computer_consequence',
            result: 'ask',
            reason: {
              code: HostReasonCode.DecisionClassifier,
              modelText: 'Browser click submits a form (POST to 127.0.0.1:58043) and requires confirmation: browser_action.click',
            },
            durationMs: 29,
            timestamp: 1,
          },
        ],
      },
    };
    const { container } = render(<PermissionCard />);
    expect(screen.getByText(language === 'en'
      ? 'Allow submitting this form to 127.0.0.1:58043?'
      : '允许向 127.0.0.1:58043 提交此表单？', { selector: 'p', exact: true })).toBeTruthy();
    const reason = screen.getByTestId('browser-session-reason');
    expect(reason.textContent).toContain('127.0.0.1:58043');
    expect(reason.textContent).toContain('POST');
    expect(reason.textContent).not.toContain('无法确认当前网站');
    expect(reason.textContent).not.toContain('could not be confirmed');
    expect(container.textContent).not.toContain('browser_action.click');
    expect(screen.getByRole('button', { name: /^(允许|Allow)$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^(不允许|Don't allow)$/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /本次对话允许|Allow for this session/ })).toBeNull();
  });

  it.each(['zh', 'en'] as const)('%s renders the form target fallback for opaque legacy previews', (language) => {
    storeState.language = language;
    storeState.request = {
      id: 'legacy-form',
      tool: 'Browser',
      type: 'command',
      timestamp: 1,
      reason: 'Browser click submits a form (POST to user:password@receiver.example/private?query=yes) and requires confirmation: browser_action.click',
      details: {
        action: 'click',
        browserSessionGrant: { target: null, previousOrigins: [] },
        preview: { type: 'generic', summary: 'Browser', diff: 'action: click\nselector: form#rsvp > button\ntargetRef: tref_legacy' },
      },
    };
    const { container } = render(<PermissionCard />);
    const question = language === 'en'
      ? 'The destination site could not be confirmed. Allow submitting this form?'
      : '无法确认接收网站。允许提交此表单吗？';
    expect(screen.getByText(question, { selector: 'p', exact: true })).toBeTruthy();
    const target = screen.getByText(language === 'en' ? 'Target' : '目标元素', { exact: true }).parentElement;
    expect(target?.textContent).toContain(language === 'en' ? 'Submit button' : '提交按钮');
    expect(container.textContent).not.toMatch(/tref_legacy|form#rsvp|password|private|query=yes|browser_action\.click/u);
  });

  it.each(['zh', 'en'] as const)('%s keeps the ordinary page action and site grant questions', (language) => {
    storeState.language = language;
    const browserRequest = { id: 'ordinary-page', tool: 'Browser', type: 'command', timestamp: 1 } as const;
    storeState.request = { ...browserRequest, details: {
      action: 'click', browserSessionGrant: { target: null, previousOrigins: [] },
    } };
    render(<PermissionCard />);
    expect(screen.getByText(language === 'en' ? 'Allow operating on this page?' : '允许操作这个网页？',
      { selector: 'p', exact: true })).toBeTruthy();
    cleanup();
    storeState.request = { ...browserRequest, details: {
      action: 'wait_for_download',
      browserSessionGrant: { target: 'wait_for_download@https://downloads.example', previousOrigins: [] },
    } };
    render(<PermissionCard />);
    const question = language === 'en'
      ? 'Allow Neo to wait for a download on https://downloads.example?'
      : '允许 Neo 在 https://downloads.example等待下载吗？';
    expect(screen.getByText(question, { selector: 'p', exact: true })).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)('%s selects script-button confirmation card by HostReasonCode without parsing modelText', (language) => {
    storeState.language = language;
    storeState.request = {
      id: `browser-script-code-${language}`,
      tool: 'Browser',
      type: 'command',
      timestamp: 1,
      details: {
        action: 'click',
        browserSessionGrant: { target: null, previousOrigins: [] },
        preview: { type: 'generic', summary: 'Browser', diff: 'action: click\nformSubmitTarget: 确认发布' },
      },
      decisionTrace: {
        toolName: 'Browser',
        finalOutcome: 'ask',
        totalDurationMs: 12,
        steps: [
          {
            layer: 'permission_classifier',
            rule: 'browser_computer_consequence',
            result: 'ask',
            reason: {
              code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
              metadata: { toolName: 'browser_action', site: '127.0.0.1:41234' },
              modelText: 'unrelated opaque text',
            },
            durationMs: 10,
            timestamp: 1,
          },
        ],
      },
    };
    const { container } = render(<PermissionCard />);
    expect(screen.getByText(language === 'en'
      ? 'Allow Neo to click this button on 127.0.0.1:41234?'
      : '允许 Neo 在 127.0.0.1:41234 点击这个按钮吗？', { selector: 'p', exact: true })).toBeTruthy();
    const reason = screen.getByTestId('browser-session-reason').textContent ?? '';
    expect(reason).toContain(language === 'en' ? 'applies to this click only' : '仅对这次点击生效');
    const target = screen.getByText(language === 'en' ? 'Target' : '目标元素', { exact: true }).parentElement;
    expect(target?.textContent).toContain('确认发布');
    expect(container.textContent).not.toContain('unrelated opaque text');
    expect(screen.queryByRole('button', { name: /本次对话允许|Allow for this session|始终允许|Always allow/ })).toBeNull();
  });

  it.each([
    { language: 'zh' as const, cause: 'unreadable' as const, action: 'click' as const },
    { language: 'en' as const, cause: 'unreadable' as const, action: 'click' as const },
    { language: 'zh' as const, cause: 'old_extension' as const, action: 'click' as const },
    { language: 'en' as const, cause: 'old_extension' as const, action: 'click' as const },
    { language: 'zh' as const, cause: 'old_extension' as const, action: 'press_key' as const },
    { language: 'en' as const, cause: 'old_extension' as const, action: 'press_key' as const },
  ])('$language renders relay target-unknown card ($cause, $action) with reload copy when outdated and no internal leakage', ({ language, cause, action }) => {
    storeState.language = language;
    storeState.request = {
      id: `relay-unknown-${language}-${cause}-${action}`,
      tool: 'Browser',
      type: 'command',
      timestamp: 1,
      details: {
        action,
        browserSessionGrant: { target: null, previousOrigins: [] },
        preview: { type: 'generic', summary: 'Browser', diff: `action: ${action}` },
      },
      decisionTrace: {
        toolName: 'Browser',
        finalOutcome: 'ask',
        totalDurationMs: 8,
        steps: [
          {
            layer: 'permission_classifier',
            rule: 'browser_computer_consequence',
            result: 'ask',
            reason: {
              code: HostReasonCode.PermissionBrowserRelayTargetUnknownConfirmationRequired,
              metadata: { toolName: 'browser_action', cause },
              modelText: 'internal relay model text should never render',
            },
            durationMs: 7,
            timestamp: 1,
          },
        ],
      },
    };
    const { container } = render(<PermissionCard />);
    const reason = screen.getByTestId('browser-session-reason').textContent ?? '';
    expect(reason).toContain(language === 'en' ? 'could not confirm' : '无法确认');
    if (cause === 'old_extension') {
      expect(reason).toContain(language === 'en' ? 'reload the browser extension bundled with the app' : '重新加载应用自带的浏览器扩展');
    } else {
      expect(reason).not.toContain(language === 'en' ? 'reload' : '重新加载');
    }
    expect(container.textContent).not.toContain('browser_action');
    expect(container.textContent).not.toContain('old_extension');
    expect(container.textContent).not.toContain('unreadable');
    expect(container.textContent).not.toContain('internal relay model text');
    expect(screen.queryByRole('button', { name: /本次对话允许|Allow for this session|始终允许|Always allow/ })).toBeNull();
  });

});
