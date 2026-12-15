// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '@shared/ipc';
import { useHaloCountdown } from '../../../src/renderer/hooks/useHaloCountdown';

const mocks = vi.hoisted(() => ({
  on: vi.fn(), invokeDomain: vi.fn(async () => undefined), listen: vi.fn(),
  native: vi.fn(async () => undefined), language: 'zh', available: true,
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { on: mocks.on, invokeDomain: mocks.invokeDomain },
}));
vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  isNativeCommandRuntimeAvailable: () => mocks.available,
  invokeNativeCommandAction: mocks.native,
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ listenTauriEvent: mocks.listen }));
vi.mock('../../../src/renderer/stores/appStore', () => ({ useAppStore: { getState: () => mocks } }));

describe('halo countdown bridge', () => {
  it.each([
    ['zh', '发送', '{n} 秒后点「发送」', '按 Esc 或移动鼠标取消'],
    ['zh', '', '{n} 秒后继续这一步', '按 Esc 或移动鼠标取消'],
    ['en', 'Send', 'Clicking “Send” in {n}s', 'Press Esc or move the mouse to cancel'],
    ['en', '', 'Continuing in {n}s', 'Press Esc or move the mouse to cancel'],
  ])('start, native cancel, end in %s for "%s"', (language, label, title, hint) => {
    vi.clearAllMocks();
    mocks.available = true;
    mocks.language = language;
    mocks.listen.mockResolvedValue(vi.fn());
    const { unmount } = renderHook(useHaloCountdown);
    const emit = mocks.on.mock.calls[0][1];
    const data = { graceId: 'g1', durationMs: 3000, label, toolCallId: 't1' };
    emit({ type: 'cua_grace_countdown', data: { ...data, phase: 'start' } });
    expect(mocks.native).toHaveBeenCalledWith('startHaloCountdown', { graceId: 'g1', durationMs: 3000, title, hint });
    const payload = { graceId: 'g1', reason: 'escape' };
    expect(mocks.listen.mock.calls[0][0]).toBe('cua-grace-cancel');
    mocks.listen.mock.calls[0][1]({ payload });
    expect(mocks.invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.SURFACE_EXECUTION, 'cancelCuaGrace', payload);
    emit({ type: 'cua_grace_countdown', data: { ...data, phase: 'end' } });
    expect(mocks.native).toHaveBeenLastCalledWith('endHaloCountdown', { graceId: 'g1' });
    unmount();
  });

  it('stays silent on web', () => {
    vi.clearAllMocks();
    mocks.available = false;
    renderHook(useHaloCountdown).unmount();
    expect(mocks.listen).not.toHaveBeenCalled();
    expect(mocks.on).not.toHaveBeenCalled();
    expect(mocks.native).not.toHaveBeenCalled();
  });
});
