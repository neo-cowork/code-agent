// ============================================================================
// Session 域路由表装配单测（RQ-183 刀 2 / 刀 3）
// ============================================================================
//
// 钉死 web 形态表与桌面形态表的可观察行为：
//   1. 刀 3 补齐的 5 个原 desktop-only gap action（import / search / exportMarkdown /
//      exportDiagnostics / getMemoryContext）在 web 形态走真实现分发到
//      ctx.sessions()（不再是 INVALID_ACTION 桩），参数与响应原样透传；
//   2. 未知 action 的兜底文案两形态各自保持既有错误契约
//      （web: `Unknown session action: x` / 桌面: `Unknown action: x`）；
//   3. 表 handler 的 INVALID_PAYLOAD 校验在触碰 ctx 之前发生；
//   4. 桌面 context 的 AppService 门（未初始化 → 'Services not initialized'）。
// 表/schema/shellCapabilities 三面集合对账与 web:false 棘轮清零由
// tests/scripts/domainRouteParity.test.ts 盯；真实 DB 的端到端行为由
// tests/integration/session/webGapActions.test.ts 盯。
import { describe, expect, it, vi } from 'vitest';
import { installDomainRoutes } from '../../../../src/host/ipc/domainRoutes/registry';
import {
  createDesktopSessionContext,
  defineSessionRoutes,
  sessionRoutes,
} from '../../../../src/host/ipc/domainRoutes/sessionRoutes';
import type { SessionCommandContext } from '../../../../src/host/ipc/domainRoutes/sessionRoutes';

vi.mock('../../../../src/host/services', () => ({
  getSessionManager: () => ({ sessionExists: (id: string) => ['A', 'B'].includes(id) }),
}));

type Invoke = (event: unknown, raw: unknown) => Promise<unknown>;

function createTarget() {
  const registered = new Map<string, Invoke>();
  return {
    registered,
    target: {
      handle: (channel: string, fn: Invoke) => {
        registered.set(channel, fn);
      },
    },
  };
}

/** 只够桩与前置校验用的哑 context：任何 service 面访问都记噪（不该被摸到） */
function createDummyContext(): SessionCommandContext {
  const fail = vi.fn(() => {
    throw new Error('dummy context must not be touched by this action');
  });
  const ctx = {
    sessions: fail,
    ensureBackend: vi.fn(async () => {}),
    listSessions: fail,
    loadSession: fail,
    decorateLoadedSession: vi.fn(async () => {}),
    deleteSession: fail,
    updateSession: fail,
    forkSession: fail,
    rewindConversation: fail,
    restoreConversationRewind: fail,
    invalidateAfterWrite: vi.fn(async () => {}),
    modelOverride: { switchModel: fail, getOverride: fail, clearOverride: fail },
  };
  return ctx as unknown as SessionCommandContext;
}

