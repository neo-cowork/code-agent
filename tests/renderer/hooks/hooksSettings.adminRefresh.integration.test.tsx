// @vitest-environment jsdom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { CONFIG_DIR_NEW } from '../../../src/host/config/configPaths';
import { registerHookHandlers } from '../../../src/host/ipc/hook.ipc';
import { getAuthService } from '../../../src/host/services/auth/authService';
import { HooksSettings } from '../../../src/renderer/components/features/settings/tabs/HooksSettings';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const backend = vi.hoisted(() => ({
  user: { id: 'admin-1', email: 'admin@example.test' },
  ready: false,
  getSession: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/supabaseService', () => ({
  isSupabaseInitialized: () => backend.ready,
  ensureSupabaseInitialized: () => { throw new Error('offline'); },
  isAuthBackendReachable: async () => backend.ready,
  getSupabase: () => ({
    auth: { getSession: backend.getSession },
    from: () => ({
      select: () => ({
        eq: () => ({ single: async () => ({ data: { is_admin: true } }) }),
      }),
    }),
  }),
}));

vi.mock('../../../src/host/services/core', () => ({
  getConfigService: () => ({ getSettings: () => ({}) }),
  getSecureStorage: () => ({
    get: (key: string) => key === 'auth.user' ? JSON.stringify({ ...backend.user, isAdmin: true }) : undefined,
    set: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logger, createLogger: () => logger };
});
vi.mock('../../../src/host/platform', () => ({ shell: { openPath: vi.fn(), showItemInFolder: vi.fn() } }));

type Handler = (event: null, request: IPCRequest) => Promise<IPCResponse<{ enabled: unknown[] }>>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('rejects cached admin list with FORBIDDEN, then Refresh shows both real hooks after verification (zh)', async ({ onTestFinished }) => {
  vi.stubEnv('CODE_AGENT_WEB_MODE', undefined);
  vi.stubEnv('CODE_AGENT_E2E', undefined);
  vi.stubEnv('CODE_AGENT_ENABLE_DEV_API', undefined);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-refresh-'));
  onTestFinished(() => fs.rmSync(home, { recursive: true, force: true }));
  // Both namespace and default imports of os must resolve to the same isolated home.
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  expect(os.homedir()).toBe(home);
  const globalPath = path.join(home, CONFIG_DIR_NEW, 'hooks', 'hooks.json');
  const events = ['PreToolUse', 'Stop'];
  fs.mkdirSync(path.dirname(globalPath), { recursive: true });
  fs.writeFileSync(globalPath, JSON.stringify(Object.fromEntries(events.map(event => [
    event, [{ hooks: [{ type: 'command', command: `echo ${event}` }] }],
  ]))));

  const handlers = new Map<string, Handler>();
  registerHookHandlers(
    { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } as never,
    () => ({ getWorkingDirectory: () => null }) as never,
  );
  const handler = handlers.get(IPC_DOMAINS.HOOK)!;
  const auth = getAuthService();
  await auth.initialize();
  expect(auth.getSessionTrustState()).toBe('cached');
  expect(auth.getCurrentUser()?.isAdmin).toBe(true);
  const denied = await handler(null, { action: 'list' });
  expect(denied.error?.code).toBe('FORBIDDEN');
  expect(denied.success).toBe(false);

  const invoke = vi.fn((domain: string, action: string, payload?: unknown) => {
    return handlers.get(domain)!(null, { action, payload });
  });
  vi.stubGlobal('domainAPI', { invoke });
  const { language } = useAppStore.getState();
  onTestFinished(() => useAppStore.setState({ language }));
  useAppStore.setState({ language: 'zh' });
  const copy = zh.settings.hooks;
  const { container } = render(<HooksSettings />);
  await screen.findByText(copy.forbidden);
  expect(container.textContent).not.toContain(copy.enabledTitle);
  expect(screen.queryByText(copy.configActions.open)).toBeNull();

  backend.ready = true;
  backend.getSession.mockResolvedValue({ data: { session: { user: backend.user } } });
  await auth.revalidateSession();
  expect(auth.getSessionTrustState()).toBe('verified');
  const listed = await handler(null, { action: 'list' });
  expect(listed.success).toBe(true);
  expect(listed.data).toMatchObject({
    configPaths: { global: globalPath },
    enabled: expect.arrayContaining(events.map(event => expect.objectContaining({ event, disabled: false }))),
  });
  expect(listed.data?.enabled).toHaveLength(events.length);

  expect(screen.getByText(copy.forbidden)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: copy.refresh }));
  for (const event of events) await screen.findByText(event);
  expect(container.textContent).toContain(`${copy.enabledTitle} (${events.length})`);
  expect(screen.queryByText(copy.forbidden)).toBeNull();
  expect(invoke.mock.calls.map(([domain, action]) => [domain, action])).toEqual([
    [IPC_DOMAINS.HOOK, 'list'],
    [IPC_DOMAINS.HOOK, 'list'],
  ]);
});
