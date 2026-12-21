// @vitest-environment jsdom
import { tmpdir } from 'node:os';
import { toast } from '../../../src/renderer/hooks/useToast';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open } from '@tauri-apps/plugin-dialog';
import { ProjectSpacePage } from '../../../src/renderer/components/features/projectSpace/ProjectSpacePage';
import { projectSpaceEn, projectSpaceZh } from '../../../src/renderer/i18n/projectSpace';
import { useAppStore } from '../../../src/renderer/stores/appStore';

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

const initialLanguage = useAppStore.getState().language;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  useAppStore.setState({ language: initialLanguage });
});

const locales = [
  { language: 'zh', copy: projectSpaceZh.projectSpace },
  { language: 'en', copy: projectSpaceEn.projectSpace },
] as const;

describe.each(locales)('New Space work folder ($language)', ({ language, copy }) => {
  async function openCreateModal() {
    useAppStore.setState({ language });
    await act(async () => {
      render(<ProjectSpacePage onClose={() => {}} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: copy.createSpace }));
    });
    return screen.getByRole<HTMLInputElement>('textbox', { name: copy.sourceDirectory });
  }

  function mockSpaceCreation(existingPath: string) {
    const invoke = vi.fn(async (_domain: string, action: string, input: { workspacePath?: string }) => {
      if (action === 'get') return { success: true, data: { state: 'trusted' } };
      if (action !== 'createSpace') return { success: true, data: [] };
      if (input.workspacePath !== existingPath) {
        return { success: false, error: { code: 'PROJECT_SPACE_FOLDER_MISSING', message: 'Missing folder' } };
      }
      return { success: true, data: { id: 'weekly', ...input } };
    });
    vi.stubGlobal('codeAgentDomainAPI', { invoke });
    return invoke;
  }

  async function submit() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: copy.createSubmit }));
    });
  }

  it('on Web preserves the form, clears the inline error on edit and closes after retry', async () => {
    const existing = tmpdir();
    const invoke = mockSpaceCreation(existing);
    const toastError = vi.spyOn(toast, 'error');
    const field = await openCreateModal();
    const name = screen.getByTestId<HTMLInputElement>('project-space-create-name');
    const description = screen.getByTestId<HTMLInputElement>('project-space-create-description');
    const missing = '/tmp/does-not-exist';
    fireEvent.change(name, { target: { value: 'Weekly report' } });
    fireEvent.change(description, { target: { value: 'Team news' } });
    fireEvent.change(field, { target: { value: missing } });
    await submit();

    const alert = screen.getByTestId('project-space-create-workspace-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toBe(copy.folderMissing.replace('{path}', missing));
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(toastError).not.toHaveBeenCalled();
    const modal = screen.getByTestId('project-space-create-modal');
    expect([name, description, field].every(input => modal.contains(input))).toBe(true);
    expect([name.value, description.value, field.value]).toEqual(['Weekly report', 'Team news', missing]);

    fireEvent.change(field, { target: { value: existing } });
    expect(screen.queryByTestId('project-space-create-workspace-error')).toBeNull();
    await submit();
    expect(invoke).toHaveBeenCalledWith(expect.anything(), 'createSpace', {
      name: 'Weekly report', description: 'Team news', workspacePath: existing,
    });
    expect(screen.queryByTestId('project-space-create-modal')).toBeNull();
  });

  it('in Tauri creates a space with the selected existing directory', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    const existing = tmpdir();
    const invoke = mockSpaceCreation(existing);
    vi.mocked(open).mockResolvedValueOnce(existing);
    const field = await openCreateModal();
    fireEvent.change(screen.getByTestId('project-space-create-name'), { target: { value: 'Weekly report' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: copy.chooseDirectory }));
    });
    expect(field.value).toBe(existing);
    await submit();
    expect(invoke).toHaveBeenCalledWith(expect.anything(), 'createSpace', {
      name: 'Weekly report', workspacePath: existing,
    });
    expect(screen.queryByTestId('project-space-create-workspace-error')).toBeNull();
    expect(screen.queryByTestId('project-space-create-modal')).toBeNull();
  });

  it('on Web hides the native chooser and keeps the accessible hint after typing', async () => {
    expect('__TAURI_INTERNALS__' in window).toBe(false);
    const field = await openCreateModal();
    expect(screen.queryByRole('button', { name: copy.chooseDirectory })).toBeNull();
    const hint = screen.getByText(copy.webDirectoryHint);
    expect(hint.id).toBeTruthy();
    expect(field.getAttribute('aria-describedby')).toBe(hint.id);

    fireEvent.change(field, { target: { value: '/tmp/weekly-report' } });
    expect(field.value).toBe('/tmp/weekly-report');
    expect(screen.getByText(copy.webDirectoryHint)).toBe(hint);
    expect(open).not.toHaveBeenCalled();
  });

  it('in Tauri selects a directory and preserves the field on cancellation', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.mocked(open).mockResolvedValueOnce('/tmp/weekly-report').mockResolvedValueOnce(null);

    const field = await openCreateModal();
    const chooser = screen.getByRole('button', { name: copy.chooseDirectory });
    expect(screen.queryByText(copy.webDirectoryHint)).toBeNull();

    await act(async () => {
      fireEvent.click(chooser);
    });
    expect(open).toHaveBeenNthCalledWith(1, { directory: true, multiple: false, title: copy.chooseDirectory });
    expect(field.value).toBe('/tmp/weekly-report');

    fireEvent.change(field, { target: { value: '/tmp/prefilled' } });
    await act(async () => {
      fireEvent.click(chooser);
    });
    expect(open).toHaveBeenNthCalledWith(2, { directory: true, multiple: false, title: copy.chooseDirectory });
    expect(field.value).toBe('/tmp/prefilled');
  });
});
