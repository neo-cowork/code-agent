// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RolePanelDetail, RolePanelEntry, RoleVisual } from '../../../src/shared/contract/roleAssets';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { resolveRoleLabel, useRoleLabelsStore } from '../../../src/renderer/stores/roleLabelsStore';

const invokeDomain = vi.fn();
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: (...a: unknown[]) => invokeDomain(...a), on: () => () => {} },
}));
vi.mock('../../../src/renderer/services/libraryClient', () => ({
  listLibraryItems: () => Promise.resolve([]),
}));

import { RoleDetailPage } from '../../../src/renderer/components/features/expert/RoleDetailPage';

function detail(roleId: string, visual: RoleVisual, isBuiltin: boolean): RolePanelDetail {
  return {
    roleId,
    definition: `---\nname: ${roleId}\n---\n人设`,
    definitionPath: `/roles/${roleId}.md`,
    memories: [],
    history: [],
    proactivity: { level: 'silent' },
    visual,
    isBuiltin,
    personalization: { userExpectation: '', soul: '', boundaries: { disallowExternalSending: false } },
    equipment: { skills: [], tools: ['Read'], model: 'balanced', maxIterations: 20, availableSkills: [], availableTools: ['Read'] },
  };
}

function mockHost(roleDetail: RolePanelDetail, saveVisual: () => Promise<RoleVisual | undefined>) {
  invokeDomain.mockImplementation((_domain: string, action: string) => {
    if (action === 'detail') return Promise.resolve(roleDetail);
    if (action === 'updateVisual') return saveVisual();
    if (action === 'listBoundCronJobs' || action === 'listBindings' || action === 'listMaterials') return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
}

const detailLoads = () => invokeDomain.mock.calls.filter(([, action]) => action === 'detail').length;

async function typeNameAndSave(roleId: string, typed: string) {
  render(<RoleDetailPage roleId={roleId} />);
  fireEvent.change(await screen.findByLabelText('花名'), { target: { value: typed } });
  fireEvent.click(screen.getByRole('button', { name: '保存基本信息' }));
  await waitFor(() => expect(invokeDomain).toHaveBeenCalledWith(
    expect.anything(), 'updateVisual', expect.objectContaining({ roleId, visual: expect.objectContaining({ displayName: typed }) }),
  ));
}

afterEach(() => {
  cleanup();
  useRoleLabelsStore.getState().setRoles([]);
  useAppStore.setState({ language: 'zh' });
  vi.clearAllMocks();
});

describe('Basic info save fills the expert label cache from the host result', () => {
  it('builtin expert renamed in the zh UI keeps the localized original name the host returned', async () => {
    mockHost(
      detail('数据分析师', { displayName: '知微', profession: '数据分析师' }, true),
      () => Promise.resolve({ displayName: '知微', profession: '数据分析师' }),
    );
    await typeNameAndSave('数据分析师', '小知');
    await waitFor(() => expect(detailLoads()).toBe(2));

    expect(useRoleLabelsStore.getState().labels.zh['数据分析师']).toBe('知微（数据分析师）');
    expect(resolveRoleLabel('数据分析师', 'zh')).toBe('知微（数据分析师）');
    expect(resolveRoleLabel('数据分析师', 'en')).toBe('Zhiwei (Data Analyst)');
    expect(JSON.stringify(useRoleLabelsStore.getState().labels)).not.toContain('小知');

    const createSession = vi.fn(async () => null);
    useSessionStore.setState({ createSession });
    fireEvent.click(screen.getByRole('button', { name: '对话式修改' }));
    await waitFor(() => expect(createSession).toHaveBeenCalledWith('修改专家：知微（数据分析师）'));
  });

  it('custom expert morning-briefing-helper gets the display name the host saved', async () => {
    mockHost(
      detail('morning-briefing-helper', {}, false),
      () => Promise.resolve({ displayName: '晨间简报官' }),
    );
    await typeNameAndSave('morning-briefing-helper', '晨间简报官');
    await waitFor(() => expect(useRoleLabelsStore.getState().labels.zh['morning-briefing-helper']).toBe('晨间简报官'));
    expect(resolveRoleLabel('morning-briefing-helper', 'zh')).toBe('晨间简报官');
    expect(resolveRoleLabel('morning-briefing-helper', 'en')).toBe('晨间简报官');
  });

  it.each([
    ['returns nothing', () => Promise.resolve(undefined)],
    ['fails', () => Promise.reject(new Error('写入失败'))],
  ])('save that %s leaves the cached label unchanged', async (outcome, saveVisual) => {
    const listed: RolePanelEntry = {
      roleId: 'morning-briefing-helper', displayName: '晨间简报官', description: '', source: 'user', memoryCount: 0, lastWork: null,
    };
    useRoleLabelsStore.getState().setRoles([listed]);
    mockHost(detail('morning-briefing-helper', { displayName: '晨间简报官' }, false), saveVisual);
    await typeNameAndSave('morning-briefing-helper', '新名字');
    if (outcome === 'fails') await screen.findByText('写入失败');
    else await waitFor(() => expect(detailLoads()).toBe(2));

    expect(useRoleLabelsStore.getState().labels.zh['morning-briefing-helper']).toBe('晨间简报官');
    expect(resolveRoleLabel('morning-briefing-helper', 'zh')).toBe('晨间简报官');
  });
});
