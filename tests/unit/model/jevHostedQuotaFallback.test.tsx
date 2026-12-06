// @vitest-environment jsdom
// ============================================================================
// Neo 云判官限流/熔断端到端回落集成测试（N-JEV-NEO-KEY-FU1 验收 ③）
// ----------------------------------------------------------------------------
// 从生产入口进入：PermissionClassifier 缺省构造（createProductionJevCall('permissionClassifier')
// → typesafeProvider.systemOne → blockJevHosted → getJevStatus）+ JevKeyConfig 渲染。
// 只桩外部边界（providerResolution / configService / authService / fetch / ipcService），
// 不注入手写 systemOne 替身，验证 429 jev_user_daily_limit 与 503 jev_global_fuse：
// 1) 本次分类不抛错、回落普通确认（decision='ask', rule='fallback'），后续调用零网络请求；
// 2) 真实 getJevStatus() 产出退避状态切片，经 JevKeyConfig 渲染出额度用完 / 今日不可用文案。
// ============================================================================
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { JevKeyConfig } from '../../../src/renderer/components/features/settings/tabs/JevKeyConfig';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { JevStatus } from '../../../src/shared/contract';
import ipcService from '../../../src/renderer/services/ipcService';

const keyState = vi.hoisted(() => ({
  typesafe: '' as string,
  openrouter: undefined as string | undefined,
  jev: { enabled: true, openRouterConsent: false, neoHostedEnabled: true } as {
    enabled?: boolean;
    openRouterConsent?: boolean;
    neoHostedEnabled?: boolean;
  },
  user: { id: 'user-hosted-1', email: 'member@example.com' } as null | { id: string; email: string },
  accessToken: 'cloud-access-token-live' as string | null,
}));

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('../../../src/host/model/providers/providerResolution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/model/providers/providerResolution')>();
  return {
    ...actual,
    resolveProviderApiKey: (config: { provider?: string }) => (
      config?.provider === 'typesafe' ? keyState.typesafe : ''
    ),
  };
});

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getApiKey: (provider: string) => (provider === 'openrouter' ? keyState.openrouter : undefined),
    getSettings: () => ({ jev: keyState.jev }),
  }),
}));

vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({
    getCurrentUser: () => keyState.user,
    getAccessToken: async () => keyState.accessToken,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  }),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn() },
}));

vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: toasts,
}));

/** 确定性规则返回 null、进入生产 Jev 分类链的真实命令样本。 */
const FIRST_COMMAND = 'python3 -c "import pptx; print(pptx.__version__)"';
const SECOND_COMMAND = 'python3 -c "import csv; print(csv.__name__)"';

let PermissionClassifierCtor: typeof import('../../../src/host/tools/permissionClassifier').PermissionClassifier;
let getJevStatus: typeof import('../../../src/host/model/jevFeatures').getJevStatus;

const originalFetch = globalThis.fetch;

function wireSettingsIpcToHostStatus(status: JevStatus): void {
  vi.mocked(ipcService.invokeDomain).mockImplementation(async (_domain, action) => {
    if (action === 'getAllServiceKeys') return {};
    if (action === 'get') return { jev: keyState.jev };
    if (action === 'jevStatus') return status;
    return undefined;
  });
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  ({ PermissionClassifier: PermissionClassifierCtor } = await import('../../../src/host/tools/permissionClassifier'));
  ({ getJevStatus } = await import('../../../src/host/model/jevFeatures'));
  keyState.typesafe = '';
  keyState.openrouter = undefined;
  keyState.jev = { enabled: true, openRouterConsent: false, neoHostedEnabled: true };
  keyState.user = { id: 'user-hosted-1', email: 'member@example.com' };
  keyState.accessToken = 'cloud-access-token-live';
  useAppStore.setState({ language: 'zh' });
  globalThis.fetch = vi.fn() as unknown as typeof fetch;
}, 30_000);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  globalThis.fetch = originalFetch;
});

describe('PermissionClassifier × Neo 云判官限流/熔断回落（生产入口集成）', () => {
  it('429 jev_user_daily_limit：本次操作不抛错回落普通确认，后续零请求，设置页渲染今日额度已用完', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response(
      JSON.stringify({ error: 'jev_user_daily_limit', message: 'Daily limit reached' }),
      { status: 429 },
    ));

    const classifier = new PermissionClassifierCtor();
    const first = await classifier.classify('Bash', { command: FIRST_COMMAND }, { workingDirectory: '/tmp' });
    expect(first.decision).toBe('ask');
    expect(first.riskUnknown).toBe(true);
    expect(first.traceStep?.rule).toBe('fallback');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/v1/jev-judge');

    const second = await classifier.classify('Bash', { command: SECOND_COMMAND }, { workingDirectory: '/tmp' });
    expect(second.decision).toBe('ask');
    expect(second.traceStep?.rule).toBe('fallback');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const status = getJevStatus();
    expect(status.keySource).toBe('neo_hosted');
    expect(status.keyConfigured).toBe(false);
    expect(status.route).toBeNull();
    expect(status.hosted?.eligible).toBe(true);
    expect(status.hosted?.blockReason).toBe('user_daily_limit');
    expect(status.hosted?.blockedUntil ?? 0).toBeGreaterThan(Date.now());
    expect(status.features.permissionClassifier.degradedCount).toBe(1);

    wireSettingsIpcToHostStatus(status);
    render(<JevKeyConfig />);
    const statusNode = await screen.findByTestId('jev-judge-status');
    expect(statusNode.textContent).toContain('今日云判官额度已用完');
    expect(statusNode.textContent).toContain('明天重置');
    expect(statusNode.textContent).toContain('普通确认');
  });

  it('503 jev_global_fuse：本次操作不抛错回落普通确认，后续零请求，设置页渲染云判官今日不可用', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(new Response(
      JSON.stringify({ error: 'jev_global_fuse', message: 'Global daily budget reached' }),
      { status: 503 },
    ));

    const classifier = new PermissionClassifierCtor();
    const first = await classifier.classify('Bash', { command: FIRST_COMMAND }, { workingDirectory: '/tmp' });
    expect(first.decision).toBe('ask');
    expect(first.riskUnknown).toBe(true);
    expect(first.traceStep?.rule).toBe('fallback');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/v1/jev-judge');

    const second = await classifier.classify('Bash', { command: SECOND_COMMAND }, { workingDirectory: '/tmp' });
    expect(second.decision).toBe('ask');
    expect(second.traceStep?.rule).toBe('fallback');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const status = getJevStatus();
    expect(status.keySource).toBe('neo_hosted');
    expect(status.keyConfigured).toBe(false);
    expect(status.route).toBeNull();
    expect(status.hosted?.eligible).toBe(true);
    expect(status.hosted?.blockReason).toBe('global_fuse');
    expect(status.hosted?.blockedUntil ?? 0).toBeGreaterThan(Date.now());
    expect(status.features.permissionClassifier.degradedCount).toBe(1);

    wireSettingsIpcToHostStatus(status);
    render(<JevKeyConfig />);
    const statusNode = await screen.findByTestId('jev-judge-status');
    expect(statusNode.textContent).toContain('云判官今日不可用');
    expect(statusNode.textContent).toContain('自动恢复');
  });
});
