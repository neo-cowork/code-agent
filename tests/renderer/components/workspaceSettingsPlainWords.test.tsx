// @vitest-environment jsdom
// N-FIX-SETTINGS-CONNECTORS-ENGLISH-JARGON-WORKSPACE:
// Verify Settings -> Workspace renders plain Chinese without developer jargon,
// localizes desktop shell labels across zh/en, and matches both zh & en search queries.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { ConfigScopeSummary } from '../../../src/shared/contract/configScope';
import type { BrowserSessionMode } from '../../../src/shared/contract/conversationEnvelope';

const invokeDomain = vi.hoisted(() => vi.fn());
const browserState = vi.hoisted(() => ({ blockedDetail: null as string | null }));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain },
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({
  openNativeUrl: vi.fn(() => Promise.resolve()),
  openNativePath: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: () => ({
    blocked: browserState.blockedDetail !== null,
    blockedDetail: browserState.blockedDetail,
    repairActions: [],
    busyActionKind: null,
    runRepairAction: vi.fn(),
    preview: {
      mode: 'desktop',
      title: 'Workspace Preview',
      url: 'https://example.com/org/repo/tree/main/profile',
      frontmostApp: 'Google Chrome',
    },
    managedSession: {
      running: false,
      mode: 'visible',
      profileMode: 'isolated',
      profileId: 'managed-browser-profile',
      accountState: {
        status: 'available',
        cookieCount: 3,
        expiredCookieCount: 1,
        originCount: 2,
      },
      lease: {
        leaseId: 'lease-1',
        owner: 'managed-browser',
        acquiredAtMs: Date.now() - 5_000,
        lastHeartbeatAtMs: Date.now() - 1_000,
        expiresAtMs: Date.now() + 30_000,
        ttlMs: 30_000,
        status: 'active',
      },
      activeTab: null,
      lastTrace: null,
    },
    computerSurface: {
      ready: false,
      mode: 'unavailable',
      background: false,
      targetApp: null,
      safetyNote: null,
      lastAction: null,
    },
  }),
}));

import { WorkspaceSettings } from '../../../src/renderer/components/features/settings/tabs/WorkspaceSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { getDesktopShellLabel } from '../../../src/renderer/utils/platform';
import { searchSettings } from '../../../src/renderer/utils/settingsIndex';

function setWindowKey(key: string, value: unknown): void {
  const host = window as unknown as Record<string, unknown>;
  if (value === undefined) delete host[key];
  else host[key] = value;
}

