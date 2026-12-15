// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuthModal } from '../../../src/renderer/components/AuthModal';
import { PasswordResetModal } from '../../../src/renderer/components/PasswordResetModal';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { languages } from '../../../src/renderer/i18n';

// N-FIX-EN-UI-AUTH-MODALS-HARDCODED-ZH：账号弹窗链路的英文 UI 守卫。
// 1) AuthModal.tsx / PasswordResetModal.tsx 的源码剥注释后不得再出现裸 CJK
//    （标识符不可能含 CJK，剩下的 CJK 只可能是字符串字面量或 JSX 文本）；
// 2) 两个弹窗的每个视图（登录 / 注册 / 找回密码 / 重置链接已发送 / 设置新密码表单 /
//    密码更新成功）在 en 下渲染无 CJK，zh 下渲染结果逐字等于改动前的中文文案。

const here = dirname(fileURLToPath(import.meta.url));
const authModalPath = resolve(here, '../../../src/renderer/components/AuthModal.tsx');
const passwordResetModalPath = resolve(here, '../../../src/renderer/components/PasswordResetModal.tsx');

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
}

// Han 统一表意文字 + CJK 标点/全角形式：组件代码里任何位置都不该出现。
const cjkPattern = /[一-鿿、。：「」『』！？＄％＾＋－＝＼｜～（）［］｛｝＂＇；＜＞＠＆＊]/;

function cjkLines(stripped: string): Array<{ no: number; line: string }> {
  return stripped
    .split('\n')
    .map((line, index) => ({ no: index + 1, line: line.trim() }))
    .filter(({ line }) => cjkPattern.test(line));
}

describe('auth modals CJK literal guard (N-FIX-EN-UI-AUTH-MODALS-HARDCODED-ZH)', () => {
  it('AuthModal.tsx keeps no CJK outside comments', () => {
    const offenders = cjkLines(stripComments(readFileSync(authModalPath, 'utf8')));
    expect(
      offenders,
      '裸 CJK 回流到 AuthModal.tsx：用户可见文案请进 src/renderer/i18n/authModal.ts（zh/en 同文件维护）',
    ).toEqual([]);
  });

  it('PasswordResetModal.tsx keeps no CJK outside comments', () => {
    const offenders = cjkLines(stripComments(readFileSync(passwordResetModalPath, 'utf8')));
    expect(
      offenders,
      '裸 CJK 回流到 PasswordResetModal.tsx：用户可见文案请进 src/renderer/i18n/auth.ts 的 auth.passwordReset 组（zh/en 同文件维护）',
    ).toEqual([]);
  });
});

beforeEach(() => {
  useAppStore.setState({ language: 'zh' });
  useAuthStore.setState({
    showAuthModal: true,
    showPasswordResetModal: false,
    isAuthenticated: false,
    isLoading: false,
    error: null,
    user: null,
    updatePassword: useAuthStore.getInitialState().updatePassword,
  });
  window.domainAPI = {
    invoke: vi.fn(async (_domain: string, action: string) => {
      if (action === 'getSavedCredentials') return { success: true, data: null };
      if (action === 'signInEmail') {
        return { success: true, data: { success: false, error: 'Invalid login credentials' } };
      }
      return { success: true, data: { success: true } };
    }),
  } as typeof window.domainAPI;
});

afterEach(() => {
  cleanup();
  window.domainAPI = undefined;
});

const han = /\p{Script=Han}/u;
function expectNoCjk(dialog: HTMLElement): void {
  expect(dialog.textContent, 'English UI must not show Chinese characters').not.toMatch(han);
}

// Chinese UI must not show English sentences or internal error codes (ignore email addresses).
const englishSentenceOrCode = /\b(?:[A-Za-z]{2,}\s+[A-Za-z]{2,}|AUTH_[A-Z_]+)\b/;
function expectNoEnglishSentence(dialog: HTMLElement): void {
  const withoutEmails = (dialog.textContent ?? '').replace(/\S+@\S+\.\S+/g, '');
  expect(withoutEmails, 'Chinese UI must not show English sentences or internal codes').not.toMatch(englishSentenceOrCode);
}

