import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatus } from '../../../src/shared/contract';
import { IPC_CHANNELS, IPC_DOMAINS, type AuthEvent, type DomainAPI, type IPCResponse } from '../../../src/shared/ipc';

// authStore 只从 sessionStore 导入 reloadSessionsForAuthChange，整体 mock 掉以隔离验证接线
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  reloadSessionsForAuthChange: vi.fn().mockResolvedValue(undefined),
}));
// 「失败面」用例故意让 getStatus 抛错，别把预期的错误栈打进测试输出
vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

// 模拟 transport 的在册监听器表：事件只投给此刻登记在册的监听器。
// SSE 不重放（首次连接不带 lastEventId 时服务端只补审批/提问/会话状态快照，不补 auth:event），
// 所以「事件到了但还没订阅」= 事件丢失，与真机一致。
const boundary = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: unknown) => void>>(),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on: vi.fn((channel: string, cb: (event: unknown) => void) => {
      const registered = boundary.listeners.get(channel) ?? new Set<(event: unknown) => void>();
      registered.add(cb);
      boundary.listeners.set(channel, registered);
      return () => {
        registered.delete(cb);
      };
    }),
    off: vi.fn(),
    isAvailable: () => false,
  },
}));

import { initializeAuthStore, useAuthStore } from '../../../src/renderer/stores/authStore';
import { reloadSessionsForAuthChange } from '../../../src/renderer/stores/sessionStore';

const mockReload = vi.mocked(reloadSessionsForAuthChange);
/** installDomainAPI 会往 globalThis 上装 window；记下原样，用例结束后还回去，别把桩漏给同 worker 里后跑的文件 */
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

type DomainInvoke = DomainAPI['invoke'];
type InvokeResponse = Awaited<ReturnType<DomainInvoke>>;

const cachedUser = { id: 'u1', email: 'u1@test.dev', nickname: 'RR 测试账号' };
/** 冷启动第一拍：host 还没完成 session 校验，getStatus 答的是缓存账号 */
const cachedStatus: AuthStatus = { isAuthenticated: true, user: cachedUser, isLoading: false, sessionTrustState: 'cached' };
/** 校验被拒之后 host 广播的事件（refresh_rejected_session_removed → SIGNED_OUT） */
const signedOutExpired: AuthEvent = { type: 'signed_out', sessionExpired: true };
const syncOff = { isEnabled: false, isSyncing: false, lastSyncAt: null, pendingChanges: 0 };

const AUTH_CHANNELS = [
  IPC_CHANNELS.AUTH_EVENT,
  IPC_CHANNELS.SYNC_EVENT,
  IPC_CHANNELS.AUTH_PASSWORD_RESET_CALLBACK,
];

