// @vitest-environment jsdom
// Every surface that shows a built-in expert's description / tags: English UI shows the factory English copy,
// Chinese UI the stored Chinese, and text the user edited is shown as is in both.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RolePanelDetail, RolePanelEntry } from '../../../src/shared/contract/roleAssets';

const listRoles = vi.fn<() => Promise<RolePanelEntry[]>>();

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn().mockResolvedValue([]), invokeDomain: () => listRoles(), on: () => () => {} },
}));
vi.mock('../../../src/renderer/services/libraryClient', () => ({ listLibraryItems: vi.fn().mockResolvedValue([]) }));
vi.mock('../../../src/renderer/services/rolesClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/rolesClient')>();
  return { ...actual, listRoles: () => listRoles(), listRolePacks: vi.fn().mockResolvedValue([]) };
});
vi.mock('../../../src/renderer/utils/inviteExpert', () => ({
  inviteExpert: vi.fn().mockResolvedValue(undefined), goToExpertThread: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/renderer/services/teamRecipeClient', () => ({
  listTeamRecipes: vi.fn().mockResolvedValue([]), createTeamRecipe: vi.fn(), updateTeamRecipe: vi.fn(), deleteTeamRecipe: vi.fn(),
}));
vi.mock('../../../src/renderer/services/projectClient', () => ({
  listCapabilitySelections: vi.fn().mockResolvedValue([]), selectCapability: vi.fn(), unselectCapability: vi.fn(),
  addProjectRole: vi.fn(), removeProjectRole: vi.fn(), addProjectGoal: vi.fn(), renameProject: vi.fn(), setProjectStatus: vi.fn(),
}));
vi.mock('../../../src/renderer/services/cronClient', () => ({ cronClient: { listJobs: vi.fn().mockResolvedValue([]), updateJob: vi.fn() } }));
vi.mock('../../../src/renderer/services/invokeSkillIPC', () => ({
  invokeSkillIPC: vi.fn().mockResolvedValue([]), invokeSkillIPCOrThrow: vi.fn(),
  describeSkillIpcError: vi.fn(() => ''), isSkillFolderTrustError: vi.fn(() => false),
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({ skills: [], connectors: [], mcpServers: [], items: [] }),
}));

import { ExpertPanel } from '../../../src/renderer/components/features/expert/ExpertPanel';
import { RoleBasicSummary } from '../../../src/renderer/components/features/expert/RoleBasicSummary';
import { SidebarProjectDetail } from '../../../src/renderer/components/features/sidebar/SidebarProjectDetail';
import { ProjectConfigRail } from '../../../src/renderer/components/features/projectSpace/ProjectConfigRail';
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';
import { createAgentCandidates } from '../../../src/renderer/components/features/chat/ChatInput/slashPickerModel';
import { AgentCommandAutocomplete } from '../../../src/renderer/components/features/chat/ChatInput/AgentCommandAutocomplete';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';

const ZH = { description: '帮你把模糊想法磨成能评审、能开工的产品需求', tag: '需求梳理' };
const EN = { description: 'Turns a vague idea into product requirements ready for review and kickoff', tag: 'Requirements' };
const EDITED = '我自己写的简介';
const HAN = /\p{Script=Han}/u;

const roleEntry = (description = ZH.description): RolePanelEntry => ({
  roleId: '牧之', description, source: 'builtin', memoryCount: 0, lastWork: null, icon: 'ClipboardList',
  category: 'product', displayName: '牧之', profession: '资深产品经理', tags: [ZH.tag], quickPrompts: [],
});
const registryEntry = (description = ZH.description) =>
  ({ id: '牧之', name: '牧之', displayName: '牧之', description, source: 'builtin', modelTier: 'balanced', readonly: true, tools: [], profession: '资深产品经理', isRole: true }) as never;
const roleDetail = (description = ZH.description): RolePanelDetail => ({
  roleId: '牧之', definition: '', definitionPath: '', description, memories: [], history: [],
  proactivity: { level: 'silent' }, visual: { displayName: '牧之', profession: '资深产品经理' }, isBuiltin: true,
  personalization: { userExpectation: '', soul: '', boundaries: { disallowExternalSending: false } },
  equipment: { skills: [], tools: [], model: 'balanced', maxIterations: 20, availableSkills: [], availableTools: [] },
});
const project = { id: 'p1', name: 'Space', workspacePath: '/tmp/p1', workspaceKey: 'p1', status: 'active', description: '', createdAt: 1, updatedAt: 1 };

