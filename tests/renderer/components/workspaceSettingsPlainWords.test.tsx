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
import { useServerConnectionStore } from '../../../src/renderer/stores/serverConnectionStore';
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
        description: '只对你自己生效，这台电脑上的所有项目都会用到，不会随项目发给别人。',
        pathLabel: '~/.code-agent',
        presentCount: 2,
        activeCount: 2,
        warningCount: 0,
        items: [
          {
            id: 'user-soul',
            label: 'SOUL.md',
            description: '你希望 Neo 在所有项目里使用的称呼和沟通方式。',
            path: '~/.code-agent/SOUL.md',
            kind: 'file',
            exists: true,
            active: true,
            private: true,
            status: 'active',
          },
          {
            id: 'user-agents',
            label: '个人助手',
            description: '你为自己创建的助手。',
            path: '~/.code-agent/agents',
            kind: 'directory',
            exists: true,
            active: true,
            private: true,
            status: 'active',
          },
          {
            id: 'user-memory',
            label: '个人记忆',
            description: 'Neo 记住的个人偏好、你做过的纠正和最近的对话记录。',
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
        description: '存在当前工作文件夹里，拿到这个文件夹的人都会用到；共享前先看下方检查结果。',
        pathLabel: workingDirectory ? `${workingDirectory}/.code-agent` : '尚未选择工作文件夹',
        presentCount: workingDirectory ? 2 : 0,
        activeCount: workingDirectory ? 2 : 0,
        warningCount: 0,
        items: workingDirectory
          ? [
              {
                id: 'project-profile',
                label: 'PROFILE.md',
                description: '项目目标、工具使用限制、检查方法和团队约定。',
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
                description: 'Neo 在这个工作文件夹里要遵循的说明。',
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
        description: '只对你自己、只在这台电脑的这个项目里生效，不要发给别人。',
        pathLabel: workingDirectory ? `${workingDirectory}/.code-agent` : '尚未选择工作文件夹',
        presentCount: workingDirectory ? 1 : 0,
        activeCount: 0,
        warningCount: 0,
        items: workingDirectory
          ? [
              {
                id: 'local-mcp',
                label: '本机连接器设置',
                description: '仅供你在这个项目中使用的连接器密钥、端口和私人地址。',
                path: `${workingDirectory}/.code-agent/mcp.local.json`,
                kind: 'file',
                exists: true,
                active: false,
                private: true,
                status: 'present',
              },
              {
                id: 'local-claude-settings',
                label: 'Claude 本机设置',
                description: 'Neo 只能使用其中一部分 Claude 设置。',
                path: `${workingDirectory}/.claude/settings.local.json`,
                kind: 'file',
                exists: false,
                active: false,
                private: true,
                status: 'missing',
                detail: '仅用于兼容 Claude，其他本机设置请分开保存。',
              },
            ]
          : [],
      },
      {
        id: 'runtime',
        label: 'Runtime',
        description: 'Neo 在这台电脑上自动保存的设置和数据，不用手动修改。',
        pathLabel: '~/.code-agent/runtime',
        presentCount: 2,
        activeCount: 2,
        warningCount: 0,
        items: [
          {
            id: 'runtime-browser-profile',
            label: '浏览器资料',
            description: '托管浏览器保存的登录信息、浏览记录和临时文件。',
            path: '~/.code-agent/managed-browser-profile',
            kind: 'directory',
            exists: true,
            active: true,
            private: true,
            status: 'active',
          },
          {
            id: 'runtime-builtins',
            label: '内置设置',
            description: '没有相应设置文件时，Neo 使用的默认指令、自动化规则和功能。',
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
        label: '称呼、习惯和记忆',
        description: '你希望 Neo 怎么称呼你、记住哪些事，以及在各个项目里都要遵循的习惯。',
        recommendedLayer: 'user',
        shareability: 'private',
        teamShareable: false,
        guidance: '存到「用户级」，不要放进团队共享的文件或模板。',
      },
      {
        id: 'project-profile-rules',
        label: '项目说明和团队约定',
        description: '项目要做什么、用哪些工具、怎样检查成果，以及团队如何协作。',
        recommendedLayer: 'project',
        shareability: 'team-shareable',
        teamShareable: true,
        guidance: '存到「项目级」，共享前删掉自己的文件路径、账号和密钥。',
      },
      {
        id: 'mcp-shared-template',
        label: '团队共用的连接器模板',
        description: '团队都需要的连接器名称、启动方式、通用设置和暂未启用的草稿。',
        recommendedLayer: 'project',
        shareability: 'team-shareable',
        teamShareable: true,
        guidance: '模板存到「项目级」，密钥、私人地址和端口留在「本机私有」或「用户级」。',
      },
      {
        id: 'mcp-private-overrides',
        label: '连接器的私人设置',
        description: '你的登录凭证、文件路径、这台电脑或内网的地址和端口。',
        recommendedLayer: 'local',
        shareability: 'local-only',
        teamShareable: false,
        guidance: '存到「本机私有」，多个项目共用的存到「用户级」，都不要随文件夹发给别人。',
      },
      {
        id: 'hooks-automation',
        label: '自动化规则',
        description: '自动检查文件、整理格式或在这台电脑上执行的其他操作。',
        recommendedLayer: 'project',
        shareability: 'team-shareable',
        teamShareable: true,
        guidance: '团队共用的规则存到「项目级」，自己的规则存到「用户级」，这台电脑的路径留在「本机私有」。',
      },
      {
        id: 'skills-agents',
        label: '技能、助手和工作流模板',
        description: '可以重复使用的技能、自定义助手和团队工作流程。',
        recommendedLayer: 'project',
        shareability: 'team-shareable',
        teamShareable: true,
        guidance: '共用模板存到「项目级」，自己的做法和账号留在「用户级」，这台电脑的路径留在「本机私有」。',
      },
      {
        id: 'ui-preferences',
        label: '界面偏好和最近打开的文件夹',
        description: '窗口设置、最近打开的工作文件夹、浏览器资料和应用保存的数据。',
        recommendedLayer: 'runtime',
        shareability: 'runtime-private',
        teamShareable: false,
        guidance: 'Neo 会自动存到「运行态」，无需复制到项目文件夹。',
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
          label: '这台电脑上的完整路径',
          target: '.code-agent/settings.json',
          targetLabel: 'Project settings',
          locations: ['settings.json:4'],
          detail: '发现 1 处路径指向这台电脑上的文件或文件夹。',
          recommendation: '共享前改成从项目文件夹开始的路径，或把完整路径移到「本机私有」或「用户级」。',
        },
        {
          id: 'finding-secret',
          kind: 'secret',
          severity: 'critical',
          label: '可能含有密码或密钥',
          target: '.code-agent/mcp.json',
          targetLabel: 'Project MCP',
          locations: ['mcp.json:9'],
          detail: '发现 1 处内容可能含有密码或密钥。',
          recommendation: '共享前删掉密码或密钥，只在「本机私有」保存。',
        },
        {
          id: 'finding-hooks-loc',
          kind: 'hooks_location',
          severity: 'warning',
          label: '自动化规则写在了 settings.json 里',
          target: '.code-agent/settings.json',
          targetLabel: 'Project settings',
          locations: ['settings.json:1'],
          detail: 'Neo 不会从 settings.json 读取自动化规则，只会从 hooks/hooks.json 读取。',
          recommendation: '请把自动化规则移到 .code-agent/hooks/hooks.json，其他设置留在 settings.json。',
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
  useServerConnectionStore.setState({ status: 'ok' });
  vi.clearAllMocks();
  browserState.blockedDetail = null;
  setWindowKey('__TAURI_INTERNALS__', undefined);
  setWindowKey('__CODE_AGENT_TOKEN__', undefined);
  useAppStore.setState({ language: 'zh', workingDirectory: null });
  useComposerStore.setState({ browserSessionMode: 'none' });
});

describe('Settings -> Workspace plain words (zh + en)', () => {
  it.each([
    ['zh', '本地连接状态', '已连接', '正在重新连接', '连接异常'],
    ['en', 'Local bridge', 'Connected', 'Reconnecting', 'Connection problem'],
  ] as const)('updates the local connection cell in %s', async (language, label, ok, recovering, unavailable) => {
    useAppStore.setState({ language });
    const { findByText } = render(<WorkspaceSettings />);
    const heading = await findByText(label);
    const values = { ok, recovering, unavailable };
    for (const status of ['ok', 'recovering', 'unavailable', 'ok'] as const) {
      act(() => useServerConnectionStore.setState({ status }));
      expect(heading.nextElementSibling?.textContent).toBe(values[status]);
    }
  });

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
      for (const label of ['当前工作文件夹', '启动文件夹', '用户级', '项目级', '本机私有', '运行态']) {
        expect(getAllByText(label).length).toBeGreaterThan(0);
      }

      for (const required of [
        '工作文件夹',
        '本地连接状态',
        '托管浏览器',
        '只对你自己生效，这台电脑上的所有项目都会用到，不会随项目发给别人。',
        '存在当前工作文件夹里，拿到这个文件夹的人都会用到；共享前先看下方检查结果。',
        '只对你自己、只在这台电脑的这个项目里生效，不要发给别人。',
        'Neo 在这台电脑上自动保存的设置和数据，不用手动修改。',
        '桌面版',
      ]) {
        expect(prose, `Chinese WorkspaceSettings missing "${required}"`).toContain(required);
      }

      const recommendations = buildRealisticConfigScope().writeRecommendations;
      for (const { label, guidance } of recommendations) {
        const [title] = getAllByText(label, { selector: 'span' });
        const badge = title.nextElementSibling?.textContent;
        expect(badge).toMatch(/^(用户级|项目级|本机私有|运行态)$/);
        const sentence = title.parentElement?.parentElement?.lastElementChild?.textContent;
        expect(sentence).toBe(guidance);
        expect(sentence).toContain(`「${badge}」`);
      }

      if (mode !== 'none') {
        expect(prose).toContain('运行状态详情');
        expect(prose).toContain('就绪');
      }
    },
  );

  it.each([
    [
      'zh',
      '当前桌面浏览器上下文未就绪：desktop capabilities 未返回、辅助功能未授权。',
      '当前桌面浏览器上下文未就绪：未能获取桌面功能状态、辅助功能未授权。',
    ],
    [
      'en',
      'Desktop browser context is not ready: desktop capabilities were not returned, Accessibility is not granted.',
      'Desktop browser context is not ready: desktop capabilities were not returned, Accessibility is not granted.',
    ],
  ] as const)('renders a missing desktop capabilities diagnostic in %s', async (language, rawBlockedDetail, expectedDetail) => {
    browserState.blockedDetail = rawBlockedDetail;
    useAppStore.setState({ language });
    useComposerStore.setState({ browserSessionMode: 'desktop' });

    const { findByText } = render(<WorkspaceSettings />);
    await findByText(language === 'zh' ? '受阻' : 'Blocked');
    const detail = await findByText(expectedDetail);
    expect(detail.textContent).toBe(expectedDetail);
    if (language === 'en') {
      expect(detail.textContent).not.toMatch(/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/u);
    }
  });

  it('preserves file paths, URLs, and hyphenated lease owners while translating production browser enums', async () => {
    useAppStore.setState({ language: 'zh' });
    useComposerStore.setState({ browserSessionMode: 'desktop' });

    const { container, rerender } = render(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('.code-agent/hooks/hooks.json');
    });

    const desktopText = container.textContent ?? '';
    expect(desktopText).toContain('请把自动化规则移到 .code-agent/hooks/hooks.json，其他设置留在 settings.json。');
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

  it('renders the four Chinese scope tile titles in order', async () => {
    const { findByText, getByText } = render(<WorkspaceSettings />);
    await findByText('推荐写入层');
    const section = getByText('配置作用域').closest('section');
    const titles = section?.querySelectorAll('.grid > div > div:first-child:has(> svg)');
    expect(Array.from(titles ?? [], (title) => title.textContent)).toEqual(['用户级', '项目级', '本机私有', '运行态']);
    expect(section?.textContent).toContain('用户级、项目级、本机私有和运行态');
  });

  it('does not double 级 when workspace is unset in Chinese config scope', async () => {
    useAppStore.setState({ language: 'zh', workingDirectory: null });
    configureHost(buildRealisticConfigScope(null), null);

    const { container } = render(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('未设置工作文件夹时没有项目级配置。');
    });
    expect(container.textContent).not.toContain('项目级 级配置');
    expect(container.textContent).toContain('未设置工作文件夹时没有本机私有配置。');
    expect(container.textContent).not.toContain('级级配置');
  });

  it('renders the English connection status and preserves English Workspace copy', async () => {
    useAppStore.setState({ language: 'en' });
    useComposerStore.setState({ browserSessionMode: 'managed' });

    const { container } = render(<WorkspaceSettings />);
    await waitFor(() => {
      expect(container.textContent).toContain('Session Inspector');
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Connected');
    expect(text).not.toContain('Desktop app');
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
