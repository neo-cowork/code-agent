// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const ipcMock = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeDomain: vi.fn(),
  on: vi.fn(() => () => undefined),
}));

const roleServiceMock = vi.hoisted(() => ({
  listRoles: vi.fn(),
  listRolePacks: vi.fn(),
  installRolePack: vi.fn(),
  listTeamRecipes: vi.fn(async () => []),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: ipcMock.invoke,
    invokeDomain: ipcMock.invokeDomain,
    on: ipcMock.on,
  },
}));

vi.mock('../../../src/renderer/services/libraryClient', () => ({
  listLibraryItems: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../src/renderer/services/rolesClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/rolesClient')>();
  return {
    ...actual,
    listRoles: (...args: unknown[]) => roleServiceMock.listRoles(...args),
    listRolePacks: (...args: unknown[]) => roleServiceMock.listRolePacks(...args),
    installRolePack: (...args: unknown[]) => roleServiceMock.installRolePack(...args),
  };
});

vi.mock('../../../src/renderer/services/teamRecipeClient', () => ({
  listTeamRecipes: () => roleServiceMock.listTeamRecipes(),
  createTeamRecipe: vi.fn(),
  updateTeamRecipe: vi.fn(),
  deleteTeamRecipe: vi.fn(),
}));

import { connectorDisplayName } from '../../../src/renderer/utils/connectorDisplayName';
import { ConnectorRequiredCards } from '../../../src/renderer/components/features/chat/connectorRequiredCard';
import { resumeConnectorTask } from '../../../src/renderer/utils/connectorRequiredWatcher';
import { ExpertPanel } from '../../../src/renderer/components/features/expert/ExpertPanel';
import { RoleDetailPage } from '../../../src/renderer/components/features/expert/RoleDetailPage';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { useConnectorRequiredStore } from '../../../src/renderer/stores/connectorRequiredStore';

const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

describe('connectorDisplayName & bilingual connector surfaces (Acceptance ④)', () => {
  const sendPrompt = vi.fn<(content: string) => Promise<void>>(async () => undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    ipcMock.invoke.mockResolvedValue([]);
    ipcMock.invokeDomain.mockImplementation(async (domain: string, method: string) => {
      if (domain === IPC_DOMAINS.CONNECTOR && method === 'listStatuses') {
        return [
          { id: 'feishu', label: '飞书', connected: false },
          { id: 'tmeet', label: '腾讯会议', connected: false },
        ];
      }
      if (domain === IPC_DOMAINS.ROLES && method === 'detail') {
        return {
          roleId: 'market-scout',
          name: 'Market Scout',
          definition: '---\nname: Market Scout\n---\nScout prompt',
          memories: [],
          history: [],
          proactivity: { mode: 'off' },
          visual: { icon: 'Compass', category: 'research', displayName: 'Market Scout', profession: 'Analyst', tags: [], quickPrompts: [] },
          isBuiltin: false,
          equipment: {
            skills: [],
            tools: ['Read'],
            model: 'balanced',
            maxIterations: 20,
            availableSkills: [],
            availableTools: ['Read'],
          },
          recommendedConnectors: [
            { id: 'lark', label: '飞书', level: 'core', reason: 'Read the tables you share' },
            { id: 'kdocs', label: '金山文档', level: 'optional' },
            { id: 'custom-unknown-svc', label: 'custom-unknown-svc', level: 'optional' },
          ],
        };
      }
      if (domain === 'roles' && method === 'listRoutines') return [];
      if (domain === 'mcp' && method === 'listServers') return [];
      return [];
    });
    roleServiceMock.listRoles.mockResolvedValue([]);
    roleServiceMock.listRolePacks.mockResolvedValue([
      {
        entry: {
          roleId: 'market-scout',
          displayName: 'Market Scout',
          description: 'Reads shared tables',
          agentMd: '---\nname: Market Scout\ntools: [Read]\n---\nPrompt',
          visual: { icon: 'Compass', category: 'research', displayName: 'Market Scout', profession: 'Analyst', tags: [], quickPrompts: [] },
          skills: [],
          packVersion: '1.0.0',
          publisher: 'Neo',
          reviewedAt: '2026-07-23',
          tags: [],
        },
        tools: ['Read'],
        installed: false,
      },
    ]);
    roleServiceMock.installRolePack.mockResolvedValue({
      success: false,
      roleId: 'market-scout',
      consent: {
        tools: ['Read'],
        toolsDeclared: true,
        connectors: [
          { id: 'lark', level: 'core', reason: '帮我分析这份表格，找出关键指标和异常点' },
          { id: 'mystery-connector', level: 'optional' },
        ],
        elevation: null,
      },
    });
    useAppStore.setState({ language: 'zh' });
    useSessionStore.setState({ currentSessionId: 's1', runningSessionIds: new Set() });
    useConnectorRequiredStore.setState({ entries: {} });
    useMessageActionStore.setState({ _send: vi.fn(), sendPrompt } as never);
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  it('resolves unknown connector id to itself in both languages', () => {
    expect(connectorDisplayName('unknown-connector-xyz', 'en')).toBe('unknown-connector-xyz');
    expect(connectorDisplayName('unknown-connector-xyz', 'zh')).toBe('unknown-connector-xyz');
    expect(connectorDisplayName('unknown-connector-xyz', 'en', [{ id: 'unknown-connector-xyz', label: 'Custom Host Label' }]))
      .toBe('Custom Host Label');
  });

  it.each([
    ['zh', 'feishu', '飞书'],
    ['en', 'feishu', 'Feishu'],
    ['zh', 'tmeet', '腾讯会议'],
    ['en', 'tmeet', 'Tencent Meeting'],
  ] as const)('connect card and continue message for %s (%s) show %s', async (lang, connectorId, expectedName) => {
    useAppStore.setState({ language: lang });
    useConnectorRequiredStore.getState().report('s1', [
      { id: connectorId, source: 'selected', reason: 'not_connected' },
    ]);

    render(<ConnectorRequiredCards />);
    const card = screen.getByTestId(`connector-required-card-${connectorId}`);
    expect(card.textContent).toContain(expectedName);
    if (lang === 'en') {
      expect(card.textContent).not.toMatch(CJK_RE);
    }

    const entry = Object.values(useConnectorRequiredStore.getState().entries)[0]!;
    const resumed = resumeConnectorTask(entry, [
      { id: 'feishu', label: '飞书', connected: true, capabilities: [] },
      { id: 'tmeet', label: '腾讯会议', connected: true, capabilities: [] },
    ]);
    expect(resumed).toBe(true);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    const sent = sendPrompt.mock.calls[0]?.[0] ?? '';
    expect(sent).toContain(expectedName);
    if (lang === 'en') {
      expect(sent).not.toMatch(CJK_RE);
    }
  });

  it.each([
    ['zh', '飞书（帮我分析这份表格，找出关键指标和异常点）'],
    ['en', 'Feishu (Analyze this spreadsheet for me and find the key metrics and anomalies)'],
  ] as const)('ExpertPanel install consent card shows lark with translated reason and localized brackets (%s)', async (lang, expectedText) => {
    useAppStore.setState({ language: lang });
    render(<ExpertPanel />);
    fireEvent.click(screen.getByTestId('expert-tab-discover'));
    await waitFor(() => expect(screen.getByTestId('role-pack-install-market-scout')).toBeTruthy());
    fireEvent.click(screen.getByTestId('role-pack-install-market-scout'));

    const summary = await waitFor(() => screen.getByTestId('role-pack-consent-summary'));
    expect(summary.textContent).toContain(expectedText);
    expect(summary.textContent).toContain('mystery-connector');
    if (lang === 'en') {
      expect(summary.textContent).not.toMatch(CJK_RE);
    }
  });

  it.each([
    ['zh', '飞书', '金山文档'],
    ['en', 'Feishu', 'Kingsoft Docs'],
  ] as const)('RoleDetailPage recommended connectors list shows localized names for lark and kdocs (%s)', async (lang, expectedLark, expectedKdocs) => {
    useAppStore.setState({ language: lang });
    render(<RoleDetailPage roleId="market-scout" />);

    const skillsTab = await waitFor(() => screen.getByTestId('role-detail-tab-skills'));
    fireEvent.click(skillsTab);

    const list = await waitFor(() => screen.getByTestId('role-recommended-connectors'));
    expect(list.textContent).toContain(expectedLark);
    expect(list.textContent).toContain(expectedKdocs);
    expect(list.textContent).toContain('custom-unknown-svc');
    if (lang === 'en') {
      expect(list.textContent).not.toMatch(CJK_RE);
    }
  });
});
