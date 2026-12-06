// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';
import { en } from '../../../src/renderer/i18n/en';

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({
    skills: [{ kind: 'skill', id: 'report-writing', label: 'Report writing' }],
    connectors: [],
    mcpServers: [{ kind: 'mcp', id: 'calendar', label: 'Calendar' }],
  }),
}));

const agentRegistry = { entries: [{ id: 'report-editor', name: 'Report editor' }] };
vi.mock('../../../src/renderer/stores/agentRegistryStore', () => ({
  useAgentRegistryStore: (selector: (state: typeof agentRegistry) => unknown) => selector(agentRegistry),
}));

const teamRecipes = { recipes: [{ id: 'planning', name: 'Planning team' }], isLoaded: true };
vi.mock('../../../src/renderer/stores/teamRecipeStore', () => ({
  useTeamRecipeStore: (selector: (state: typeof teamRecipes) => unknown) => selector(teamRecipes),
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: en, language: 'en' }) };
});

afterEach(cleanup);

const labels = en.inputAddMenu;

function openAddMenu() {
  render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: labels.moreOptionsAria }));
}

describe('InputAddMenu submenu activation', () => {
  it.each([
    ['experts', labels.expertsLabel, 'Report editor'],
    ['teams', labels.teamsLabel, 'Planning team'],
    ['skills', labels.skillsLabel, 'Report writing'],
    ['connectors', labels.connectorsLabel, 'Calendar'],
  ])('keeps the %s submenu open after hover and pointer click', (kind, label, item) => {
    openAddMenu();
    const button = screen.getByRole('button', { name: label });
    const row = button.closest<HTMLElement>(`[data-submenu-row="${kind}"]`);
    if (!row) throw new Error(`Missing submenu row for ${kind}`);

    fireEvent.mouseEnter(row);
    expect(button.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(button, { detail: 1 });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(within(row).getByRole('textbox', { name: labels.submenuSearchAria })).toBeTruthy();
    expect(within(row).getByText(item)).toBeTruthy();
  });

  it('toggles the submenu on keyboard clicks', () => {
    openAddMenu();
    const button = screen.getByRole('button', { name: labels.expertsLabel });
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(button, { detail: 0 });
    expect(button.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(button, { detail: 0 });
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});
