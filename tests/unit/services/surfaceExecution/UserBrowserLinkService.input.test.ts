import { describe, expect, it, vi } from 'vitest';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { SurfaceLiveStreamService } from '../../../../src/host/services/surfaceExecution/SurfaceLiveStreamService';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import type {
  SurfaceConversationSnapshotV1,
  SurfaceLiveFrameV1,
} from '../../../../src/shared/contract/surfaceExecution';

const startPageScreencast = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/host/services/infra/browser/pageScreencast', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startPageScreencast,
}));

function snapshot(conversationId: string): SurfaceConversationSnapshotV1 {
  return {
    version: 1,
    conversationId,
    sessions: [],
    updatedAt: 1,
  };
}

function createHarness() {
  const registry = new RunRegistry();
  const setViewport = vi.fn(async () => undefined);
  const execute = vi.fn(async (input: {
    executeProvider: (
      signal: AbortSignal,
      browserService: {
        getActiveTab: () => { id: string; page: unknown } | null;
        getSessionState: () => { viewport: { width: number; height: number } };
        noteUserActivity: () => void;
        setViewport: (width: number, height: number) => Promise<void>;
      },
    ) => Promise<{ success: boolean; output?: string }>;
  }) => {
    const click = vi.fn(async () => undefined);
    const wheel = vi.fn(async () => undefined);
    const move = vi.fn(async () => undefined);
    const down = vi.fn(async () => undefined);
    const up = vi.fn(async () => undefined);
    const press = vi.fn(async () => undefined);
    const insertText = vi.fn(async (_text: string) => undefined);
    const page = {
      mouse: { click, wheel, move, down, up },
      keyboard: { press, insertText },
    };
    const result = await input.executeProvider(new AbortController().signal, {
      getActiveTab: () => ({ id: 'tab-1', page }),
      getSessionState: () => ({ viewport: { width: 1280, height: 720 } }),
      noteUserActivity: vi.fn(),
      setViewport,
    });
    return {
      success: result.success,
      output: result.output,
      metadata: { surfaceSessionId: 'surface-user-1' },
      __page: page,
      __setViewport: setViewport,
    };
  });
  const runtime = {
    endRun: vi.fn(async () => undefined),
    snapshotConversation: vi.fn((conversationId: string) => snapshot(conversationId)),
  };
  const service = new UserBrowserLinkService(
    registry,
    runtime,
    { execute } as unknown as Pick<ManagedBrowserProviderAdapter, 'execute'>,
  );
  return { service, execute, registry, setViewport };
}

