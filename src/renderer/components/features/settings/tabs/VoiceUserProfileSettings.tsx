import React, { useEffect, useId, useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import { VOICE_USER_PROFILE } from '@shared/constants/voice';
import type { VoiceUserProfileView } from '@shared/contract/voice';
import ipcService from '../../../../services/ipcService';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate, interpolatePlural } from '../../../../i18n/interpolate';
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

// Editor characters that fit MAX_CHARS once Save restores the header and host label. Blank
// text is measured like typed text, because the header comes back with the first character.
function editorLimit(edited: string, label: string): number {
  const measured = edited.trim() ? edited : '.';
  return MAX_CHARS - (toStoredText(measured, label).length - measured.length);
}

// maxLength measured on the saved text: drop the overflow from what was just inserted before
// the caret. Deletions always apply, so over-long saved text can be trimmed.
function fitEditor(next: string, previous: string, caret: number, label: string): string {
  const cut = Math.min(next.length - editorLimit(next, label), next.length - previous.length, caret);
  return cut > 0 ? next.slice(0, caret - cut) + next.slice(caret) : next;
}

export function VoiceUserProfileSettings() {
  const { t } = useI18n();
  const text = t.voice.settings;
  const countId = useId();
  const [profile, setProfile] = useState<VoiceUserProfileView | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [composing, setComposing] = useState(false);
  const label = text.profileProjectsLabel;
  const savedText = profile ? toEditorText(profile.text, label, text.profileProjectsSeparator) : '';
  const editorText = draft ?? savedText;
  const limit = editorLimit(editorText, label);
  const excess = editorText.length - limit;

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
          <textarea aria-label={text.profileTitle} aria-describedby={countId} value={editorText} disabled={busy}
            maxLength={limit}
            className="min-h-32 w-full rounded border border-zinc-700 bg-zinc-900 p-3 text-sm"
            onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
            onChange={(event) => {
              // Pinyin is longer than what an input method commits; the browser applies maxLength to the commit.
              const next = (event.nativeEvent as InputEvent).isComposing
                ? event.target.value
                : fitEditor(event.target.value, editorText, event.target.selectionEnd, label);
              setDraft(next === savedText ? null : next);
            }} />
          <div className="flex items-center gap-2">
            <Button disabled={busy || editorText === savedText || excess > 0}
              onClick={() => void save(true, toStoredText(editorText, label))}>{text.profileSave}</Button>
            <Button disabled={busy} onClick={() => void save(true, null)}>{text.profileRegenerate}</Button>
            <span id={countId} className="ml-auto text-xs tabular-nums text-zinc-400">
              {interpolate(text.profileCount, { count: editorText.length, limit })}
            </span>
          </div>
          {excess > 0 && !composing && <p role="alert" className="text-sm text-badge-danger">{interpolatePlural(text.profileTooLong, excess)}</p>}
        </>}
      </>}
      {failed && <p role="alert" className="text-sm text-badge-danger">{text.profileError}</p>}
    </section>
  );
}
