import React, { useState } from 'react';
import { UsersRound } from 'lucide-react';
import { TEAM_CHECK_MEMBER_USD, TEAM_SOURCE_FOLDER_REQUIRED } from '@shared/constants/teamCheck';
import { divisionSources, taskDivision } from '@shared/contract/taskDivision';
import { teamWakeCopy } from '@shared/i18n/teamWake';
import { divisionCopy } from '@shared/i18n/taskDivision';
import { IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../../../hooks/useI18n';
import { toast } from '../../../../hooks/useToast';
import ipcService from '../../../../services/ipcService';
import { useComposerStore } from '../../../../stores/composerStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { Button } from '../../../primitives/Button';
import { Modal } from '../../../primitives/Modal';
import { Textarea } from '../../../primitives/Textarea';
import { Toggle } from '../../../primitives/Toggle';

interface Props {
  sessionId: string | null;
  scopeProjectId?: string | null;
  disabled: boolean;
  onStarted: (goal: string) => void;
}

export function DivisionPreview(props: Props) {
  const goal = useComposerStore(state => state.divisionGoal);
  const revision = useComposerStore(state => state.selectionRevision);
  return goal == null ? null : <Editor key={revision} {...props} initial={goal} />;
}

function Editor({ sessionId, scopeProjectId, initial, disabled, onStarted }: Props & { initial: string }) {
  const { language, t } = useI18n();
  const copy = divisionCopy[language];
  const label = teamWakeCopy[language].member;
  const [goal, setGoal] = useState(initial);
  const [removed, setRemoved] = useState<string[]>([]);
  const [review, setReview] = useState(true);
  const [saveBrief, setSave] = useState(true);
  const [busy, setBusy] = useState(false);
  const sources = divisionSources(goal);
  const lines = sources.flatMap((source, i) => removed.includes(source) ? [] : [i]);
  const plan = taskDivision.safeParse({ goal, lines, review, saveBrief });
  const warning = !review ? copy.gap : !lines.length ? copy.missing : sources.length > 2 ? copy.limit : null;
  const close = () => useComposerStore.getState().dismissDivision();
  const start = async () => {
    if (!plan.success || busy || disabled) return;
    setBusy(true);
    const revision = useComposerStore.getState().selectionRevision;
    try {
      const id = sessionId ?? (await useSessionStore.getState().createSession(copy.title, {
        workingDirectory: useComposerStore.getState().workingDirectory,
        projectId: scopeProjectId ?? undefined,
        // Keep the space composer mounted until the host accepts the edited plan.
        preserveSecondaryPages: true,
      }))?.id;
      if (!id || useComposerStore.getState().selectionRevision !== revision) throw new Error();
      const result = await ipcService.invokeDomain<{ ok: boolean; error?: string }>(IPC_DOMAINS.TEAM, 'launchDivision', { sessionId: id, plan: plan.data });
      if (!result?.ok) {
        toast.error(result?.error === TEAM_SOURCE_FOLDER_REQUIRED ? t.settings.workspace.safety.chooseFolder : copy.fail);
        return;
      }
      if (useComposerStore.getState().selectionRevision === revision) {
        useComposerStore.getState().setSelectedTeamRecipeId(null);
        onStarted(plan.data.goal);
        if (!sessionId && useSessionStore.getState().currentSessionId === id) {
          await useSessionStore.getState().switchSession(id);
        }
      }
    } catch {
      toast.error(copy.fail);
    } finally { setBusy(false); }
  };
  const row = (name: string, detail: string, enabled: boolean, toggle?: () => void) => (
    <div className="flex items-center gap-3 py-2">
      <div className={`min-w-0 flex-1 break-words ${enabled ? '' : 'line-through opacity-60'}`}>
        <div className="font-medium text-zinc-100">{name}</div>
        <div className="text-xs text-zinc-400">{detail}</div>
      </div>
      {toggle && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={toggle}>
        {enabled ? copy.remove : copy.restore}
      </Button>}
    </div>
  );
  return <Modal isOpen portal size="xl" title={copy.title} headerIcon={<UsersRound size={18} />}
    onClose={busy ? undefined : close} footer={<>
      <Button type="button" variant="secondary" disabled={busy} onClick={close}>{copy.cancel}</Button>
      <Button type="button" disabled={!plan.success || busy || disabled} onClick={() => void start()}>{copy.start}</Button>
    </>}>
    <div className="space-y-3 p-5 text-sm" data-testid="division-preview">
      <Textarea aria-label={copy.goal} placeholder={copy.goal} value={goal} maxLength={4000} disabled={busy}
        onChange={e => setGoal(e.target.value)} rows={2} />
      <div className="divide-y divide-zinc-700/60">
        {sources.slice(0, 2).map((source, i) => {
          const active = lines.includes(i);
          const duty = source.match(/\.md$/i) ? source : copy.lines[i];
          return <div key={source}>{row(active ? label('explore', lines.indexOf(i) + 1) : duty,
            copy.duty(duty), active, () => setRemoved(active ? [...removed, source] : removed.filter(s => s !== source)))}</div>;
        })}
        {row(label('reviewer', lines.length + 1), copy.review, review, () => setReview(!review))}
        <div className="flex items-center justify-between gap-3">
          {row(copy.lead, saveBrief ? copy.save : copy.chat, true)}
          <Toggle aria-label={copy.save} checked={saveBrief} onChange={setSave} disabled={busy} />
        </div>
      </div>
      {warning ? <p role="alert" className="text-badge-warning">{warning}</p> :
        <p className="text-xs leading-5 text-zinc-300">{copy.usage(lines.length + 2, TEAM_CHECK_MEMBER_USD)}</p>}
      <p className="text-xs text-zinc-400">{copy.scope} · {copy.hint}</p>
    </div>
  </Modal>;
}