describe('UserBrowserLinkService.dispatchUserInput', () => {
  it('透传 click 到白名单 dispatch，不接受 CDP 方法字段', async () => {
    const { service, execute } = createHarness();
    await service.dispatchUserInput({
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      input: { kind: 'click', x: 12, y: 34, clickCount: 1 },
    });
    expect(execute).toHaveBeenCalledOnce();
    const first = execute.mock.calls[0];
    expect(first).toBeDefined();
    const call = first![0] as unknown as { action: string; params: Record<string, unknown> };
    expect(call.action).toBe('click');
    expect(call.params).not.toHaveProperty('cdpMethod');
    expect(call.params).not.toHaveProperty('method');
    expect(call.params.kind).toBe('click');
  });

  it('外会话/缺 conversation 拒绝；越界坐标拒绝', async () => {
    const { service } = createHarness();
    await expect(service.dispatchUserInput({
      conversationId: '',
      workspace: process.cwd(),
      input: { kind: 'click', x: 1, y: 1 },
    })).rejects.toThrow(/conversationId and workspace/i);

    await expect(service.dispatchUserInput({
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      input: { kind: 'click', x: 9999, y: 1 },
    })).rejects.toThrow(/out of bounds/i);
  });

  it('拒绝任意 CDP 直通 payload', async () => {
    const { service } = createHarness();
    await expect(service.dispatchUserInput({
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      input: {
        kind: 'click',
        x: 1,
        y: 1,
        cdpMethod: 'Input.dispatchMouseEvent',
        params: { type: 'mousePressed' },
      },
    })).rejects.toThrow(/Forbidden field/i);
  });

  it('透传 drag 走 mouse down/move/up 白名单', async () => {
    const { service, execute } = createHarness();
    await service.dispatchUserInput({
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      input: {
        kind: 'drag',
        fromX: 10,
        fromY: 20,
        toX: 200,
        toY: 25,
        path: [{ x: 100, y: 22 }],
      },
    });
    expect(execute).toHaveBeenCalledOnce();
    const first = execute.mock.calls[0];
    expect(first).toBeDefined();
    const call = first![0] as unknown as { action: string; params: Record<string, unknown> };
    expect(call.action).toBe('drag');
    expect(call.params.kind).toBe('drag');
    expect(call.params).not.toHaveProperty('cdpMethod');
    const result = await execute.mock.results[0]!.value as {
      __page: {
        mouse: {
          move: ReturnType<typeof vi.fn>;
          down: ReturnType<typeof vi.fn>;
          up: ReturnType<typeof vi.fn>;
        };
      };
    };
    expect(result.__page.mouse.down).toHaveBeenCalled();
    expect(result.__page.mouse.up).toHaveBeenCalled();
    expect(result.__page.mouse.move.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('setViewport 调用 browserService.setViewport', async () => {
    const { service, execute, setViewport } = createHarness();
    await service.setViewport({
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      width: 900,
      height: 500,
    });
    expect(execute).toHaveBeenCalledOnce();
    const first = execute.mock.calls[0];
    expect(first).toBeDefined();
    const call = first![0] as unknown as { action: string };
    expect(call.action).toBe('set_viewport');
    expect(setViewport).toHaveBeenCalledWith(900, 500);
  });

  it('serializes rapid input per run and rejects queued input once the run ends', async () => {
    const { service, execute } = createHarness();
    const original = execute.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    execute.mockImplementationOnce(async (input) => {
      await held;
      return original(input);
    });
    const base = {
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      input: { kind: 'insertText', text: 'a' },
    };
    const first = service.dispatchUserInput(base);
    const second = service.dispatchUserInput({ ...base, input: { kind: 'insertText', text: 'b' } });
    await Promise.resolve();
    expect(execute).toHaveBeenCalledTimes(1);

    await service.end('conversation-a');
    const rejected = expect(second).rejects.toThrow('USER_BROWSER_RUN_ENDED');
    release();
    await first;
    await rejected;
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('delivers rapidly queued characters in order without superseding', async () => {
    const { service, execute } = createHarness();
    const original = execute.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    execute.mockImplementationOnce(async (input) => {
      await held;
      return original(input);
    });
    const pending = ['p', 't', 'e', 't'].map((text) => service.dispatchUserInput({
      conversationId: 'conversation-a',
      workspace: process.cwd(),
      input: { kind: 'insertText', text },
    }));
    await Promise.resolve();
    expect(execute).toHaveBeenCalledTimes(1);
    release();
    await Promise.all(pending);
    const results = await Promise.all(execute.mock.results.map((result) => result.value));
    expect(results.map((result) => result.__page.keyboard.insertText.mock.calls)).toEqual([
      [['p']],
      [['t']],
      [['e']],
      [['t']],
    ]);
  });
});

describe('SurfaceLiveStreamService.start first-frame buffer', () => {
  it('delivers a frame emitted before startup finishes once streaming becomes active', async () => {
    const page = { id: 'page-1' };
    const published: SurfaceLiveFrameV1[] = [];
    const stop = vi.fn(async () => undefined);
    startPageScreencast.mockImplementationOnce(async (
      _page: unknown,
      _options: unknown,
      onFrame: (frame: { base64: string; width: number; height: number; capturedAtMs: number }) => void,
    ) => {
      onFrame({ base64: 'FIRST_FRAME', width: 960, height: 600, capturedAtMs: 123 });
      return { stop, refresh: async () => undefined };
    });

    const stream = new SurfaceLiveStreamService(
      {
        sessions: {
          get: () => ({
            sessionId: 'surface-1',
            conversationId: 'conversation-a',
            surface: 'browser',
            state: 'running',
          }),
        },
        events: { subscribeOwned: () => () => undefined },
      } as never,
      {
        findBindingBySurfaceSessionId: () => ({
          browserService: {
            isRunning: () => true,
            getActiveTab: () => ({ id: 'tab-1', page }),
          },
        }),
      } as never,
      (frame) => published.push(frame),
    );

    const state = await stream.start({
      version: 1,
      conversationId: 'conversation-a',
      surfaceSessionId: 'surface-1',
    });
    expect(state.streaming).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0]?.dataUrl).toBe('data:image/jpeg;base64,FIRST_FRAME');
    await stream.stop('surface-1');
  });
});