function ok<T>(data: T): IPCResponse<T> {
  return { success: true, data };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((finish, fail) => {
    resolve = finish;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** 按「域名 + action」分发的 invoke 桩，签名与真实的 domainAPI.invoke 一致（返回类型由调用方的泛型定） */
function installDomainAPI(route: (domain: string, action: string) => unknown): void {
  const invoke: DomainInvoke = <T>(domain: string, action: string) =>
    Promise.resolve(route(domain, action)) as Promise<IPCResponse<T>>;
  (globalThis as Record<string, unknown>).window = { domainAPI: { invoke } };
}

/** host 广播一条 auth 事件：只送到此刻登记在册的监听器，返回送达的监听器个数 */
function broadcast(event: AuthEvent): number {
  const registered = boundary.listeners.get(IPC_CHANNELS.AUTH_EVENT);
  registered?.forEach((listener) => listener(event));
  return registered?.size ?? 0;
}

function liveListenerCount(channel: string): number {
  return boundary.listeners.get(channel)?.size ?? 0;
}

function expectSignedOutFooterState(): void {
  expect(useAuthStore.getState().user).toBeNull();
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  // 侧栏页脚的三个门：身份已落定（否则一直占位）、不在加载、没被当成「账号服务不可达」
  expect(useAuthStore.getState()).toMatchObject({ hasResolvedStatus: true, isLoading: false, statusLoadFailed: false });
}

/**
 * 冷启动丢事件回归（N-AUTH-SIGNOUT-LOOP-FU1）：initializeAuthStore 原先「先读 AUTH getStatus →
 * 再读 SYNC getStatus → 最后才订阅 AUTH_EVENT」。host 恰在这两次读之间把过期登录降级成
 * signed_out（refresh_rejected_session_removed）时，这次广播落在缝里丢了：过期提示照弹
 * （SessionExpiredNotice 挂载即订阅），侧栏却一直挂着已失效的账号，「登录」要先点「退出登录」才出现。
 */
describe('authStore 冷启动：signed_out 广播落在 getStatus 在途期间', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    boundary.listeners.clear();
    useAuthStore.setState(useAuthStore.getInitialState());
  });

  afterEach(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  it('变体 A：AUTH getStatus 已带回缓存账号、SYNC getStatus 还在途时收到 signed_out（sessionExpired）→ 最终未登录', async () => {
    const syncRead = deferred<InvokeResponse>();
    installDomainAPI((domain, action) => {
      if (domain === IPC_DOMAINS.AUTH && action === 'getStatus') return ok(cachedStatus);
      if (domain === IPC_DOMAINS.SYNC && action === 'getStatus') return syncRead.promise;
      return ok(null);
    });

    const initialization = initializeAuthStore();
    await flushMicrotasks();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, user: cachedUser });

    broadcast(signedOutExpired);

    syncRead.resolve(ok(syncOff));
    await initialization;

    expect(liveListenerCount(IPC_CHANNELS.AUTH_EVENT)).toBe(1);
    expectSignedOutFooterState();
  });

  it('变体 B：AUTH getStatus 还在途时收到 signed_out，getStatus 随后才带回缓存账号 → 仍是未登录（过期读不许把账号写回来）', async () => {
    const authRead = deferred<InvokeResponse>();
    installDomainAPI((domain, action) => {
      if (domain === IPC_DOMAINS.AUTH && action === 'getStatus') return authRead.promise;
      return ok(syncOff);
    });

    const initialization = initializeAuthStore();
    broadcast(signedOutExpired);

    authRead.resolve(ok(cachedStatus));
    await initialization;

    expect(liveListenerCount(IPC_CHANNELS.AUTH_EVENT)).toBe(1);
    expectSignedOutFooterState();
  });

  it('变体 B 的失败面：signed_out 已落地后 getStatus 才失败 → 仍是未登录，不算「账号服务不可达」', async () => {
    const authRead = deferred<InvokeResponse>();
    installDomainAPI((domain, action) => {
      if (domain === IPC_DOMAINS.AUTH && action === 'getStatus') return authRead.promise;
      return ok(syncOff);
    });

    const initialization = initializeAuthStore();
    broadcast(signedOutExpired);

    authRead.reject(new Error('fetch failed'));
    await initialization;

    expectSignedOutFooterState();
  });

  it('在途期间只到 token_refreshed（不带身份）：getStatus 照常采纳，不会把已登录用户显示成未登录', async () => {
    const authRead = deferred<InvokeResponse>();
    installDomainAPI((domain, action) => {
      if (domain === IPC_DOMAINS.AUTH && action === 'getStatus') return authRead.promise;
      return ok(syncOff);
    });

    const initialization = initializeAuthStore();
    broadcast({ type: 'token_refreshed' });

    authRead.resolve(ok(cachedStatus));
    await initialization;

    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, user: cachedUser, hasResolvedStatus: true });
  });

  it('首次 getStatus 在途时先到 signed_in（身份首次由事件落地）：按同主体静默刷新，被越过的 getStatus 不再刷一次', async () => {
    const authRead = deferred<InvokeResponse>();
    installDomainAPI((domain, action) => {
      if (domain === IPC_DOMAINS.AUTH && action === 'getStatus') return authRead.promise;
      return ok(syncOff);
    });

    const initialization = initializeAuthStore();
    broadcast({ type: 'signed_in', user: cachedUser });
    await flushMicrotasks();
    expect(mockReload).toHaveBeenLastCalledWith({ principalChanged: false });

    authRead.resolve(ok(cachedStatus));
    await initialization;
    await flushMicrotasks();

    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, user: cachedUser, hasResolvedStatus: true });
  });

  it('重试路径（SidebarAccountStatus 再调一次）：旧订阅拆干净，每个频道只留 1 个监听器，重复 signed_out 只重载一次', async () => {
    installDomainAPI(() => ok(null));

    await initializeAuthStore();
    expect([...boundary.listeners.keys()].sort()).toEqual([...AUTH_CHANNELS].sort());
    await initializeAuthStore();
    for (const channel of AUTH_CHANNELS) {
      expect(liveListenerCount(channel)).toBe(1);
    }

    broadcast(signedOutExpired);
    await flushMicrotasks();
    expect(mockReload).toHaveBeenCalledTimes(1);
  });
});
