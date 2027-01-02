// @vitest-environment jsdom

import { ConfirmPromptHost } from '../../../src/renderer/components/ConfirmPromptHost';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDetail } from '../../../src/shared/contract/project';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const mocks = vi.hoisted(() => ({
  getProjectDetail: vi.fn(),
  getProjectSourceGitStates: vi.fn(),
  updateProject: vi.fn(),
  deleteProject: vi.fn(),
  invokeDomain: vi.fn(),
  isWebMode: vi.fn(),
  isTauriMode: vi.fn(),
  dialogOpen: vi.fn(),
  language: { value: 'en' as 'en' | 'zh' },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: mocks.dialogOpen,
}));

vi.mock('../../../src/renderer/services/projectClient', () => ({
  getProjectDetail: mocks.getProjectDetail,
  getProjectSourceGitStates: mocks.getProjectSourceGitStates,
  updateProject: mocks.updateProject,
  deleteProject: mocks.deleteProject,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: mocks.invokeDomain },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: mocks.language.value === 'zh' ? zh : en, language: mocks.language.value }),
}));

vi.mock('../../../src/renderer/utils/platform', () => ({
  isWebMode: mocks.isWebMode,
  isTauriMode: mocks.isTauriMode,
}));

import { ProjectSettingsDialog } from '../../../src/renderer/components/ProjectSettingsDialog';

function detail(): ProjectDetail {
  return {
    project: {
      id: 'project-1',
      name: 'Neo',
      description: 'Multi-source',
      workspacePath: '/repo/main',
      workspaceKey: 'key',
      status: 'active',
      createdAt: 1,
      updatedAt: 1,
      archivedAt: null,
      sourceRevision: 3,
    },
    sources: [{
      id: 'source-primary',
      projectId: 'project-1',
      path: '/repo/main',
      canonicalPath: '/repo/main',
      role: 'primary',
      access: 'read_write',
      trustState: 'trusted',
      identityDev: '1',
      identityIno: '2',
      createdAt: 1,
      updatedAt: 1,
    }],
    goals: [],
    roles: [],
    sessionIds: [],
  };
}

