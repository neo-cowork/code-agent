// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as mount, screen } from '@testing-library/react';
import type { PermissionRequest } from '../../../src/shared/contract';
const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  request: null as unknown,
  definitions: new Map<string, Record<string, unknown>>(),
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh }, { en }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return { useI18n: () => ({ t: state.language === 'zh' ? zh : en, language: state.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: state.request,
    pendingPermissionSessionId: 'session-current',
    setPendingPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
    developerMode: false,
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: 'session-current' }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

// Host side: only the data sources behind the request builders are replaced; the builders are production code.
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => state.definitions.get(name),
    execute: vi.fn(async () => ({ success: true, output: 'ok' })),
  }),
}));
vi.mock('../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({ isCacheable: () => false, get: () => null, set: vi.fn() }),
}));
vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../src/host/security/writeIsolation', () => ({
  getWriteIsolationManager: () => ({ acquire: vi.fn(async () => () => {}) }),
  getWriteIsolationScope: () => null,
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logger: log, createLogger: () => log };
});
vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({
    getProjectDetail: (id: string) => ({ project: { id, name: 'Test', description: null, sourceRevision: 0 }, sources: [] }),
  }),
}));
vi.mock('../../../src/host/security/folderTrustService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setFolderTrust: vi.fn(),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => null }),
}));
vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  isPersistentRole: async () => true,
  listPersistentRoles: async () => ['mu-zhi'],
}));
vi.mock('../../../src/host/services/roleAssets/roleProactivity', () => ({
  resolveRoleProactivityConfig: async () => ({ level: 'daily', cadence: undefined, quietHours: null, topicsInclude: [], topicsExclude: [] }),
}));
vi.mock('../../../src/host/services/roleAssets/roleProactivityWrite', () => ({ writeRoleProactivityConfig: vi.fn() }));

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import type { BrowserTargetRef } from '../../../src/host/services/infra/browser/types';
import { logger } from '../../../src/host/services/infra/logger';

state.definitions.set('Browser', {
  name: 'Browser', description: 'Browser', inputSchema: { type: 'object', properties: {} },
  requiresPermission: true, permissionLevel: 'execute',
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const targetRef: BrowserTargetRef = {
  refId: 'tref_login_1', snapshotId: 'login', source: 'dom', tabId: 'login',
  name: 'Password', selector: '#password', capturedAtMs: 1, ttlMs: 60_000, confidence: 1,
};

async function askThroughExecutor(target: Record<string, unknown>) {
  const requests: PermissionRequest[] = [];
  let elapsed = 0;
  const executor = new ToolExecutor({
    requestPermission: async (req: unknown) => {
      elapsed = performance.now() - start;
      requests.push({ id: 'approval-login', sessionId: 'session-current', timestamp: 1, ...req as object } as PermissionRequest);
      return false;
    },
    workingDirectory: process.cwd(),
    forcePermissionHandler: true,
  });
  executor.setAuditEnabled(false);
  const start = performance.now();
  await executor.execute('Browser', {
    action: 'type', ...target, secretRef: 'env:CODE_AGENT_BROWSER_SECRET_DEMO_LOGIN', text: 'should-not-show',
  }, { sessionId: 'session-current' });
  expect(requests).toHaveLength(1);
  return { request: requests[0], elapsed };
}

function checkCard(request: PermissionRequest, target?: string) {
  const diff = request.details.preview?.diff;
  process.stdout.write(`preview.diff=${JSON.stringify(diff)}\n`);
  expect(diff).not.toMatch(/env:|CODE_AGENT_BROWSER_SECRET|should-not-show/u);
  expect(diff).toBe(['action: type', ...(target ? [`targetRef: ${target}`] : []), 'secretRef: ***REDACTED***'].join('\n'));
  for (const language of ['zh', 'en'] as const) {
    cleanup();
    state.request = request;
    state.language = language;
    const { container } = mount(React.createElement(PermissionCard));
    const toggle = screen.queryByRole('button', { name: /更多选项与详情|More options & details/ });
    if (toggle) fireEvent.click(toggle);
    const text = container.textContent;
    const label = language === 'zh' ? '目标元素' : 'Target';
    process.stdout.write(`${language}: ${text}\n`);
    if (target) expect(text).toContain(label + target);
    else expect(text).not.toContain(label);
    expect(text).toContain(language === 'zh' ? '内容将输入一个已保存的密钥（不显示内容）' : 'TextWill enter a saved secret (not shown)');
    expect(text).not.toMatch(/env:|CODE_AGENT_BROWSER_SECRET|REDACTED|secretRef|should-not-show|tref_/u);
  }
}

describe('Browser saved secret approval', () => {
  it('uses the verified Password label', async () => {
    const resolve = vi.spyOn(browserPool.acquire('primary'), 'resolveTargetRef').mockResolvedValue({ targetRef });
    const { request } = await askThroughExecutor({ targetRef: targetRef.refId });
    expect(resolve).toHaveBeenCalledWith(targetRef.refId, undefined);
    checkCard(request, 'Password');
  });

  it('keeps the selector and marker ahead of unrelated parameters', async () => {
    const { request } = await askThroughExecutor({ selector: '#password', engine: 'managed', tabId: 'login' });
    checkCard(request, '#password');
  });

  it('asks within 3 seconds when lookup never settles', async () => {
    vi.spyOn(browserPool.acquire('primary'), 'resolveTargetRef').mockReturnValue(new Promise(() => {}));
    const { request, elapsed } = await askThroughExecutor({ targetRef: targetRef.refId });
    const warning = vi.mocked(logger.warn).mock.calls.find(([message]) => String(message).includes('Browser approval preview'));
    process.stdout.write(`requestPermission elapsed=${elapsed}ms logger.warn=${JSON.stringify(warning)}\n`);
    expect(elapsed).toBeLessThan(3000);
    expect(warning?.[1]).toEqual({ reason: 'timeout' });
    checkCard(request);
  }, 4500);

  it('distinguishes a failed lookup from timeout', async () => {
    vi.spyOn(browserPool.acquire('primary'), 'resolveTargetRef').mockRejectedValue(new Error('stale'));
    const { request } = await askThroughExecutor({ targetRef: targetRef.refId });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Browser approval preview'), { reason: 'error' });
    checkCard(request);
  });
});
