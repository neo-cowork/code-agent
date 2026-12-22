import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PAGE_SCREENCAST_OPTIONS, startPageScreencast } from '../../../../../src/host/services/infra/browser/pageScreencast';

describe('startPageScreencast startup capture', () => {
  it('detaches during a blocked screenshot and discards its late result', async () => {
    const controller = new AbortController();
    const capture = Promise.withResolvers<{ data: string }>();
    const entered = Promise.withResolvers<void>();
    const detach = vi.fn(async () => undefined);
    const send = async (method: string) => {
      if (method !== 'Page.captureScreenshot') return {};
      entered.resolve();
      return capture.promise;
    };
    const page = { on: vi.fn(), context: () => ({ newCDPSession: async () => ({ on: vi.fn(), send, detach }) }) };
    const result = startPageScreencast(page as never, DEFAULT_PAGE_SCREENCAST_OPTIONS, vi.fn(), controller.signal);
    await entered.promise;
    controller.abort();
    expect(detach).toHaveBeenCalledOnce();
    capture.resolve({ data: 'late' });
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(page.on).not.toHaveBeenCalled();
  });

  it('retains the already captured viewport image when a static page emits no frame event', async () => {
    const send = vi.fn(async (method: string) => method === 'Page.captureScreenshot' ? { data: 'ACTUAL_WIDE_IMAGE' } : {});
    const detach = vi.fn(async () => undefined);
    const emit = vi.fn();
    const page = { on: vi.fn(), off: vi.fn(), context: () => ({ newCDPSession: async () => ({ on: vi.fn(), send, detach }) }),
      viewportSize: () => ({ width: 960, height: 716 }) };
    const handle = await startPageScreencast(page as never, DEFAULT_PAGE_SCREENCAST_OPTIONS, emit);
    expect(handle.initialFrame).toMatchObject({ base64: 'ACTUAL_WIDE_IMAGE', width: 960, height: 716 });
    expect(send.mock.calls.filter(([method]) => method === 'Page.captureScreenshot')).toHaveLength(1);
    expect(emit).not.toHaveBeenCalled();
    await handle.stop();
    expect(detach).toHaveBeenCalledOnce();
  });

  it('does not invent an initial image when the startup capture fails', async () => {
    const page = { on: vi.fn(), off: vi.fn(), context: () => ({ newCDPSession: async () => ({ on: vi.fn(),
      send: async (method: string) => { if (method === 'Page.captureScreenshot') throw new Error('capture failed'); },
      detach: async () => undefined,
    }) }), viewportSize: () => ({ width: 960, height: 716 }) };
    const handle = await startPageScreencast(page as never, DEFAULT_PAGE_SCREENCAST_OPTIONS, vi.fn());
    expect(handle.initialFrame).toBeUndefined();
    await handle.stop();
  });

  it('refreshes a quiet stream after document load and cancels pending refresh on stop', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async (method: string) => method === 'Page.captureScreenshot' ? { data: 'loaded' } : {});
      const page = Object.assign(new EventEmitter(), {
        context: () => ({ newCDPSession: async () => ({ on: vi.fn(), send, detach: async () => {} }) }),
        viewportSize: () => ({ width: 960, height: 716 }),
      });
      const emit = vi.fn();
      const handle = await startPageScreencast(page as never, DEFAULT_PAGE_SCREENCAST_OPTIONS, emit);
      page.emit('load');
      await vi.advanceTimersByTimeAsync(DEFAULT_PAGE_SCREENCAST_OPTIONS.minIntervalMs);
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ base64: 'loaded', width: 960 }));
      page.emit('load');
      await handle.stop();
      await vi.runAllTimersAsync();
      expect(page.listenerCount('load')).toBe(0);
      expect(emit).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['delivers one new picture of a quiet page', { width: 960, height: 716 }, 'none', 1],
    ['prefers the frame Chrome paints during the capture', { width: 960, height: 716 }, 'paint', 1],
    ['still asks Chrome to paint when the window has no fixed size', null, 'paint', 1],
    ['drops a picture taken while another page loaded', { width: 960, height: 716 }, 'load', 0],
  ] as const)('refresh %s', async (_name, size, during, frames) => {
    let paint: (payload: { data: string; sessionId: number }) => void = () => undefined;
    let capturing = false;
    const page = Object.assign(new EventEmitter(), {
      context: () => ({ newCDPSession: async () => ({
        on: (_event: string, listener: typeof paint) => { paint = listener; },
        send: async (method: string) => {
          if (method !== 'Page.captureScreenshot' || !capturing) return {};
          if (during === 'paint') paint({ data: 'PAINTED', sessionId: 1 });
          if (during === 'load') page.emit('load');
          return { data: 'CAPTURED' };
        },
        detach: async () => undefined,
      }) }),
      viewportSize: () => size,
    });
    const emit = vi.fn();
    const handle = await startPageScreencast(page as never, DEFAULT_PAGE_SCREENCAST_OPTIONS, emit);
    capturing = true;
    await handle.refresh();
    expect(emit).toHaveBeenCalledTimes(frames);
    if (frames) expect(emit.mock.calls[0][0].base64).toBe(during === 'paint' ? 'PAINTED' : 'CAPTURED');
    await handle.stop();
    await handle.refresh();
    expect(emit).toHaveBeenCalledTimes(frames);
  });
});
