// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PermissionRequest } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants';

const state = vi.hoisted(() => ({
  request: null as PermissionRequest | null,
  sessionId: null as string | null,
}));
const invoke = vi.hoisted(() => vi.fn());
const saveMemory = vi.hoisted(() => vi.fn());
const setPendingPermissionRequest = vi.hoisted(() => vi.fn());
const recordPermissionDecision = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
const ipcAvailable = vi.hoisted(() => ({ value: true }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: state.request,
    pendingPermissionSessionId: state.sessionId,
    setPendingPermissionRequest,
    recordPermissionDecision: state.request?.id === deletion.id ? recordPermissionDecision : undefined,
    language: 'zh',
    setLanguage: () => {},
    cloudUIStrings: undefined,
  }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: 'session-current' }),
}));

vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => ipcAvailable.value, invoke },
}));

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { error: toastError },
}));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { releaseApprovalResponse } from '../../../src/renderer/utils/approvalResponseGuard';

const request: PermissionRequest = {
  id: 'permission-1',
  sessionId: 'request-session',
  tool: 'Write',
  type: 'file_write',
  details: { path: '/tmp/report.txt' },
  timestamp: 1,
};

const deletion: PermissionRequest = {
  ...request,
  id: 'permission-delete',
  tool: 'Delete',
  type: 'file_delete',
  forceConfirm: true,
};

const activationHint = '刚切回 Neo，这一下没有生效。确认要继续，请再点一次「允许」。';

function pointerDown(button: HTMLElement) {
  fireEvent(button, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
}

function pointerClick(button: HTMLElement) {
  pointerDown(button);
  fireEvent.click(button, { detail: 1 });
}

// 紧凑权限卡按钮点即裁决，不再二次确认。
function confirmAllowOnce() {
  fireEvent.click(screen.getByRole('button', { name: /^允许$/ }));
}

describe('PermissionCard respond path', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcAvailable.value = true;
    state.request = request;
    state.sessionId = 'session-current';
  });

  afterEach(() => {
    cleanup();
    releaseApprovalResponse(request.id);
    releaseApprovalResponse(deletion.id);
    vi.restoreAllMocks();
  });

  it('restores the snapshotted request and allows retry after delivery fails', async () => {
    invoke.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    render(<PermissionCard />);

    confirmAllowOnce();

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE,
        request.id,
        'allow',
        request.sessionId,
      );
      expect(setPendingPermissionRequest).toHaveBeenCalledWith(request, 'session-current');
      expect(toastError).toHaveBeenCalledWith(expect.stringContaining('请重试'));
    });

    confirmAllowOnce();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(setPendingPermissionRequest).toHaveBeenLastCalledWith(null));
  });

  it('同一张卡只显示一个拒绝入口', () => {
    render(<PermissionCard />);

    expect(screen.getAllByText('不允许')).toHaveLength(1);
  });

  it.each(['focus before pointerdown', 'focus after pointerdown', 'unfocused pointerdown'])(
    'blocks the first delete Allow with %s and accepts the next click',
    async (order) => {
      state.request = deletion;
      invoke.mockResolvedValue(undefined);
      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(order !== 'unfocused pointerdown');
      render(<PermissionCard />);
      const allow = screen.getByRole('button', { name: /^允许$/ });
      if (order === 'focus before pointerdown') fireEvent.focus(window);
      pointerDown(allow);
      if (order === 'focus after pointerdown') fireEvent.focus(window);
      fireEvent.click(allow, { detail: 1 });

      expect(invoke).not.toHaveBeenCalled();
      expect(screen.getByRole('status').textContent).toBe(activationHint);

      hasFocus.mockReturnValue(true);
      pointerClick(allow);
      await waitFor(() => {
        expect(invoke).toHaveBeenCalledExactlyOnceWith(
          IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, deletion.id, 'allow', deletion.sessionId,
        );
        expect(recordPermissionDecision).toHaveBeenCalledExactlyOnceWith(deletion, 'once', 'session-current');
      });
      expect(screen.queryByRole('status')).toBeNull();
    },
  );

  it.each([
    ['normal Allow', request, /^允许$/, 'allow'],
    ['delete Deny', deletion, /^不允许$/, 'deny'],
  ] as const)('accepts %s on the activation click', async (_case, pending, name, response) => {
    state.request = pending;
    invoke.mockResolvedValue(undefined);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<PermissionCard />);
    fireEvent.focus(window);
    pointerClick(screen.getByRole('button', { name }));
    await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith(
      IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, pending.id, response, pending.sessionId,
    ));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each(['after the grace period', 'by keyboard during the grace period'])(
    'accepts delete Allow %s',
    async (scenario) => {
      state.request = deletion;
      invoke.mockResolvedValue(undefined);
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      const now = vi.spyOn(performance, 'now').mockReturnValue(0);
      render(<PermissionCard />);
      const allow = screen.getByRole('button', { name: /^允许$/ });
      fireEvent.focus(window);
      if (scenario === 'after the grace period') {
        now.mockReturnValue(INTERACTION_TIMEOUTS.ACTIVATION_CLICK_GUARD + 1);
        pointerClick(allow);
      } else {
        fireEvent.click(allow, { detail: 0 });
      }
      await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, deletion.id, 'allow', deletion.sessionId,
      ));
      expect(screen.queryByRole('status')).toBeNull();
    },
  );

  it('keeps the pending request and allows retry when IPC is unavailable', async () => {
    ipcAvailable.value = false;
    render(<PermissionCard />);

    confirmAllowOnce();

    await waitFor(() => {
      expect(invoke).not.toHaveBeenCalled();
      expect(setPendingPermissionRequest).toHaveBeenCalledWith(request, 'session-current');
      expect(toastError).toHaveBeenCalledWith(expect.stringContaining('请重试'));
    });

    ipcAvailable.value = true;
    confirmAllowOnce();

    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(setPendingPermissionRequest).toHaveBeenLastCalledWith(null));
  });

  it('releases the response claim and allows retry when saving memory throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    invoke.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    saveMemory.mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });
    render(<PermissionCard />);

    fireEvent.keyDown(window, { key: 'N', shiftKey: true });

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(
        '[PermissionCard] Failed to save approval memory',
        expect.any(Error),
      );
      expect(setPendingPermissionRequest).toHaveBeenCalledWith(request, 'session-current');
      expect(toastError).toHaveBeenCalledWith(expect.stringContaining('请重试'));
    });

    fireEvent.keyDown(window, { key: 'N', shiftKey: true });

    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(setPendingPermissionRequest).toHaveBeenLastCalledWith(null));
  });

  it.each([['允许', 'once', 'allow'], ['不允许', 'deny', 'deny'], ['本次任务内允许', 'run', 'allow_run'], ['24 小时内允许', '24h', 'allow_24h']])('click %s preserves %s => %s', async (label, _level, wire) => {
    invoke.mockResolvedValue(undefined);
    render(<PermissionCard />);
    if (wire === 'allow_run' || wire === 'allow_24h') fireEvent.click(screen.getByRole('button', { name: '更多选项与详情' }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}`) }));
    await waitFor(() => expect(invoke).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, request.id, wire, request.sessionId));
  });

});
