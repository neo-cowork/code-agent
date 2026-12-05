import React, { useEffect, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import { VOICE_USER_PROFILE } from '@shared/constants/voice';
import type { VoiceUserProfileView } from '@shared/contract/voice';
import ipcService from '../../../../services/ipcService';
import { useI18n } from '../../../../hooks/useI18n';
import { Toggle } from '../../../primitives/Toggle';
import { Button } from '../../../primitives/Button';

const { HEADER, PROJECTS_LABEL, PROJECTS_SEPARATOR, MAX_CHARS } = VOICE_USER_PROFILE;

// Calls inject the saved text verbatim. The editor hides the section header and shows the
// project row in the UI language; saving restores both.
function toEditorText(stored: string, label: string, separator: string): string {
  const text = stored.replace(/\r\n?/gu, '\n');
  const body = text === HEADER ? '' : text.startsWith(`${HEADER}\n`) ? text.slice(HEADER.length + 1) : text;
  return body.split('\n').map((line) => (line.startsWith(PROJECTS_LABEL)
    ? label + line.slice(PROJECTS_LABEL.length).split(PROJECTS_SEPARATOR).join(separator)
    : line)).join('\n');
}

function toStoredText(edited: string, label: string): string {
  if (!edited.trim()) return edited;
  const body = edited.split('\n').map((line) => (line.startsWith(label)
    ? PROJECTS_LABEL + line.slice(label.length)
    : line)).join('\n');
  return `${HEADER}\n${body}`;
}

export function VoiceUserProfileSettings() {
  const { t } = useI18n();
  const text = t.voice.settings;
  const [profile, setProfile] = useState<VoiceUserProfileView | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const savedText = profile ? toEditorText(profile.text, text.profileProjectsLabel, text.profileProjectsSeparator) : '';
  const editorText = draft ?? savedText;
  // The restored header and label count toward the saved length limit.
  const storedText = toStoredText(editorText, text.profileProjectsLabel);

  useEffect(() => {
    let cancelled = false;
    void ipcService.invokeDomain<VoiceUserProfileView>(IPC_DOMAINS.VOICE, 'getUserProfile')
      .then((view) => {
        if (cancelled) return;
        setProfile(view);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, []);

  const save = async (enabled: boolean, override: string | null) => {
    setBusy(true);
    setFailed(false);
    try {
      const view = await ipcService.invokeDomain<VoiceUserProfileView>(IPC_DOMAINS.VOICE, 'setUserProfile', { enabled, override });
      setProfile(view);
      setDraft(null);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3" aria-label={text.profileTitle}>
      <h3 className="text-sm font-medium text-zinc-200">{text.profileTitle}</h3>
      <p className="text-xs text-zinc-400">{text.profileHint}</p>
      {profile && <>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">{text.profileEnabled}</span>
          <Toggle checked={profile.enabled} disabled={busy} aria-label={text.profileEnabled}
            onChange={(enabled) => void save(enabled, profile.override)} />
        </div>
        {!savedText && <p className="text-xs text-zinc-400">{profile.enabled ? text.profileEmpty : text.profileOff}</p>}
        {profile.enabled && <>
          <textarea aria-label={text.profileTitle} value={editorText} disabled={busy}
            maxLength={MAX_CHARS - (storedText.length - editorText.length)}
            className="min-h-32 w-full rounded border border-zinc-700 bg-zinc-900 p-3 text-sm"
            onChange={(event) => setDraft(event.target.value === savedText ? null : event.target.value)} />
          <div className="flex gap-2">
            <Button disabled={busy || editorText === savedText} onClick={() => void save(true, storedText)}>{text.profileSave}</Button>
            <Button disabled={busy} onClick={() => void save(true, null)}>{text.profileRegenerate}</Button>
          </div>
        </>}
      </>}
      {failed && <p role="alert" className="text-sm text-badge-danger">{text.profileError}</p>}
    </section>
  );
}
