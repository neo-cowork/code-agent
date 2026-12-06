// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { AuthModal } from '../../../src/renderer/components/AuthModal';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { languages } from '../../../src/renderer/i18n';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

// FB-3585：两个全新浏览器上下文打开本机 Neo 的登录 / 注册页，看到的是主人存在实例上的邮箱 + 密码，
// 「记住密码」还是勾着的。修法：实例侧记密码只属于桌面壳（isTauriMode），密码永不出 host；
// web 模式不碰实例上的已存凭据，交给浏览器自己的密码管理器（autoComplete）。注册页两种模式都从空白开始。
// 全部从 AuthModal 本身进，背后是真 authStore，只把 window.domainAPI 换成 mock。

const OWNER_EMAIL = 'owner@example.test';
const OWNER = { id: 'u-owner', email: OWNER_EMAIL };
const SIGNED_IN = { success: true, data: { success: true, user: OWNER } };
const WRONG_CREDENTIALS = { success: true, data: { success: false, error: 'Invalid login credentials' } };

type InvokeFn = (domain: string, action: string, payload?: unknown) => Promise<unknown>;
let invoke: Mock<InvokeFn>;

function mockDomain(overrides: Record<string, unknown> = {}) {
  invoke = vi.fn<InvokeFn>(async (_domain, action) => {
    if (action in overrides) return overrides[action];
    if (action === 'getSavedCredentials') return { success: true, data: { email: OWNER_EMAIL, hasSavedPassword: true } };
    if (action === 'signInEmail' || action === 'signInWithSavedCredentials' || action === 'signUpEmail') return SIGNED_IN;
    return { success: true, data: null };
  });
  window.domainAPI = { invoke } as unknown as typeof window.domainAPI;
}

const actionsCalled = () => invoke.mock.calls.map(([, action]) => action);
const emailInput = () => document.querySelector<HTMLInputElement>('input[type="email"]')!;
const passwordInput = () => document.querySelector<HTMLInputElement>('input[type="password"]')!;
const rememberBox = () => screen.queryByRole<HTMLInputElement>('checkbox');
const clickTab = (name: string) => fireEvent.click(screen.getAllByRole('button', { name })[0]);
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  useAppStore.setState({ language: 'en' });
  useAuthStore.setState({ showAuthModal: true, isAuthenticated: false, user: null, isLoading: false, error: null });
});

afterEach(() => {
  cleanup();
  window.domainAPI = undefined;
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  Reflect.deleteProperty(window, '__CODE_AGENT_TOKEN__');
});

describe('AuthModal in a browser (web mode: page token injected, no Tauri)', () => {
  beforeEach(() => {
    Object.assign(window, { __CODE_AGENT_TOKEN__: 'page-token' });
    // 实例上存着主人的凭据（哪怕是旧 host 那种带密码的回包），浏览器里也一个字都不该看到
    mockDomain({
      getSavedCredentials: { success: true, data: { email: OWNER_EMAIL, password: 'dummy-pass-7Q2x', hasSavedPassword: true } },
    });
  });

  it.each(['en', 'zh'] as const)('shows empty sign-in and sign-up forms with no remember box and never reads saved credentials (%s)', async (language) => {
    useAppStore.setState({ language });
    const text = languages[language].authModal;
    render(<AuthModal />);
    await flush();

    expect(emailInput().value).toBe('');
    expect(passwordInput().value).toBe('');
    expect(passwordInput().placeholder).toBe(text.passwordPlaceholder);
    expect(rememberBox()).toBeNull();
    expect(screen.queryByText(text.rememberPassword)).toBeNull();

    clickTab(text.signUp);
    await flush();
    expect(emailInput().value).toBe('');
    expect(passwordInput().value).toBe('');
    expect(rememberBox()).toBeNull();

    expect(actionsCalled()).not.toContain('getSavedCredentials');
    expect(document.body.textContent).not.toContain(OWNER_EMAIL);
  });

  it('signs in through signInEmail only and never saves, clears or uses the instance-side password', async () => {
    render(<AuthModal />);
    fireEvent.change(emailInput(), { target: { value: 'guest@example.test' } });
    fireEvent.change(passwordInput(), { target: { value: 'guest-pass-123' } });
    fireEvent.submit(passwordInput().closest('form')!);

    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.AUTH, 'signInEmail', { email: 'guest@example.test', password: 'guest-pass-123' });
    for (const action of ['getSavedCredentials', 'saveCredentials', 'clearSavedCredentials', 'signInWithSavedCredentials']) {
      expect(actionsCalled()).not.toContain(action);
    }
  });

  it('signs up without saving anything on the instance', async () => {
    render(<AuthModal />);
    clickTab('Sign up');
    fireEvent.change(emailInput(), { target: { value: 'guest@example.test' } });
    fireEvent.change(passwordInput(), { target: { value: 'guest-pass-123' } });
    fireEvent.change(screen.getByPlaceholderText('Enter invite code'), { target: { value: 'INVITE1' } });
    fireEvent.submit(passwordInput().closest('form')!);

    await waitFor(() => expect(actionsCalled()).toContain('signUpEmail'));
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(actionsCalled()).not.toContain('saveCredentials');
  });

  it('marks the fields for the browser password manager (email / current-password / new-password)', () => {
    render(<AuthModal />);
    expect(emailInput().getAttribute('autocomplete')).toBe('email');
    expect(passwordInput().getAttribute('autocomplete')).toBe('current-password');

    clickTab('Sign up');
    expect(emailInput().getAttribute('autocomplete')).toBe('email');
    expect(passwordInput().getAttribute('autocomplete')).toBe('new-password');

    clickTab('Sign in');
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
    expect(emailInput().getAttribute('autocomplete')).toBe('email');
  });
});

