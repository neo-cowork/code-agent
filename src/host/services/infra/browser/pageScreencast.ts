import { createLogger } from '../logger';
import type { Page } from 'playwright';
import { BROWSER_STAGE_VIEWPORT } from '../../../../shared/constants';

// CDP Page.startScreencast 封装（B1-R·R1 图形化浏览器现场）。
//
// 实测（2026-08-01，系统 Chrome --headless=new + connectOverCDP，与托管浏览器默认
// provider 同路径）：jpeg q60 / maxWidth 960 / everyNthFrame 1 → 59.9 fps、首帧 19ms、
// 采集到收帧中位延迟 3ms、~409KB/s。everyNthFrame 2 → 30fps / 146KB/s。
//
// 两个必须知道的性质：
// 1. **不重绘就没有帧**。静态页开流后一帧都不会来，所以开流后补一次
//    Page.captureScreenshot 把首帧踢出来（实测静态页 kick 后恰好 1 帧，之后为 0，
//    正是想要的：静止时零开销）。
// 2. 帧必须 ack，否则 Chrome 只发一帧就停。

interface PageScreencastOptions {
  maxWidth: number;
  maxHeight: number;
  quality: number;
  everyNthFrame: number;
  /** Minimum emit interval during active rendering (~30fps = 33ms). */
  minIntervalMs: number;
  /** Minimum emit interval once continuous passive frames exceed the active burst window. */
  idleMinIntervalMs?: number;
  /** Quiet gap (ms) after which a resumed repaint re-enters the active ~30fps burst window. */
  idleBackoffAfterMs?: number;
  /** Duration (ms) of active high-FPS burst following interaction, navigation, or motion resume. */
  activeBurstWindowMs?: number;
}

interface PageScreencastFrame {
  base64: string;
  width: number;
  height: number;
  capturedAtMs: number;
}

export interface PageScreencastHandle {
  /** The startup capture is also usable when Chrome emits no screencast event. */
  initialFrame?: PageScreencastFrame;
  /** One new picture of a page that has nothing to repaint; a frame Chrome paints meanwhile wins. */
  refresh(): Promise<void>;
  /** Boost pacing back into the active ~30fps window on user/agent activity. */
  notifyActivity?: () => void;
  stop(): Promise<void>;
}

const SCREENCAST_QUALITY_MIN = 50;
const SCREENCAST_QUALITY_MAX = 92;
const RETINA_WIDTH_THRESHOLD = 1600;
const RETINA_HEIGHT_THRESHOLD = 1000;
const RETINA_QUALITY_FLOOR = 80;
const RETINA_QUALITY_CAP = 88;
const DEFAULT_ACTIVE_MIN_INTERVAL_MS = 33;
const DEFAULT_IDLE_MIN_INTERVAL_MS = 120;
const DEFAULT_IDLE_BACKOFF_AFTER_MS = 1500;
const DEFAULT_ACTIVE_BURST_WINDOW_MS = 1500;

export const DEFAULT_PAGE_SCREENCAST_OPTIONS: PageScreencastOptions = {
  maxWidth: 1024,
  maxHeight: 640,
  // R4 + Workbench 2.0: crisp Retina text with adaptive ~30fps active / idle backoff.
  quality: BROWSER_STAGE_VIEWPORT.JPEG_QUALITY,
  everyNthFrame: 1,
  minIntervalMs: DEFAULT_ACTIVE_MIN_INTERVAL_MS,
  idleMinIntervalMs: DEFAULT_IDLE_MIN_INTERVAL_MS,
  idleBackoffAfterMs: DEFAULT_IDLE_BACKOFF_AFTER_MS,
  activeBurstWindowMs: DEFAULT_ACTIVE_BURST_WINDOW_MS,
};

