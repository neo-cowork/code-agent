import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_USER_BROWSER_AGENT_ID, type SurfaceLiveFrameV1 } from '../../../../src/shared/contract/surfaceExecution';
import { BROWSER_STAGE_VIEWPORT } from '../../../../src/shared/constants';
import { SurfaceEventHub } from '../../../../src/host/services/surfaceExecution/SurfaceEventHub';
import { SurfaceLiveStreamService } from '../../../../src/host/services/surfaceExecution/SurfaceLiveStreamService';

const { startPageScreencast, warn } = vi.hoisted(() => ({ startPageScreencast: vi.fn(), warn: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', async (original) => {
  const actual = await original<typeof import('../../../../src/host/services/infra/logger')>();
  return { ...actual, createLogger: (name: string) => name === 'SurfaceLiveStream'
    ? { info: vi.fn(), warn } : actual.createLogger(name) };
});

vi.mock('../../../../src/host/services/infra/browser/pageScreencast', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startPageScreencast,
}));

type FrameEmitter = (frame: {
  base64: string; width: number; height: number; capturedAtMs: number;
}) => void;

const stop = vi.fn(async () => undefined);
const refresh = vi.fn(async () => undefined);
let emitFrame: FrameEmitter = () => undefined;
let publishStep: ((event: { startedAt: number }) => void) | undefined;

function buildRuntime(session: Record<string, unknown> | null) {
  return { sessions: { get: () => session }, events: {
    subscribe: (_sessionId: string, listener: typeof publishStep) => {
      publishStep = listener;
      return () => { publishStep = undefined; };
    },
  } } as never;
}

function buildAdapter(input: { running?: boolean; hasPage?: boolean; page?: object } = {}) {
  const running = input.running ?? true;
  const hasPage = input.hasPage ?? true;
  const page = input.page ?? { context: () => ({ newCDPSession: async () => ({
    send: async () => ({ cssContentSize: { width: 320 }, cssLayoutViewport: { clientWidth: 320 } }),
    detach: async () => undefined,
  }) }) };
  return {
    findBindingBySurfaceSessionId: () => ({
      browserService: {
        isRunning: () => running,
        getActiveTab: () => (hasPage ? { id: 'tab-1', page } : null),
      },
    }),
  } as never;
}

const RUNNING_BROWSER_SESSION = {
  sessionId: 'surface-1',
  conversationId: 'session-a',
  surface: 'browser',
  state: 'running',
};

const REQUEST = { version: 1 as const, conversationId: 'session-a', surfaceSessionId: 'surface-1' };

