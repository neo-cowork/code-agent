import { useEffect } from 'react';
import { IPC_CHANNELS } from '@shared/ipc';
import ipcService from '../services/ipcService';
import { isNativeCommandRuntimeAvailable, invokeNativeCommandAction } from '../services/nativeCommandFacade';
import { settleScreenAnnotation } from '../services/surfaceExecutionClient';

export function useScreenAnnotation(): void {
  useEffect(() => {
    const off = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      if (event.type !== 'screen_annotation' || event.data.phase !== 'show') return;
      // Browser tabs receive the same broadcast. Only the desktop can confirm its outcome.
      if (!isNativeCommandRuntimeAvailable()) return;
      const { id, x, y, width, height, caption, durationMs } = event.data;
      void invokeNativeCommandAction('startScreenAnnotation', { x, y, width, height, caption, durationMs })
        .then(() => settleScreenAnnotation({ id, shown: true }))
        .catch((error) => {
          console.warn('Screen annotation failed', error);
          return settleScreenAnnotation({ id, shown: false });
        });
    });
    return () => {
      off?.();
      if (isNativeCommandRuntimeAvailable()) {
        void invokeNativeCommandAction('endScreenAnnotation')
          .catch((error) => console.warn('Screen annotation cleanup failed', error));
      }
    };
  }, []);
}
