// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '@shared/ipc';
import { useScreenAnnotation } from '../../../src/renderer/hooks/useScreenAnnotation';

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  invokeDomain: vi.fn(async () => undefined),
  native: vi.fn(async () => undefined),
  available: true,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { on: mocks.on, invokeDomain: mocks.invokeDomain },
}));
vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  isNativeCommandRuntimeAvailable: () => mocks.available,
  invokeNativeCommandAction: mocks.native,
}));

const mark = {
  phase: 'show' as const,
  id: 'ann-1',
  x: 120,
  y: 40,
  width: 88,
  height: 28,
  caption: 'Click here to select a rectangle',
  durationMs: 5000,
};

describe('screen annotation bridge', () => {
  it('asks the shell to draw, then confirms the mark', async () => {
    vi.clearAllMocks();
    mocks.available = true;
    const { unmount } = renderHook(useScreenAnnotation);
    const emit = mocks.on.mock.calls[0][1] as (event: unknown) => void;
    emit({ type: 'screen_annotation', data: mark });
    await waitFor(() => expect(mocks.invokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.SURFACE_EXECUTION,
      'settleScreenAnnotation',
      { id: 'ann-1', shown: true },
    ));
    expect(mocks.native).toHaveBeenCalledWith('startScreenAnnotation', {
      x: 120, y: 40, width: 88, height: 28, caption: mark.caption, durationMs: 5000,
    });
    unmount();
    expect(mocks.native).toHaveBeenLastCalledWith('endScreenAnnotation');
  });

  it('acks not shown when the shell rejects the mark', async () => {
    vi.clearAllMocks();
    mocks.available = true;
    mocks.native.mockRejectedValueOnce(new Error('screen annotation unavailable'));
    const { unmount } = renderHook(useScreenAnnotation);
    const emit = mocks.on.mock.calls[0][1] as (event: unknown) => void;
    emit({ type: 'screen_annotation', data: mark });
    await waitFor(() => expect(mocks.invokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.SURFACE_EXECUTION,
      'settleScreenAnnotation',
      { id: 'ann-1', shown: false },
    ));
    unmount();
  });

  it('leaves the broadcast unanswered on web so the desktop can confirm it', async () => {
    vi.clearAllMocks();
    mocks.available = false;
    const web = renderHook(useScreenAnnotation);
    const event = { type: 'screen_annotation', data: mark };
    mocks.on.mock.calls[0][1](event);
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    web.unmount();
    expect(mocks.native).not.toHaveBeenCalled();

    mocks.available = true;
    const desktop = renderHook(useScreenAnnotation);
    mocks.on.mock.calls[1][1](event);
    await waitFor(() => expect(mocks.invokeDomain).toHaveBeenCalledWith(
      IPC_DOMAINS.SURFACE_EXECUTION,
      'settleScreenAnnotation',
      { id: mark.id, shown: true },
    ));
    expect(mocks.invokeDomain).toHaveBeenCalledTimes(1);
    desktop.unmount();
  });
});
