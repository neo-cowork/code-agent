// ============================================================================
// Auth Modal - Login/Register dialog
// ============================================================================

import React, { useState, useEffect, useRef } from 'react';
import { useAuthStore } from '../stores/authStore';
import { ensureModelConfigured } from '../utils/ensureModelConfigured';
import { isTauriMode } from '../utils/platform';
import { useI18n } from '../hooks/useI18n';
import { UserPlus, LogIn, KeyRound, ArrowLeft, CheckCircle } from 'lucide-react';
import { FormField, Input } from './composites/FormField';
import { Modal } from './primitives/Modal';
import { Button } from './primitives/Button';
import type { SavedCredentialsSummary } from '../../shared/ipc/schemas/auth';

type AuthMode = 'signin' | 'signup' | 'reset';

interface AuthModalProps {
  initialMode?: AuthMode;
  onAuthSuccess?: (mode: Exclude<AuthMode, 'reset'>) => void;
  onCloseComplete?: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  initialMode = 'signin',
  onAuthSuccess,
  onCloseComplete,
}) => {
  const {
    signInWithEmail,
    signInWithSavedCredentials,
    signUpWithEmail,
    resetPassword,
    verifyResetCode,
    updatePassword,
    isLoading,
    error,
    showAuthModal,
    setShowAuthModal,
    setSignInSkipped,
    setError,
  } = useAuthStore();

  const { t, language } = useI18n();

  // Instance-side "remember password" belongs to the desktop shell only: a browser holding the
  // same page token reaches the auth domain too (FB-3585). Web mode never reads, saves or clears
  // the instance's saved credentials and leaves remembering to the browser's password manager.
  const desktopShell = isTauriMode();
  const [mode, setMode] = useState<AuthMode>('signin');
  // The saved-credentials read is async: when it returns, prefill only if still on sign-in.
  const modeRef = useRef<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [rememberPassword, setRememberPassword] = useState(desktopShell);
  // Desktop: the email that has a saved password on this machine (the password stays on the host).
  const [savedEmail, setSavedEmail] = useState<string | null>(null);
  const [credentialsLoaded, setCredentialsLoaded] = useState(false);
  const [resetEmailSent, setResetEmailSent] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [codeVerified, setCodeVerified] = useState(false);
  const [resetComplete, setResetComplete] = useState(false);
  const [resendNotice, setResendNotice] = useState(false);
  const [resending, setResending] = useState(false);
  const [submittingReset, setSubmittingReset] = useState(false);

  const clearResetState = () => {
    setResetEmailSent(false);
    setResetCode('');
    setNewPassword('');
    setConfirmPassword('');
    setCodeVerified(false);
    setResetComplete(false);
    setResendNotice(false);
    setResending(false);
    setSubmittingReset(false);
  };

  // Sign-up never shows saved data nor inherits the sign-in tick; back on sign-in the defaults return.
  const applyMode = (newMode: AuthMode) => {
    const previous = modeRef.current;
    if (newMode === 'signup' && previous !== 'signup') {
      setEmail('');
      setPassword('');
      setRememberPassword(false);
    } else if (newMode === 'signin' && previous === 'signup') {
      setRememberPassword(desktopShell);
      if (savedEmail) {
        setEmail(savedEmail);
        setPassword('');
      }
    }
    modeRef.current = newMode;
    setMode(newMode);
  };

  useEffect(() => {
    if (showAuthModal) {
      applyMode(initialMode);
    }
  }, [initialMode, showAuthModal]);

  // Desktop shell: load the saved email when the sign-in form opens
  useEffect(() => {
    if (desktopShell && showAuthModal && mode === 'signin' && !credentialsLoaded) {
      loadSavedCredentials();
    }
  }, [desktopShell, showAuthModal, mode, credentialsLoaded]);

  const loadSavedCredentials = async () => {
    try {
      if (!window.domainAPI) return;
      const response = await window.domainAPI.invoke<SavedCredentialsSummary | null>(
        'auth',
        'getSavedCredentials'
      );
      const saved = response.success && response.data?.hasSavedPassword === true ? response.data.email : null;
      setSavedEmail(saved);
      if (saved && modeRef.current === 'signin') {
        setEmail((current) => current || saved);
        setRememberPassword(true);
      }
      setCredentialsLoaded(true);
    } catch (err) {
      console.error('Failed to load saved credentials:', err);
      setCredentialsLoaded(true);
    }
  };

  const saveCredentials = async (emailToSave: string, passwordToSave: string) => {
    try {
      if (!window.domainAPI) return;
      await window.domainAPI.invoke('auth', 'saveCredentials', {
        email: emailToSave,
        password: passwordToSave,
      });
    } catch (err) {
      console.error('Failed to save credentials:', err);
    }
  };

  const clearCredentials = async () => {
    try {
      if (!window.domainAPI) return;
      await window.domainAPI.invoke('auth', 'clearSavedCredentials');
    } catch (err) {
      console.error('Failed to clear credentials:', err);
    }
  };

  if (!showAuthModal) return null;

  const onClose = () => {
    setShowAuthModal(false);
    // Reset credentials loaded flag so next time we reload
    setCredentialsLoaded(false);
    clearResetState();
    setError(null);
    onCloseComplete?.();
  };

  // Desktop sign-in with the saved email: the password may stay empty and the host signs in with the saved one
  const canUseSavedPassword = desktopShell && mode === 'signin' && savedEmail !== null && email === savedEmail;

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    let success: boolean;

    if (mode === 'signin') {
      const useSavedPassword = canUseSavedPassword && password === '';
      success = useSavedPassword
        ? await signInWithSavedCredentials(email)
        : await signInWithEmail(email, password);
      // Desktop only: ticked saves a typed password (a saved one is already on the host), unticked clears
      if (success && desktopShell) {
        if (!rememberPassword) {
          await clearCredentials();
        } else if (!useSavedPassword) {
          await saveCredentials(email, password);
        }
      }
    } else if (mode === 'signup') {
      const normalizedInviteCode = inviteCode.trim().toUpperCase();
      success = await signUpWithEmail(email, password, normalizedInviteCode || undefined);
      // Also save credentials after successful registration (desktop only)
      if (success && desktopShell && rememberPassword) {
        await saveCredentials(email, password);
      }
    } else {
      // reset mode (send code email)
      success = await resetPassword(email);
      if (success) {
        setResetEmailSent(true);
        setCodeVerified(false);
        setResetComplete(false);
        setResendNotice(false);
        return; // Don't close modal, show code + new password view
      }
      return;
    }

    if (success) {
      setEmail('');
      setPassword('');
      setInviteCode('');
      onAuthSuccess?.(mode);
      onClose();
    }
  };

  const handleCodeResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingReset || resending || isLoading) return;
    setResendNotice(false);
    setError(null);

    const normalizedCode = resetCode.replace(/\D/g, '');
    if (!codeVerified && !normalizedCode) {
      setError(t.authModal.verificationCodeRequired);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t.auth.passwordReset.mismatchError);
      return;
    }
    if (newPassword.length < 6) {
      setError(t.auth.passwordReset.tooShortError);
      return;
    }

    setSubmittingReset(true);
    try {
      if (!codeVerified) {
        const verified = await verifyResetCode(email, normalizedCode);
        if (!verified) return;
        setCodeVerified(true);
      }

      const updated = await updatePassword(newPassword);
      if (updated) {
        setResetComplete(true);
      }
    } finally {
      setSubmittingReset(false);
    }
  };

  const handleResendCode = async () => {
    if (submittingReset || resending || isLoading || codeVerified) return;
    setResendNotice(false);
    setResending(true);
    try {
      const sent = await resetPassword(email);
      if (sent) {
        setCodeVerified(false);
        setResendNotice(true);
      }
    } finally {
      setResending(false);
    }
  };

  const handleModeChange = (newMode: AuthMode) => {
    applyMode(newMode);
    setError(null);
    clearResetState();
  };

  const getModalTitle = () => {
    if (mode === 'reset') return t.authModal.resetTitle;
    return mode === 'signin' ? t.authModal.signIn : t.authModal.signUp;
  };

  return (
    <Modal
      isOpen={showAuthModal}
      onClose={onClose}
      title={getModalTitle()}
      size="md"
    >
      {/* Error message */}
      {error && (
        <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-badge-danger text-sm">
          {error}
        </div>
      )}

      {/* Reset password mode */}
      {mode === 'reset' ? (
        <div className="space-y-4">
          {!resetComplete && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              leftIcon={<ArrowLeft className="w-4 h-4" />}
              onClick={() => handleModeChange('signin')}
              className="-ml-2"
            >
              {t.authModal.backToSignIn}
            </Button>
          )}

          {resetComplete ? (
            /* Password updated success view */
            <div className="py-6 text-center space-y-4">
              <CheckCircle className="w-12 h-12 text-badge-success mx-auto" />
              <div className="space-y-2">
                <p className="text-zinc-200 font-medium">{t.auth.passwordReset.successTitle}</p>
                <p className="text-zinc-400 text-sm">{t.authModal.resetSuccessBody}</p>
              </div>
              <Button onClick={onClose} className="mt-4 px-6">
                {t.auth.passwordReset.done}
              </Button>
            </div>
          ) : resetEmailSent ? (
            /* Verification code + new password form */
            <form onSubmit={handleCodeResetSubmit} className="space-y-4">
              <div className="space-y-1">
                <p className="text-zinc-200 font-medium">{t.authModal.resetSent}</p>
                <p className="text-zinc-400 text-sm">
                  {t.authModal.checkEmail} <span className="text-zinc-200">{email}</span>
                </p>
                <p className="text-zinc-400 text-xs">
                  {codeVerified ? t.authModal.codeVerifiedHint : t.authModal.resetLinkHint}
                </p>
              </div>

              {resendNotice && (
                <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-badge-success text-sm">
                  {t.authModal.codeResent}
                </div>
              )}

              <FormField label={t.authModal.verificationCode}>
                <Input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value.replace(/\D/g, ''))}
                  placeholder={t.authModal.verificationCodePlaceholder}
                  disabled={codeVerified}
                  required={!codeVerified}
                />
              </FormField>

              <FormField label={t.auth.passwordReset.newPassword}>
                <Input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={t.auth.passwordReset.newPasswordPlaceholder}
                  autoComplete="new-password"
                  required
                />
              </FormField>

              <FormField label={t.auth.passwordReset.confirmPassword}>
                <Input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t.auth.passwordReset.confirmPasswordPlaceholder}
                  autoComplete="new-password"
                  required
                />
              </FormField>

              <div className="space-y-2 pt-1">
                <Button
                  type="submit"
                  fullWidth
                  loading={submittingReset || (isLoading && !resending)}
                  disabled={submittingReset || isLoading || resending}
                  className="min-h-[42px]"
                >
                  {t.authModal.resetPasswordSubmit}
                </Button>
                {!codeVerified && (
                  <Button
                    type="button"
                    variant="secondary"
                    fullWidth
                    loading={resending}
                    disabled={submittingReset || isLoading || resending}
                    onClick={handleResendCode}
                  >
                    {t.authModal.resendCode}
                  </Button>
                )}
              </div>
            </form>
          ) : (
            /* Reset form */
            <form onSubmit={handleEmailSubmit} className="space-y-4">
              <p className="text-zinc-400 text-sm">
                {t.authModal.resetInstructions}
              </p>
              <FormField label={t.authModal.email}>
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t.authModal.emailPlaceholder}
                  autoComplete="email"
                  required
                />
              </FormField>
              <Button type="submit" fullWidth loading={isLoading} className="min-h-[42px]">
                {t.authModal.sendResetLink}
              </Button>
            </form>
          )}
        </div>
      ) : (
        /* Sign in / Sign up mode */
        <>
          {/* Mode tabs */}
          <div className="flex mb-6 border-b border-zinc-700">
            <button
              onClick={() => handleModeChange('signin')}
              className={`flex-1 pb-2 text-sm transition-colors ${
                mode === 'signin'
                  ? 'text-badge-info border-b-2 border-badge-info'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <LogIn className="w-4 h-4 inline mr-1" />
              {t.authModal.signIn}
            </button>
            <button
              onClick={() => handleModeChange('signup')}
              className={`flex-1 pb-2 text-sm transition-colors ${
                mode === 'signup'
                  ? 'text-badge-info border-b-2 border-badge-info'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <UserPlus className="w-4 h-4 inline mr-1" />
              {t.authModal.signUp}
            </button>
          </div>

          {/* Email/Password form */}
          <form onSubmit={handleEmailSubmit} className="space-y-4">
            <FormField label={t.authModal.email}>
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t.authModal.emailPlaceholder}
                autoComplete="email"
                required
              />
            </FormField>
            <FormField label={t.authModal.password}>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={canUseSavedPassword ? t.authModal.savedPasswordPlaceholder : t.authModal.passwordPlaceholder}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required={!canUseSavedPassword}
                minLength={6}
              />
            </FormField>

            {mode === 'signup' && (
              <FormField
                label={t.authModal.inviteCode}
                required
                hint={t.authModal.inviteHint}
              >
                <Input
                  type="text"
                  value={inviteCode}
                  onChange={(e) => {
                    setInviteCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''));
                  }}
                  placeholder={t.authModal.invitePlaceholder}
                  required
                />
              </FormField>
            )}

            {/* Remember password checkbox (desktop shell only; browsers use their own password manager) */}
            {desktopShell && (
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberPassword}
                  onChange={(e) => setRememberPassword(e.target.checked)}
                  className="w-4 h-4 rounded border-zinc-600 bg-zinc-700 text-blue-500 focus:ring-blue-500 focus:ring-offset-deep"
                />
                <span className="text-sm text-zinc-400">{t.authModal.rememberPassword}</span>
              </label>
            )}

            <Button type="submit" fullWidth loading={isLoading} className="min-h-[42px]">
              {mode === 'signin' ? t.authModal.signIn : t.authModal.signUp}
            </Button>

            {/* Forgot password link - only show in signin mode */}
            {mode === 'signin' && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => handleModeChange('reset')}
                  className="text-sm text-zinc-400 hover:text-badge-info transition-colors"
                >
                  <KeyRound className="w-3 h-3 inline mr-1" />
                  {t.authModal.forgotPassword}
                </button>
              </div>
            )}
          </form>
          {!desktopShell && (
            <p className="mt-4 text-sm text-zinc-400">{t.sidebar.skipSignInWebNote}</p>
          )}
          <Button variant="secondary" fullWidth className={desktopShell ? 'mt-4' : 'mt-2'} onClick={() => {
            setSignInSkipped(true);
            onClose();
            if (desktopShell) void ensureModelConfigured(t, language, { openSettingsWhenReady: true });
          }}>
            {desktopShell ? t.sidebar.skipSignInSetup : t.sidebar.skipSignInWeb}
          </Button>
        </>
      )}
    </Modal>
  );
};
