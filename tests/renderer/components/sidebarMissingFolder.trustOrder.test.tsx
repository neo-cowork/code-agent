// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { SidebarMissingFolder } from '../../../src/renderer/components/features/sidebar/SidebarMissingFolder';
import { languages } from '../../../src/renderer/i18n';
import { DomainInvokeError } from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const { open, invokeDomain } = vi.hoisted(() => ({ open: vi.fn(), invokeDomain: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open }));
vi.mock('../../../src/renderer/services/ipcService', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/renderer/services/ipcService')>(),
  default: { invokeDomain },
}));

const { FOLDER_TRUST, PROJECT, WORKSPACE } = IPC_DOMAINS;
const picked = '/picked';
const canonical = '/canonical';
const restored = '/restored';
const projectId = 'missing';
const onRestore = vi.fn();
const { folderTrust, sidebarProject } = languages.en;
const get = [FOLDER_TRUST, 'get', { workingDirectory: picked }];
const decision = (state: string) => [FOLDER_TRUST, 'set', {
  workingDirectory: canonical, state, decidedBy: 'sidebar-project',
}];
const restore = (path: string) => [
  [PROJECT, 'detail', { projectId }],
  [PROJECT, 'addSource', { projectId, revision: 1, path }],
  [PROJECT, 'updateProject', {
    projectId, revision: 1, name: 'Project', sources: [{ path, role: 'primary', access: 'read_write' }],
  }],
];
const switchDirectory = [WORKSPACE, 'setCurrent', { dir: restored }];

beforeEach(() => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  useAppStore.setState({ language: 'en' });
  open.mockResolvedValue(picked);
  invokeDomain.mockImplementation(async (_domain, action, payload) => {
    switch (action) {
      case 'get': return {
        state: 'untrusted', displayPath: picked, canonicalRealpath: canonical,
        dangerousItems: [], blockedItems: [], identityChanged: false,
      };
      case 'set': return { state: payload.state };
      case 'detail': return {
        project: { name: 'Project', sourceRevision: 1 },
        sources: [{ id: 'old', role: 'primary', trustFailureKind: 'source_missing' }],
      };
      case 'addSource': throw new DomainInvokeError('PROJECT_ERROR', 'ENOENT: missing primary');
      case 'updateProject': return { sources: [{ role: 'primary', path: restored }] };
      case 'setCurrent': return payload.dir;
      default: throw new Error(action);
    }
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

async function choose() {
  const { container } = render(<SidebarMissingFolder projectId={projectId} onRestore={onRestore} />);
  await click(sidebarProject.chooseFolderAgain);
  expect(open).toHaveBeenCalledWith({ directory: true, multiple: false, title: sidebarProject.chooseFolderAgain });
  return container;
}

function checkCalls(expected: unknown[][]) {
  console.info('IPC', JSON.stringify(invokeDomain.mock.calls));
  expect(invokeDomain.mock.calls).toEqual(expected);
  if (!expected.includes(switchDirectory)) expect(onRestore).not.toHaveBeenCalled();
}

it('untrusted pick shows trust dialog without switching', async () => {
  const header = await choose();
  expect(screen.getByText(folderTrust.title)).toBeTruthy();
  expect(header.contains(screen.getByText(folderTrust.title))).toBe(false);
  checkCalls([get]);
});

it('decline records blocked without replacing or switching', async () => {
  await choose();
  await click(folderTrust.block);
  checkCalls([get, decision('blocked')]);
});

it('open settings dismisses trust without replacing or switching', async () => {
  await choose();
  await click(folderTrust.openSettings);
  expect(screen.queryByText(folderTrust.title)).toBeNull();
  checkCalls([get]);
});

it('picker cancelled sends no IPC', async () => {
  open.mockResolvedValueOnce(null);
  await choose();
  checkCalls([]);
});

it('trust get throws without switching', async () => {
  invokeDomain.mockRejectedValueOnce(new Error('get failed'));
  await choose();
  checkCalls([get]);
});

it('unknown trust state does not switch', async () => {
  invokeDomain.mockResolvedValueOnce({ state: 'unknown' });
  await choose();
  checkCalls([get]);
});

it('restore throws without switching', async () => {
  invokeDomain.mockResolvedValueOnce({ state: 'trusted' }).mockRejectedValueOnce(new Error('detail failed'));
  await choose();
  checkCalls([get, [PROJECT, 'detail', { projectId }]]);
});

it('trusted pick restores before switching to the returned primary', async () => {
  invokeDomain.mockResolvedValueOnce({ state: 'trusted' });
  await choose();
  checkCalls([get, ...restore(picked), switchDirectory]);
  expect(onRestore).toHaveBeenCalledWith(restored);
});

it('confirm trust sets trusted then restores before switching', async () => {
  await choose();
  await click(folderTrust.trust);
  checkCalls([get, decision('trusted'), ...restore(canonical), switchDirectory]);
  expect(onRestore).toHaveBeenCalledWith(restored);
});
