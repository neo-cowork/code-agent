import { useEffect } from 'react';
import type { CuaGraceCancel } from '@shared/contract/surfaceExecution';
import { IPC_CHANNELS } from '@shared/ipc';
import { getSurfaceExecutionTranslations } from '../i18n/surfaceExecution';
import ipcService from '../services/ipcService';
import { isNativeCommandRuntimeAvailable, invokeNativeCommandAction } from '../services/nativeCommandFacade';
import { cancelCuaGrace } from '../services/surfaceExecutionClient';
import { listenTauriEvent } from '../services/tauriPluginFacade';
import { useAppStore } from '../stores/appStore';

export function useHaloCountdown(): void {
  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable()) return;
    const active = new Set<string>();
    const listener = listenTauriEvent<CuaGraceCancel>('cua-grace-cancel', ({ payload }) => {
      const { graceId, reason } = payload;
      if (active.has(graceId)) {
        void cancelCuaGrace({ graceId, reason }).catch(error => console.warn('Halo cancel failed', error));
      }
    }).catch(error => console.warn('Halo cancel listener failed', error));

    function end(graceId: string) {
      if (!active.delete(graceId)) return;
      void invokeNativeCommandAction('endHaloCountdown', { graceId })
        .catch(error => console.warn('Halo countdown cleanup failed', error));
    }

    const off = ipcService.on(IPC_CHANNELS.AGENT_EVENT, event => {
      if (event.type !== 'cua_grace_countdown') return;
      const { phase, graceId, durationMs, label } = event.data;
      if (phase === 'end') return end(graceId);
      if (active.has(graceId)) return;
      active.add(graceId);
      const copy = getSurfaceExecutionTranslations(useAppStore.getState().language).countdown;
      // Keep the seconds visible even for long accessibility labels.
      const chars = Array.from(label.replaceAll('{n}', '…'));
      const short = chars.length > 16 ? chars.slice(0, 15).join('') + '…' : chars.join('');
      const title = label ? copy.click.replace('{label}', () => short) : copy.step;
      void invokeNativeCommandAction('startHaloCountdown', { graceId, durationMs, title, hint: copy.hint })
        .catch(error => console.warn('Halo countdown failed', error));
    });
    return () => {
      off?.();
      active.forEach(end);
      void listener.then(unlisten => unlisten?.());
    };
  }, []);
}