describe('defineSessionRoutes 表面差异', () => {
  it('全量表 55 个 action，与 web 形态同集合（桩替换的是 handler 不是键）', () => {
    expect(Object.keys(sessionRoutes.actions)).toHaveLength(55);
    expect(Object.keys(sessionRoutes.actions)).toEqual(expect.arrayContaining(['resolveExpertHome', 'expertHomeLinks']));
    expect(Object.keys(defineSessionRoutes('web').actions).sort())
      .toEqual(Object.keys(sessionRoutes.actions).sort());
  });

  it('admits one concurrent blank chat owner and permits reuse after expiry', async () => {
    const { registered, target } = createTarget();
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => ({
        sessionExists: async () => true,
        getMessages: async () => [],
      }),
    } as unknown as SessionCommandContext);
    const claim = (windowId: string) => registered.get('domain:session')!(undefined, {
      action: 'claimBlankSession',
      payload: { sessionId: 'concurrent-blank', windowId },
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      await expect(Promise.all([claim('A'), claim('B')])).resolves.toEqual([
        expect.objectContaining({ success: true, data: true }),
        expect.objectContaining({ success: true, data: false }),
      ]);
      await expect(claim('A')).resolves.toMatchObject({ success: true, data: true });
      clock.mockReturnValue(121_001);
      await expect(claim('B')).resolves.toMatchObject({ success: true, data: true });
    } finally {
      clock.mockRestore();
    }
  });

  it('releases only claims still owned by the exiting page', async () => {
    const { registered, target } = createTarget();
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => ({ sessionExists: async () => true, getMessages: async () => [] }),
    } as unknown as SessionCommandContext);
    const invoke = (action: string, windowId: string, pageId: string) =>
      registered.get('domain:session')!(undefined, {
        action, payload: { sessionId: 'reopened', windowId, pageId },
      });
    await invoke('claimBlankSession', 'A', 'first');
    await invoke('claimBlankSession', 'A', 'refreshed');
    await invoke('releaseBlankSessions', 'A', 'first');
    await invoke('releaseBlankSessions', 'B', 'refreshed');
    await expect(invoke('claimBlankSession', 'B', 'second')).resolves.toMatchObject({ data: false });
    await invoke('releaseBlankSessions', 'A', 'refreshed');
    await expect(invoke('claimBlankSession', 'B', 'second')).resolves.toMatchObject({ data: true });
  });

  it('releases the final workspace owner on session close', async () => {
    const { SessionLifecycleAppService } = await import('../../../../src/host/app/sessionLifecycleAppService');
    const { LSPServerManager, initializeLSPManager, getLSPManager, shutdownLSPManager } =
      await import('../../../../src/host/lsp/manager');
    const { initializeLSP } = await import('../../../../src/host/agent/orchestrator/workspaceServices');
    const root = process.cwd();
    const init = vi.spyOn(LSPServerManager.prototype, 'initialize').mockResolvedValue();
    const retry = vi.spyOn(LSPServerManager.prototype, 'retryFailedServers').mockImplementation(() => {});
    const { registered, target } = createTarget();
    let active = true;
    let waiting = false;
    let status = 'idle';
    const lifecycle = new SessionLifecycleAppService({
      getTaskManager: () => ({
        getSessionState: () => ({ status }),
        hasActivePrimaryRun: () => false,
      }) as unknown as import('../../../../src/host/task').TaskManager,
      getConfigService: () => null,
      getCurrentSessionId: () => 'B',
      setCurrentSessionId: vi.fn(),
      getWorkingDirectory: () => root,
      hasActiveRun: () => active,
      durableRunReadService: { hasActiveSessionRoot: async () => waiting },
    });
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => lifecycle,
    } as unknown as SessionCommandContext);
    const close = (sessionId: string) => registered.get('domain:session')!(undefined, { action: 'close', payload: { sessionId } });
    const busy = { success: false, error: { code: 'SESSION_BUSY' } };
    try {
      const manager = await initializeLSPManager(root, [root], { ownerId: 'session:A' });
      await initializeLSPManager(root, [root], { ownerId: 'session:B' });
      await expect(close(' ')).resolves.toMatchObject({ success: false, error: { code: 'INVALID_PAYLOAD' } });
      await expect(close('missing')).resolves.toMatchObject({ success: false, error: { code: 'SESSION_NOT_FOUND' } });
      await expect(close('B')).resolves.toMatchObject(busy);
      active = false;
      waiting = true;
      await expect(close('B')).resolves.toMatchObject(busy);
      waiting = false;
      status = 'queued';
      await expect(close('B')).resolves.toMatchObject(busy);
      status = 'idle';
      const gate = Promise.withResolvers<void>();
      const queued = initializeLSP(root, [root], 'A', gate.promise);
      await expect(close('A')).resolves.toEqual({ success: true, data: null });
      await expect(close('A')).resolves.toMatchObject({ success: true });
      gate.resolve();
      await queued;
      expect(getLSPManager(root)).toBe(manager);
      expect(manager.isShutdown()).toBe(false);
      await expect(close('B')).resolves.toEqual({ success: true, data: null });
      expect(manager.isShutdown()).toBe(true);
      expect(getLSPManager(root)).toBeNull();
      await initializeLSP(root, [root], 'A');
      expect(getLSPManager(root)).not.toBeNull();
      expect(getLSPManager(root)).not.toBe(manager);
    } finally {
      await shutdownLSPManager();
      init.mockRestore();
      retry.mockRestore();
    }
  });

  it('刀 3 补齐的 4 个 service 型 gap action 在 web 形态分发到 sessions() 并透传响应', async () => {
    const { registered, target } = createTarget();
    const svc = {
      exportSessionDiagnostics: vi.fn(async (sessionId: string) => ({ diagnostics: `diag:${sessionId}` })),
      exportSessionMarkdown: vi.fn(async (sessionId: string) => ({ markdown: `md:${sessionId}` })),
      getMemoryContext: vi.fn(async (sessionId: string) => ({ memory: `ctx:${sessionId}` })),
      importSession: vi.fn(async (data: unknown) => `imported:${String(data)}`),
    };
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => svc,
    } as unknown as SessionCommandContext);
    const invoke = registered.get('domain:session');

    await expect(invoke?.(undefined, { action: 'exportDiagnostics', payload: { sessionId: 's1' } }))
      .resolves.toEqual({ success: true, data: { diagnostics: 'diag:s1' } });
    await expect(invoke?.(undefined, { action: 'exportMarkdown', payload: { sessionId: 's1' } }))
      .resolves.toEqual({ success: true, data: { markdown: 'md:s1' } });
    await expect(invoke?.(undefined, { action: 'getMemoryContext', payload: { sessionId: 's1', query: 'q' } }))
      .resolves.toEqual({ success: true, data: { memory: 'ctx:s1' } });
    await expect(invoke?.(undefined, { action: 'import', payload: { data: { id: 'x' } } }))
      .resolves.toEqual({ success: true, data: 'imported:[object Object]' });

    expect(svc.exportSessionDiagnostics).toHaveBeenCalledWith('s1');
    expect(svc.exportSessionMarkdown).toHaveBeenCalledWith('s1');
    expect(svc.getMemoryContext).toHaveBeenCalledWith('s1', undefined, 'q');
    expect(svc.importSession).toHaveBeenCalledWith({ id: 'x' });
  });

  it('unarchive 透传可选 updatedAt（撤销回原位）；缺省/非法值保持原单参调用', async () => {
    const { registered, target } = createTarget();
    const unarchiveSession = vi.fn(async () => null);
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => ({ unarchiveSession }),
    } as unknown as SessionCommandContext);
    const invoke = registered.get('domain:session');
    await invoke?.(undefined, { action: 'unarchive', payload: { sessionId: 's1', updatedAt: 1234 } });
    await invoke?.(undefined, { action: 'unarchive', payload: { sessionId: 's2' } });
    await invoke?.(undefined, { action: 'unarchive', payload: { sessionId: 's3', updatedAt: 'x' } });
    expect(unarchiveSession.mock.calls).toEqual([['s1', 1234], ['s2'], ['s3']]);
  });

  it('search 在 web 形态走 performCrossSessionSearch 真链路（标题改由 DB 按命中会话取，不再依赖 listSessions）', async () => {
    const { registered, target } = createTarget();
    const svc = {
      listSessions: vi.fn(async () => [{ id: 's1', title: 'T' }]),
    };
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => svc,
    } as unknown as SessionCommandContext);

    const response = await registered.get('domain:session')?.(undefined, {
      action: 'search',
      payload: { query: 'needle' },
    }) as { success: boolean; data: { query: string; results: unknown[] } };

    expect(response.success).toBe(true);
    expect(response.data.query).toBe('needle');
    expect(response.data.results).toEqual([]);
    expect(svc.listSessions).not.toHaveBeenCalled();
  });

  it('create 只认合法 memoryMode 枚举：off 透传、垃圾值静默忽略', async () => {
    const { registered, target } = createTarget();
    const svc = {
      createSession: vi.fn(async (_config: Record<string, unknown>) => ({ id: 's-new' })),
    };
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => svc,
    } as unknown as SessionCommandContext);
    const invoke = registered.get('domain:session');

    await invoke?.(undefined, { action: 'create', payload: { title: 'T', memoryMode: 'off' } });
    expect(svc.createSession).toHaveBeenCalledWith(expect.objectContaining({ memoryMode: 'off' }));

    await invoke?.(undefined, { action: 'create', payload: { title: 'T', memoryMode: 'OFF' } });
    expect(svc.createSession).toHaveBeenLastCalledWith(expect.objectContaining({ memoryMode: undefined }));
    expect(svc.createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('memoryMode', 'OFF');

    await invoke?.(undefined, { action: 'create', payload: { title: 'T', memoryMode: { inject: true } } });
    expect(svc.createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('memoryMode', { inject: true });
  });

  it('create 只转发非空字符串 projectId', async () => {
    const { registered, target } = createTarget();
    const svc = {
      createSession: vi.fn(async (_config: Record<string, unknown>) => ({ id: 's-new' })),
    };
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => svc,
    } as unknown as SessionCommandContext);
    const invoke = registered.get('domain:session');

    await invoke?.(undefined, { action: 'create', payload: { title: 'T', projectId: ' proj_space ' } });
    expect(svc.createSession).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj_space' }));

    await invoke?.(undefined, { action: 'create', payload: { title: 'T', projectId: '   ' } });
    expect(svc.createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('projectId');

    await invoke?.(undefined, { action: 'create', payload: { title: 'T', projectId: 12 } });
    expect(svc.createSession.mock.calls.at(-1)?.[0]).not.toHaveProperty('projectId');
  });

  it('gap action 的 backend 门失败（sessions() 抛 SERVICE_UNAVAILABLE）仍先落 code', async () => {
    const { registered, target } = createTarget();
    const unavailable = Object.assign(new Error('SessionManager not available'), {
      code: 'SERVICE_UNAVAILABLE',
    });
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      sessions: async () => {
        throw unavailable;
      },
    } as unknown as SessionCommandContext);
    for (const action of ['exportDiagnostics', 'exportMarkdown', 'getMemoryContext', 'import', 'search']) {
      await expect(
        registered.get('domain:session')?.(undefined, { action, payload: { sessionId: 's1', query: 'q' } }),
      ).resolves.toEqual({
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'SessionManager not available' },
      });
    }
  });

  it('sessionExists 走只读探测：分发到 sessions().sessionExists，不触碰 load/restore 面（r4）', async () => {
    // 记忆面板来源会话②的存在性探测：session.load 会 restoreSession（切宿主
    // currentSessionId/toolCache、清会话缓存、写审计），选中条目绝不许走它。
    const { registered, target } = createTarget();
    const svc = {
      sessionExists: vi.fn(async (sessionId: string) => sessionId === 'sess-live'),
      loadSession: vi.fn(),
    };
    const ensureBackend = vi.fn(async () => {});
    installDomainRoutes(target, defineSessionRoutes('web'), {
      ...createDummyContext(),
      ensureBackend,
      sessions: async () => svc,
    } as unknown as SessionCommandContext);
    const invoke = registered.get('domain:session');

    await expect(invoke?.(undefined, { action: 'sessionExists', payload: { sessionId: 'sess-live' } }))
      .resolves.toEqual({ success: true, data: true });
    await expect(invoke?.(undefined, { action: 'sessionExists', payload: { sessionId: 'sess-gone' } }))
      .resolves.toEqual({ success: true, data: false });
    expect(svc.sessionExists).toHaveBeenCalledTimes(2);
    expect(svc.loadSession).not.toHaveBeenCalled();

    // 缺 sessionId 在触碰 service 面之前就被前置校验拦下
    await expect(invoke?.(undefined, { action: 'sessionExists', payload: {} }))
      .resolves.toEqual({ success: false, error: { code: 'INVALID_PAYLOAD', message: 'sessionId is required' } });
    expect(svc.sessionExists).toHaveBeenCalledTimes(2);
  });

  it('未知 action 兜底文案：web `Unknown session action:` / 桌面 `Unknown action:`', async () => {
    for (const [surface, message] of [
      ['web', 'Unknown session action: bogus'],
      ['desktop', 'Unknown action: bogus'],
    ] as const) {
      const { registered, target } = createTarget();
      installDomainRoutes(target, defineSessionRoutes(surface), createDummyContext());
      await expect(
        registered.get('domain:session')?.(undefined, { action: 'bogus' }),
      ).resolves.toEqual({
        success: false,
        error: { code: 'INVALID_ACTION', message },
      });
    }
  });

  it('表 handler 的 INVALID_PAYLOAD 校验先于 ctx（getModelOverride 缺 sessionId）', async () => {
    const { registered, target } = createTarget();
    installDomainRoutes(target, defineSessionRoutes('web'), createDummyContext());
    await expect(
      registered.get('domain:session')?.(undefined, { action: 'getModelOverride', payload: {} }),
    ).resolves.toEqual({
      success: false,
      error: { code: 'INVALID_PAYLOAD', message: 'sessionId is required' },
    });
  });
});

describe('createDesktopSessionContext（AppService 直连门）', () => {
  it('AppService 未初始化 → sessions() 抛 Services not initialized（原桌面语义）', async () => {
    const ctx = createDesktopSessionContext(() => null);
    await expect(ctx.sessions()).rejects.toThrow('Services not initialized');
    await expect(ctx.ensureBackend()).rejects.toThrow('Services not initialized');
  });

  it('AppService 可用时 sessions() 直连返回（无包装）', async () => {
    const svc = { listSessions: async () => [] } as unknown as import('../../../../src/shared/contract/appService').AgentApplicationService;
    const ctx = createDesktopSessionContext(() => svc);
    await expect(ctx.sessions()).resolves.toBe(svc);
  });
});
