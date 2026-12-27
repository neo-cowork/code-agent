import React, { useEffect, useState } from 'react';
import { Loader2, Target, X } from 'lucide-react';
import { Textarea } from '../../../primitives/Textarea';
import type { Translations } from '../../../../i18n';
import { useI18n } from '../../../../hooks/useI18n';
import { WAKE_CREATE_ROLE_PREFIX } from '@shared/contract/roleAssets';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../../../../services/ipcService';
import { interpolatePlural } from '../../../../i18n/interpolate';

export type SeedComposerKind = 'team' | 'role';

interface SeedComposerCardProps {
  kind: SeedComposerKind;
  title: string;
  placeholder: string;
  submitting: boolean;
  onSubmit: (text: string) => void;
  onDismiss: () => void;
  initialText?: string;
}

export function buildSeedComposerCommand(kind: SeedComposerKind, text: string): string {
  return `/create-${kind} ${text.trim()}`;
}

export function getBareSeedComposerKind(raw: string): SeedComposerKind | null {
  const match = raw.trim().match(/^\/create-(team|role)$/);
  return match ? match[1] as SeedComposerKind : null;
}

function formatWakeDraft(payload: string, copy: Translations['roleWakeProposals']): string {
  if (!payload.trimStart().startsWith('{')) return payload;
  try {
    const { name, responsibilities, initialRoutine } = JSON.parse(payload) as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()
      || typeof responsibilities !== 'string' || !responsibilities.trim()
      || typeof initialRoutine !== 'string' || !initialRoutine.trim()) return '';
    return [
      copy.roleName + copy.separator + name,
      copy.responsibilities + copy.separator + responsibilities,
      copy.initialRoutine + copy.separator + initialRoutine,
    ].join('\n');
  } catch {
    // A broken structured seed must not leak its wire format into the editor.
    return '';
  }
}

// A second composer can open in the same slot. Reset the editable text and its
// confirmation requirement together, while keeping edits on unrelated renders.
export const SeedComposerCard: React.FC<SeedComposerCardProps> = (props) => (
  <SeedComposerForm key={`${props.kind}:${props.initialText ?? ''}`} {...props} />
);

const SeedComposerForm: React.FC<SeedComposerCardProps> = ({
  kind,
  title,
  placeholder,
  submitting,
  onSubmit,
  onDismiss,
  initialText = '',
}) => {
  const { t } = useI18n();
  const wakeProposal = kind === 'role' && initialText.startsWith(WAKE_CREATE_ROLE_PREFIX);
  const [text, setText] = useState(() => wakeProposal
    ? formatWakeDraft(initialText.slice(WAKE_CREATE_ROLE_PREFIX.length), t.roleWakeProposals)
    : initialText);
  const [expertCount, setExpertCount] = useState<number | null>(null);
  const canStart = text.trim().length > 0 && !submitting;

  useEffect(() => {
    let active = true;
    const loadKnownRoles = async () => {
      try {
        const roles = await ipcService.invokeDomain<unknown>(IPC_DOMAINS.TEAM, 'knownRoles');
        if (active && Array.isArray(roles) && roles.length > 0) setExpertCount(roles.length);
      } catch {
        // fail closed: 不显示未验证的专家数量
      }
    };
    void loadKnownRoles();
    return () => { active = false; };
  }, [kind]);

  const hint = expertCount === null ? undefined : interpolatePlural(t.seedComposer.availableExpertsHint, expertCount);
  const submit = () => {
    if (!canStart) return;
    // The host uses this marker to require confirmation even after the user edits the draft.
    const args = wakeProposal ? WAKE_CREATE_ROLE_PREFIX.slice('/create-role '.length) + text.trim() : text.trim();
    onSubmit(args);
  };

  return (
    <div data-seed-composer className="mb-2 rounded-lg border border-badge-info/20 bg-sky-500/10 px-3 py-3 animate-fadeIn">
      <div className="flex items-start gap-2">
        <Target className="mt-0.5 h-4 w-4 shrink-0 text-badge-info" />
        <div className="min-w-0 flex-1 text-xs font-medium text-badge-info">{title}</div>
        <button /* ds-allow:button: 种子确认卡关闭图标，primitive 最小尺寸会破坏紧凑卡片 */ type="button" onClick={onDismiss} className="p-0.5 text-zinc-500 transition-colors hover:text-zinc-300" title={t.seedComposer.cancel}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="mt-2.5 space-y-2">
        <Textarea
          data-seed-composer-field
          aria-label={title}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder}
          autoResize={wakeProposal}
          rows={wakeProposal ? 3 : 2}
          autoFocus
          className="w-full resize-none rounded border border-badge-info/30 bg-zinc-800 px-2 py-1 text-xs text-zinc-200 outline-hidden focus:border-badge-info/50"
        />
        {hint && <div className="text-[10px] text-badge-info/60">{hint}</div>}
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <button /* ds-allow:button: 种子确认卡取消动作，紧凑文本按钮 */ type="button" onClick={onDismiss} disabled={submitting} className="px-2 py-1 text-xs text-badge-info/60 transition-colors hover:text-badge-info disabled:opacity-50">
            {t.seedComposer.cancel}
          </button>
          <button /* ds-allow:button: 种子确认卡启动动作，紧凑确认按钮 */ type="button" data-seed-composer-start onClick={submit} disabled={!canStart} className="flex items-center gap-1 rounded bg-sky-500/20 px-3 py-1 text-xs text-badge-info transition-colors hover:bg-sky-500/30 disabled:opacity-50">
            {submitting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Target className="h-3 w-3" />}
            {t.seedComposer.start}
          </button>
        </div>
      </div>
    </div>
  );
};
