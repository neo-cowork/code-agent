import { IPC_DOMAINS } from '@shared/ipc';
import { toast, useToastStore } from '../hooks/useToast';
import ipcService from './ipcService';
import { pickNativeDirectory } from './tauriPluginFacade';
import { isTauriMode, isWebMode } from '../utils/platform';

export function showWebDirectoryPickerHint(message: string): void {
  const { toasts, removeToast } = useToastStore.getState();
  for (const existing of toasts) {
    if (existing.message === message) {
      removeToast(existing.id);
    }
  }
  toast.info(message);
}

export async function pickWorkingDirectory(title?: string): Promise<string | null> {
  if (isTauriMode()) {
    const dir = await pickNativeDirectory(title ? { title } : {});
    if (!dir) {
      return null;
    }
    await ipcService.invokeDomain<string | null>(IPC_DOMAINS.WORKSPACE, 'setCurrent', { dir });
    return dir;
  }
  if (isWebMode()) {
    return null;
  }
  return ipcService.invokeDomain<string | null>(IPC_DOMAINS.WORKSPACE, 'selectDirectory');
}
