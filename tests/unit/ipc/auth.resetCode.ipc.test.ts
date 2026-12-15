import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

// Acceptance ①: auth.ipc.ts public domain route backed by real AuthService,
// with only the Supabase client and host infrastructure mocked.

const mocks = vi.hoisted(() => {
  const verifyOtp = vi.fn();
  const updateUser = vi.fn();
  const resetPasswordForEmail = vi.fn();
  const from = vi.fn(() => ({
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({ data: { username: 'tester', nickname: 'Tester', is_admin: false }, error: null }),
      }),
    }),
  }));

  return {
    verifyOtp,
    updateUser,
    resetPasswordForEmail,
    supabase: {
      from,
      auth: {
        verifyOtp,
        updateUser,
        resetPasswordForEmail,
        onAuthStateChange: vi.fn(),
      },
      rpc: vi.fn(() => Promise.resolve({})),
    },
  };
});

vi.mock('../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => mocks.supabase,
  isSupabaseInitialized: () => true,
  ensureSupabaseInitialized: vi.fn(),
  isAuthBackendReachable: vi.fn(async () => true),
}));

vi.mock('../../../src/host/services/core', () => ({
  getConfigService: () => ({ getSettings: () => ({}) }),
  getSecureStorage: () => ({
    set: vi.fn(),
    get: vi.fn(() => null),
    delete: vi.fn(),
    hasStoredSupabaseSession: vi.fn(async () => false),
  }),
}));

vi.mock('../../../src/host/services/core/secureStorage', () => ({
  getSecureStorage: () => ({
    saveLoginCredentials: vi.fn(),
    getSavedCredentials: vi.fn(() => null),
    getSavedPasswordFor: vi.fn(() => null),
    clearSavedCredentials: vi.fn(),
  }),
}));

vi.mock('../../../src/host/platform', () => ({
  shell: { openExternal: vi.fn() },
  app: { getPath: () => '/tmp' },
}));

vi.mock('../../../src/host/services', async () => {
  const { getAuthService } = await import('../../../src/host/services/auth/authService');
  return { getAuthService };
});

vi.mock('../../../src/host/observability/posthogNode', () => ({
  getPostHogDistinctId: (id: string) => `ph-${id}`,
}));

import { registerAuthHandlers } from '../../../src/host/ipc/auth.ipc';

type Handler = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;
let handler: Handler;
const call = (action: string, payload?: unknown) => handler(null, { action, payload } as IPCRequest);

beforeEach(() => {
  vi.clearAllMocks();
  const handlers = new Map<string, Handler>();
  registerAuthHandlers({ handle: (ch: string, fn: Handler) => handlers.set(ch, fn) } as never);
  handler = handlers.get(IPC_DOMAINS.AUTH)!;
});

describe('auth domain route: password reset via email code', () => {
  it('correct code calls verifyOtp(type: recovery) and then updatePassword calls updateUser', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { user: { id: 'user-1', email: 'reader@example.test' }, session: { access_token: 'tok' } },
      error: null,
    });
    mocks.updateUser.mockResolvedValueOnce({ data: { user: { id: 'user-1' } }, error: null });

    const verifyRes = await call('verifyResetCode', { email: 'reader@example.test', code: ' 123 456 ' });
    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      email: 'reader@example.test',
      token: '123456',
      type: 'recovery',
    });
    expect(verifyRes).toEqual({
      success: true,
      data: {
        success: true,
        user: expect.objectContaining({ id: 'user-1', email: 'reader@example.test' }),
      },
    });

    const updateRes = await call('updatePassword', { password: 'NewPassword-2026' });
    expect(mocks.updateUser).toHaveBeenCalledWith({ password: 'NewPassword-2026' });
    expect(updateRes).toEqual({ success: true, data: { success: true } });
  });

  it('wrong code without network cause returns stable AUTH_RESET_CODE_INVALID', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Invalid token' },
    });

    const res = await call('verifyResetCode', { email: 'reader@example.test', code: '000000' });
    expect(res).toEqual({
      success: true,
      data: { success: false, error: 'AUTH_RESET_CODE_INVALID' },
    });
  });

  it('expired code (otp_expired) returns stable AUTH_RESET_CODE_INVALID', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'otp_expired', status: 403, message: 'Token has expired or is invalid' },
    });

    const res = await call('verifyResetCode', { email: 'reader@example.test', code: '999999' });
    expect(res).toEqual({
      success: true,
      data: { success: false, error: 'AUTH_RESET_CODE_INVALID' },
    });
  });

  it('network failure during verify preserves network message rather than AUTH_RESET_CODE_INVALID', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'fetch failed' },
    });

    const res = await call('verifyResetCode', { email: 'reader@example.test', code: '123456' });
    expect(res).toEqual({
      success: true,
      data: { success: false, error: 'fetch failed' },
    });
  });

  it('rate-limited verify (over_request_rate_limit / 429) returns stable AUTH_RESET_RATE_LIMITED', async () => {
    mocks.verifyOtp.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'over_request_rate_limit', status: 429, message: 'Request rate limit reached' },
    });

    const res = await call('verifyResetCode', { email: 'reader@example.test', code: '123456' });
    expect(res).toEqual({
      success: true,
      data: { success: false, error: 'AUTH_RESET_RATE_LIMITED' },
    });
  });

  it('rate-limited resend (over_email_send_rate_limit) returns stable AUTH_RESET_RATE_LIMITED', async () => {
    mocks.resetPasswordForEmail.mockResolvedValueOnce({
      data: {},
      error: { code: 'over_email_send_rate_limit', status: 429, message: 'Email rate limit exceeded' },
    });

    const res = await call('resetPassword', { email: 'reader@example.test' });
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith('reader@example.test', {
      redirectTo: 'code-agent://auth/reset-callback',
    });
    expect(res).toEqual({
      success: true,
      data: { success: false, error: 'AUTH_RESET_RATE_LIMITED' },
    });
  });
});
