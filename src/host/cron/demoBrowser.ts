import { createLogger } from '../services/infra/logger';
import { DEMO_OBSERVATION } from '../../shared/constants/timeouts';
import { getBrowserService } from '../services/infra/browserPool';
import { withManagedBrowserActivity } from '../services/infra/browser/managedBrowserActivity';
import type { replayDemo } from '../services/surfaceExecution/demoTrial';

let temporaryOwner: string | undefined;
let users = 0;

export async function withPersonalBrowser<T>(startUrl: string,
  replay: (source: Parameters<typeof replayDemo>[0], allowed: (url: string) => boolean) => Promise<T>) {
  const service = getBrowserService(null);
  return withManagedBrowserActivity(service, async () => {
    users++;
    const heartbeat = setInterval(() => service.noteUserActivity(), DEMO_OBSERVATION.refreshMs);
    try {
      if (!service.isRunning()) {
        temporaryOwner ??= 'routine-' + crypto.randomUUID();
        await service.ensureSession('about:blank', {
          mode: 'headless', profileMode: 'persistent', leaseOwner: temporaryOwner,
        });
      }
      const context = service.getActiveTab()?.page.context();
      const browser = context?.browser();
      if (!context || !browser || service.getSessionState().profileMode !== 'persistent' ||
          !service.isUrlAllowed(startUrl)) throw new Error('DEMO_UNAVAILABLE');
      const cookies = await context.cookies(startUrl);
      const origin = new URL(startUrl).origin;
      const origins = (await context.storageState()).origins.filter(item => item.origin === origin)
        .map(item => ({ origin, localStorage: item.localStorage }));
      return await replay({ startUrl, browser, storageState: { cookies, origins } }, url => service.isUrlAllowed(url));
    } finally {
      clearInterval(heartbeat);
      if (--users === 0 && temporaryOwner) {
        const lease = service.getSessionState().lease;
        const ours = lease?.status === 'active' && lease.owner === temporaryOwner;
        temporaryOwner = undefined;
        if (ours) await service.close().catch(() => createLogger('CronDemo').warn('Could not close temporary browser'));
      }
    }
  });
}