export function clampScreencastBounds(
  maxWidth: number | undefined,
  maxHeight: number | undefined,
): { maxWidth: number; maxHeight: number } {
  const clamp = (value: number | undefined, fallback: number, min: number, max: number): number => {
    if (!Number.isFinite(value) || !value) return fallback;
    return Math.min(max, Math.max(min, Math.round(value)));
  };
  return {
    // R4：封顶对齐 CAPTURE_MAX_*（CSS×dpr 上报可到 2560 宽）
    maxWidth: clamp(
      maxWidth,
      DEFAULT_PAGE_SCREENCAST_OPTIONS.maxWidth,
      240,
      BROWSER_STAGE_VIEWPORT.CAPTURE_MAX_WIDTH,
    ),
    maxHeight: clamp(
      maxHeight,
      DEFAULT_PAGE_SCREENCAST_OPTIONS.maxHeight,
      160,
      BROWSER_STAGE_VIEWPORT.CAPTURE_MAX_HEIGHT,
    ),
  };
}

/**
 * Clamp JPEG quality for CDP screencast; high-DPR Retina bounds get a crisp
 * floor (80) and tight upper cap (88) to avoid bloated IPC base64 payloads.
 */
export function clampScreencastQuality(
  quality: number | undefined,
  maxWidth: number,
  maxHeight: number,
): number {
  const raw = Number.isFinite(quality) && quality
    ? Math.round(quality)
    : DEFAULT_PAGE_SCREENCAST_OPTIONS.quality;
  const bounded = Math.min(SCREENCAST_QUALITY_MAX, Math.max(SCREENCAST_QUALITY_MIN, raw));
  const isRetina = maxWidth >= RETINA_WIDTH_THRESHOLD || maxHeight >= RETINA_HEIGHT_THRESHOLD;
  if (!isRetina) return bounded;
  return Math.min(RETINA_QUALITY_CAP, Math.max(RETINA_QUALITY_FLOOR, bounded));
}

interface AdaptiveScreencastPacingState {
  nowMs: number;
  lastIncomingAtMs: number;
  activeUntilMs: number;
}

/**
 * Pure pacing resolver: active ~30fps during bursts (startup, navigation,
 * explicit activity, or motion resuming after a quiet gap), backing off to
 * idleMinIntervalMs during sustained passive animation. Static pages emit zero
 * CDP frames and incur zero CPU regardless of this interval.
 */
export function resolveAdaptiveScreencastIntervalMs(
  state: AdaptiveScreencastPacingState,
  options: Pick<
    PageScreencastOptions,
    'minIntervalMs' | 'idleMinIntervalMs' | 'idleBackoffAfterMs' | 'activeBurstWindowMs'
  >,
): { intervalMs: number; nextActiveUntilMs: number } {
  const activeInterval = Math.max(16, Math.round(options.minIntervalMs));
  const idleInterval = Math.max(
    activeInterval,
    Math.round(options.idleMinIntervalMs ?? Math.max(activeInterval, DEFAULT_IDLE_MIN_INTERVAL_MS)),
  );
  const idleGapMs = Math.max(200, Math.round(options.idleBackoffAfterMs ?? DEFAULT_IDLE_BACKOFF_AFTER_MS));
  const burstWindowMs = Math.max(200, Math.round(options.activeBurstWindowMs ?? DEFAULT_ACTIVE_BURST_WINDOW_MS));

  let nextActiveUntilMs = state.activeUntilMs;
  if (state.lastIncomingAtMs === 0 || state.nowMs - state.lastIncomingAtMs >= idleGapMs) {
    nextActiveUntilMs = Math.max(nextActiveUntilMs, state.nowMs + burstWindowMs);
  }
  const intervalMs = state.nowMs <= nextActiveUntilMs ? activeInterval : idleInterval;
  return { intervalMs, nextActiveUntilMs };
}

