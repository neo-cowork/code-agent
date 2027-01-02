import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { imageSize } from 'image-size';
import {
  SURFACE_USER_BROWSER_AGENT_ID,
  type SurfaceLiveFrameV1,
  type SurfaceLiveStreamRequestV1,
  type SurfaceLiveStreamStateV1,
  type SurfaceSessionStateV1,
} from '../../../shared/contract/surfaceExecution';
import { classifyBrowserComputerManualTakeover } from '../../../shared/utils/browserComputerRedaction';
import { BROWSER_STAGE_VIEWPORT } from '../../../shared/constants';
import { PageOverflowProbe } from './pageOverflowProbe';
import { IPC_CHANNELS } from '../../../shared/ipc';
import { broadcastToRenderer } from '../../platform/windowBridge';
import { getActiveCuaPipSession } from '../../mcp/cuaPipBridge';
import { createLogger } from '../infra/logger';
import {
  DEFAULT_PAGE_SCREENCAST_OPTIONS,
  clampScreencastBounds,
  startPageScreencast,
  type PageScreencastHandle,
} from '../infra/browser/pageScreencast';
import {
  getManagedBrowserProviderAdapter,
  type ManagedBrowserProviderAdapter,
} from './ManagedBrowserProviderAdapter';
import {
  getSurfaceExecutionRuntime,
  type SurfaceExecutionRuntime,
} from './SurfaceExecutionRuntime';

// B1-R·R1：把 agent 正在操作的托管浏览器页面或桌面应用窗口实时画面推给 renderer。
//
// 安全边界与 SurfaceFrameRegistry 一致：只对「请求方声明的 conversationId 与 surface
// 会话记录的 conversationId 相符」的会话开流，拿不到归属就直接不开——帧里可能有
// 用户登录态页面，串会话等于泄漏。
//
// 节流护栏（工单硬性要求）：本服务不自己判断该不该开流，只认 renderer 或
// cuaPipBridge 的显式 start/stop。后台无人看时零帧、零 CPU。

/** 让流自己有个上限——renderer 崩了/漏发 stop 时不至于永久烧 CPU。 */
const MAX_STREAM_MS = 30 * 60_000;
/** 桌面窗口实时预览默认 5fps（夹在 4–6fps 区间），与 LLM capture_mode:"ax" 解耦。 */
const DEFAULT_COMPUTER_INTERVAL_MS = 200;
const MIN_COMPUTER_INTERVAL_MS = 160;
const MAX_COMPUTER_INTERVAL_MS = 250;

// 本文件此前**零日志语句**，2026-08-02 排查里「日志里没有」差点被当成「没发生」——
// 舞台画面没了到底是流被停掉还是从没开起来，无从分辨。只在终态（停流）与异常
// （拒开）打，正常帧一条不打，避免噪音。
const logger = createLogger('SurfaceLiveStream');

type LiveStreamStopReason = 'client_stop' | 'replaced' | 'watchdog_expiry';

export interface ComputerWindowCaptureTarget {
  pid?: number;
  windowId: number;
  appName?: string;
}

export interface ComputerWindowStreamFrame {
  base64: string;
  width: number;
  height: number;
  capturedAtMs: number;
}

export interface ComputerWindowStreamOptions {
  maxWidth: number;
  maxHeight: number;
  intervalMs: number;
}

export interface ComputerWindowStreamHandle {
  stop(): Promise<void>;
}

/**
 * Pluggable window-scoped desktop frame capture adapter.
 * Defaults to macOS `screencapture -l <windowId>` (with ScreenCaptureKit or test
 * doubles replaceable via `setComputerWindowStreamAdapter`) and returns null on
 * unsupported platforms such as Linux/CI.
 */
export interface ComputerWindowStreamAdapter {
  start(
    target: ComputerWindowCaptureTarget,
    options: ComputerWindowStreamOptions,
    onFrame: (frame: ComputerWindowStreamFrame) => void,
    signal: AbortSignal,
  ): Promise<ComputerWindowStreamHandle | null>;
}

