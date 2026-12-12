// @vitest-environment jsdom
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