describe('AuthModal every-view language coverage', () => {
  // FB-3585 起「记住密码」只在桌面壳出现：逐视图语言覆盖放在桌面壳里跑（web 模式见 authModal.savedCredentials.test.tsx）
  beforeEach(() => { Object.assign(window, { __TAURI_INTERNALS__: {} }); });
  afterEach(() => { Reflect.deleteProperty(window, '__TAURI_INTERNALS__'); });

  it.each(['en', 'zh'] as const)('renders sign-in / sign-up / forgot-password / forgot-password-sent in %s', async (language) => {
    useAppStore.setState({ language });
    const en = language === 'en';
    const text = languages[language].authModal;
    render(<AuthModal />);

    // View 1: sign-in
    expect(screen.getByRole('dialog', { name: en ? 'Sign in' : '登录' })).toBeTruthy();
    expect(screen.getByPlaceholderText(en ? text.passwordPlaceholder : '至少6位')).toBeTruthy();
    expect(screen.getByText(en ? text.email : '邮箱')).toBeTruthy();
    expect(screen.getByText(en ? text.password : '密码')).toBeTruthy();
    expect(screen.getByText(en ? text.rememberPassword : '记住密码')).toBeTruthy();
    expect(screen.getByText(en ? text.forgotPassword : '忘记密码？')).toBeTruthy();
    expect(screen.getByText(languages[language].sidebar.skipSignInSetup)).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));

    // View 2: sign-up (invite code field + hint)
    fireEvent.click(screen.getAllByRole('button', { name: en ? 'Sign up' : '注册' })[0]);
    expect(screen.getByText(en ? text.inviteCode : '邀请码')).toBeTruthy();
    expect(screen.getByText(en ? text.inviteHint : '需要邀请码才能注册，请联系管理员获取')).toBeTruthy();
    expect(screen.getByPlaceholderText(en ? text.invitePlaceholder : '输入邀请码')).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));

    // View 3: forgot-password (reset form)
    fireEvent.click(screen.getAllByRole('button', { name: en ? 'Sign in' : '登录' })[0]);
    fireEvent.click(screen.getByRole('button', { name: en ? 'Forgot password?' : '忘记密码？' }));
    expect(screen.getByRole('dialog', { name: en ? 'Reset password' : '找回密码' })).toBeTruthy();
    expect(screen.getByText(en ? text.backToSignIn : '返回登录')).toBeTruthy();
    expect(screen.getByText(en ? text.resetInstructions : '输入您的注册邮箱，我们将向您发送密码重置验证码。')).toBeTruthy();
    expect(screen.getByRole('button', { name: en ? 'Send code' : '发送验证码' })).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));
    else expectNoEnglishSentence(screen.getByRole('dialog'));

    // View 4: forgot-password-sent (code + new password form, driven through the real store resetPassword)
    fireEvent.change(screen.getByPlaceholderText('your@email.com'), { target: { value: 'reader@example.test' } });
    fireEvent.submit(screen.getByRole('button', { name: en ? 'Send code' : '发送验证码' }).closest('form')!);
    await waitFor(() => expect(screen.getByText(en ? 'Verification code sent' : '验证码已发送')).toBeTruthy());
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(en ? 'Code sent to' : '验证码已发送至');
    expect(dialog.textContent).toContain('reader@example.test');
    expect(dialog.textContent).toContain(en
      ? 'Enter the code from the email and choose a new password'
      : '请输入邮件中的验证码并设置新密码');
    expect(screen.getByRole('button', { name: en ? 'Resend code' : '重新发送验证码' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: en ? 'Back to sign in' : '返回登录' }).length).toBeGreaterThan(0);
    if (en) expectNoCjk(dialog);
    else expectNoEnglishSentence(dialog);
  });

  it.each(['en', 'zh'] as const)('handles wrong-code error, resend, and verify-ok/update-fail retry in %s', async (language) => {
    useAppStore.setState({ language });
    const en = language === 'en';
    const text = languages[language].authModal;
    const resetCopy = languages[language].auth.passwordReset;
    const errCopy = languages[language].auth.errors;

    let verifyCount = 0;
    let updateCount = 0;
    let resetCount = 0;
    const invoke = vi.fn(async (_domain: string, action: string, payload?: Record<string, unknown>) => {
      if (action === 'getSavedCredentials') return { success: true, data: null };
      if (action === 'resetPassword') {
        resetCount += 1;
        return { success: true, data: { success: true } };
      }
      if (action === 'verifyResetCode') {
        verifyCount += 1;
        if (payload?.code === '000000') {
          return { success: true, data: { success: false, error: 'AUTH_RESET_CODE_INVALID' } };
        }
        return { success: true, data: { success: true, user: { id: 'u-reset', email: 'reader@example.test' } } };
      }
      if (action === 'updatePassword') {
        updateCount += 1;
        if (updateCount === 1) {
          return { success: true, data: { success: false, error: 'Password is too weak' } };
        }
        if (updateCount === 2) {
          return { success: true, data: { success: false, error: 'Unexpected policy rejection from provider' } };
        }
        return { success: true, data: { success: true } };
      }
      return { success: true, data: { success: true } };
    });
    window.domainAPI = { invoke } as unknown as typeof window.domainAPI;

    render(<AuthModal />);
    fireEvent.click(screen.getByRole('button', { name: text.forgotPassword }));
    fireEvent.change(screen.getByPlaceholderText(text.emailPlaceholder), { target: { value: 'reader@example.test' } });
    fireEvent.submit(screen.getByRole('button', { name: text.sendResetLink }).closest('form')!);
    await waitFor(() => expect(screen.getByPlaceholderText(text.verificationCodePlaceholder)).toBeTruthy());
    expect(resetCount).toBe(1);

    const codeInput = screen.getByPlaceholderText(text.verificationCodePlaceholder) as HTMLInputElement;
    expect(codeInput.inputMode).toBe('numeric');
    expect(codeInput.autocomplete).toBe('one-time-code');
    const newPwInput = screen.getByPlaceholderText(resetCopy.newPasswordPlaceholder);
    const confirmPwInput = screen.getByPlaceholderText(resetCopy.confirmPasswordPlaceholder);

    // Spaces and non-digits stripped
    fireEvent.change(codeInput, { target: { value: '00 0-0a00' } });
    expect(codeInput.value).toBe('000000');

    // Client checks reuse auth.passwordReset mismatch / too-short copy without calling IPC
    fireEvent.change(newPwInput, { target: { value: 'NeoTest-1' } });
    fireEvent.change(confirmPwInput, { target: { value: 'NeoTest-2' } });
    fireEvent.submit(screen.getByRole('button', { name: text.resetPasswordSubmit }).closest('form')!);
    expect(screen.getByText(resetCopy.mismatchError)).toBeTruthy();
    expect(verifyCount).toBe(0);
    fireEvent.change(newPwInput, { target: { value: '12345' } });
    fireEvent.change(confirmPwInput, { target: { value: '12345' } });
    fireEvent.submit(screen.getByRole('button', { name: text.resetPasswordSubmit }).closest('form')!);
    expect(screen.getByText(resetCopy.tooShortError)).toBeTruthy();
    expect(verifyCount).toBe(0);

    // Wrong code → mapped error + Resend button right there
    fireEvent.change(newPwInput, { target: { value: 'NeoTest-2026x' } });
    fireEvent.change(confirmPwInput, { target: { value: 'NeoTest-2026x' } });
    fireEvent.submit(screen.getByRole('button', { name: text.resetPasswordSubmit }).closest('form')!);
    await waitFor(() => expect(screen.getByText(errCopy.resetCodeInvalid)).toBeTruthy());
    expect(screen.getByRole('dialog').textContent).not.toContain('AUTH_RESET_CODE_INVALID');
    expect(screen.getByRole('button', { name: text.resendCode })).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));
    else expectNoEnglishSentence(screen.getByRole('dialog'));

    // Click Resend → calls resetPassword route a second time and shows new-code-sent notice
    fireEvent.click(screen.getByRole('button', { name: text.resendCode }));
    await waitFor(() => expect(screen.getByText(text.codeResent)).toBeTruthy());
    expect(resetCount).toBe(2);
    if (en) expectNoCjk(screen.getByRole('dialog'));
    else expectNoEnglishSentence(screen.getByRole('dialog'));

    // Correct code + updatePassword fails with English provider error → localized reason, no raw provider text, code stays accepted
    fireEvent.change(codeInput, { target: { value: '123456' } });
    fireEvent.submit(screen.getByRole('button', { name: text.resetPasswordSubmit }).closest('form')!);
    await waitFor(() => expect(screen.getByText(errCopy.passwordTooWeak)).toBeTruthy());
    expect(screen.getByRole('dialog').textContent).not.toContain('Password is too weak');
    expect(verifyCount).toBe(2);
    expect(updateCount).toBe(1);
    expect(codeInput.disabled).toBe(true);
    if (en) expectNoCjk(screen.getByRole('dialog'));
    else expectNoEnglishSentence(screen.getByRole('dialog'));

    // Second update failure with unmapped English provider error → localized fallback, still no raw provider text, verify NOT re-called
    fireEvent.change(newPwInput, { target: { value: 'NeoTest-2026y' } });
    fireEvent.change(confirmPwInput, { target: { value: 'NeoTest-2026y' } });
    fireEvent.submit(screen.getByRole('button', { name: text.resetPasswordSubmit }).closest('form')!);
    await waitFor(() => expect(screen.getByText(errCopy.updatePasswordFailed)).toBeTruthy());
    expect(screen.getByRole('dialog').textContent).not.toContain('Unexpected policy rejection from provider');
    expect(verifyCount).toBe(2);
    expect(updateCount).toBe(2);
    expect(codeInput.disabled).toBe(true);
    if (en) expectNoCjk(screen.getByRole('dialog'));
    else expectNoEnglishSentence(screen.getByRole('dialog'));

    // Resubmit → calls ONLY updatePassword (verifyResetCode NOT called again), shows success view, Done closes
    fireEvent.change(newPwInput, { target: { value: 'NeoTest-2026z' } });
    fireEvent.change(confirmPwInput, { target: { value: 'NeoTest-2026z' } });
    fireEvent.submit(screen.getByRole('button', { name: text.resetPasswordSubmit }).closest('form')!);
    await waitFor(() => expect(screen.getByText(resetCopy.successTitle)).toBeTruthy());
    expect(verifyCount).toBe(2);
    expect(updateCount).toBe(3);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().showAuthModal).toBe(true);
    if (en) expectNoCjk(screen.getByRole('dialog'));
    else expectNoEnglishSentence(screen.getByRole('dialog'));

    fireEvent.click(screen.getByRole('button', { name: resetCopy.done }));
    expect(useAuthStore.getState().showAuthModal).toBe(false);
  });

  it.each(['en', 'zh'] as const)('shows the localised formatAuthErrorMessage prompt for wrong credentials in %s', async (language) => {
    useAppStore.setState({ language });
    const en = language === 'en';
    render(<AuthModal />);
    const { act } = await import('@testing-library/react');
    await act(async () => {
      expect(await useAuthStore.getState().signInWithEmail('reader@example.test', 'not-a-secret')).toBe(false);
    });
    expect(screen.getByText(en
      ? 'Incorrect email or password. Please check and try again.'
      : '邮箱或密码不正确，请检查后重试。')).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));
  });
});

