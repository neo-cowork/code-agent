// ============================================================================
// Auth Modal - Login/Register dialog
// ============================================================================

import React, { useState, useEffect } from 'react';
import { useAuthStore } from '../stores/authStore';
import { ensureModelConfigured } from '../utils/ensureModelConfigured';
import { useI18n } from '../hooks/useI18n';
import { UserPlus, LogIn, KeyRound, ArrowLeft, CheckCircle } from 'lucide-react';
import { FormField, Input } from './composites/FormField';
import { Modal } from './primitives/Modal';
import { Button } from './primitives/Button';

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
    signUpWithEmail,
    resetPassword,
    isLoading,
    error,
    showAuthModal,
    setShowAuthModal,
    setSignInSkipped,
    setError,
  } = useAuthStore();

  const { t, language } = useI18n();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [rememberPassword, setRememberPassword] = useState(true);
  const [credentialsLoaded, setCredentialsLoaded] = useState(false);
  const [resetEmailSent, setResetEmailSent] = useState(false);

  useEffect(() => {
    if (showAuthModal) {
      setMode(initialMode);
    }
  }, [initialMode, showAuthModal]);

  // Load saved credentials when modal opens
  useEffect(() => {
    if (showAuthModal && mode === 'signin' && !credentialsLoaded) {
      loadSavedCredentials();
    }
  }, [showAuthModal, mode, credentialsLoaded]);

  const loadSavedCredentials = async () => {
    try {
      if (!window.domainAPI) return;
      const response = await window.domainAPI.invoke<{ email: string; password: string } | null>(
        'auth',
        'getSavedCredentials'
      );
      if (response.success && response.data) {
        setEmail(response.data.email);
        setPassword(response.data.password);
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
    onCloseComplete?.();
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    let success: boolean;

    if (mode === 'signin') {
      success = await signInWithEmail(email, password);
      // Save credentials on successful login if remember is checked
      if (success && rememberPassword) {
        await saveCredentials(email, password);
      } else if (success && !rememberPassword) {
        await clearCredentials();
      }
    } else if (mode === 'signup') {
      const normalizedInviteCode = inviteCode.trim().toUpperCase();
      success = await signUpWithEmail(email, password, normalizedInviteCode || undefined);
      // Also save credentials after successful registration
      if (success && rememberPassword) {
        await saveCredentials(email, password);
      }
    } else {
      // reset mode
      success = await resetPassword(email);
      if (success) {
        setResetEmailSent(true);
        return; // Don't close modal, show success message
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

  const handleModeChange = (newMode: AuthMode) => {
    setMode(newMode);
    setError(null);
    setResetEmailSent(false);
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
          {/* Back button */}
          <button
            onClick={() => handleModeChange('signin')}
            className="flex items-center gap-1 text-sm text-zinc-400 hover:text-zinc-200 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            {t.authModal.backToSignIn}
          </button>

          {resetEmailSent ? (
            /* Success message */
            <div className="py-6 text-center space-y-4">
              <CheckCircle className="w-12 h-12 text-badge-success mx-auto" />
              <div className="space-y-2">
                <p className="text-zinc-200 font-medium">{t.authModal.resetSent}</p>
                <p className="text-zinc-400 text-sm">
                  {t.authModal.checkEmail} <span className="text-zinc-400">{email}</span>
                  <br />
                  {t.authModal.resetLinkHint}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => handleModeChange('signin')} className="mt-4">
                {t.authModal.backToSignIn}
              </Button>
            </div>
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
                required
              />
            </FormField>
            <FormField label={t.authModal.password}>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.authModal.passwordPlaceholder}
                required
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

            {/* Remember password checkbox */}
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberPassword}
                onChange={(e) => setRememberPassword(e.target.checked)}
                className="w-4 h-4 rounded border-zinc-600 bg-zinc-700 text-blue-500 focus:ring-blue-500 focus:ring-offset-deep"
              />
              <span className="text-sm text-zinc-400">{t.authModal.rememberPassword}</span>
            </label>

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
          <Button variant="secondary" fullWidth className="mt-4" onClick={() => {
            setSignInSkipped(true);
            onClose();
            void ensureModelConfigured(t, language, { openSettingsWhenReady: true });
          }}>
            {t.sidebar.skipSignInSetup}
          </Button>
        </>
      )}
    </Modal>
  );
};
