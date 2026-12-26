// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParkedApprovalInboxItem } from '../../../src/shared/contract/pendingApproval';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const api = vi.hoisted(() => ({ list: vi.fn() }));
const sessions = vi.hoisted(() => ({ loadSessions: vi.fn(async () => undefined) }));
const ipc = vi.hoisted(() => {
  const listeners = new Map<string, (payload: { sessionId: string; request: { id?: string; resolved?: boolean; decision?: string } }) => void>();
  return {
    listeners,
    on: (channel: string, callback: (payload: { sessionId: string; request: { id?: string; resolved?: boolean; decision?: string } }) => void) => {
      listeners.set(channel, callback);
      return () => {
        if (listeners.get(channel) === callback) listeners.delete(channel);
      };
    },
  };
});

vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: { listParkedApprovals: api.list },
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  on: ipc.on,
  default: { on: ipc.on },
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: { getState: () => sessions },
}));

import { refreshParkedApprovals, useParkedApprovals, useParkedToolCallIds } from '../../../src/renderer/stores/parkedApprovalStore';

function row(id: string, status: ParkedApprovalInboxItem['status'] = 'pending'): ParkedApprovalInboxItem {
  return {
    id,
    kind: 'tool_approval',
    sessionId: 'sess',
    toolCallId: `call-${id}`,
    tool: 'Write',
    requestedAt: 1,
    status,
    argsPreview: 'summary.md',
  };
}

function useWatch() {
  const items = useParkedApprovals('sess');
  const bySession = useParkedToolCallIds('sess', true);
  return { items, bySession };
}

beforeEach(async () => {
  ipc.listeners.clear();
  sessions.loadSessions.mockClear();
  api.list.mockReset();
  api.list.mockResolvedValue([]);
  await refreshParkedApprovals();
});

afterEach(() => {
  cleanup();
});

describe('另一窗口答完停车审批', () => {
  it('resolved 事件立刻拿掉这张卡，飞着的 pending 轮询装不回来', async () => {
    let sawListenerBeforeFetch = false;
    api.list.mockImplementation(async () => {
      sawListenerBeforeFetch = ipc.listeners.has(IPC_CHANNELS.PERMISSION_SYNC);
      return [row('appr-a'), row('appr-b')];
    });
    const hook = renderHook(() => useWatch());
    await waitFor(() => expect(hook.result.current.items.map((item) => item.id)).toEqual(['appr-a', 'appr-b']));
    expect(sawListenerBeforeFetch).toBe(true);
    expect(hook.result.current.bySession.sess?.has('call-appr-a')).toBe(true);

    act(() => {
      ipc.listeners.get(IPC_CHANNELS.PERMISSION_SYNC)!({
        sessionId: 'sess',
        request: { id: 'appr-a', resolved: true },
      });
    });
    expect(hook.result.current.items.map((item) => item.id)).toEqual(['appr-b']);
    expect(hook.result.current.bySession.sess?.has('call-appr-a')).toBe(false);
    expect(hook.result.current.bySession.sess?.has('call-appr-b')).toBe(true);
    expect(sessions.loadSessions).toHaveBeenCalledWith({ silent: true });

    api.list.mockResolvedValue([row('appr-a'), row('appr-b')]);
    await act(async () => { await refreshParkedApprovals(); });
    expect(hook.result.current.items.map((item) => item.id)).toEqual(['appr-b']);

    act(() => {
      ipc.listeners.get(IPC_CHANNELS.PERMISSION_SYNC)!({
        sessionId: 'sess',
        request: { id: 'unknown-id', resolved: true },
      });
    });
    expect(hook.result.current.items.map((item) => item.id)).toEqual(['appr-b']);

    api.list.mockResolvedValue([row('appr-a', 'voided'), row('appr-b')]);
    await act(async () => { await refreshParkedApprovals(); });
    api.list.mockResolvedValue([row('appr-a'), row('appr-b')]);
    await act(async () => { await refreshParkedApprovals(); });
    expect(hook.result.current.items.map((item) => item.id)).toEqual(['appr-a', 'appr-b']);
    expect(hook.result.current.bySession.sess?.has('call-appr-a')).toBe(true);
  });

  it('没有会话在看停车卡时卸掉收口监听', async () => {
    api.list.mockResolvedValue([row('appr-a')]);
    const hook = renderHook(() => useWatch());
    await waitFor(() => expect(ipc.listeners.has(IPC_CHANNELS.PERMISSION_SYNC)).toBe(true));
    hook.unmount();
    expect(ipc.listeners.has(IPC_CHANNELS.PERMISSION_SYNC)).toBe(false);
  });
});