describe('ProjectSettingsDialog', () => {
  beforeEach(() => {
    mocks.language.value = 'en';
    vi.clearAllMocks();
    mocks.isWebMode.mockReturnValue(false);
    mocks.isTauriMode.mockReturnValue(true);
    mocks.dialogOpen.mockResolvedValue('/repo/docs');
    mocks.getProjectDetail.mockResolvedValue(detail());
    mocks.getProjectSourceGitStates.mockResolvedValue([]);
    mocks.updateProject.mockImplementation(async (input) => ({
      ...detail(),
      project: { ...detail().project, sourceRevision: input.revision + 1 },
      sources: input.sources.map((source: Record<string, unknown>, index: number) => ({
        id: source.id ?? `source-${index}`,
        projectId: 'project-1',
        canonicalPath: source.path,
        identityDev: '1',
        identityIno: String(index + 2),
        createdAt: 1,
        updatedAt: 2,
        ...source,
      })),
    }));
    mocks.invokeDomain.mockImplementation(async (_domain, _action, { workingDirectory }) => ({
      state: 'trusted', canonicalRealpath: workingDirectory,
    }));
  });

  async function blockedRow(web = false) {
    const base = detail();
    mocks.getProjectDetail.mockResolvedValue({ ...base, sources: [{ ...base.sources[0], trustState: 'blocked' }] });
    mocks.isWebMode.mockReturnValue(web);
    mocks.isTauriMode.mockReturnValue(!web);
    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);
    return within(await screen.findByTestId('project-source-row'));
  }

  it('keeps a healthy main folder and its read-only access when added again', async () => {
    const base = detail();
    base.sources[0]!.access = 'read_only';
    mocks.getProjectDetail.mockResolvedValue(base);
    mocks.isWebMode.mockReturnValue(true);
    mocks.isTauriMode.mockReturnValue(false);
    mocks.invokeDomain.mockResolvedValue({ state: 'trusted', canonicalRealpath: '/repo/main' });
    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);
    const copy = en.sidebarProject.settings;
    await screen.findByText('Trusted');
    fireEvent.change(screen.getByRole('textbox', { name: copy.sourcePathAria }), { target: { value: '/repo/main/' } });
    fireEvent.click(screen.getByRole('button', { name: copy.addFolder }));
    await waitFor(() => expect(mocks.invokeDomain).toHaveBeenCalled());
    const save = screen.getByRole('button', { name: copy.save });
    await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false));
    expect(screen.getAllByTestId('project-source-row')).toHaveLength(1);
    fireEvent.click(save);
    expect(mocks.updateProject.mock.calls[0][0].sources).toStrictEqual([
      { id: 'source-primary', path: '/repo/main', role: 'primary', access: 'read_only', trustState: 'trusted' },
    ]);
  });

  it('repairs the blocked main folder when an alias resolves to the same path', async () => {
    await blockedRow(true);
    const copy = en.sidebarProject.settings;
    mocks.invokeDomain.mockResolvedValue({ state: 'trusted', canonicalRealpath: '/repo/main' });
    fireEvent.change(screen.getByRole('textbox', { name: copy.sourcePathAria }), { target: { value: '/repo/alias/' } });
    fireEvent.click(screen.getByRole('button', { name: copy.addFolder }));
    await screen.findByText('Trusted');
    expect(screen.getAllByTestId('project-source-row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: copy.save }));
    expect(mocks.updateProject.mock.calls[0][0].sources).toStrictEqual([
      { id: 'source-primary', path: '/repo/main', role: 'primary', access: 'read_write', trustState: 'trusted' },
    ]);
  });

  async function saveReplacement(path: string) {
    await screen.findByText('Trusted');
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(mocks.invokeDomain).toHaveBeenCalledWith('domain:folderTrust', 'set', {
      workingDirectory: path, state: 'trusted', decidedBy: 'project-settings',
    });
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save.hasAttribute('disabled')).toBe(false);
    fireEvent.click(save);
    expect(mocks.updateProject.mock.calls[0][0].sources).toStrictEqual([
      { path, role: 'primary', access: 'read_write', trustState: 'trusted' },
    ]);
  }

  it.each(['en', 'zh'] as const)('matches trust error actions on the blocked main row (%s)', async (lang) => {
    mocks.language.value = lang;
    const copy = (lang === 'en' ? en : zh).sidebarProject.settings;
    const row = await blockedRow();
    mocks.updateProject.mockRejectedValueOnce({ code: 'PROJECT_UPDATE_FOLDER_TRUST' });
    fireEvent.click(screen.getByRole('button', { name: copy.save }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(copy.saveErrors.PROJECT_UPDATE_FOLDER_TRUST);
    for (const name of [copy.reselect, copy.remove]) {
      expect(alert.textContent).toContain(name);
      expect(row.getByRole('button', { name }).hasAttribute('disabled')).toBe(false);
    }
  });

  it.each(['Add folder', 'Re-select folder'])('keeps the session workspace unchanged through %s and Cancel', async (action) => {
    await blockedRow();
    fireEvent.click(screen.getByRole('button', { name: action }));
    await screen.findByText('Trusted');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.updateProject).not.toHaveBeenCalled();
    expect(mocks.invokeDomain.mock.calls).toStrictEqual([
      ['domain:folderTrust', 'set', { workingDirectory: '/repo/docs', state: 'trusted', decidedBy: 'project-settings' }],
    ]);
  });

  it('uses the native picker even with the desktop HTTP bridge and drops the stale id', async () => {
    const previous = window.__CODE_AGENT_HTTP_BRIDGE__;
    window.__CODE_AGENT_HTTP_BRIDGE__ = true;
    try {
      const row = await blockedRow();
      fireEvent.click(row.getByRole('button', { name: 'Re-select folder' }));
      await saveReplacement('/repo/docs');
      expect(mocks.dialogOpen).toHaveBeenCalledWith({
        directory: true, multiple: false, title: 'Re-select folder',
      });
      expect(mocks.dialogOpen.mock.invocationCallOrder[0]).toBeLessThan(mocks.invokeDomain.mock.invocationCallOrder[0]);
    } finally {
      window.__CODE_AGENT_HTTP_BRIDGE__ = previous;
    }
  });

  it('focuses empty Add folder on web and replaces a removed main with a writable main', async () => {
    const row = await blockedRow(true);
    const add = screen.getByRole('button', { name: 'Add folder' });
    const path = screen.getByLabelText('Folder path');
    expect(add.hasAttribute('disabled')).toBe(false);
    fireEvent.click(add);
    expect(document.activeElement).toBe(path);
    expect(screen.getAllByTestId('project-source-row')).toHaveLength(1);
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    expect(mocks.dialogOpen).not.toHaveBeenCalled();
    mocks.updateProject.mockRejectedValueOnce({ code: 'PROJECT_UPDATE_FOLDER_TRUST' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    await screen.findByText(en.sidebarProject.settings.primaryRequired);
    expect(screen.queryByRole('alert')).toBeNull();
    mocks.updateProject.mockClear();
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(path, { target: { value: '/repo/new' } });
    fireEvent.click(add);
    await saveReplacement('/repo/new');
  });

  it.each(['/repo/main', '/repo/new'])('reselects inline on web at %s after cancelling an empty edit', async (path) => {
    const row = await blockedRow(true);
    const reselect = row.getByRole('button', { name: 'Re-select folder' });
    fireEvent.click(reselect);
    const input = row.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('/repo/main');
    fireEvent.change(input, { target: { value: ' ' } });
    fireEvent.click(row.getByRole('button', { name: 'Use this folder' }));
    fireEvent.click(row.getByRole('button', { name: 'Cancel' }));
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    fireEvent.click(reselect);
    fireEvent.change(row.getByRole('textbox'), { target: { value: path } });
    fireEvent.click(row.getByRole('button', { name: 'Use this folder' }));
    await saveReplacement(path);
    expect(mocks.dialogOpen).not.toHaveBeenCalled();
  });

  it('keeps the original home prefix when editing a folded path on web', async () => {
    const base = detail();
    mocks.getProjectDetail.mockResolvedValueOnce({
      ...base, sources: [{ ...base.sources[0], path: '/home/example/main', trustState: 'blocked' }],
    });
    const row = await blockedRow(true);
    fireEvent.click(row.getByRole('button', { name: 'Re-select folder' }));
    const input = row.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('~/main');
    fireEvent.change(input, { target: { value: '~/new' } });
    fireEvent.click(row.getByRole('button', { name: 'Use this folder' }));
    await saveReplacement('/home/example/new');
  });

  it('renders English copy and adds an Additional Source as read-only by default', async () => {
    render(<><ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} /><ConfirmPromptHost /></>);

    const dialog = await screen.findByRole('dialog', { name: 'Edit space' });
    expect(dialog.parentElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: /Add folder/i }));

    await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
    expect(mocks.dialogOpen).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: 'Add folder',
    });
    expect(mocks.invokeDomain).toHaveBeenCalledWith('domain:folderTrust', 'set', {
      workingDirectory: '/repo/docs', state: 'trusted', decidedBy: 'project-settings',
    });
    const access = screen.getByLabelText('Folder access /repo/docs') as HTMLSelectElement;
    expect(access.value).toBe('read_only');

    fireEvent.change(access, { target: { value: 'read_write' } });
    const confirmation = await screen.findByRole('dialog', { name: 'Allow writing' });
    expect(confirmation.textContent).toContain('Allow Agent Neo to write to this folder?\n/repo/docs');
    expect(access.value).toBe('read_only');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Allow writing' }));
    await waitFor(() => expect(access.value).toBe('read_write'));
  });

  async function failSave(rejection: unknown) {
    mocks.updateProject.mockRejectedValueOnce(rejection);
    const onClose = vi.fn();
    render(<ProjectSettingsDialog projectId="project-1" open onClose={onClose} />);
    await screen.findByRole('dialog', { name: en.sidebarProject.settings.title }).catch(
      () => screen.findByRole('dialog', { name: zh.sidebarProject.settings.title }),
    );
    const name = screen.getByLabelText(mocks.language.value === 'zh' ? zh.sidebarProject.settings.name : 'Space name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Neo changed' } });
    fireEvent.click(screen.getByRole('button', { name: mocks.language.value === 'zh' ? zh.sidebarProject.settings.save : 'Save' }));
    const alert = await screen.findByRole('alert');
    return { alert, name, onClose };
  }

  it.each(['en', 'zh'] as const)('constrains long source paths so row controls stay inside the card (%s)', async (lang) => {
    mocks.language.value = lang;
    const longPath = `/Users/leo/work/${'very-deep-folder-name/'.repeat(6)}project`;
    expect(longPath.length).toBeGreaterThan(120);
    const base = detail();
    mocks.getProjectDetail.mockResolvedValue({
      ...base,
      sources: [
        { ...base.sources[0], path: longPath, canonicalPath: longPath },
        { ...base.sources[0], id: 'source-2', path: `${longPath}-docs`, canonicalPath: `${longPath}-docs`, role: 'additional', access: 'read_only' },
      ],
    });
    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);
    const rows = await screen.findAllByTestId('project-source-row');
    expect(rows).toHaveLength(2);
    const copy = (lang === 'zh' ? zh : en).sidebarProject.settings;
    rows.forEach((row, i) => {
      const fullPath = i === 0 ? longPath : `${longPath}-docs`;
      expect(row.className).toContain('grid-cols-1');
      expect(row.className).toContain('min-w-0');
      const shown = fullPath.replace('/Users/leo', '~');
      const span = row.querySelector(`span[title="${shown}"]`) as HTMLElement;
      expect(span.textContent).toBe(shown);
      expect(row.innerHTML).not.toContain('/Users/');
      expect(span.className).toContain('truncate');
      expect(span.className).toContain('min-w-0');
      expect(span.parentElement!.className).toContain('min-w-0');
    });
    const remove = screen.getByRole('button', { name: copy.remove });
    expect(remove.className).toContain('shrink-0');
  });

  it.each(['en', 'zh'] as const)('keeps edits open and shows localized plain text when a coded save fails (%s)', async (lang) => {
    mocks.language.value = lang;
    const hostMessage = 'Project Source is missing: /gone/old';
    const { alert, name, onClose } = await failSave(
      Object.assign(new Error(hostMessage), { code: 'PROJECT_UPDATE_PRIMARY_UNWRITABLE' }),
    );
    const copy = (lang === 'zh' ? zh : en).sidebarProject.settings;
    expect(alert.textContent).toContain(copy.saveErrors.PROJECT_UPDATE_PRIMARY_UNWRITABLE);
    expect(alert.textContent).not.toContain(hostMessage);
    expect(alert.textContent).not.toContain('/gone/old');
    expect(name.value).toBe('Neo changed');
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.updateProject).toHaveBeenCalledTimes(1);
  });

  it.each(['en', 'zh'] as const)('unknown save error shows one localized sentence, never the raw message (%s)', async (lang) => {
    mocks.language.value = lang;
    const { alert } = await failSave(new Error('revision conflict: raw English'));
    const copy = (lang === 'zh' ? zh : en).sidebarProject.settings;
    expect(alert.textContent).toContain(copy.saveErrors.fallback);
    expect(alert.textContent).not.toContain('raw English');
  });

  it('every host update error code has zh and en copy, and zh copy has no ASCII internal terms', () => {
    const codes = [
      'PROJECT_UPDATE_RUNNING_TASK', 'PROJECT_UPDATE_DIRTY_SOURCE', 'PROJECT_UPDATE_FOLDER_TRUST',
      'PROJECT_UPDATE_DUPLICATE_PATH', 'PROJECT_UPDATE_UNSAFE_PATH', 'PROJECT_UPDATE_PRIMARY_UNWRITABLE',
      'PROJECT_UPDATE_REVISION_CONFLICT', 'fallback',
    ] as const;
    for (const code of codes) {
      expect(zh.sidebarProject.settings.saveErrors[code]).toMatch(/[\u4e00-\u9fff]/);
      expect(zh.sidebarProject.settings.saveErrors[code]).not.toMatch(/Source|Primary|Folder Trust/);
      expect(en.sidebarProject.settings.saveErrors[code].length).toBeGreaterThan(10);
    }
  });

  it('saves with exactly one updateProject call (no separate Source writes before Save)', async () => {
    mocks.updateProject.mockResolvedValueOnce(detail());
    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);
    await screen.findByRole('dialog', { name: 'Edit space' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(1));
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
  });

  it('loads and saves space memoryPolicy via updateProject', async () => {
    const base = detail();
    mocks.getProjectDetail.mockResolvedValue({
      ...base,
      project: { ...base.project, memoryPolicy: 'space_only' },
    });
    mocks.updateProject.mockResolvedValueOnce({
      ...base,
      project: { ...base.project, memoryPolicy: 'isolated', sourceRevision: 4 },
    });

    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);
    const select = await screen.findByLabelText(en.sidebarProject.settings.memoryPolicyLabel) as HTMLSelectElement;
    expect(select.value).toBe('space_only');

    fireEvent.change(select, { target: { value: 'isolated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(1));
    expect(mocks.updateProject.mock.calls[0][0].memoryPolicy).toBe('isolated');
  });

  it('accepts an explicit Source path in web mode', async () => {
    mocks.isWebMode.mockReturnValue(true);
    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);
    await screen.findByRole('dialog', { name: 'Edit space' });

    fireEvent.change(screen.getByLabelText('Folder path'), {
      target: { value: '/repo/web-docs' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));

    await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
    expect((screen.getByLabelText('Folder access /repo/web-docs') as HTMLSelectElement).value).toBe('read_only');
    expect(mocks.invokeDomain).toHaveBeenCalledWith(expect.anything(), 'set', expect.objectContaining({
      workingDirectory: '/repo/web-docs',
    }));
  });

  it.each(['en', 'zh'] as const)('localizes the primary source badge (%s)', async (lang) => {
    mocks.language.value = lang;
    mocks.getProjectDetail.mockResolvedValue(detail());
    render(<ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} />);

    const rows = await screen.findAllByTestId('project-source-row');
    expect(rows).toHaveLength(1);
    const copy = (lang === 'zh' ? zh : en).sidebarProject.settings;
    const badge = within(rows[0]).getByText(copy.primaryBadge);
    expect(badge.textContent).toBe(copy.primaryBadge);
    if (lang === 'zh') {
      expect(rows[0].textContent).not.toContain('Primary');
    }
  });

  it.each(['zh', 'en'] as const)('shows no internal jargon in the dialog or its confirmations (%s)', async (lang) => {
    mocks.language.value = lang;
    const base = detail();
    mocks.getProjectDetail.mockResolvedValue({
      ...base,
      sources: [
        base.sources[0],
        {
          ...base.sources[0], id: 'source-docs', path: '/repo/docs', canonicalPath: '/repo/docs',
          role: 'additional', access: 'read_only', trustState: 'blocked',
        },
      ],
    });
    mocks.getProjectSourceGitStates.mockResolvedValue([
      { sourceId: 'source-docs', isRepository: true, dirtyFiles: ['notes.md'] },
    ]);
    const jargon = /Source|Primary|Additional|Folder Trust|\bRun\b|Hooks|MCP|Skills|Commands/;
    const t = lang === 'zh' ? zh : en;
    const copy = t.sidebarProject.settings;
    render(<><ProjectSettingsDialog projectId="project-1" open onClose={() => undefined} /><ConfirmPromptHost /></>);

    const dialog = await screen.findByRole('dialog', { name: copy.title });
    await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
    expect(dialog.textContent).not.toMatch(jargon);
    if (lang === 'zh') {
      expect(dialog.textContent).toContain('主文件夹');
      expect(dialog.textContent).toContain('还没确认信任');
    }

    fireEvent.change(screen.getByLabelText(copy.sourceAccessAria.replace('{path}', '/repo/docs')), { target: { value: 'read_write' } });
    const allow = await screen.findByRole('dialog', { name: t.confirmPrompts.allowWriting });
    expect(allow.textContent).not.toMatch(jargon);
    expect(allow.textContent).toContain(copy.promoteConfirm.replace('{path}', '/repo/docs'));
    fireEvent.click(within(allow).getByRole('button', { name: t.confirmPrompts.allowWriting }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t.confirmPrompts.allowWriting })).toBeNull());

    fireEvent.click(within(screen.getAllByTestId('project-source-row')[1]).getByRole('button', { name: copy.remove }));
    const removal = await screen.findByRole('dialog', { name: t.confirmPrompts.removeSource });
    expect(removal.textContent).not.toMatch(jargon);
    expect(removal.textContent).toContain(copy.removeDirtyConfirm.replace('{path}', '/repo/docs'));
    fireEvent.click(within(removal).getByRole('button', { name: t.confirmPrompts.remove }));
    await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(1));
  });

  describe('cancel then reopen without remounting (component stays mounted while closed)', () => {
    function detailWithDocs(): ProjectDetail {
      const base = detail();
      return {
        ...base,
        sources: [
          base.sources[0],
          {
            ...base.sources[0], id: 'source-docs', path: '/repo/docs', canonicalPath: '/repo/docs',
            role: 'additional', access: 'read_only',
          },
        ],
      };
    }

    // 在第一次打开里制造全部草稿：新增目录并设为主文件夹、确认移除有未提交改动的目录、输入框里留一条没添加的路径。
    async function makeDraft(copy: typeof en.sidebarProject.settings) {
      fireEvent.change(screen.getByLabelText(copy.sourcePathAria), { target: { value: '/repo/draft' } });
      fireEvent.click(screen.getByRole('button', { name: copy.addFolder }));
      await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(3));
      const draftRow = screen.getAllByTestId('project-source-row')[2];
      fireEvent.click(within(draftRow).getByRole('button', { name: copy.setPrimary }));
      await waitFor(() => expect(within(screen.getAllByTestId('project-source-row')[2]).queryByText(copy.primaryBadge)).not.toBeNull());
      fireEvent.click(within(screen.getAllByTestId('project-source-row')[1]).getByRole('button', { name: copy.remove }));
      const removal = await screen.findByRole('dialog', { name: en.confirmPrompts.removeSource });
      fireEvent.click(within(removal).getByRole('button', { name: en.confirmPrompts.remove }));
      await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
      fireEvent.change(screen.getByLabelText(copy.sourcePathAria), { target: { value: '/repo/typed-not-added' } });
    }

    beforeEach(() => {
      mocks.isWebMode.mockReturnValue(true);
      mocks.getProjectDetail.mockResolvedValue(detailWithDocs());
      mocks.getProjectSourceGitStates.mockResolvedValue([
        { sourceId: 'source-docs', isRepository: true, dirtyFiles: ['notes.md'] },
      ]);
    });

    it('shows nothing from the cancelled draft on reopen, and only the saved folders once the detail has loaded', async () => {
      const copy = en.sidebarProject.settings;
      const ui = (open: boolean) => (
        <><ProjectSettingsDialog projectId="project-1" open={open} onClose={() => undefined} /><ConfirmPromptHost /></>
      );
      const view = render(ui(true));
      await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
      await makeDraft(copy);
      fireEvent.change(screen.getByLabelText(copy.name), { target: { value: 'Draft name' } });
      fireEvent.change(screen.getByLabelText(copy.description), { target: { value: 'Draft description' } });

      view.rerender(ui(false));
      expect(screen.queryByRole('dialog', { name: copy.title })).toBeNull();

      let resolveDetail!: (value: ProjectDetail) => void;
      mocks.getProjectDetail.mockImplementationOnce(() => new Promise<ProjectDetail>((resolve) => { resolveDetail = resolve; }));
      view.rerender(ui(true));
      await screen.findByRole('dialog', { name: copy.title });

      // 详情还没回来：表单里不能有任何上一次的内容
      expect(screen.queryAllByTestId('project-source-row')).toHaveLength(0);
      expect((screen.getByLabelText(copy.sourcePathAria) as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText(copy.name) as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText(copy.description) as HTMLTextAreaElement).value).toBe('');
      expect(document.body.textContent).not.toContain('/repo/draft');
      expect(document.body.textContent).not.toContain(copy.primaryRequired);

      resolveDetail(detailWithDocs());
      await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
      const rows = screen.getAllByTestId('project-source-row');
      expect(rows[0].textContent).toContain('/repo/main');
      expect(rows[0].textContent).toContain(copy.primaryBadge);
      expect(rows[1].textContent).toContain('/repo/docs');
      expect(rows[1].textContent).not.toContain(copy.primaryBadge);
      expect(document.body.textContent).not.toContain('/repo/draft');
      expect((screen.getByLabelText(copy.name) as HTMLInputElement).value).toBe('Neo');
      expect((screen.getByLabelText(copy.description) as HTMLTextAreaElement).value).toBe('Multi-source');
      expect((screen.getByLabelText(copy.sourcePathAria) as HTMLInputElement).value).toBe('');

      // 保存时提交的是服务端数据，上一次确认过的"移除有改动目录"也被清掉
      fireEvent.click(screen.getByRole('button', { name: copy.save }));
      await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(1));
      const input = mocks.updateProject.mock.calls[0][0];
      expect(input.sources.map((source: { path: string }) => source.path)).toEqual(['/repo/main', '/repo/docs']);
      expect(input.name).toBe('Neo');
      expect(input.confirmedDirtySourceIds).toEqual([]);
    });

    it('never falls back to the previous draft when the reload on reopen fails', async () => {
      const copy = en.sidebarProject.settings;
      const ui = (open: boolean) => (
        <><ProjectSettingsDialog projectId="project-1" open={open} onClose={() => undefined} /><ConfirmPromptHost /></>
      );
      const view = render(ui(true));
      await waitFor(() => expect(screen.getAllByTestId('project-source-row')).toHaveLength(2));
      await makeDraft(copy);

      view.rerender(ui(false));
      mocks.getProjectDetail.mockRejectedValueOnce(new Error('reconnecting'));
      view.rerender(ui(true));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(copy.loadFailed);
      expect(screen.queryAllByTestId('project-source-row')).toHaveLength(0);
      expect(document.body.textContent).not.toContain('/repo/draft');
      expect(document.body.textContent).not.toContain(copy.primaryBadge);
      expect((screen.getByLabelText(copy.sourcePathAria) as HTMLInputElement).value).toBe('');

      // 没有加载成功的数据可存：保存不能把上一次的草稿写进去
      fireEvent.click(screen.getByRole('button', { name: copy.save }));
      await Promise.resolve();
      expect(mocks.updateProject).not.toHaveBeenCalled();
    });
  });

  describe('handleDelete', () => {
    it.each(['zh', 'en'] as const)('closes dialog and calls onSaved(null) on { deleted: true } with updated confirmation copy (%s)', async (lang) => {
      mocks.language.value = lang;
      mocks.deleteProject.mockResolvedValue({ deleted: true });
      const onClose = vi.fn();
      const onSaved = vi.fn();
      const t = lang === 'zh' ? zh : en;
      const copy = t.sidebarProject.settings;
      render(<><ProjectSettingsDialog projectId="project-1" open onClose={onClose} onSaved={onSaved} /><ConfirmPromptHost /></>);

      await screen.findByRole('dialog', { name: copy.title });
      fireEvent.click(screen.getByRole('button', { name: copy.deleteProject }));
      const confirm = await screen.findByRole('dialog', { name: t.confirmPrompts.deleteProject });
      expect(confirm.textContent).toContain(copy.deleteConfirm);
      fireEvent.click(within(confirm).getByRole('button', { name: t.common.delete }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(onSaved).toHaveBeenCalledWith(null);
    });

    it.each(['zh', 'en'] as const)('keeps dialog open and shows localized NOT_FOUND when deleteProject returns { deleted: false } (%s)', async (lang) => {
      mocks.language.value = lang;
      mocks.deleteProject.mockResolvedValue({ deleted: false });
      const onClose = vi.fn();
      const onSaved = vi.fn();
      const t = lang === 'zh' ? zh : en;
      const copy = t.sidebarProject.settings;
      render(<><ProjectSettingsDialog projectId="project-1" open onClose={onClose} onSaved={onSaved} /><ConfirmPromptHost /></>);

      await screen.findByRole('dialog', { name: copy.title });
      fireEvent.click(screen.getByRole('button', { name: copy.deleteProject }));
      const confirm = await screen.findByRole('dialog', { name: t.confirmPrompts.deleteProject });
      fireEvent.click(within(confirm).getByRole('button', { name: t.common.delete }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(copy.deleteErrors.NOT_FOUND);
      expect(onClose).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
    });

    it.each(['zh', 'en'] as const)('maps PROJECT_DELETE_RUNNING_TASK to localized guidance without raw code (%s)', async (lang) => {
      mocks.language.value = lang;
      mocks.deleteProject.mockRejectedValue(
        Object.assign(new Error('Project has running sessions'), { code: 'PROJECT_DELETE_RUNNING_TASK' }),
      );
      const onClose = vi.fn();
      const t = lang === 'zh' ? zh : en;
      const copy = t.sidebarProject.settings;
      render(<><ProjectSettingsDialog projectId="project-1" open onClose={onClose} /><ConfirmPromptHost /></>);

      await screen.findByRole('dialog', { name: copy.title });
      fireEvent.click(screen.getByRole('button', { name: copy.deleteProject }));
      const confirm = await screen.findByRole('dialog', { name: t.confirmPrompts.deleteProject });
      fireEvent.click(within(confirm).getByRole('button', { name: t.common.delete }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(copy.deleteErrors.PROJECT_DELETE_RUNNING_TASK);
      expect(alert.textContent).not.toContain('PROJECT_DELETE_RUNNING_TASK');
      expect(alert.textContent).not.toContain('Project has running sessions');
      expect(onClose).not.toHaveBeenCalled();
    });

    it.each(['zh', 'en'] as const)('never renders raw PROJECT_BOUNDARY_IMMUTABLE or session_ IDs on unexpected delete errors (%s)', async (lang) => {
      mocks.language.value = lang;
      mocks.deleteProject.mockRejectedValue(
        new Error('PROJECT_BOUNDARY_IMMUTABLE: session session_123 already has immutable conversation history'),
      );
      const onClose = vi.fn();
      const t = lang === 'zh' ? zh : en;
      const copy = t.sidebarProject.settings;
      render(<><ProjectSettingsDialog projectId="project-1" open onClose={onClose} /><ConfirmPromptHost /></>);

      await screen.findByRole('dialog', { name: copy.title });
      fireEvent.click(screen.getByRole('button', { name: copy.deleteProject }));
      const confirm = await screen.findByRole('dialog', { name: t.confirmPrompts.deleteProject });
      fireEvent.click(within(confirm).getByRole('button', { name: t.common.delete }));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(copy.deleteErrors.fallback);
      expect(alert.textContent).not.toContain('PROJECT_BOUNDARY_IMMUTABLE');
      expect(alert.textContent).not.toContain('session_123');
      expect(alert.textContent).not.toContain('session_');
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
