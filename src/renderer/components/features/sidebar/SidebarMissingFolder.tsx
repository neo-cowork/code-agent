import React, { useState } from 'react';
import { IPC_DOMAINS } from '@shared/ipc';
import { useI18n } from '../../../hooks/useI18n';
import { toast } from '../../../hooks/useToast';
import ipcService from '../../../services/ipcService';
import { replaceMissingProjectFolder } from '../../../services/projectClient';
import { pickNativeDirectory } from '../../../services/tauriPluginFacade';
import { showWebDirectoryPickerHint } from '../../../services/workingDirectoryPicker';
import { useAppStore } from '../../../stores/appStore';
import { isTauriMode, isWebMode } from '../../../utils/platform';
import { FolderTrustDialog, type FolderTrustEvaluationView } from '../../FolderTrustDialog';
import { Button } from '../../primitives/Button';

interface Props {
  projectId: string;
  onRestore: (primaryPath: string) => void;
  onArchive: () => Promise<void>;
}

export function SidebarMissingFolder({ projectId, onRestore, onArchive }: Props) {
  const { t } = useI18n();
  const copy = t.sidebarProject;
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<FolderTrustEvaluationView | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch {
      toast.error(copy.folderActionFailed);
    } finally {
      setBusy(false);
    }
  };

  const restore = async (path: string) => {
    const updated = await replaceMissingProjectFolder(projectId, path);
    const primary = updated.sources.find(source => source.role === 'primary');
    if (!primary?.path || primary.trustFailureKind) throw new Error('Invalid primary folder');
    await ipcService.invokeDomain(IPC_DOMAINS.WORKSPACE, 'setCurrent', { dir: primary.path });
    onRestore(primary.path);
  };

  const choose = async () => {
    // The workspace picker switches directories before trust can be checked.
    const path = isTauriMode() ? await pickNativeDirectory({ title: copy.chooseFolderAgain }) : null;
    if (!path) {
      if (isWebMode()) showWebDirectoryPickerHint(t.settings.workspace.actions.reselectWebHint);
      return;
    }
    const evaluation = await ipcService.invokeDomain<FolderTrustEvaluationView>(
      IPC_DOMAINS.FOLDER_TRUST, 'get', { workingDirectory: path },
    );
    if (evaluation.state === 'untrusted') setPending(evaluation);
    else if (evaluation.state === 'trusted') await restore(path);
    else toast.error(copy.folderActionFailed);
  };

  const decide = async (state: 'trusted' | 'blocked') => {
    if (!pending) return;
    const workingDirectory = pending.canonicalRealpath;
    const result = await ipcService.invokeDomain<FolderTrustEvaluationView>(
      IPC_DOMAINS.FOLDER_TRUST, 'set', { workingDirectory, state, decidedBy: 'sidebar-project' },
    );
    setPending(null);
    if (state === 'trusted' && result.state === 'trusted') await restore(workingDirectory);
    else if (state === 'trusted') toast.error(copy.folderActionFailed);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-1 px-1.5 pb-1">
      <span data-testid="sidebar-folder-missing" className="w-full text-[11px] font-medium leading-5 text-mark-warning">
        {copy.folderMissing}
      </span>
      <Button variant="secondary" size="sm" className="px-1.5!" disabled={busy} onClick={() => void run(choose)}>
        {copy.chooseFolderAgain}
      </Button>
      <Button variant="ghost" size="sm" className="px-1.5!" disabled={busy} onClick={() => void run(onArchive)}>
        {copy.removeFromSidebar}
      </Button>
      <FolderTrustDialog evaluation={pending} isBusy={busy} requireDangerousItems={false}
        onTrust={() => void run(() => decide('trusted'))}
        onBlock={() => void run(() => decide('blocked'))}
        onOpenSettings={() => { setPending(null); useAppStore.getState().openSettingsTab('workspace'); }}
      />
    </div>
  );
}
