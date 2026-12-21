// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthModal } from '../../../src/renderer/components/AuthModal';
import { languages } from '../../../src/renderer/i18n';
import ipcService from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { DEFAULT_PROVIDER } from '../../../src/shared/constants';
import * as setup from '../../../src/renderer/utils/ensureModelConfigured';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(['zh', 'en'] as const)('skip sign-in (%s)', (language) => {
  const { sidebar, authModal } = languages[language];

  function open(mode: 'signin' | 'signup') {
    useAppStore.setState({ language, showSettings: false, settingsInitialTab: undefined });
    useAuthStore.setState({
      showAuthModal: true, signInSkipped: false, isAuthenticated: false, user: null, isLoading: false, error: null,
    });
    render(<AuthModal initialMode={mode} />);
    if (mode === 'signup') expect(screen.getByText(authModal.inviteCode)).toBeTruthy();
    if (language === 'en') expect(screen.getByRole('dialog').textContent).not.toMatch(/\p{Script=Han}/u);
  }

  it.each(['signin', 'signup'] as const)('explains desktop setup before leaving web %s on chat', (mode) => {
    vi.stubGlobal('__CODE_AGENT_TOKEN__', 'page-token');
    const ensure = vi.spyOn(setup, 'ensureModelConfigured');
    open(mode);
    const note = screen.getByText(sidebar.skipSignInWebNote);
    const skip = screen.getByRole('button', { name: sidebar.skipSignInWeb });
    expect(note.compareDocumentPosition(skip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(sidebar.skipSignInSetup)).toBeNull();
    fireEvent.click(skip);
    expect(useAuthStore.getState()).toMatchObject({ signInSkipped: true, showAuthModal: false });
    expect(ensure).not.toHaveBeenCalled();
    expect(useAppStore.getState()).toMatchObject({ showSettings: false, settingsInitialTab: undefined });
  });

  it.each(['signin', 'signup'] as const)('opens model settings from desktop %s even with a configured model', async (mode) => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue({
      models: { default: DEFAULT_PROVIDER, providers: { [DEFAULT_PROVIDER]: { enabled: true, apiKeyConfigured: true } } },
    });
    open(mode);
    expect(screen.queryByText(sidebar.skipSignInWebNote)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: sidebar.skipSignInSetup }));
    expect(useAuthStore.getState()).toMatchObject({ signInSkipped: true, showAuthModal: false });
    await waitFor(() => expect(useAppStore.getState()).toMatchObject({ showSettings: true, settingsInitialTab: 'model' }));
  });
});