export interface ComputerStreamSessionRef {
  surfaceSessionId: string;
  conversationId: string;
  surface: 'computer';
  state: SurfaceSessionStateV1;
  pid?: number;
  windowId?: number;
  appName?: string;
  stepSummary?: string;
  startedAt?: number;
}

function clampComputerInterval(intervalMs?: number): number {
  if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs)) {
    return DEFAULT_COMPUTER_INTERVAL_MS;
  }
  return Math.max(MIN_COMPUTER_INTERVAL_MS, Math.min(MAX_COMPUTER_INTERVAL_MS, Math.round(intervalMs)));
}

function parseWindowIdFromRef(windowRef: string | undefined): number | undefined {
  if (!windowRef) return undefined;
  const match = /(\d+)$/.exec(windowRef.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function captureWindowJpegMacos(windowId: number, outputPath: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile(
      'screencapture',
      ['-l', String(windowId), '-x', '-o', '-t', 'jpg', outputPath],
      { timeout: 1_500 },
      async (error) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const bytes = await readFile(outputPath);
          resolve(bytes.length > 0 ? bytes : null);
        } catch {
          resolve(null);
        }
      },
    );
  });
}

export function createMacosComputerWindowStreamAdapter(options: {
  platform?: NodeJS.Platform;
  capture?: (windowId: number, outputPath: string) => Promise<Buffer | null>;
  now?: () => number;
} = {}): ComputerWindowStreamAdapter {
  const platform = options.platform ?? process.platform;
  const capture = options.capture ?? captureWindowJpegMacos;
  const now = options.now ?? Date.now;

  return {
    async start(target, streamOptions, onFrame, signal) {
      if (platform !== 'darwin' || !Number.isSafeInteger(target.windowId) || target.windowId <= 0) {
        return null;
      }
      const intervalMs = clampComputerInterval(streamOptions.intervalMs);
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'neo-pip-'));
      const outputPath = path.join(tmpDir, `win-${target.windowId}.jpg`);
      let stopped = false;
      let timer: NodeJS.Timeout | null = null;
      let lastHash: string | null = null;
      let inFlight = false;

      const tick = async () => {
        if (stopped || signal.aborted || inFlight) return;
        inFlight = true;
        try {
          const bytes = await capture(target.windowId, outputPath);
          if (!bytes || stopped || signal.aborted) return;
          // Skip identical consecutive frames to avoid spamming IPC/CPU on static windows.
          const digest = crypto.createHash('sha256').update(bytes).digest('hex');
          if (digest === lastHash) return;
          lastHash = digest;
          let width = streamOptions.maxWidth;
          let height = streamOptions.maxHeight;
          try {
            const dims = imageSize(bytes);
            if (dims.width && dims.height) {
              width = dims.width;
              height = dims.height;
            }
          } catch {
            // Fall back to requested bounds when JPEG header parsing fails.
          }
          onFrame({
            base64: bytes.toString('base64'),
            width,
            height,
            capturedAtMs: now(),
          });
        } finally {
          inFlight = false;
        }
      };

      const stop = async () => {
        if (stopped) return;
        stopped = true;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      };

      signal.addEventListener('abort', () => {
        void stop();
      }, { once: true });

      void tick();
      timer = setInterval(() => {
        void tick();
      }, intervalMs);
      timer.unref?.();

      return { stop };
    },
  };
}

let defaultComputerWindowStreamAdapter: ComputerWindowStreamAdapter = createMacosComputerWindowStreamAdapter();

export function setComputerWindowStreamAdapter(adapter: ComputerWindowStreamAdapter): void {
  defaultComputerWindowStreamAdapter = adapter;
}

export function resetComputerWindowStreamAdapterForTests(): void {
  defaultComputerWindowStreamAdapter = createMacosComputerWindowStreamAdapter();
}

