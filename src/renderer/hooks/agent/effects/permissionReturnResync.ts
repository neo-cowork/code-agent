import { RENDERER_POLLING } from '@shared/constants';
import type { PermissionRequest } from '@shared/contract';
import { IPC_CHANNELS } from '@shared/ipc';
import ipcService from '../../../services/ipcService';
import { createLogger } from '../../../utils/logger';

const logger = createLogger('permissionReturnResync');

export function subscribePermissionReturnResync(apply: (request: PermissionRequest) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let invalidated = false;
  let disposed = false;

  function schedule(): void {
    if (!ipcService.isAvailable() || document.visibilityState !== 'visible' || timer !== undefined || inFlight) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (document.visibilityState === 'visible') void refresh();
    }, RENDERER_POLLING.PERMISSION_RETURN_RESYNC_DELAY);
  }

  async function refresh(): Promise<void> {
    inFlight = true;
    invalidated = false;
    try {
      const requests = await ipcService.invoke(IPC_CHANNELS.AGENT_LIST_PENDING_PERMISSIONS);
      if (disposed || invalidated || document.visibilityState !== 'visible') return;
      if (!Array.isArray(requests)) {
        logger.warn('Pending permission resync returned no snapshot');
        return;
      }
      logger.debug('Pending permission resync fetched on visibility or focus', { count: requests.length });
      for (const request of requests) {
        if (!request.resolved) apply(request);
      }
    } catch (error) {
      logger.warn('Pending permission resync failed', { error });
    } finally {
      inFlight = false;
      if (invalidated && !disposed) schedule();
    }
  }

  function invalidate(): void {
    // A resolution or a hide/show cycle can overtake the HTTP response.
    if (inFlight) invalidated = true;
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === 'visible') schedule();
    else invalidate();
  }

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', schedule);
  return {
    invalidate,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', schedule);
    },
  };
}