function buildRealisticConfigScope(workingDirectory: string | null = '/repo/demo-project'): ConfigScopeSummary {
  return {
    workingDirectory,
    generatedAt: 1700000000000,
    layers: [
      {
        id: 'user',
        label: 'User',
        description: '跨项目、当前 OS 用户私有的配置和能力。',
        pathLabel: '~/.code-agent',
        presentCount: 2,
        activeCount: 2,
        warningCount: 0,
        items: [
          {
            id: 'user-soul',
            label: 'SOUL.md',
            description: '跨项目人格、称呼、沟通方式和长期偏好。',
            path: '~/.code-agent/SOUL.md',
            kind: 'file',
            exists: true,
            active: true,
            private: true,
            status: 'active',
          },
          {
            id: 'user-agents',
            label: '个人 agents',
            description: '当前用户的自定义 agent 定义。',
            path: '~/.code-agent/agents',
            kind: 'directory',
            exists: true,
            active: true,
            private: true,
            status: 'active',
          },
          {
            id: 'user-memory',
            label: 'Light Memory',
            description: '用户记忆、画像、纠偏和近期会话索引。',
            path: '~/.code-agent/memory',
            kind: 'directory',
            exists: false,
            active: false,
            private: true,
            status: 'missing',
          },
        ],
      },
      {
        id: 'project',
        label: 'Project',
        description: '跟随当前工作区，可审计后进入仓库的团队配置。',
        pathLabel: workingDirectory ? `${workingDirectory}/.code-agent` : '未设置工作区',
        presentCount: workingDirectory ? 2 : 0,
        activeCount: workingDirectory ? 2 : 0,
        warningCount: 0,
        items: workingDirectory
          ? [
              {
                id: 'project-profile',
                label: 'PROFILE.md',
                description: '项目定位、技术约束、测试命令和团队协作约定。',
                path: `${workingDirectory}/.code-agent/PROFILE.md`,
                kind: 'file',
                exists: true,
                active: true,
                private: false,
                status: 'active',
              },
              {
                id: 'project-agents-md',
                label: 'AGENTS.md',
                description: '工作区 instruction discovery 文件。',
                path: `${workingDirectory}/AGENTS.md`,
                kind: 'file',
                exists: true,
                active: true,
                private: false,
                status: 'active',
              },
            ]
          : [],
      },
      {
        id: 'local',
        label: 'Local',
        description: '当前项目里的个人覆盖和私有端点，应该留在 gitignore。',
        pathLabel: workingDirectory ? `${workingDirectory}/.code-agent` : '未设置工作区',
        presentCount: workingDirectory ? 1 : 0,
        activeCount: 0,
        warningCount: 0,
        items: workingDirectory
          ? [
              {
                id: 'local-mcp',
                label: 'MCP local override',
                description: '同一项目里个人机器上的 token、端口和私有 endpoint。',
                path: `${workingDirectory}/.code-agent/mcp.local.json`,
                kind: 'file',
                exists: true,
                active: false,
                private: true,
                status: 'present',
              },
              {
                id: 'local-claude-settings',
                label: 'Claude local settings',
                description: 'Claude 兼容本地设置；Agent Neo 只继承部分 legacy 链路。',
                path: `${workingDirectory}/.claude/settings.local.json`,
                kind: 'file',
                exists: false,
                active: false,
                private: true,
                status: 'missing',
                detail: '兼容线索，不是通用 local 层',
              },
            ]
          : [],
      },
      {
        id: 'runtime',
        label: 'Runtime',
        description: 'Settings UI、数据库、浏览器 profile 和内置 fallback。',
        pathLabel: '~/.code-agent/runtime',
        presentCount: 2,
        activeCount: 2,
        warningCount: 0,
        items: [
          {
            id: 'runtime-browser-profile',
            label: '浏览器 profile',
            description: 'Managed browser 登录态、cookies、历史和缓存。',
            path: '~/.code-agent/managed-browser-profile',
            kind: 'directory',
            exists: true,
            active: true,
            private: true,
            status: 'active',
          },
          {
            id: 'runtime-builtins',
            label: '内置默认',
            description: '无文件命中时使用的产品默认 prompt、hooks 事件和能力定义。',
            path: 'app bundle',
            kind: 'runtime',
            exists: true,
            active: true,
            private: false,
            status: 'active',
          },
        ],
      },
    ],
    writeRecommendations: [
      {
        id: 'identity-memory',
        label: '身份、记忆、个人偏好',
        description: '长期称呼、个人习惯、私人记忆和跨项目默认行为。',
        recommendedLayer: 'user',
        shareability: 'private',
        teamShareable: false,
        guidance: '写到 User 层；不要放进项目模板或团队仓库。',
      },
      {
        id: 'skills-agents',
        label: 'skills、agents、工作流模板',
        description: '可复用技能、agent 定义、团队工作流和能力模板。',
        recommendedLayer: 'project',
        shareability: 'team-shareable',
        teamShareable: true,
        guidance: '团队共用模板放 Project；私人方法、账号和本机路径留在 User/Local。',
      },
      {
        id: 'ui-preferences',
        label: 'UI 偏好和最近目录',
        description: '窗口偏好、最近工作区、浏览器 profile、cache 和本地数据库。',
        recommendedLayer: 'runtime',
        shareability: 'runtime-private',
        teamShareable: false,
        guidance: '让 Settings UI 写 Runtime；不要复制到项目配置。',
      },
    ],
    safetyScan: {
      status: 'needs_review',
      scannedAt: 1700000000000,
      workingDirectory,
      totalFindings: 2,
      criticalCount: 1,
      warningCount: 1,
      infoCount: 0,
      targets: [
        {
          id: 'project-settings',
          label: 'Project settings',
          path: '/repo/demo-project/.code-agent/settings.json',
          relativePath: '.code-agent/settings.json',
          kind: 'file',
          exists: true,
          scannedFiles: 1,
        },
      ],
      findings: [
        {
          id: 'finding-abs',
          kind: 'absolute_path',
          severity: 'warning',
          label: '本机绝对路径',
          target: '.code-agent/settings.json',
          targetLabel: 'Project settings',
          locations: ['settings.json:4'],
          detail: '发现 1 处本机绝对路径引用。',
          recommendation: '共享前改成相对路径、环境变量，或移到 Local/User 层。',
        },
        {
          id: 'finding-secret',
          kind: 'secret',
          severity: 'critical',
          label: '疑似 secret',
          target: '.code-agent/mcp.json',
          targetLabel: 'Project MCP',
          locations: ['mcp.json:9'],
          detail: '发现 1 处疑似凭证或敏感字段。',
          recommendation: '不要共享原值；改用环境变量、secretRef，或放入本机私有配置。',
        },
        {
          id: 'finding-hooks-loc',
          kind: 'hooks_location',
          severity: 'warning',
          label: 'hooks 写在 settings.json',
          target: '.code-agent/settings.json',
          targetLabel: 'Project settings',
          locations: ['settings.json:1'],
          detail: 'settings.json 内含 hooks 字段，但当前 hook parser 读取 hooks/hooks.json。',
          recommendation: '把项目 hooks 移到 .code-agent/hooks/hooks.json，settings.json 只保留非 hooks 设置。',
        },
      ],
    },
  };
}

