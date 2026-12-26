import React, { useEffect, useId, useState } from 'react';
import { diffLines } from 'diff';
import { IPC_DOMAINS } from '@shared/ipc';
import type { RolePanelMemory } from '@shared/contract/roleAssets';
import { splitSkillRevision, type RoleSkillHistoryDiff } from '@shared/contract/roleSkillHistory';
import { useI18n } from '../../../hooks/useI18n';
import ipcService from '../../../services/ipcService';
import { Button } from '../../primitives';
import { stripKeywordsTail } from './memoryDescriptionDisplay';

interface Props {
  roleId: string;
  memory: RolePanelMemory;
  onChanged: () => void;
}

export function RoleSkillHistoryControls({ roleId, memory, onChanged }: Props) {
  const { t } = useI18n();
  const copy = t.expert.roleDetail;
  const diffId = useId();
  const [availableFor, setAvailableFor] = useState<RolePanelMemory | null>(null);
  const [changes, setChanges] = useState<ReturnType<typeof diffLines> | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { filename } = memory;

  useEffect(() => {
    let alive = true;
    setChanges(null);
    setFailed(false);
    void ipcService.invokeDomain<boolean>(IPC_DOMAINS.ROLES, 'hasSkillHistory', {
      roleId, filename,
    }).then((available) => {
      if (alive) setAvailableFor(available ? memory : null);
    }).catch(() => {
      if (alive) setAvailableFor(null);
    });
    return () => { alive = false; };
  }, [roleId, filename, memory]);

  const perform = async (action: 'readSkillDiff' | 'restoreSkillVersion') => {
    setBusy(true);
    setFailed(false);
    try {
      if (action === 'readSkillDiff') {
        const diff = await ipcService.invokeDomain<RoleSkillHistoryDiff | null>(
          IPC_DOMAINS.ROLES, action, { roleId, filename },
        );
        if (!diff) {
          setAvailableFor(null);
          return;
        }
        const before = splitSkillRevision(diff.previous);
        const after = splitSkillRevision(diff.current);
        const fieldChanges = (label: string, from: string, to: string) =>
          from === to ? [] : diffLines(label + from + '\n', label + to + '\n');
        setChanges([
          ...fieldChanges(copy.skillHistoryTitle, before.name, after.name),
          ...fieldChanges(copy.skillHistoryDescription, stripKeywordsTail(before.description), stripKeywordsTail(after.description)),
          ...diffLines(before.body, after.body),
        ]);
      } else {
        await ipcService.invokeDomain(IPC_DOMAINS.ROLES, action, { roleId, filename });
        setAvailableFor(null);
        setChanges(null);
        onChanged();
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (availableFor !== memory) return null;

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-1">
        <Button type="button" size="sm" variant="secondary" disabled={busy}
          aria-expanded={changes !== null} aria-controls={changes ? diffId : undefined}
          onClick={() => changes ? setChanges(null) : void perform('readSkillDiff')}>
          {changes ? copy.skillHistoryHide : copy.skillHistoryView}
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={busy}
          onClick={() => void perform('restoreSkillVersion')}>
          {copy.skillHistoryRestore}
        </Button>
      </div>
      {changes ? (
        <pre id={diffId} className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-surface-base p-2 text-xs text-text-secondary">
          {changes.map((change, index) => {
            const prefix = change.added ? '+ ' : change.removed ? '− ' : '  ';
            const lines = change.value.replace(/\n$/, '').split('\n');
            return (
              <span key={index} className={change.added ? 'text-badge-success' : change.removed ? 'text-badge-danger' : undefined}>
                {lines.map((line) => prefix + line).join('\n') + '\n'}
              </span>
            );
          })}
        </pre>
      ) : null}
      {failed ? <p role="alert" className="text-xs text-badge-danger">{copy.skillHistoryError}</p> : null}
    </div>
  );
}
