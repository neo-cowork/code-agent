import React, { useState } from 'react';
import { Check, Pencil, Trash2, X } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { RolePanelMemory } from '@shared/contract/roleAssets';
import { isRoleSkillMemoryFilename } from '@shared/contract/roleSkillHistory';
import { useI18n } from '../../../hooks/useI18n';
import ipcService from '../../../services/ipcService';
import { translateCatalogText } from '../../../utils/catalogText';
import { formatLocalDateTime } from '../../../utils/i18nTime';
import { createLogger } from '../../../utils/logger';
import { Badge } from '../../primitives';
import { stripKeywordsTail } from './memoryDescriptionDisplay';
import { RoleMemoryCandidates } from './RoleMemoryCandidates';
import { RoleSkillHistoryControls } from './RoleSkillHistoryControls';

const logger = createLogger('RoleMemoryRow');

async function deleteRoleMemory(
  roleId: string,
  filename: string,
): Promise<void> {
  await ipcService.invokeDomain(IPC_DOMAINS.ROLES, "deleteMemory", {
    roleId,
    filename,
  });
}

async function updateRoleMemory(
  roleId: string,
  memory: RolePanelMemory,
): Promise<void> {
  await ipcService.invokeDomain(IPC_DOMAINS.ROLES, "updateMemory", {
    roleId,
    filename: memory.filename,
    name: memory.name,
    description: memory.description,
    content: memory.content,
  });
}

interface MemoryRowProps {
  roleId: string;
  memory: RolePanelMemory;
  onChanged: () => void;
}

export const MemoryRow: React.FC<MemoryRowProps> = ({ roleId, memory, onChanged }) => {
  const { t, language } = useI18n();
  const roleText = t.settings.roles;
  const commonText = t.common;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState(memory.content);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteRoleMemory(roleId, memory.filename);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      logger.error("Failed to delete role memory", err);
    } finally {
      setBusy(false);
      setConfirmingDelete(false);
    }
  };

  const handleSaveEdit = async () => {
    setBusy(true);
    setError(null);
    try {
      await updateRoleMemory(roleId, { ...memory, content: editContent });
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      logger.error("Failed to update role memory", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-zinc-700/60 bg-zinc-900/40 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-zinc-200">
            {translateCatalogText(memory.name, language)}
            {memory.lastChange?.actor === 'role_wake' ? (
              <Badge title={t.expert.roleDetail.roleWakeTooltip.replace('{time}', memory.lastChange.timestamp ? formatLocalDateTime(memory.lastChange.timestamp, language) : '')} className="border-border-default bg-surface-hover text-[10px] text-text-secondary">
                {t.expert.roleDetail.roleWakeLabel}
              </Badge>
            ) : null}
          </div>
          <div className="mt-0.5 text-xs text-zinc-500">
            {stripKeywordsTail(memory.description)}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!editing && !confirmingDelete ? (
            <>
              <button /* ds-allow:button: 记忆编辑图标按钮 p-1.5，primitive 变体会改变尺寸与外观 */
                type="button"
                title={commonText.edit}
                onClick={() => { setEditContent(memory.content); setEditing(true); }}
                className="rounded p-1.5 text-zinc-400 transition-colors hover:bg-zinc-700/60 hover:text-zinc-200"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button /* ds-allow:button: 记忆删除图标按钮 p-1.5（hover 红），primitive 变体会改变尺寸 */
                type="button"
                title={commonText.delete}
                onClick={() => setConfirmingDelete(true)}
                className="rounded p-1.5 text-zinc-400 transition-colors hover:bg-red-900/40 hover:text-badge-danger"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          ) : null}
          {confirmingDelete ? (
            <>
              <span className="text-xs text-badge-danger">
                {roleText.confirmDeleteQuestion}
              </span>
              <button /* ds-allow:button: 删除确认按钮，自定义小尺寸弱化红（bg-red-900/50），与 danger 变体实心红不同 */
                type="button"
                disabled={busy}
                onClick={handleDelete}
                className="rounded bg-red-900/50 px-2 py-1 whitespace-nowrap text-xs text-badge-danger hover:bg-red-900/80 disabled:opacity-50"
              >
                {commonText.delete}
              </button>
              <button /* ds-allow:button: 删除取消按钮，自定义小尺寸无背景文本按钮，primitive 变体会强加 padding/bg */
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded px-2 py-1 whitespace-nowrap text-xs text-zinc-400 hover:bg-zinc-700/60"
              >
                {commonText.cancel}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {editing ? (
        <div className="mt-2 space-y-2">
          <textarea
            value={editContent}
            onChange={(e) => setEditContent(e.target.value)}
            rows={6}
            className="w-full rounded border border-zinc-600 bg-zinc-950/80 p-2 font-mono text-xs text-zinc-300 focus:border-zinc-400 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button /* ds-allow:button: 记忆保存按钮，自定义小尺寸（px-2.5 py-1 text-xs），primitive 最小 sm 仍更大 */
              type="button"
              disabled={busy}
              onClick={handleSaveEdit}
              className="flex items-center gap-1 rounded bg-zinc-700 px-2.5 py-1 whitespace-nowrap text-xs text-zinc-200 hover:bg-zinc-600 disabled:opacity-50"
            >
              <Check className="h-3 w-3" /> {commonText.save}
            </button>
            <button /* ds-allow:button: 记忆编辑取消按钮，自定义小尺寸无背景文本按钮，primitive 变体会强加 padding/bg */
              type="button"
              onClick={() => {
                setEditing(false);
                setEditContent(memory.content);
              }}
              className="flex items-center gap-1 rounded px-2.5 py-1 whitespace-nowrap text-xs text-zinc-400 hover:bg-zinc-700/60"
            >
              <X className="h-3 w-3" /> {commonText.cancel}
            </button>
          </div>
        </div>
      ) : (
        <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-zinc-950/60 p-2 text-xs text-zinc-400">
          {memory.content}
        </pre>
      )}
      {!editing && !confirmingDelete && isRoleSkillMemoryFilename(memory.filename) ? (
        <RoleSkillHistoryControls key={JSON.stringify([roleId, memory.filename])}
          roleId={roleId} memory={memory} onChanged={onChanged} />
      ) : null}
      <RoleMemoryCandidates roleId={roleId} memory={memory} onChanged={onChanged} />
      {error ? <div className="mt-2 text-xs text-badge-danger">{error}</div> : null}
    </div>
  );
};