function extractProseOutsideCodeAndFilenames(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('code, .font-mono').forEach((el) => el.remove());
  // Keep word boundaries between adjacent labels and captions when paths are removed.
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? '');
  const raw = parts.join(' ');
  // Strip real config filenames, paths, URLs, and opaque lease owner IDs.
  return raw
    .replace(/https?:\/\/[^\s，。；、）)》」"']+/g, ' ')
    .replace(/\.code-agent\/[A-Za-z0-9._/-]+/g, ' ')
    .replace(/\bhooks\/hooks\.json\b/g, ' ')
    .replace(/\b(?:SOUL|PROFILE|AGENTS|CLAUDE)\.md\b/g, ' ')
    .replace(/\bsettings\.json\b/g, ' ')
    .replace(/\bmanaged-browser\b/g, ' ');
}

const FORBIDDEN_ZH_PATTERNS: Array<[string, RegExp]> = [
  ['CWD', /\bCWD\b/],
  ['cwd', /\bcwd\b/],
  ['working dir', /\bworking dir\b/i],
  ['agent', /\bagent\b/i],
  ['IPC', /\bIPC\b/],
  ['renderer', /\brenderer\b/i],
  ['main', /\bmain\b/i],
  ['HTTP API', /\bHTTP API\b/i],
  ['Tauri', /\bTauri\b/i],
  ['Managed', /\bManaged\b/i],
  ['Desktop', /\bDesktop\b/i],
  ['CDP', /\bCDP\b/],
  ['profile', /\bprofile\b/i],
  ['Computer Surface', /\bComputer Surface\b/i],
  ['browser session', /\bbrowser session\b/i],
  ['User', /\bUser\b/],
  ['Project', /\bProject\b/],
  ['Local', /\bLocal\b/],
  ['Runtime', /\bRuntime\b/],
  ['Session Inspector', /\bSession Inspector\b/],
  ['Blocked', /\bBlocked\b/],
  ['Ready', /\bReady\b/],
];