afterEach(() => { cleanup(); useAppStore.setState({ language: 'zh', expertPanelTab: 'discover' }); });

describe.each(['en', 'zh'] as const)('built-in expert description surfaces in %s', (language) => {
  const want = language === 'en' ? EN : ZH;
  const t = languages[language];
  beforeEach(() => {
    useAppStore.setState({ language, expertPanelTab: 'mine' });
    listRoles.mockResolvedValue([roleEntry()]);
    useAgentRegistryStore.setState({ entries: [registryEntry()], isLoaded: true });
  });

  it('expert card: search matches the copy the card shows', async () => {
    render(<ExpertPanel />);
    const card = await screen.findByTestId('expert-card-牧之');
    expect(card.textContent).toContain(want.description);
    expect(card.textContent).toContain(want.tag);
    fireEvent.change(screen.getByTestId('expert-search-input'), { target: { value: want.tag } });
    expect(screen.getByTestId('expert-card-牧之')).toBeTruthy();
    fireEvent.change(screen.getByTestId('expert-search-input'), { target: { value: want.description.slice(0, 12) } });
    expect(screen.getByTestId('expert-card-牧之')).toBeTruthy();
  });

  it('detail page summary', () => {
    render(<RoleBasicSummary detail={roleDetail()} />);
    const intro = screen.getByTestId('role-basic-summary-intro').textContent ?? '';
    expect(intro).toBe(want.description);
    if (language === 'en') expect(intro).not.toMatch(HAN);
  });

  it('detail page summary keeps a description the user edited', () => {
    render(<RoleBasicSummary detail={roleDetail(EDITED)} />);
    expect(screen.getByTestId('role-basic-summary-intro').textContent).toBe(EDITED);
  });

  it('slash picker candidate: description shown and searchable, slash text raw', () => {
    const [candidate] = createAgentCandidates([registryEntry()], undefined, language);
    expect(candidate.description).toBe(want.description);
    expect(candidate.searchText).toContain(want.description.toLowerCase());
    expect(candidate.slashText).toBe('/agent 牧之');
    expect(createAgentCandidates([registryEntry(EDITED)], undefined, language)[0].description).toBe(EDITED);
  });

  it('/agent picker row: description shown, token raw', () => {
    const option = { id: '牧之', name: '牧之', description: ZH.description, token: '牧之', group: 'role' as const, profession: '资深产品经理' };
    const view = render(<AgentCommandAutocomplete query="" options={[option]} selectedIndex={0} onSelect={() => {}} onDraftCleared={() => {}} />);
    expect(view.container.textContent).toContain(want.description);
    expect(view.container.textContent).toContain('牧之'); // the token chip stays raw
    if (language === 'en') expect(view.container.textContent).not.toContain(ZH.description);
  });

  it('sidebar project role picker', async () => {
    render(<SidebarProjectDetail projectId="p1" fallbackSessionCount={0} onMetaChange={vi.fn()}
      meta={{ name: 'Space', status: 'active', goalCount: 0, goals: [], roleCount: 0, roleIds: [], artifactCount: 0, recentArtifacts: [], sessionCount: 0 }} />);
    fireEvent.click(screen.getByRole('button', { name: t.sidebarProject.addRole }));
    expect(await screen.findByText(want.description)).toBeTruthy();
  });

  it('project space expert picker', async () => {
    render(<ProjectConfigRail projectId="p1" project={project as never} onRefreshDetail={() => undefined}
      detail={{ project, sources: [], goals: [], roles: [], sessionIds: [] } as never} />);
    fireEvent.click(await screen.findByTestId('project-space-card-experts-add'));
    await waitFor(() => expect(screen.getByTestId('project-space-card-experts-option-牧之').textContent).toContain(want.description));
  });

  it('composer + menu expert row', () => {
    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: t.inputAddMenu.moreOptionsAria }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t.inputAddMenu.expertsLabel) }));
    expect(screen.getByText(want.description)).toBeTruthy();
  });
});
