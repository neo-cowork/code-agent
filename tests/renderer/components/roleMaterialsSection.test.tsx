// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RoleDetailPage } from '../../../src/renderer/components/features/expert/RoleDetailPage';
import { RoleMaterialsSection } from '../../../src/renderer/components/features/expert/RoleMaterialsSection';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { RoleMaterial, RoleMaterialInput } from '../../../src/shared/contract/roleMaterials';

const { invokeDomain } = vi.hoisted(() => ({ invokeDomain: vi.fn() }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain, on: () => () => {} },
}));
vi.mock('../../../src/renderer/services/libraryClient', () => ({ listLibraryItems: async () => [] }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  useAppStore.setState({ language: 'zh' });
});

it('adds and deletes material from the role detail and resets the list when switching roles', async () => {
  useAppStore.setState({ language: 'en' });
  const storage = new Map<string, RoleMaterial[]>();
  invokeDomain.mockImplementation(async (_domain, action, payload) => {
    const roleId = payload?.roleId ?? '';
    const items = storage.get(roleId) ?? [];
    if (action === 'detail') {
      return { roleId, visual: { displayName: roleId }, history: [], memories: [], definition: null };
    }
    if (action === 'listMaterials') return items;
    if (action === 'addMaterial') {
      const { kind, title } = payload.material as RoleMaterialInput;
      const item = { id: String(items.length), kind, title };
      storage.set(roleId, [...items, item]);
      return item;
    }
    if (action === 'deleteMaterial') {
      storage.set(roleId, items.filter((item) => item.id !== payload.id));
      return true;
    }
    return [];
  });

  const view = render(<RoleDetailPage roleId="role-a" />);
  const add = await screen.findByRole('button', { name: 'Add material' });
  await waitFor(() => expect(add).toHaveProperty('disabled', false));
  fireEvent.click(add);
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Source' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Link' }), { target: { value: 'https://example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Source');
  fireEvent.click(add);
  fireEvent.click(screen.getByRole('button', { name: 'Text note' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Brief' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Text note' }), { target: { value: 'Read this.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Brief');
  fireEvent.click(add);
  fireEvent.click(screen.getByRole('button', { name: 'Local file' }));
  const fileInput = screen.getByLabelText<HTMLInputElement>('Local file');
  const saveFile = screen.getByRole('button', { name: 'Save' });
  expect(saveFile).toHaveProperty('disabled', true);
  const pick = vi.spyOn(fileInput, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'Choose file' }));
  expect(pick).toHaveBeenCalledTimes(1);
  pick.mockRestore();
  fireEvent.change(fileInput, {
    target: { files: [new File(['fixture'], 'fixture.md', { type: 'text/markdown' })] },
  });
  expect(saveFile).toHaveProperty('disabled', false);
  expect(screen.getByText('fixture.md')).toBeTruthy();
  fireEvent.click(saveFile);
  await screen.findByRole('button', { name: 'Delete fixture.md' });
  await screen.findByText('fixture.md');
  expect(invokeDomain).toHaveBeenCalledWith('domain:roles', 'addMaterial', {
    roleId: 'role-a', material: { kind: 'file', title: 'fixture.md', base64: 'Zml4dHVyZQ==' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Delete Source' }));
  await waitFor(() => expect(screen.queryByText('Source')).toBeNull());

  view.rerender(<RoleDetailPage roleId="role-b" />);
  await waitFor(() => expect(invokeDomain).toHaveBeenCalledWith('domain:roles', 'listMaterials', { roleId: 'role-b' }));
  expect(screen.queryByText('fixture.md')).toBeNull();
  expect(screen.queryByText('Brief')).toBeNull();
});

it.each([[undefined], [{ success: true, data: [] }], [[null]]])('reports malformed list data %j without crashing', async (data) => {
  useAppStore.setState({ language: 'en' });
  invokeDomain.mockResolvedValue(data);
  render(<RoleMaterialsSection roleId="role-a" />);
  expect((await screen.findByRole('alert')).textContent).toContain('Could not update materials');
});

it('keeps the item visible when the host declines deletion', async () => {
  useAppStore.setState({ language: 'en' });
  invokeDomain.mockResolvedValueOnce([{ id: '1', kind: 'text', title: 'Brief' }]).mockResolvedValueOnce(false);
  render(<RoleMaterialsSection roleId="role-a" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Brief' }));
  await screen.findByRole('alert');
  expect(screen.getByText('Brief')).toBeTruthy();
});