function configureHost(scope: ConfigScopeSummary | null, currentDir: string | null = '/repo/demo-project') {
  invokeDomain.mockImplementation(async (domain: string, action: string) => {
    if (domain === IPC_DOMAINS.WORKSPACE) {
      if (action === 'getCurrent') return currentDir;
      if (action === 'listRecent') return currentDir ? [currentDir] : [];
      if (action === 'getConfigScope') return scope;
    }
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') {
      return { workspace: { recentDirectories: [], defaultOpenTarget: 'lastDirectory' } };
    }
    return null;
  });
}

beforeEach(() => {
  setWindowKey('__TAURI_INTERNALS__', {});
  setWindowKey('__CODE_AGENT_TOKEN__', undefined);
  useAppStore.setState({ language: 'zh', workingDirectory: '/repo/demo-project' });
  useComposerStore.setState({ browserSessionMode: 'none' });
  configureHost(buildRealisticConfigScope('/repo/demo-project'));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  browserState.blockedDetail = null;
  setWindowKey('__TAURI_INTERNALS__', undefined);
  setWindowKey('__CODE_AGENT_TOKEN__', undefined);
  useAppStore.setState({ language: 'zh', workingDirectory: null });
  useComposerStore.setState({ browserSessionMode: 'none' });
});

describe('Settings -> Workspace plain words (zh + en)', () => {
  it.each<BrowserSessionMode>(['none', 'managed', 'desktop'])(
    'renders Chinese WorkspaceSettings cleanly with browserSessionMode=%s',
    async (mode) => {
      useAppStore.setState({ language: 'zh' });
      useComposerStore.setState({ browserSessionMode: mode });

      const { container, getAllByText } = render(<WorkspaceSettings />);
      await waitFor(() => {
        expect(container.textContent).toContain('推荐写入层');
      });

      const prose = extractProseOutsideCodeAndFilenames(container);
      for (const [token, pattern] of FORBIDDEN_ZH_PATTERNS) {
        expect(prose, `Chinese WorkspaceSettings leaked "${token}" (mode=${mode})`).not.toMatch(pattern);
      }
      for (const label of ['当前工作文件夹', '启动文件夹', '个人', '项目', '本机', '运行时']) {
        expect(getAllByText(label).length).toBeGreaterThan(0);
      }

      for (const required of ['工作文件夹', '本地连接状态', '托管浏览器', '用户级', '项目级', '本机私有', '运行态', '桌面版']) {
        expect(prose, `Chinese WorkspaceSettings missing "${required}"`).toContain(required);
      }

      if (mode !== 'none') {
        expect(prose).toContain('运行状态详情');
        expect(prose).toContain('就绪');
      }
    },
  );

  it.each([
    ['zh', '当前桌面浏览器上下文未就绪：未能获取桌面功能状态、辅助功能未授权。'],
    ['en', '当前桌面浏览器上下文未就绪：desktop capabilities 未返回、辅助功能未授权。'],
  ] as const)('renders a missing desktop capabilities diagnostic in %s', async (language, expectedDetail) => {
    browserState.blockedDetail = '当前桌面浏览器上下文未就绪：desktop capabilities 未返回、辅助功能未授权。';
    useAppStore.setState({ language });
    useComposerStore.setState({ browserSessionMode: 'desktop' });

    const { findByText } = render(<WorkspaceSettings />);
    await findByText(language === 'zh' ? '受阻' : 'Blocked');
    const detail = await findByText(/^当前桌面浏览器上下文未就绪：/);
    expect(detail.textContent).toBe(expectedDetail);
  });

  it('preserves file paths, URLs, and hyphenated lease owners while translating production browser enums', async () => {
    useAppStore.setState({ language: 'zh' });
    useComposerStore.setState({ browserSessionMode: 'desktop' });

    const { container, rerender } = render(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('.code-agent/hooks/hooks.json');
    });

    const desktopText = container.textContent ?? '';
    expect(desktopText).toContain('把项目自动化钩子移到 .code-agent/hooks/hooks.json，settings.json 只保留非自动化钩子设置。');
    expect(desktopText).not.toContain('.code-agent/自动化钩子');
    expect(desktopText).toContain('https://example.com/org/repo/tree/main/profile');

    act(() => {
      useComposerStore.setState({ browserSessionMode: 'managed' });
    });
    rerender(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('已就绪 / 3 项登录凭证 / 2 个站点 / 1 项已过期');
    });
    const managedText = container.textContent ?? '';
    expect(managedText).toContain('可见窗口');
    expect(managedText).toContain('独立隔离 / 托管浏览器默认环境');
    expect(managedText).toMatch(/有效 \/ 剩余 \d+ 秒 \/ managed-browser/);
    expect(managedText).not.toContain('托管浏览器-browser');
  });

  it('does not double 级 when workspace is unset in Chinese config scope', async () => {
    useAppStore.setState({ language: 'zh', workingDirectory: null });
    configureHost(buildRealisticConfigScope(null), null);

    const { container } = render(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('未设置工作文件夹时没有项目级配置。');
    });
    expect(container.textContent).not.toContain('项目级 级配置');
  });

  it('renders localized English shell labels and preserves English Workspace copy', async () => {
    useAppStore.setState({ language: 'en' });
    useComposerStore.setState({ browserSessionMode: 'managed' });

    const { container } = render(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('Session Inspector');
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Desktop app');
    expect(text).toContain('Current cwd');
    expect(text).toContain('Local bridge');
    expect(text).toContain('Managed');
    expect(text).toContain('Ready');
    expect(text).not.toContain('Tauri 桌面版');
    expect(text).not.toContain('桌面版');
  });
});