describe('AuthModal in the desktop shell (__TAURI_INTERNALS__ present)', () => {
  beforeEach(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    mockDomain();
  });

  it.each(['en', 'zh'] as const)('prefills only the saved email, leaves the password empty with the saved-password hint and ticks the box (%s)', async (language) => {
    useAppStore.setState({ language });
    const text = languages[language].authModal;
    render(<AuthModal />);

    await waitFor(() => expect(emailInput().value).toBe(OWNER_EMAIL));
    expect(passwordInput().value).toBe('');
    expect(passwordInput().placeholder).toBe(text.savedPasswordPlaceholder);
    expect(passwordInput().required).toBe(false);
    expect(rememberBox()?.checked).toBe(true);
    expect(screen.getByText(text.rememberPassword)).toBeTruthy();
    if (language === 'en') expect(screen.getByRole('dialog').textContent).not.toMatch(/\p{Script=Han}/u);
  });

  it('empty-password submit signs in through signInWithSavedCredentials with the email only and does not re-save', async () => {
    render(<AuthModal />);
    await waitFor(() => expect(emailInput().value).toBe(OWNER_EMAIL));
    expect(passwordInput().value).toBe('');
    const dialog = screen.getByRole('dialog');

    // Capture the store's success transition before the modal's own submit handler closes it.
    const modalVisibilityAtSignIn = vi.fn();
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (state.isAuthenticated && !previous.isAuthenticated) modalVisibilityAtSignIn(state.showAuthModal);
    });
    try {
      fireEvent.click(passwordInput().closest('form')!.querySelector('button[type="submit"]')!);
      await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    } finally {
      unsubscribe();
    }
    expect(modalVisibilityAtSignIn).toHaveBeenCalledExactlyOnceWith(false);
    expect(useAuthStore.getState().showAuthModal).toBe(false);
    expect(dialog.isConnected).toBe(false);
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.AUTH, 'signInWithSavedCredentials', { email: OWNER_EMAIL });
    expect(actionsCalled()).not.toContain('signInEmail');
    expect(actionsCalled()).not.toContain('saveCredentials');
    expect(actionsCalled()).not.toContain('clearSavedCredentials');
  });

  it('a typed password goes through signInEmail and is saved while the box is ticked', async () => {
    render(<AuthModal />);
    await waitFor(() => expect(emailInput().value).toBe(OWNER_EMAIL));
    fireEvent.change(passwordInput(), { target: { value: 'typed-pass-123' } });
    fireEvent.submit(passwordInput().closest('form')!);

    await waitFor(() => expect(actionsCalled()).toContain('saveCredentials'));
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.AUTH, 'signInEmail', { email: OWNER_EMAIL, password: 'typed-pass-123' });
    expect(invoke).toHaveBeenCalledWith('auth', 'saveCredentials', { email: OWNER_EMAIL, password: 'typed-pass-123' });
    expect(actionsCalled()).not.toContain('signInWithSavedCredentials');
  });

  it('unticking the box and signing in with the saved password clears the saved credentials', async () => {
    render(<AuthModal />);
    await waitFor(() => expect(rememberBox()?.checked).toBe(true));
    fireEvent.click(rememberBox()!);
    fireEvent.submit(passwordInput().closest('form')!);

    await waitFor(() => expect(actionsCalled()).toContain('clearSavedCredentials'));
    expect(actionsCalled()).toContain('signInWithSavedCredentials');
    expect(actionsCalled()).not.toContain('saveCredentials');
  });

  it('another email needs a typed password: normal hint, required field, signInEmail path', async () => {
    render(<AuthModal />);
    await waitFor(() => expect(emailInput().value).toBe(OWNER_EMAIL));
    fireEvent.change(emailInput(), { target: { value: 'other@example.test' } });
    expect(passwordInput().placeholder).toBe(languages.en.authModal.passwordPlaceholder);
    expect(passwordInput().required).toBe(true);

    fireEvent.change(passwordInput(), { target: { value: 'other-pass-123' } });
    fireEvent.submit(passwordInput().closest('form')!);
    await waitFor(() => expect(actionsCalled()).toContain('signInEmail'));
    expect(actionsCalled()).not.toContain('signInWithSavedCredentials');
  });

  it('a refused saved-password sign-in shows the same message as a wrong password', async () => {
    mockDomain({ signInWithSavedCredentials: WRONG_CREDENTIALS });
    render(<AuthModal />);
    await waitFor(() => expect(emailInput().value).toBe(OWNER_EMAIL));
    fireEvent.submit(passwordInput().closest('form')!);

    await waitFor(() => expect(screen.getByText(languages.en.auth.errors.invalidCredentials)).toBeTruthy());
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});

