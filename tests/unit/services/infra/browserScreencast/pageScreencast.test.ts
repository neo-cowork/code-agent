import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  clampScreencastQuality,
  DEFAULT_PAGE_SCREENCAST_OPTIONS,
  resolveAdaptiveScreencastIntervalMs,
  startPageScreencast,
} from '../../../../../src/host/services/infra/browser/pageScreencast';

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

describe('pageScreencast adaptive pacing and Retina quality clamping', () => {
  it('defaults to smooth ~30fps active cadence with everyNthFrame=1 and idle backoff', () => {
    expect(DEFAULT_PAGE_SCREENCAST_OPTIONS.everyNthFrame).toBe(1);
    expect(DEFAULT_PAGE_SCREENCAST_OPTIONS.minIntervalMs).toBe(33);
    expect(DEFAULT_PAGE_SCREENCAST_OPTIONS.idleMinIntervalMs).toBeGreaterThan(DEFAULT_PAGE_SCREENCAST_OPTIONS.minIntervalMs);
  });

  it('clamps Retina capture quality to [80, 88] and standard bounds to [50, 92]', () => {
    expect(clampScreencastQuality(72, 1920, 1080)).toBe(80);
    expect(clampScreencastQuality(95, 2560, 1440)).toBe(88);
    expect(clampScreencastQuality(84, 1600, 900)).toBe(84);
    expect(clampScreencastQuality(30, 1024, 640)).toBe(50);
    expect(clampScreencastQuality(99, 1024, 640)).toBe(92);
    expect(clampScreencastQuality(72, 1024, 640)).toBe(72);
  });

  it('uses active 33ms interval during burst, backs off to idle interval, and re-boosts after quiet gap', () => {
    const opts = {
      minIntervalMs: 33,
      idleMinIntervalMs: 120,
      idleBackoffAfterMs: 1500,
      activeBurstWindowMs: 1500,
    };
    const first = resolveAdaptiveScreencastIntervalMs(
      { nowMs: 1000, lastIncomingAtMs: 0, activeUntilMs: 0 },
      opts,
    );
    expect(first.intervalMs).toBe(33);
    expect(first.nextActiveUntilMs).toBe(2500);

    // Still inside burst window
    const active = resolveAdaptiveScreencastIntervalMs(
      { nowMs: 1500, lastIncomingAtMs: 1450, activeUntilMs: 2500 },
      opts,
    );
    expect(active.intervalMs).toBe(33);

    // Past burst window with continuous passive frames -> backs off to 120ms
    const backedOff = resolveAdaptiveScreencastIntervalMs(
      { nowMs: 2600, lastIncomingAtMs: 2560, activeUntilMs: 2500 },
      opts,
    );
    expect(backedOff.intervalMs).toBe(120);

    // Motion resumes after quiet gap -> re-enters active 33ms burst
    const resumed = resolveAdaptiveScreencastIntervalMs(
      { nowMs: 5000, lastIncomingAtMs: 2600, activeUntilMs: 2500 },
      opts,
    );
    expect(resumed.intervalMs).toBe(33);
    expect(resumed.nextActiveUntilMs).toBe(6500);
  });

  it('passes Retina-clamped quality to CDP and boosts interval on handle.notifyActivity()', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    try {
      let emitFrame: (payload: { data: string; sessionId: number }) => void = () => undefined;
      const send = vi.fn(async (method: string) => (
        method === 'Page.captureScreenshot' ? { data: 'INIT' } : {}
      ));
      const page = Object.assign(new EventEmitter(), {
        context: () => ({
          newCDPSession: async () => ({
            on: (_event: string, cb: typeof emitFrame) => { emitFrame = cb; },
            send,
            detach: async () => undefined,
          }),
        }),
        viewportSize: () => ({ width: 1280, height: 720 }),
      });

      const frames: string[] = [];
      const handle = await startPageScreencast(
        page as never,
        {
          ...DEFAULT_PAGE_SCREENCAST_OPTIONS,
          maxWidth: 2560,
          maxHeight: 1440,
          quality: 72,
          minIntervalMs: 33,
          idleMinIntervalMs: 120,
          idleBackoffAfterMs: 1500,
          activeBurstWindowMs: 500,
        },
        (frame) => frames.push(frame.base64),
      );

      expect(send).toHaveBeenCalledWith('Page.startScreencast', expect.objectContaining({
        everyNthFrame: 1,
        quality: 80,
      }));

      // Active burst: 35ms apart emits both frames
      emitFrame({ data: 'F1', sessionId: 1 });
      vi.advanceTimersByTime(35);
      emitFrame({ data: 'F2', sessionId: 2 });
      expect(frames).toEqual(['F1', 'F2']);

      // Advance past burst window with continuous ticks -> 40ms gap throttled under 120ms backoff
      vi.advanceTimersByTime(600);
      emitFrame({ data: 'F3', sessionId: 3 });
      vi.advanceTimersByTime(40);
      emitFrame({ data: 'F4_DROPPED', sessionId: 4 });
      expect(frames).toEqual(['F1', 'F2', 'F3']);

      // Explicit activity boost -> 40ms gap emits immediately
      handle.notifyActivity?.();
      vi.advanceTimersByTime(40);
      emitFrame({ data: 'F5_BOOSTED', sessionId: 5 });
      expect(frames).toEqual(['F1', 'F2', 'F3', 'F5_BOOSTED']);

      await handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
