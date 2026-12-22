// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_SKILLS } from '../../../src/host/services/skills/builtinSkillsData';
import { RoleSkillsEditor } from '../../../src/renderer/components/features/expert/RoleSkillsEditor';
import { builtinSkillNames } from '../../../src/renderer/i18n/builtinSkillNames';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const invokeDomain = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain, on: () => () => {} },
}));

const initialState = useAppStore.getState();
afterEach(() => {
  cleanup();
  useAppStore.setState(initialState);
  invokeDomain.mockReset();
});

function openEditor(language: 'zh' | 'en', developerMode = false) {
  useAppStore.setState({ language, developerMode });
  const onSaved = vi.fn();
  render(<RoleSkillsEditor roleId="数据分析师" onSaved={onSaved} equipment={{
    skills: ['data-analysis-helper', 'data-cleaning'],
    availableSkills: ['data-analysis-helper', 'data-cleaning', 'batch-research', 'my-notes', 'doc-coauthoring'],
    tools: [], availableTools: [], model: 'balanced', maxIterations: 20,
  }} />);
  return onSaved;
}

it(`covers all ${BUILTIN_SKILLS.length} BUILTIN_SKILLS in zh and en`, () => {
  for (const { name } of BUILTIN_SKILLS) {
    expect(builtinSkillNames.zh.get(name), name).toMatch(/^[\u3400-\u9fff]{2,8}$/);
    expect(builtinSkillNames.en.get(name), name).toMatch(/^[A-Za-z-]+(?: [A-Za-z-]+){0,3}$/);
  }
});

it.each([
  ['zh', '数据分析助手', '数据清洗', '批量调研', '文档共创'],
  ['en', 'Data analysis assistant', 'Data cleaning', 'Batch research', 'doc-coauthoring'],
] as const)('shows %s names with catalog and custom fallbacks', (language, ...labels) => {
  openEditor(language);
  for (const name of [...labels, 'my-notes']) {
    expect(screen.getByRole('checkbox', { name })).toBeTruthy();
  }
});

it('shows the id once as secondary text for translated skills in developer mode', () => {
  openEditor('zh', true);
  const batch = screen.getByRole('checkbox', { name: /批量调研/ });
  expect(batch.closest('label')?.querySelector('small')?.textContent?.trim()).toBe('batch-research');
  expect(screen.getByRole('checkbox', { name: 'my-notes' })).toBeTruthy();
});

it('unchecks and checks by name but saves raw ids', async () => {
  const saved = openEditor('zh');
  fireEvent.click(screen.getByRole('checkbox', { name: '数据清洗' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '批量调研' }));
  fireEvent.click(screen.getByTestId('role-equipment-save'));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(invokeDomain).toHaveBeenCalledWith('domain:roles', 'updateEquipment', {
    roleId: '数据分析师',
    equipment: expect.objectContaining({ skills: ['data-analysis-helper', 'batch-research'] }),
  });
});
