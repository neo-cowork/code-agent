// @vitest-environment jsdom
// Editing a recipe goes through the real editor, client, domain route, service and database.
import React from 'react';
import Database from 'better-sqlite3';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RolePanelEntry } from '../../../src/shared/contract/roleAssets';
import type { TeamRecipe, TeamRecipeMember } from '../../../src/shared/contract/teamRecipe';

vi.unmock('better-sqlite3');
const ROLES = vi.hoisted(() => ['plan', 'explore', 'reviewer', 'documenter']);
let db: Database.Database;
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => ({ getDb: () => db }) }));
vi.mock('../../../src/host/services/roleAssets', () => ({
  BUILTIN_ROLE_IDS: ROLES,
  listPersistentRoles: async () => [],
  getBuiltinRoleVisual: () => undefined,
}));
vi.mock('../../../src/host/agent/agentRegistry', () => ({ listAllAgents: () => ROLES.map((id) => ({ id })) }));
vi.mock('../../../src/host/services/team/teamRecipeLaunchService', () => ({ launchTeamRecipe: vi.fn() }));
vi.mock('../../../src/host/services/team/teamRecipeDraftQueue', () => ({
  confirmTeamRecipeDraft: vi.fn(), listTeamRecipeDrafts: vi.fn(), rejectTeamRecipeDraft: vi.fn(),
}));

import { registerTeamHandlers } from '../../../src/host/ipc/team.ipc';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { getTeamRecipeService } from '../../../src/host/services/team/teamRecipeService';
import { TeamRecipeDetailPage } from '../../../src/renderer/components/features/expert/TeamRecipeDetailPage';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const entries = ROLES.map((roleId) => ({ roleId, displayName: roleId } as RolePanelEntry));
const CHECKED: TeamRecipeMember[] = [
  { roleId: 'explore', id: 'metrics', taskTemplate: '整理指标 {topic}' },
  { roleId: 'plan', taskTemplate: '整理规则 {topic}' },
  { roleId: 'reviewer', id: 'left', taskTemplate: '复核指标', dependsOn: ['metrics'], checkSource: 'metrics.md' },
  { roleId: 'reviewer', id: 'right', taskTemplate: '复核规则', dependsOn: ['plan'], checkSource: 'rules.md' },
];
const onSaved = vi.fn();
let recipeId: string;

async function open(members = CHECKED) {
  const recipe = await getTeamRecipeService().create({
    name: '核对简报', description: '两份材料', category: 'research', members,
    lead: { roleId: 'documenter', briefTemplate: '确认简报 {topic}' },
  }, 100);
  recipeId = recipe.id;
  render(<TeamRecipeDetailPage recipe={recipe} entries={entries} editable onBack={vi.fn()} onCopied={vi.fn()} onSaved={onSaved} />);
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByTestId('team-recipe-save'));
const stored = () => getTeamRecipeService().get(recipeId) as TeamRecipe;
const links = () => stored().members.map((member) => [member.id ?? member.roleId, member.dependsOn ?? [], member.checkSource]);
async function saved() {
  await waitFor(() => expect(onSaved.mock.calls.length + screen.queryAllByRole('alert').length).toBe(1));
  expect(screen.queryByRole('alert')?.textContent).toBeUndefined();
}

beforeEach(() => {
  useAppStore.setState({ language: 'zh' });
  db = new Database(':memory:');
  applySchema(db, { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never);
  const routes = new Map<string, (event: unknown, request: unknown) => Promise<unknown>>();
  registerTeamHandlers({ handle: (channel: string, handler: never) => routes.set(channel, handler) } as never);
  vi.stubGlobal('domainAPI', {
    invoke: (domain: string, action: string, payload: unknown) => routes.get(domain)?.({}, { action, payload }),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
  db.close();
});

describe('editing a recipe with independent review', () => {
  it('saves a new name and description and keeps every review attached', async () => {
    await open();
    type('名称', '周报核对');
    type('描述', '只改了说明');
    save();
    await saved();
    expect(stored()).toMatchObject({ name: '周报核对', description: '只改了说明' });
    expect(stored().members).toEqual(CHECKED);
  });

  it('follows an author whose id is retyped, even while it briefly equals another member', async () => {
    await open();
    for (const id of ['pla', 'plan', 'plan2']) type('成员 id（同角色多实例时必填） 1', id);
    save();
    await saved();
    expect(links()).toEqual([
      ['plan2', [], undefined], ['plan', [], undefined], ['left', ['plan2'], 'metrics.md'], ['right', ['plan'], 'rules.md'],
    ]);
  });

  it('follows an author without an id whose role changes', async () => {
    await open();
    type('角色 2', 'explore');
    save();
    await saved();
    expect(links()[3]).toEqual(['right', ['explore'], 'rules.md']);
  });

  it('saves after an author and its reviewer are removed together', async () => {
    await open();
    fireEvent.click(screen.getByLabelText('删除成员 4'));
    fireEvent.click(screen.getByLabelText('删除成员 2'));
    save();
    await saved();
    expect(links()).toEqual([['metrics', [], undefined], ['left', ['metrics'], 'metrics.md']]);
  });

  it.each([['zh', '删除成员 4', '独立复核'], ['en', 'Remove member 4', 'independent review']] as const)(
    '%s explains why a team that lost a reviewer cannot be saved', async (language, remove, copy) => {
      useAppStore.setState({ language });
      await open();
      fireEvent.click(screen.getByLabelText(remove));
      save();
      const alert = (await screen.findByRole('alert')).textContent;
      expect(alert).toContain(copy);
      expect(alert).not.toContain('INVALID_TEAM_CHECK_GRAPH');
      expect(onSaved).not.toHaveBeenCalled();
      expect(stored().members).toEqual(CHECKED);
    });
});

it('an ordinary recipe keeps its order and forgets only the member that was removed', async () => {
  await open([
    { roleId: 'explore', id: 'first', taskTemplate: '调研' },
    { roleId: 'explore', id: 'second', taskTemplate: '核价' },
    { roleId: 'plan', taskTemplate: '汇总', dependsOn: ['first', 'second'] },
  ]);
  fireEvent.click(screen.getByLabelText('删除成员 1'));
  save();
  await saved();
  expect(links()).toEqual([['second', [], undefined], ['plan', ['second'], undefined]]);
});