interface ActiveBrowserStream {
  kind: 'browser';
  conversationId: string;
  surfaceSessionId: string;
  handle: PageScreencastHandle;
  overflowProbe: PageOverflowProbe;
  /** Renews the picture of a page that paints nothing, only when the last one is outdated. */
  renew: () => void;
  unsubscribe: () => void;
  /** 开流时绑定的页面：用来识别「同会话但页面已被换掉/关掉」 */
  page: unknown;
  streamRevision?: string;
  sameDocument: () => boolean;
  expiryTimer: NodeJS.Timeout;
  /** 当前流采集上限，用于 R4 视口跟随换分辨率时判断是否要重开 */
  maxWidth: number;
  maxHeight: number;
}

interface ActiveComputerStream {
  kind: 'computer';
  conversationId: string;
  surfaceSessionId: string;
  handle: ComputerWindowStreamHandle;
  abortController: AbortController;
  windowId: number;
  expiryTimer: NodeJS.Timeout;
  maxWidth: number;
  maxHeight: number;
}

type ActiveStream = ActiveBrowserStream | ActiveComputerStream;

// A modal dialog can suspend CDP indefinitely. Never let one page own the queue forever.
async function bounded<T>(work: Promise<T>, expire?: () => void): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => {
      timer = setTimeout(() => {
        expire?.();
        resolve(undefined);
      }, BROWSER_STAGE_VIEWPORT.STREAM_OPERATION_TIMEOUT_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export class SurfaceLiveStreamService {
  private active: ActiveStream | null = null;
  private overflowSample: {
    page: unknown; surfaceSessionId: string; atMs: number; value?: boolean;
  } | null = null;

  constructor(
    private readonly runtime: SurfaceExecutionRuntime = getSurfaceExecutionRuntime(),
    private readonly adapter: ManagedBrowserProviderAdapter = getManagedBrowserProviderAdapter(),
    private readonly publish: (frame: SurfaceLiveFrameV1) => void = (frame) => {
      broadcastToRenderer(IPC_CHANNELS.SURFACE_LIVE_FRAME, frame);
    },
    private readonly computerAdapter?: ComputerWindowStreamAdapter,
    private readonly computerSessionLookup: (surfaceSessionId: string) => ComputerStreamSessionRef | undefined = (id) => {
      const raw = getActiveCuaPipSession(id);
      if (!raw) return undefined;
      return {
        surfaceSessionId: raw.surfaceSessionId,
        conversationId: raw.conversationId,
        surface: 'computer',
        state: raw.state,
        ...(raw.pid !== undefined ? { pid: raw.pid } : {}),
        ...(raw.windowId !== undefined ? { windowId: raw.windowId } : {}),
        ...(raw.appName ? { appName: raw.appName } : {}),
        ...(raw.stepSummary ? { stepSummary: raw.stepSummary } : {}),
        startedAt: raw.startedAt,
      };
    },
  ) {}

  // A stage resize and an inline handoff can arrive while CDP is still attaching.
  private tail = Promise.resolve();

  private serialize(task: () => Promise<SurfaceLiveStreamStateV1>) {
    const result = this.tail.then(task);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  start(request: SurfaceLiveStreamRequestV1): Promise<SurfaceLiveStreamStateV1> {
    return this.serialize(() => this.attach(request));
  }

  private resolveComputerSession(surfaceSessionId: string): ComputerStreamSessionRef | undefined {
    const runtimeSession = this.runtime.sessions.get(surfaceSessionId);
    if (runtimeSession?.surface === 'computer') {
      const target = runtimeSession.activeTarget?.kind === 'computer'
        ? runtimeSession.activeTarget
        : undefined;
      return {
        surfaceSessionId: runtimeSession.sessionId,
        conversationId: runtimeSession.conversationId,
        surface: 'computer',
        state: runtimeSession.state,
        ...(target ? { pid: target.pid, appName: target.appName } : {}),
        ...(target ? { windowId: parseWindowIdFromRef(target.windowRef) } : {}),
        ...(typeof runtimeSession.startedAt === 'number' ? { startedAt: runtimeSession.startedAt } : {}),
      };
    }
    return this.computerSessionLookup(surfaceSessionId);
  }

  private async attachComputer(
    request: SurfaceLiveStreamRequestV1,
    computer: ComputerStreamSessionRef,
  ): Promise<SurfaceLiveStreamStateV1> {
    if (computer.conversationId !== request.conversationId
      || computer.state === 'completed' || computer.state === 'failed') {
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    if (computer.windowId === undefined || !Number.isSafeInteger(computer.windowId) || computer.windowId <= 0) {
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    const bounds = clampScreencastBounds(request.maxWidth, request.maxHeight);
    if (
      this.active?.kind === 'computer'
      && this.active.surfaceSessionId === request.surfaceSessionId
      && this.active.windowId === computer.windowId
      && this.active.maxWidth === bounds.maxWidth
      && this.active.maxHeight === bounds.maxHeight
    ) {
      return { version: 1, surfaceSessionId: request.surfaceSessionId, streaming: true };
    }
    await this.stopActive('replaced');

    const abortController = new AbortController();
    const adapter = this.computerAdapter ?? defaultComputerWindowStreamAdapter;
    const windowId = computer.windowId;
    let handle: ComputerWindowStreamHandle | null = null;
    try {
      handle = await bounded(
        adapter.start(
          {
            windowId,
            ...(computer.pid !== undefined ? { pid: computer.pid } : {}),
            ...(computer.appName ? { appName: computer.appName } : {}),
          },
          { ...bounds, intervalMs: DEFAULT_COMPUTER_INTERVAL_MS },
          (frame) => {
            if (abortController.signal.aborted) return;
            const current = this.resolveComputerSession(request.surfaceSessionId);
            if (!current || current.conversationId !== request.conversationId
              || current.state === 'completed' || current.state === 'failed'
              || current.windowId !== windowId) {
              return;
            }
            if (!handle || this.active?.handle !== handle) return;
            this.publish({
              version: 1,
              conversationId: request.conversationId,
              surfaceSessionId: request.surfaceSessionId,
              mimeType: 'image/jpeg',
              dataUrl: `data:image/jpeg;base64,${frame.base64}`,
              width: frame.width,
              height: frame.height,
              capturedAtMs: frame.capturedAtMs,
              ...({
                surface: 'computer',
                windowId,
                ...(current.pid !== undefined ? { pid: current.pid } : {}),
                ...(current.appName ? { appName: current.appName } : {}),
                ...(current.stepSummary ? { stepSummary: current.stepSummary } : {}),
                state: current.state,
                ...(current.startedAt !== undefined ? { startedAt: current.startedAt } : {}),
              } as Record<string, unknown>),
            });
          },
          abortController.signal,
        ),
        () => abortController.abort(),
      ) ?? null;
    } catch {
      abortController.abort();
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    if (!handle) {
      abortController.abort();
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    const expiryTimer = setTimeout(() => {
      void this.stopActive('watchdog_expiry');
    }, MAX_STREAM_MS);
    expiryTimer.unref?.();
    this.active = {
      kind: 'computer',
      conversationId: request.conversationId,
      surfaceSessionId: request.surfaceSessionId,
      handle,
      abortController,
      windowId,
      expiryTimer,
      maxWidth: bounds.maxWidth,
      maxHeight: bounds.maxHeight,
    };
    logger.info('Surface computer live stream started', {
      conversationId: request.conversationId,
      surfaceSessionId: request.surfaceSessionId,
      windowId,
      appName: computer.appName,
    });
    return { version: 1, surfaceSessionId: request.surfaceSessionId, streaming: true };
  }

  private async attach(request: SurfaceLiveStreamRequestV1): Promise<SurfaceLiveStreamStateV1> {
    const owner = this.runtime.sessions.get(request.surfaceSessionId);
    if (!owner) {
      const rawComputer = this.computerSessionLookup(request.surfaceSessionId);
      if (rawComputer) return this.attachComputer(request, rawComputer);
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    if (owner.conversationId !== request.conversationId
      || owner.state === 'completed' || owner.state === 'failed') {
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    if (owner.surface === 'computer') {
      const computer = this.resolveComputerSession(request.surfaceSessionId);
      if (!computer) return this.refused(request.surfaceSessionId, 'unsupported');
      return this.attachComputer(request, computer);
    }
    if (owner.surface !== 'browser') {
      return this.refused(request.surfaceSessionId, 'unsupported');
    }
    const bounds = clampScreencastBounds(request.maxWidth, request.maxHeight);
    // 同会话、采集尺寸未变、且流绑定的还是该会话当前活动页：保持现流。
    // 页面被换掉（结果页关闭后「重新打开」会起新浏览器）时旧流挂在死页面上，
    // 照旧回 streaming:true 会让 renderer 永远等不到第一帧，必须重开。
    if (
      this.active?.kind === 'browser'
      && this.active.surfaceSessionId === request.surfaceSessionId
      && this.active.sameDocument()
      && this.active.streamRevision === (owner.activeTarget?.kind === 'browser'
        ? owner.activeTarget.captureRevision ?? owner.activeTarget.documentRevision : undefined)
      && this.active.maxWidth === bounds.maxWidth
      && this.active.maxHeight === bounds.maxHeight
      && this.active.page === this.currentPage(request.surfaceSessionId)
    ) {
      this.active.renew();
      return { version: 1, surfaceSessionId: request.surfaceSessionId, streaming: true };
    }
    await this.stopActive('replaced');

    const session = this.runtime.sessions.get(request.surfaceSessionId);
    if (session?.conversationId !== request.conversationId || session.surface !== 'browser') {
      return this.refused(request.surfaceSessionId, 'unsupported');
    }

    const binding = this.adapter.findBindingBySurfaceSessionId(request.surfaceSessionId);
    if (!binding?.browserService.isRunning()) {
      return this.refused(request.surfaceSessionId, 'not_running');
    }
    const page = binding.browserService.getActiveTab()?.page;
    if (!page) {
      return this.refused(request.surfaceSessionId, 'no_active_page');
    }

    // Bind the capture to its original document. Never relabel queued pixels with a later target.
    const tabRef = binding.browserService.getActiveTab()?.id;
    const target = session.activeTarget?.kind === 'browser' ? session.activeTarget : undefined;
    const documentRevision = target?.documentRevision;
    const captureRevision = target?.captureRevision;
    const streamRevision = captureRevision ?? documentRevision;
    const sameLoad = () => !captureRevision || binding.browserService.getActiveTab()?.captureRevision === captureRevision;
    if (captureRevision && (target?.tabRef !== tabRef || !sameLoad())) {
      return this.refused(request.surfaceSessionId, 'no_active_page');
    }
    const url = page.url?.();
    const sameTab = () => binding.browserService.getActiveTab()?.id === tabRef;
    const sameDocument = () => sameTab() && sameLoad() && page.url?.() === url;
    const isPrivate = (context: string) => Boolean(classifyBrowserComputerManualTakeover(context))
      || /login|sign[-_ ]?in|captcha|oauth|two.factor|verify|qr.?code|扫码|二维码/i.test(context);
    let privateDocument = isPrivate([url, target?.title].join(' '));
    const startup = new AbortController();
    let handle: PageScreencastHandle;
    type Frame = Parameters<Parameters<typeof startPageScreencast>[2]>[0];
    const initial: { frame?: Frame } = {};
    let started = false;
    let overflowReady = false;
    let pageOverflowX: boolean | undefined;
    let latestFrame: Frame | undefined;
    const deliverFrame = (frame: Frame, live = false) => {
      if (startup.signal.aborted) return;
      const current = this.runtime.sessions.get(request.surfaceSessionId);
      const currentTarget = current?.activeTarget?.kind === 'browser' ? current.activeTarget : undefined;
      const revision = currentTarget?.captureRevision ?? currentTarget?.documentRevision;
      // Direct interaction can navigate without an agent observation. Only fresh CDP
      // frames can follow that redirect, never a startup image or a layout replay.
      const redirected = !sameLoad() || page.url?.() !== url;
      const operator = current?.state === 'waiting_human' || current?.agentId === SURFACE_USER_BROWSER_AGENT_ID;
      if (current?.conversationId !== request.conversationId || current.state === 'completed' || current.state === 'failed'
        || !sameTab() || (redirected && !(operator && live && started && overflowReady))
        || revision !== streamRevision || this.currentPage(request.surfaceSessionId) !== page) {
        latestFrame = initial.frame = undefined;
        return;
      }
      // A same-document login overlay can change the title without a navigation.
      if (currentTarget?.title !== target?.title && isPrivate(currentTarget?.title ?? '')) privateDocument = true;
      const privatePage = redirected || privateDocument || current.state === 'waiting_human';
      if (!started || !overflowReady) {
        initial.frame = privatePage ? undefined : frame;
        return;
      }
      if (this.active?.handle !== handle) return;
      latestFrame = privatePage ? undefined : frame;
      this.publish({
        version: 1,
        conversationId: request.conversationId,
        surfaceSessionId: request.surfaceSessionId,
        tabRef,
        documentRevision,
        captureRevision,
        ...(privatePage ? { privatePage: true } : {}),
        mimeType: 'image/jpeg',
        dataUrl: `data:image/jpeg;base64,${frame.base64}`,
        width: frame.width,
        height: frame.height,
        capturedAtMs: frame.capturedAtMs,
        ...(pageOverflowX === undefined ? {} : { pageOverflowX }),
      });
    };
    try {
      const capture = await bounded(startPageScreencast(
        page,
        { ...DEFAULT_PAGE_SCREENCAST_OPTIONS, ...bounds },
        frame => deliverFrame(frame, true),
        startup.signal,
      ), () => {
        initial.frame = undefined;
        startup.abort();
      });
      if (!capture) return this.refused(request.surfaceSessionId, 'unsupported');
      handle = capture;
    } catch {
      return this.refused(request.surfaceSessionId, 'unsupported');
    }

    // A private capture is for the active operator only, never a startup or layout replay.
    const direct = privateDocument || session.state === 'waiting_human';
    if (!direct && handle.initialFrame) deliverFrame(handle.initialFrame);
    const operatorFrame = direct && sameDocument() ? handle.initialFrame : undefined;
    delete handle.initialFrame;
    if (this.overflowSample?.page !== page
      || this.overflowSample.surfaceSessionId !== request.surfaceSessionId) {
      this.overflowSample = { page, surfaceSessionId: request.surfaceSessionId, atMs: -Infinity };
    }
    const overflowProbe = new PageOverflowProbe(page, (overflow) => {
      if (this.active?.handle !== handle || pageOverflowX === overflow) return;
      pageOverflowX = overflow;
      if (latestFrame) deliverFrame(latestFrame);
    }, (error) => {
      logger.warn('Surface live stream layout metrics failed', {
        surfaceSessionId: request.surfaceSessionId,
        message: error instanceof Error ? error.message : String(error),
      });
    }, () => this.active?.handle === handle && this.currentPage(request.surfaceSessionId) === page, this.overflowSample);
    // Chrome paints nothing on a quiet page, so the card would call its picture expired
    // as soon as the next step starts, or once it is PREVIEW_MAX_AGE_MS old.
    let stepStartedAtMs = 0;
    let renewing = false;
    const renew = () => {
      const state = this.runtime.sessions.get(request.surfaceSessionId)?.state;
      const neededAtMs = Math.max(stepStartedAtMs, Date.now() - BROWSER_STAGE_VIEWPORT.PREVIEW_RENEW_AGE_MS);
      if (renewing || privateDocument || state === 'waiting_human' || state === 'completed' || state === 'failed'
        || !sameDocument() || (latestFrame?.capturedAtMs ?? 0) >= neededAtMs) return;
      renewing = true;
      void handle.refresh().finally(() => { renewing = false; });
    };
    const unsubscribe = this.runtime.events.subscribe(request.surfaceSessionId, (event) => {
      stepStartedAtMs = event.startedAt;
      renew();
    });
    const expiryTimer = setTimeout(() => {
      void this.stopActive('watchdog_expiry');
    }, MAX_STREAM_MS);
    expiryTimer.unref?.();
    this.active = {
      kind: 'browser',
      conversationId: request.conversationId,
      surfaceSessionId: request.surfaceSessionId,
      handle,
      overflowProbe,
      renew,
      unsubscribe,
      page,
      streamRevision,
      sameDocument,
      expiryTimer,
      maxWidth: bounds.maxWidth,
      maxHeight: bounds.maxHeight,
    };
    started = true;
    logger.info('Surface live stream started', {
      conversationId: request.conversationId,
      surfaceSessionId: request.surfaceSessionId,
      hasInitialFrame: Boolean(initial.frame),
    });
    if (operatorFrame && (privateDocument || this.runtime.sessions.get(request.surfaceSessionId)?.state === 'waiting_human')) {
      overflowReady = true;
      deliverFrame(operatorFrame);
    }
    // Layout is optional. A slow sample can still update this handle while it remains current.
    await bounded(overflowProbe.start());
    overflowReady = true;
    if (initial.frame) deliverFrame(initial.frame);
    initial.frame = undefined;
    return { version: 1, surfaceSessionId: request.surfaceSessionId, streaming: true };
  }

  private currentPage(surfaceSessionId: string): unknown {
    const binding = this.adapter.findBindingBySurfaceSessionId(surfaceSessionId);
    if (!binding?.browserService.isRunning()) return undefined;
    return binding.browserService.getActiveTab()?.page;
  }

  stop(surfaceSessionId: string): Promise<SurfaceLiveStreamStateV1> {
    return this.serialize(() => this.detach(surfaceSessionId));
  }

  private async detach(surfaceSessionId: string): Promise<SurfaceLiveStreamStateV1> {
    if (this.active?.surfaceSessionId === surfaceSessionId) {
      await this.stopActive('client_stop');
    }
    return { version: 1, surfaceSessionId, streaming: false };
  }

  isStreaming(surfaceSessionId: string): boolean {
    return this.active?.surfaceSessionId === surfaceSessionId;
  }

  private async stopActive(reason: LiveStreamStopReason): Promise<void> {
    const active = this.active;
    if (!active) return;
    this.active = null;
    clearTimeout(active.expiryTimer);
    const session = this.runtime.sessions.get(active.surfaceSessionId);
    if (active.kind === 'computer') {
      active.abortController.abort();
      logger.info('Surface computer live stream stopped', {
        conversationId: active.conversationId,
        surfaceSessionId: active.surfaceSessionId,
        windowId: active.windowId,
        sessionState: session?.state,
        reason,
      });
      await bounded(active.handle.stop().catch((error) => {
        logger.warn('Surface computer live stream teardown failed', {
          conversationId: active.conversationId,
          surfaceSessionId: active.surfaceSessionId,
          reason,
          message: error instanceof Error ? error.message : String(error),
        });
      }));
      return;
    }
    active.unsubscribe();
    logger.info('Surface live stream stopped', {
      conversationId: active.conversationId,
      surfaceSessionId: active.surfaceSessionId,
      runId: session?.runId,
      agentId: session?.agentId,
      sessionState: session?.state,
      reason,
    });
    await bounded(Promise.all([active.overflowProbe.stop(), active.handle.stop().catch((error) => {
      logger.warn('Surface live stream teardown failed', {
        conversationId: active.conversationId,
        surfaceSessionId: active.surfaceSessionId,
        reason,
        message: error instanceof Error ? error.message : String(error),
      });
    })]));
  }

  private refused(
    surfaceSessionId: string,
    reason: NonNullable<SurfaceLiveStreamStateV1['reason']>,
  ): SurfaceLiveStreamStateV1 {
    const session = this.runtime.sessions.get(surfaceSessionId);
    logger.warn('Surface live stream refused', {
      surfaceSessionId,
      runId: session?.runId,
      agentId: session?.agentId,
      sessionState: session?.state,
      reason,
    });
    return { version: 1, surfaceSessionId, streaming: false, reason };
  }
}

let surfaceLiveStreamService: SurfaceLiveStreamService | null = null;

export function getSurfaceLiveStreamService(): SurfaceLiveStreamService {
  surfaceLiveStreamService ??= new SurfaceLiveStreamService();
  return surfaceLiveStreamService;
}