describe('getDesktopShellLabel localization', () => {
  it('returns plain zh labels without Tauri across Tauri, desktop, and web modes', () => {
    useAppStore.setState({ language: 'zh' });

    setWindowKey('__TAURI_INTERNALS__', {});
    setWindowKey('__CODE_AGENT_TOKEN__', undefined);
    expect(getDesktopShellLabel()).toBe('桌面版');

    setWindowKey('__TAURI_INTERNALS__', undefined);
    setWindowKey('__CODE_AGENT_TOKEN__', undefined);
    expect(getDesktopShellLabel()).toBe('桌面版');

    setWindowKey('__TAURI_INTERNALS__', undefined);
    setWindowKey('__CODE_AGENT_TOKEN__', 'token');
    expect(getDesktopShellLabel()).toBe('网页版');
  });

  it('returns English labels without CJK across Tauri, desktop, and web modes', () => {
    useAppStore.setState({ language: 'en' });

    setWindowKey('__TAURI_INTERNALS__', {});
    setWindowKey('__CODE_AGENT_TOKEN__', undefined);
    expect(getDesktopShellLabel()).toBe('Desktop app');

    setWindowKey('__TAURI_INTERNALS__', undefined);
    setWindowKey('__CODE_AGENT_TOKEN__', undefined);
    expect(getDesktopShellLabel()).toBe('Desktop app');

    setWindowKey('__TAURI_INTERNALS__', undefined);
    setWindowKey('__CODE_AGENT_TOKEN__', 'token');
    expect(getDesktopShellLabel()).toBe('Web');
  });
});

describe('searchSettings workspace queries (zh + en)', () => {
  it.each([
    '工作文件夹',
    '本地连接状态',
    '托管浏览器',
    '用户级',
    '项目级',
    '本机私有',
    '当前工作目录',
    '本地桥',
  ])('matches workspace tab for Chinese query %s', (query) => {
    expect(searchSettings(query).map((entry) => entry.tab), query).toContain('workspace');
  });

  it.each([
    'workspace',
    'cwd',
    'working directory',
    'bridge',
    'ipc',
    'managed',
    'desktop',
  ])('preserves original English keyword %s', (query) => {
    expect(searchSettings(query).map((entry) => entry.tab), query).toContain('workspace');
  });
});