export async function startPageScreencast(
  page: Page,
  options: PageScreencastOptions,
  onFrame: (frame: PageScreencastFrame) => void,
  signal?: AbortSignal,
): Promise<PageScreencastHandle> {
  const cdp = await page.context().newCDPSession(page);
  const effectiveQuality = clampScreencastQuality(options.quality, options.maxWidth, options.maxHeight);
  const burstWindowMs = Math.max(200, Math.round(options.activeBurstWindowMs ?? DEFAULT_ACTIVE_BURST_WINDOW_MS));
  let lastEmittedAtMs = 0;
  let lastIncomingAtMs = 0;
  let activeUntilMs = Date.now() + burstWindowMs;
  let stopped = false;
  const cancel = () => {
    if (stopped) return;
    stopped = true;
    void cdp.detach().catch(() => undefined);
  };
  if (signal?.aborted) {
    cancel();
    signal.throwIfAborted();
  }
  signal?.addEventListener('abort', cancel, { once: true });

  const markActive = () => {
    activeUntilMs = Math.max(activeUntilMs, Date.now() + burstWindowMs);
  };

  cdp.on('Page.screencastFrame', (payload: {
    data: string;
    sessionId: number;
    metadata?: { deviceWidth?: number; deviceHeight?: number; timestamp?: number };
  }) => {
    // ack 先发：不 ack Chrome 会停流，比丢一帧严重得多。
    void cdp.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => undefined);
    if (stopped) return;
    const now = Date.now();
    const { intervalMs, nextActiveUntilMs } = resolveAdaptiveScreencastIntervalMs(
      { nowMs: now, lastIncomingAtMs, activeUntilMs },
      options,
    );
    lastIncomingAtMs = now;
    activeUntilMs = nextActiveUntilMs;
    if (lastEmittedAtMs > 0 && now - lastEmittedAtMs < intervalMs) return;
    lastEmittedAtMs = now;
    onFrame({
      base64: payload.data,
      width: Math.round(payload.metadata?.deviceWidth || options.maxWidth),
      height: Math.round(payload.metadata?.deviceHeight || options.maxHeight),
      capturedAtMs: now,
    });
  });

  let initialCapture: { data: string } | undefined;
  try {
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: effectiveQuality,
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      everyNthFrame: Math.max(1, options.everyNthFrame),
    });
    signal?.throwIfAborted();
    // 首帧踢一下——静态页不重绘就永远不发帧，用户会看到空白面板。
    initialCapture = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: effectiveQuality })
      .catch(() => undefined);
    signal?.throwIfAborted();
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  const viewport = page.viewportSize();

  // The last paint of a static redirect can be sampled out by Chrome or
  // throttled above. Refresh once if the stream stays quiet after load.
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let loadGeneration = 0;
  const captureIfQuiet = async (previousFrame: number) => {
    if (stopped || previousFrame !== lastEmittedAtMs) return;
    const generation = loadGeneration;
    const capture = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: effectiveQuality })
      .catch(() => {
        if (!stopped) createLogger('PageScreencast').warn('Quiet page frame capture failed');
        return undefined;
      });
    // Without a fixed viewport the size is unknown; the frame Chrome paints for the capture carries it.
    const size = page.viewportSize();
    if (!capture || !size || stopped || generation !== loadGeneration || previousFrame !== lastEmittedAtMs) return;
    lastEmittedAtMs = Date.now();
    onFrame({ base64: capture.data, ...size, capturedAtMs: lastEmittedAtMs });
  };
  const onLoad = () => {
    loadGeneration++;
    markActive();
    const previousFrame = lastEmittedAtMs;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void captureIfQuiet(previousFrame), options.minIntervalMs);
  };
  page.on('load', onLoad);

  return {
    ...(initialCapture && viewport ? { initialFrame: {
      base64: initialCapture.data,
      width: viewport.width,
      height: viewport.height,
      capturedAtMs: Date.now(),
    } } : {}),
    refresh: () => captureIfQuiet(lastEmittedAtMs),
    notifyActivity: markActive,
    async stop() {
      stopped = true;
      page.off('load', onLoad);
      clearTimeout(refreshTimer);
      void cdp.send('Page.stopScreencast').catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    },
  };
}