describe('SurfaceLiveStreamService（B1-R·R1 帧流归属与生命周期）', () => {
  let published: SurfaceLiveFrameV1[];
  const services: SurfaceLiveStreamService[] = [];
  afterEach(async () => {
    for (const service of services.splice(0)) await service.stop(REQUEST.surfaceSessionId);
    vi.useRealTimers();
  });

  beforeEach(() => {
    published = [];
    warn.mockClear();
    stop.mockClear();
    refresh.mockClear();
    startPageScreencast.mockReset();
    startPageScreencast.mockImplementation(async (
      _page: unknown,
      _options: unknown,
      onFrame: FrameEmitter,
    ) => {
      emitFrame = onFrame;
      return { stop, refresh };
    });
  });

  function build(overrides: {
    session?: Record<string, unknown> | null;
    adapter?: ReturnType<typeof buildAdapter>;
  } = {}) {
    const service = new SurfaceLiveStreamService(
      buildRuntime(overrides.session === undefined ? RUNNING_BROWSER_SESSION : overrides.session),
      overrides.adapter ?? buildAdapter(),
      (frame) => published.push(frame),
    );
    services.push(service);
    return service;
  }


  it.each([[420, true], [320, false], [324, false], [323.9, false], [324.1, true]])(
    'CSS content width %s maps to overflow %s', async (width, expected) => {
      const send = vi.fn().mockResolvedValue({
        cssContentSize: { width }, cssLayoutViewport: { clientWidth: 320 },
      });
      const service = build({ adapter: buildAdapter({ page: {
        context: () => ({ newCDPSession: async () => ({ send, detach: async () => undefined }) }),
      } }) });
      await service.start(REQUEST);
      emitFrame({ base64: 'AAAA', width: 320, height: 600, capturedAtMs: 42 });
      expect(published.at(-1)?.pageOverflowX).toBe(expected);
      expect(send).toHaveBeenCalledWith('Page.getLayoutMetrics');
    },
  );

  it('publishes pageOverflowX through start, samples at most once per second and updates static frames', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue({ cssContentSize: { width: 420 }, cssLayoutViewport: { clientWidth: 320 } });
    const detach = vi.fn(async () => undefined);
    const service = build({ adapter: buildAdapter({ page: {
      context: () => ({ newCDPSession: async () => ({ send, detach }) }),
    } }) });
    await service.start(REQUEST);
    const frame = { base64: 'AAAA', width: 320, height: 600, capturedAtMs: 42 };
    emitFrame(frame);
    expect(published.at(-1)).toHaveProperty('pageOverflowX', true);
    for (let i = 0; i < 10; i++) emitFrame(frame);
    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValue({ cssContentSize: { width: 320 }, cssLayoutViewport: { clientWidth: 320 } });
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith('Page.getLayoutMetrics');
    expect(published.at(-1)).toHaveProperty('pageOverflowX', false);
    await service.stop(REQUEST.surfaceSessionId);
    await vi.advanceTimersByTimeAsync(3000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(detach).toHaveBeenCalledOnce();
  });

  it.each([
    ['waiting_human', 'assistant', true],
    ['running', SURFACE_USER_BROWSER_AGENT_ID, true],
    ['running', 'assistant', false],
  ] as const)('limits same-tab redirects to live operator frames for %s / %s', async (state, agentId, operator) => {
    let url = 'https://example.com/';
    const session = { ...RUNNING_BROWSER_SESSION, state, agentId };
    const service = build({ session, adapter: buildAdapter({ page: { url: () => url } }) });
    await service.start(REQUEST);
    url += 'redirect';
    emitFrame({ base64: 'REDIRECT', width: 320, height: 600, capturedAtMs: 43 });
    expect(published).toHaveLength(operator ? 1 : 0);
    if (operator) expect(published[0]).toMatchObject({ privatePage: true, dataUrl: 'data:image/jpeg;base64,REDIRECT' });
    session.state = 'running';
    session.agentId = 'assistant';
    emitFrame({ base64: 'AFTER', width: 320, height: 600, capturedAtMs: 44 });
    expect(published).toHaveLength(operator ? 1 : 0);
  });

  it('never replays a private login frame when overflow changes after leaving login', async () => {
    vi.useFakeTimers();
    let url = 'https://example.com/login';
    const send = vi.fn().mockResolvedValue({ cssContentSize: { width: 420 }, cssLayoutViewport: { clientWidth: 320 } });
    const service = build({ adapter: buildAdapter({ page: { url: () => url,
      context: () => ({ newCDPSession: async () => ({ send, detach: async () => undefined }) }),
    } }) });
    await service.start(REQUEST);
    emitFrame({ base64: 'PRIVATE', width: 320, height: 600, capturedAtMs: 42 });
    expect(published.at(-1)?.privatePage).toBe(true);
    url = 'https://example.com/';
    send.mockResolvedValue({ cssContentSize: { width: 320 }, cssLayoutViewport: { clientWidth: 320 } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(published).toHaveLength(1);
  });

  it('drops a private startup capture if the login page changes during attachment', async () => {
    let url = 'https://example.com/login';
    const service = build({ adapter: buildAdapter({ page: { url: () => url } }) });
    startPageScreencast.mockImplementationOnce(async (_page: unknown, _options: unknown, emit: FrameEmitter) => {
      const frame = { base64: 'PRIVATE', width: 320, height: 600, capturedAtMs: 42 };
      emit(frame);
      url = 'https://example.com/';
      return { stop, refresh, initialFrame: frame };
    });
    await service.start(REQUEST);
    expect(published).toHaveLength(0);
  });

  it('publishes the actual startup capture when Chrome emits no screencast frame after resizing', async () => {
    startPageScreencast.mockImplementationOnce(async (_page: unknown, _options: unknown, emit: FrameEmitter) => {
      emit({ base64: 'OLD_CDP_IMAGE', width: 320, height: 683, capturedAtMs: 40 });
      return { stop, refresh, initialFrame: {
        base64: 'WIDE_CAPTURE', width: 960, height: 716, capturedAtMs: 42,
      } };
    });
    const service = build();
    await service.start({ ...REQUEST, maxWidth: 960, maxHeight: 716 });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ width: 960, height: 716,
      dataUrl: 'data:image/jpeg;base64,WIDE_CAPTURE', pageOverflowX: false });
  });

  it('retains sampled metadata across capture-size restarts without another read or an absent first frame', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue({ cssContentSize: { width: 420 }, cssLayoutViewport: { clientWidth: 320 } });
    const service = build({ adapter: buildAdapter({ page: {
      context: () => ({ newCDPSession: async () => ({ send, detach: async () => undefined }) }),
    } }) });
    startPageScreencast.mockImplementation(async (_page: unknown, _options: unknown, emit: FrameEmitter) => {
      emitFrame = emit;
      emit({ base64: 'INITIAL', width: 320, height: 600, capturedAtMs: Date.now() });
      return { stop, refresh };
    });
    await service.start(REQUEST);
    expect(published).toHaveLength(1);
    expect(published[0]).toHaveProperty('pageOverflowX', true);
    await vi.advanceTimersByTimeAsync(300);
    await service.start({ ...REQUEST, maxHeight: 563 });
    expect(published).toHaveLength(2);
    expect(published[1]).toHaveProperty('pageOverflowX', true);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(699);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('omits pageOverflowX and warns with the reason after metrics fail, then recovers', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue({ cssContentSize: { width: 420 }, cssLayoutViewport: { clientWidth: 320 } });
    const service = build({ adapter: buildAdapter({ page: {
      context: () => ({ newCDPSession: async () => ({ send, detach: async () => undefined }) }),
    } }) });
    await service.start(REQUEST);
    emitFrame({ base64: 'AAAA', width: 320, height: 600, capturedAtMs: 42 });
    expect(published.at(-1)).toHaveProperty('pageOverflowX', true);
    send.mockRejectedValueOnce(new Error('CDP metric read failed'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(published.at(-1)).not.toHaveProperty('pageOverflowX');
    expect(warn).toHaveBeenCalledWith('Surface live stream layout metrics failed', {
      surfaceSessionId: 'surface-1', message: 'CDP metric read failed',
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(published.at(-1)).toHaveProperty('pageOverflowX', true);
  });

  it('does not publish metrics or images from a replaced active page', async () => {
    vi.useFakeTimers();
    let page: object = { context: () => ({ newCDPSession: async () => ({
      send: async () => ({ cssContentSize: { width: 420 }, cssLayoutViewport: { clientWidth: 320 } }),
      detach: async () => undefined,
    }) }) };
    const service = build({ adapter: { findBindingBySurfaceSessionId: () => ({
      browserService: { isRunning: () => true, getActiveTab: () => ({ page }) },
    }) } as never });
    await service.start(REQUEST);
    page = {};
    emitFrame({ base64: 'OLD', width: 320, height: 600, capturedAtMs: 42 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(published).toHaveLength(0);
  });

  it('归属对得上就开流，帧带会话归属推给 renderer', async () => {
    const service = build();

    expect(await service.start(REQUEST)).toMatchObject({ streaming: true });
    emitFrame({ base64: 'AAAA', width: 960, height: 600, capturedAtMs: 42 });

    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      conversationId: 'session-a',
      surfaceSessionId: 'surface-1',
      mimeType: 'image/jpeg',
      dataUrl: 'data:image/jpeg;base64,AAAA',
      width: 960,
    });
  });

  it('会话属于别的对话时拒绝开流——帧里可能有登录态页面，串会话等于泄漏', async () => {
    const service = build({
      session: { ...RUNNING_BROWSER_SESSION, conversationId: 'session-b' },
    });

    expect(await service.start(REQUEST)).toMatchObject({ streaming: false, reason: 'unsupported' });
    expect(startPageScreencast).not.toHaveBeenCalled();
  });

  it('会话不存在 / 不是 browser surface 时拒绝开流', async () => {
    expect(await build({ session: null }).start(REQUEST))
      .toMatchObject({ streaming: false, reason: 'unsupported' });
    expect(await build({ session: { ...RUNNING_BROWSER_SESSION, surface: 'computer' } }).start(REQUEST))
      .toMatchObject({ streaming: false, reason: 'unsupported' });
    expect(startPageScreencast).not.toHaveBeenCalled();
  });

  it('浏览器没在跑 / 没有活动页时给出原因，不抛错', async () => {
    expect(await build({ adapter: buildAdapter({ running: false }) }).start(REQUEST))
      .toMatchObject({ streaming: false, reason: 'not_running' });
    expect(await build({ adapter: buildAdapter({ hasPage: false }) }).start(REQUEST))
      .toMatchObject({ streaming: false, reason: 'no_active_page' });
  });

  it('stop 之后停底层 screencast，并且迟到的帧不再外推', async () => {
    const service = build();
    await service.start(REQUEST);
    emitFrame({ base64: 'AAAA', width: 960, height: 600, capturedAtMs: 1 });

    expect(await service.stop('surface-1')).toMatchObject({ streaming: false });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(service.isStreaming('surface-1')).toBe(false);

    emitFrame({ base64: 'BBBB', width: 960, height: 600, capturedAtMs: 2 });
    expect(published).toHaveLength(1);
  });

  it('同一 surface 会话的活动页被换掉（结果页关闭后重新打开）：start 必须重开流，不能沿用死页面上的旧流', async () => {
    let page = { id: 'page-old' };
    let running = true;
    const adapter = {
      findBindingBySurfaceSessionId: () => ({
        browserService: {
          isRunning: () => running,
          getActiveTab: () => ({ id: 'tab-1', page }),
        },
      }),
    } as never;
    const service = build({ adapter });
    await service.start(REQUEST);
    expect(startPageScreencast).toHaveBeenCalledTimes(1);

    // 窗口死了：旧流还挂在死页面上，此时 start 要报「没在跑」而不是 streaming:true
    running = false;
    expect(await service.start(REQUEST)).toMatchObject({ streaming: false, reason: 'not_running' });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(service.isStreaming('surface-1')).toBe(false);

    // 重新打开：同 surface 会话、新浏览器、新页面
    running = true;
    page = { id: 'page-new' };
    expect(await service.start(REQUEST)).toMatchObject({ streaming: true });
    expect(startPageScreencast).toHaveBeenCalledTimes(2);
    expect(startPageScreencast.mock.calls[1][0]).toBe(page);
    emitFrame({ base64: 'NEW', width: 960, height: 600, capturedAtMs: 7 });
    expect(published.at(-1)?.dataUrl).toBe('data:image/jpeg;base64,NEW');
  });

  it('活动页直接被换成新页面（浏览器没停）：同一 start 入口也重开流', async () => {
    let page = { id: 'page-old' };
    const adapter = {
      findBindingBySurfaceSessionId: () => ({
        browserService: { isRunning: () => true, getActiveTab: () => ({ id: 'tab-1', page }) },
      }),
    } as never;
    const service = build({ adapter });
    await service.start(REQUEST);
    page = { id: 'page-new' };
    expect(await service.start(REQUEST)).toMatchObject({ streaming: true });
    expect(startPageScreencast).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('keeps a capture across observations but rejects queued frames after a same-URL reload', async () => {
    const tab = { id: 'tab-1', page: { url: () => 'https://example.test/' }, captureRevision: 'load-1' };
    const target = { kind: 'browser', tabRef: tab.id, captureRevision: 'load-1', documentRevision: 'snapshot-1' };
    const service = build({
      session: { ...RUNNING_BROWSER_SESSION, activeTarget: target },
      adapter: { findBindingBySurfaceSessionId: () => ({
        browserService: { isRunning: () => true, getActiveTab: () => tab },
      }) } as never,
    });
    await service.start(REQUEST);
    target.documentRevision = 'snapshot-2';
    await service.start(REQUEST);
    expect(startPageScreencast).toHaveBeenCalledTimes(1);
    emitFrame({ base64: 'FIRST', width: 320, height: 600, capturedAtMs: 1 });
    expect(published.at(-1)?.captureRevision).toBe('load-1');
    tab.captureRevision = 'load-2';
    emitFrame({ base64: 'LATE', width: 320, height: 600, capturedAtMs: 2 });
    expect(published).toHaveLength(1);
    target.captureRevision = 'load-2';
    await service.start(REQUEST);
    expect(startPageScreencast).toHaveBeenCalledTimes(2);
    emitFrame({ base64: 'SECOND', width: 320, height: 600, capturedAtMs: 3 });
    expect(published.at(-1)?.captureRevision).toBe('load-2');
  });

  it('takes one new picture when a step starts on a page that paints nothing', async () => {
    const service = build();
    await service.start(REQUEST);
    const now = Date.now();
    emitFrame({ base64: 'BEFORE', width: 320, height: 600, capturedAtMs: now });
    publishStep?.({ startedAt: now - 5 });
    expect(refresh).not.toHaveBeenCalled();
    refresh.mockImplementationOnce(async () => {
      emitFrame({ base64: 'DURING', width: 320, height: 600, capturedAtMs: now + 2 });
    });
    publishStep?.({ startedAt: now + 1 });
    await vi.waitFor(() => expect(published.at(-1)?.dataUrl).toContain('DURING'));
    await service.start(REQUEST);
    expect(refresh).toHaveBeenCalledTimes(1);
    await service.stop(REQUEST.surfaceSessionId);
    expect(publishStep).toBeUndefined();
  });

  it('streams a page kept open after its run was cancelled, and still releases the capture', async () => {
    const sessions = {
      get: () => RUNNING_BROWSER_SESSION,
      requireOwned: () => { throw new Error('Surface execution owner is not the active RunRegistry handle.'); },
    } as never;
    const service = new SurfaceLiveStreamService(
      { sessions, events: new SurfaceEventHub(sessions) } as never, buildAdapter(), (frame) => published.push(frame),
    );
    expect(await service.start(REQUEST)).toMatchObject({ streaming: true });
    emitFrame({ base64: 'KEPT', width: 320, height: 600, capturedAtMs: Date.now() });
    expect(published.at(-1)?.dataUrl).toContain('KEPT');
    await service.stop(REQUEST.surfaceSessionId);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('renews the picture of a quiet page before the card would call it expired', async () => {
    vi.useFakeTimers();
    const service = build();
    await service.start(REQUEST);
    emitFrame({ base64: 'QUIET', width: 320, height: 600, capturedAtMs: Date.now() });
    // The renderer repeats start every two seconds while the preview is visible.
    for (let elapsed = 2000; elapsed < BROWSER_STAGE_VIEWPORT.PREVIEW_MAX_AGE_MS; elapsed += 2000) {
      await vi.advanceTimersByTimeAsync(2000);
      await service.start(REQUEST);
      if (elapsed <= 8000) expect(refresh).not.toHaveBeenCalled();
      if (refresh.mock.calls.length) break;
    }
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(startPageScreencast).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a sign-in page', { ...RUNNING_BROWSER_SESSION, activeTarget: { kind: 'browser', title: 'Sign in' } }],
    ['a page waiting for the user', { ...RUNNING_BROWSER_SESSION, state: 'waiting_human' }],
    ['a finished task', RUNNING_BROWSER_SESSION],
  ])('never captures %s again on its own', async (name, base) => {
    const session = { ...base };
    const service = build({ session });
    await service.start(REQUEST);
    if (name === 'a finished task') session.state = 'completed';
    publishStep?.({ startedAt: Date.now() + 1 });
    await service.start(REQUEST);
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each(['capture', 'layout', 'stop'])('releases the queue after a stalled %s', async phase => {
    vi.useFakeTimers();
    const blocked = new Promise<never>(() => {});
    const send = vi.fn().mockResolvedValue({
      cssContentSize: { width: 320 }, cssLayoutViewport: { clientWidth: 320 },
    });
    if (phase === 'layout') send.mockReturnValueOnce(blocked);
    const page = { context: () => ({ newCDPSession: async () => ({ send, detach: async () => undefined }) }) };
    const service = build({ adapter: buildAdapter({ page }) });
    let stale: FrameEmitter | undefined;
    startPageScreencast.mockImplementationOnce((_page: unknown, _options: unknown, emit: FrameEmitter) => {
      stale = emit;
      return phase === 'capture' ? blocked : { refresh, stop: phase === 'stop' ? () => blocked : stop };
    });
    const first = service.start(REQUEST);
    const closing = service.stop(REQUEST.surfaceSessionId);
    const second = service.start({ ...REQUEST, surfaceSessionId: 'surface-2' });
    await vi.advanceTimersByTimeAsync(BROWSER_STAGE_VIEWPORT.STREAM_OPERATION_TIMEOUT_MS);
    expect(service.isStreaming('surface-2')).toBe(true);
    expect((await first).streaming).toBe(phase !== 'capture');
    expect((await closing).streaming).toBe(false);
    expect((await second).streaming).toBe(true);
    const frame = { base64: 'AAAA', width: 320, height: 600, capturedAtMs: Date.now() };
    stale?.(frame);
    expect(published).toHaveLength(0);
    emitFrame(frame);
    expect(published.map(item => item.surfaceSessionId)).toEqual(['surface-2']);
    await service.stop('surface-2');
  });

  it('serializes concurrent card and rail starts and rejects foreign reuse', async () => {
    const service = build();
    await Promise.all([service.start(REQUEST), service.start(REQUEST)]);
    expect(startPageScreencast).toHaveBeenCalledTimes(1);
    expect(await service.start({ ...REQUEST, conversationId: 'foreign' })).toMatchObject({ streaming: false });
    emitFrame({ base64: 'AAAA', width: 320, height: 600, capturedAtMs: 42 });
    expect(published.at(-1)?.tabRef).toBe('tab-1');
  });

  it('重复 start 同一会话不重开流', async () => {
    const service = build();
    await service.start(REQUEST);
    await service.start(REQUEST);

    expect(startPageScreencast).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it('同时只维持一条流：换会话开流会先停掉上一条', async () => {
    const service = build();
    await service.start(REQUEST);
    await service.start({ ...REQUEST, surfaceSessionId: 'surface-1' });
    await service.stop('surface-1');

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('底层开流抛错时降级成不可用，不把异常抛给 IPC', async () => {
    startPageScreencast.mockRejectedValueOnce(new Error('CDP unavailable'));

    expect(await build().start(REQUEST))
      .toMatchObject({ streaming: false, reason: 'unsupported' });
  });
});

describe('SurfaceLiveStreamService (computer window-scoped stream)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('streams window-scoped JPEG frames for a V2 computer session and drops frames after stop or cross-conversation mismatch', async () => {
    const published: SurfaceLiveFrameV1[] = [];
    let emitComputerFrame: ((frame: { base64: string; width: number; height: number; capturedAtMs: number }) => void) | undefined;
    const stopComputer = vi.fn(async () => undefined);
    const startComputer = vi.fn(async (_target, _options, onFrame) => {
      emitComputerFrame = onFrame;
      return { stop: stopComputer };
    });

    const computerSession = {
      sessionId: 'comp-1',
      conversationId: 'conv-1',
      surface: 'computer',
      state: 'running',
      startedAt: 1000,
      activeTarget: {
        kind: 'computer',
        deviceId: 'local',
        appName: 'Notes',
        pid: 412,
        windowRef: 'window:9001',
        windowRevision: 'rev-1',
      },
    };
    const service = new SurfaceLiveStreamService(
      buildRuntime(computerSession),
      buildAdapter(),
      (frame) => published.push(frame),
      { start: startComputer },
    );

    // Cross-conversation access must be refused.
    expect(await service.start({
      version: 1,
      conversationId: 'foreign-conv',
      surfaceSessionId: 'comp-1',
    })).toMatchObject({ streaming: false, reason: 'unsupported' });
    expect(startComputer).not.toHaveBeenCalled();

    // Valid owner starts stream.
    expect(await service.start({
      version: 1,
      conversationId: 'conv-1',
      surfaceSessionId: 'comp-1',
    })).toEqual({ version: 1, surfaceSessionId: 'comp-1', streaming: true });
    expect(startComputer).toHaveBeenCalledWith(
      { windowId: 9001, pid: 412, appName: 'Notes' },
      expect.objectContaining({ intervalMs: 200 }),
      expect.any(Function),
      expect.any(AbortSignal),
    );

    emitComputerFrame?.({ base64: 'QUJD', width: 640, height: 440, capturedAtMs: 2000 });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      version: 1,
      conversationId: 'conv-1',
      surfaceSessionId: 'comp-1',
      mimeType: 'image/jpeg',
      dataUrl: 'data:image/jpeg;base64,QUJD',
      width: 640,
      height: 440,
      capturedAtMs: 2000,
      surface: 'computer',
      windowId: 9001,
      pid: 412,
      appName: 'Notes',
    });

    await service.stop('comp-1');
    expect(stopComputer).toHaveBeenCalledTimes(1);
    emitComputerFrame?.({ base64: 'U1RBTEU=', width: 640, height: 440, capturedAtMs: 3000 });
    expect(published).toHaveLength(1);
  });

  it('streams default-path raw cua-driver session via computerSessionLookup when absent from runtime', async () => {
    const published: SurfaceLiveFrameV1[] = [];
    const stopComputer = vi.fn(async () => undefined);
    const startComputer = vi.fn(async (_target, _options, onFrame) => {
      onFrame({ base64: 'UkFX', width: 320, height: 220, capturedAtMs: 5000 });
      return { stop: stopComputer };
    });

    const service = new SurfaceLiveStreamService(
      buildRuntime(null),
      buildAdapter(),
      (frame) => published.push(frame),
      { start: startComputer },
      (id) => (id === 'cua_live_conv-raw_run-1' ? {
        surfaceSessionId: id,
        conversationId: 'conv-raw',
        surface: 'computer',
        state: 'running',
        pid: 800,
        windowId: 1234,
        appName: 'Calculator',
        stepSummary: '点击「7」',
        startedAt: 4000,
      } : undefined),
    );

    const state = await service.start({
      version: 1,
      conversationId: 'conv-raw',
      surfaceSessionId: 'cua_live_conv-raw_run-1',
    });
    expect(state).toEqual({ version: 1, surfaceSessionId: 'cua_live_conv-raw_run-1', streaming: true });
    expect(startComputer).toHaveBeenCalledWith(
      { windowId: 1234, pid: 800, appName: 'Calculator' },
      expect.any(Object),
      expect.any(Function),
      expect.any(AbortSignal),
    );
    await service.stop('cua_live_conv-raw_run-1');
    expect(stopComputer).toHaveBeenCalledTimes(1);
  });

  it('macOS computer stream adapter returns null on Linux and deduplicates identical frames on darwin', async () => {
    const { createMacosComputerWindowStreamAdapter } = await import(
      '../../../../src/host/services/surfaceExecution/SurfaceLiveStreamService'
    );
    const linuxAdapter = createMacosComputerWindowStreamAdapter({ platform: 'linux' });
    const ac = new AbortController();
    await expect(
      linuxAdapter.start(
        { windowId: 100 },
        { maxWidth: 640, maxHeight: 440, intervalMs: 200 },
        () => undefined,
        ac.signal,
      ),
    ).resolves.toBeNull();

    vi.useFakeTimers();
    const capture = vi.fn<() => Promise<Buffer | null>>()
      .mockResolvedValueOnce(Buffer.from('frame-a'))
      .mockResolvedValueOnce(Buffer.from('frame-a'))
      .mockResolvedValueOnce(Buffer.from('frame-b'));
    const frames: string[] = [];
    const darwinAdapter = createMacosComputerWindowStreamAdapter({
      platform: 'darwin',
      capture,
      now: () => 1234,
    });
    const handle = await darwinAdapter.start(
      { windowId: 101 },
      { maxWidth: 640, maxHeight: 440, intervalMs: 200 },
      (frame) => frames.push(frame.base64),
      ac.signal,
    );
    expect(handle).not.toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(200);
    // Identical second frame must be skipped.
    expect(frames).toEqual([
      Buffer.from('frame-a').toString('base64'),
      Buffer.from('frame-b').toString('base64'),
    ]);
    await handle?.stop();
  });
});
