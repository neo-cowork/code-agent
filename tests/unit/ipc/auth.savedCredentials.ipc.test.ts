import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import type { SavedCredentialsSummary } from '../../../src/shared/ipc/schemas/auth';

// FB-3585：「记住密码」存在实例数据目录，桌面壳和任何拿着页面 token 的浏览器打的是同一个 HTTP 服务，
// host 分不出请求来自哪边——所以密码只能永不出 host。这里从 auth.ipc.ts 注册出的域路由表进，
// 背后是真 SecureStorage（隔离临时数据目录、真加密落盘），只把 Supabase 那一层的 authService 换成假的。

const DUMMY_EMAIL = 'owner@example.test';
const DUMMY_PASSWORD = 'dummy-pass-7Q2x';
const WRONG_PASSWORD_RESULT = { success: false, error: 'Invalid login credentials' };

const h = vi.hoisted(() => ({
  dataDir: '',
  // 假 Supabase：只认 (DUMMY_EMAIL, DUMMY_PASSWORD)，其余一律回错密码原文
  signInWithEmail: vi.fn(async (email: unknown, password: unknown) => (
    email === 'owner@example.test' && password === 'dummy-pass-7Q2x'
      ? { success: true, user: { id: 'u-owner', email } }
      : { success: false, error: 'Invalid login credentials' }
  )),
  logs: [] as unknown[][],
}));

// SecureStorage 从 platform 只用 app.getPath('userData')（真形状：名字 → 目录字符串），这里指到隔离临时目录
vi.mock('../../../src/host/platform', () => ({
  app: { getPath: (_name: string) => h.dataDir },
}));
vi.mock('../../../src/host/services', () => ({
  getAuthService: () => ({ signInWithEmail: h.signInWithEmail }),
}));
vi.mock('../../../src/host/observability/posthogNode', () => ({ getPostHogDistinctId: (id: string) => `ph-${id}` }));
vi.mock('../../../src/host/services/infra/logger', () => {
  const record = (...args: unknown[]) => { h.logs.push(args); };
  return { createLogger: () => ({ info: record, warn: record, error: record, debug: record }) };
});

type Handler = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;
let handler: Handler;
const call = (action: string, payload?: unknown) => handler(null, { action, payload } as IPCRequest);

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  h.logs = [];
  h.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-saved-credentials-'));
  const { registerAuthHandlers } = await import('../../../src/host/ipc/auth.ipc');
  const handlers = new Map<string, Handler>();
  registerAuthHandlers({ handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } as never);
  handler = handlers.get(IPC_DOMAINS.AUTH)!;
  expect(await call('saveCredentials', { email: DUMMY_EMAIL, password: DUMMY_PASSWORD })).toEqual({ success: true, data: null });
});

afterEach(() => {
  fs.rmSync(h.dataDir, { recursive: true, force: true });
});

describe('auth 域 getSavedCredentials：密码永不出 host', () => {
  it('只回邮箱与 hasSavedPassword，回包里没有 password 键、也找不到密码原文', async () => {
    const response = await call('getSavedCredentials');
    expect(response).toEqual({ success: true, data: { email: DUMMY_EMAIL, hasSavedPassword: true } });
    expect(Object.keys(response.data as object)).not.toContain('password');
    expectTypeOf<'password'>().not.toExtend<keyof SavedCredentialsSummary>();
    expect(JSON.stringify(response)).not.toContain(DUMMY_PASSWORD);
  });

  it('清掉已存凭据后回 null', async () => {
    expect(await call('clearSavedCredentials')).toEqual({ success: true, data: null });
    expect(await call('getSavedCredentials')).toEqual({ success: true, data: null });
  });
});

describe('auth 域 signInWithSavedCredentials：host 内用已存密码走 signInEmail 同一条路', () => {
  it('邮箱等于已存邮箱：用已存密码登录，回包不带密码', async () => {
    const response = await call('signInWithSavedCredentials', { email: DUMMY_EMAIL });
    expect(response).toEqual({ success: true, data: { success: true, user: { id: 'u-owner', email: DUMMY_EMAIL } } });
    expect(h.signInWithEmail).toHaveBeenCalledTimes(1);
    expect(h.signInWithEmail).toHaveBeenCalledWith(DUMMY_EMAIL, DUMMY_PASSWORD);
    expect(JSON.stringify(response)).not.toContain(DUMMY_PASSWORD);
  });

  it('邮箱对不上：拒绝，回的形状与错密码逐字相同，且根本不去登录', async () => {
    const wrongPassword = await call('signInEmail', { email: DUMMY_EMAIL, password: 'not-the-password' });
    expect(wrongPassword).toEqual({ success: true, data: WRONG_PASSWORD_RESULT });
    h.signInWithEmail.mockClear();

    for (const email of ['someone-else@example.test', 'OWNER@example.test', ` ${DUMMY_EMAIL}`]) {
      expect(await call('signInWithSavedCredentials', { email })).toEqual(wrongPassword);
    }
    expect(h.signInWithEmail).not.toHaveBeenCalled();
  });

  it('payload 缺邮箱或类型不对：同样按错密码拒绝', async () => {
    for (const payload of [undefined, null, {}, { email: 42 }, { email: '' }, 'owner@example.test']) {
      expect(await call('signInWithSavedCredentials', payload)).toEqual({ success: true, data: WRONG_PASSWORD_RESULT });
    }
    expect(h.signInWithEmail).not.toHaveBeenCalled();
  });

  it('本机已清掉已存凭据：已存邮箱也按错密码拒绝', async () => {
    await call('clearSavedCredentials');
    expect(await call('signInWithSavedCredentials', { email: DUMMY_EMAIL })).toEqual({ success: true, data: WRONG_PASSWORD_RESULT });
    expect(h.signInWithEmail).not.toHaveBeenCalled();
  });

  it('整个流程的日志里不出现密码原文', async () => {
    await call('getSavedCredentials');
    await call('signInWithSavedCredentials', { email: DUMMY_EMAIL });
    await call('signInWithSavedCredentials', { email: 'someone-else@example.test' });
    expect(JSON.stringify(h.logs)).not.toContain(DUMMY_PASSWORD);
  });
});