describe('PasswordResetModal every-view language coverage', () => {
  it.each(['en', 'zh'] as const)('renders the new-password form, inline errors and strength labels in %s', async (language) => {
    useAppStore.setState({ language });
    const en = language === 'en';
    const text = languages[language].auth.passwordReset;
    useAuthStore.setState({ showPasswordResetModal: true });
    render(<PasswordResetModal />);

    // New-password form
    expect(screen.getByRole('dialog', { name: en ? 'Set new password' : '设置新密码' })).toBeTruthy();
    expect(screen.getByText(en ? text.infoBanner : '请设置您的新密码')).toBeTruthy();
    expect(screen.getByText(en ? text.newPassword : '新密码')).toBeTruthy();
    expect(screen.getByText(en ? text.confirmPassword : '确认密码')).toBeTruthy();
    expect(screen.getByPlaceholderText(en ? text.newPasswordPlaceholder : '至少6位')).toBeTruthy();
    expect(screen.getByPlaceholderText(en ? text.confirmPasswordPlaceholder : '再次输入密码')).toBeTruthy();
    expect(screen.getByRole('button', { name: en ? 'Confirm' : '确认修改' })).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));

    // Strength labels (too short / weak / medium / strong)
    const newPassword = screen.getByPlaceholderText(en ? text.newPasswordPlaceholder : '至少6位');
    fireEvent.change(newPassword, { target: { value: '12345' } });
    expect(screen.getByText(en ? 'Password too short' : '密码太短')).toBeTruthy();
    fireEvent.change(newPassword, { target: { value: '1234567' } });
    expect(screen.getByText(en ? 'Password strength: weak' : '密码强度：弱')).toBeTruthy();
    fireEvent.change(newPassword, { target: { value: '1234567890' } });
    expect(screen.getByText(en ? 'Password strength: medium' : '密码强度：中')).toBeTruthy();
    fireEvent.change(newPassword, { target: { value: 'Abcdef1230' } });
    expect(screen.getByText(en ? 'Password strength: strong' : '密码强度：强')).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));

    // Inline error: mismatched passwords, through the real store setError
    fireEvent.change(newPassword, { target: { value: 'abcdef1' } });
    fireEvent.change(screen.getByPlaceholderText(en ? text.confirmPasswordPlaceholder : '再次输入密码'), { target: { value: 'abcdef2' } });
    fireEvent.submit(screen.getByRole('button', { name: en ? 'Confirm' : '确认修改' }).closest('form')!);
    expect(screen.getByText(en ? 'The two passwords do not match' : '两次输入的密码不一致')).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));

    // Inline error: too short (submit event reaches the handler despite the disabled button)
    const form = screen.getByRole('button', { name: en ? 'Confirm' : '确认修改' }).closest('form')!;
    fireEvent.change(screen.getByPlaceholderText(en ? text.newPasswordPlaceholder : '至少6位'), { target: { value: '12345' } });
    fireEvent.change(screen.getByPlaceholderText(en ? text.confirmPasswordPlaceholder : '再次输入密码'), { target: { value: '12345' } });
    fireEvent.submit(form);
    expect(screen.getByText(en ? 'Password must be at least 6 characters' : '密码长度至少为6位')).toBeTruthy();
    if (en) expectNoCjk(screen.getByRole('dialog'));
  });

  it.each(['en', 'zh'] as const)('renders the password-updated success panel in %s', async (language) => {
    useAppStore.setState({ language });
    const en = language === 'en';
    const text = languages[language].auth.passwordReset;
    // updatePassword 的真实实现成功后会关掉弹窗（showPasswordResetModal: false），
    // 成功面板因此只在弹窗仍开时可见——这里只替换动作取 true，其余走真实 store。
    useAuthStore.setState({ showPasswordResetModal: true, updatePassword: vi.fn(async () => true) });
    render(<PasswordResetModal />);
    fireEvent.change(screen.getByPlaceholderText(en ? text.newPasswordPlaceholder : '至少6位'), { target: { value: 'Newpass123' } });
    fireEvent.change(screen.getByPlaceholderText(en ? text.confirmPasswordPlaceholder : '再次输入密码'), { target: { value: 'Newpass123' } });
    fireEvent.submit(screen.getByRole('button', { name: en ? 'Confirm' : '确认修改' }).closest('form')!);
    await waitFor(() => expect(screen.getByText(en ? 'Password updated' : '密码已更新')).toBeTruthy());
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(en
      ? 'Your password has been reset. You can now sign in with your new password.'
      : '您的密码已成功重置，现在可以使用新密码登录了。');
    expect(screen.getByRole('button', { name: en ? 'Done' : '完成' })).toBeTruthy();
    if (en) expectNoCjk(dialog);
  });

  it.each(['en', 'zh'] as const)('shows the localised store fallback when the password update fails in %s', async (language) => {
    useAppStore.setState({ language });
    const en = language === 'en';
    const text = languages[language].auth.passwordReset;
    // 无 error 的失败结果 → getResultErrorMessage 走 updatePasswordFailed 兜底文案。
    window.domainAPI = {
      invoke: vi.fn(async (_domain: string, action: string) => {
        if (action === 'updatePassword') return { success: true, data: { success: false } };
        return { success: true, data: { success: true } };
      }),
    } as typeof window.domainAPI;
    useAuthStore.setState({ showPasswordResetModal: true });
    render(<PasswordResetModal />);
    fireEvent.change(screen.getByPlaceholderText(en ? text.newPasswordPlaceholder : '至少6位'), { target: { value: 'Newpass123' } });
    fireEvent.change(screen.getByPlaceholderText(en ? text.confirmPasswordPlaceholder : '再次输入密码'), { target: { value: 'Newpass123' } });
    fireEvent.submit(screen.getByRole('button', { name: en ? 'Confirm' : '确认修改' }).closest('form')!);
    await waitFor(() => expect(screen.getByText(en ? 'Failed to update the password' : '更新密码失败')).toBeTruthy());
    if (en) expectNoCjk(screen.getByRole('dialog'));
  });
});