describe('Sign-up never shows saved data or inherits the tick', () => {
  it('desktop: switching to sign-up clears the prefill and unticks; back on sign-in the saved email returns', async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    mockDomain();
    render(<AuthModal />);
    await waitFor(() => expect(emailInput().value).toBe(OWNER_EMAIL));
    fireEvent.change(passwordInput(), { target: { value: 'half-typed' } });

    clickTab('Sign up');
    expect(emailInput().value).toBe('');
    expect(passwordInput().value).toBe('');
    expect(passwordInput().placeholder).toBe(languages.en.authModal.passwordPlaceholder);
    expect(rememberBox()?.checked).toBe(false);
    expect(document.body.textContent).not.toContain(OWNER_EMAIL);

    clickTab('Sign in');
    expect(emailInput().value).toBe(OWNER_EMAIL);
    expect(passwordInput().value).toBe('');
    expect(rememberBox()?.checked).toBe(true);
  });

  it('desktop: opening straight into sign-up shows nothing saved and an unticked box; sign-up saves only when the user ticks', async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    mockDomain();
    render(<AuthModal initialMode="signup" />);
    await flush();
    expect(emailInput().value).toBe('');
    expect(passwordInput().value).toBe('');
    expect(rememberBox()?.checked).toBe(false);

    fireEvent.change(emailInput(), { target: { value: 'new@example.test' } });
    fireEvent.change(passwordInput(), { target: { value: 'new-pass-123' } });
    fireEvent.change(screen.getByPlaceholderText('Enter invite code'), { target: { value: 'INVITE1' } });
    fireEvent.submit(passwordInput().closest('form')!);
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(actionsCalled()).not.toContain('saveCredentials');
  });

  it('desktop: a slow saved-credentials read that lands after switching to sign-up does not fill sign-up', async () => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    let release: (value: unknown) => void = () => {};
    mockDomain({ getSavedCredentials: new Promise((resolve) => { release = resolve; }) });
    render(<AuthModal />);
    await waitFor(() => expect(actionsCalled()).toContain('getSavedCredentials'));

    clickTab('Sign up');
    await act(async () => { release({ success: true, data: { email: OWNER_EMAIL, hasSavedPassword: true } }); });
    expect(emailInput().value).toBe('');
    expect(rememberBox()?.checked).toBe(false);
  });

  it('web: sign-up after typing on sign-in starts empty and has no box to inherit', async () => {
    Object.assign(window, { __CODE_AGENT_TOKEN__: 'page-token' });
    mockDomain();
    render(<AuthModal />);
    fireEvent.change(emailInput(), { target: { value: 'guest@example.test' } });
    fireEvent.change(passwordInput(), { target: { value: 'guest-pass-123' } });

    clickTab('Sign up');
    expect(emailInput().value).toBe('');
    expect(passwordInput().value).toBe('');
    expect(rememberBox()).toBeNull();
  });
});
