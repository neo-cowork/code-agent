import { getManagedBrowserProviderAdapter } from '../../surfaceExecution/ManagedBrowserProviderAdapter';
import { getUserBrowserLinkService } from '../../surfaceExecution/UserBrowserLinkService';
import { browserPool } from '../browserPool';
import { createLogger } from '../logger';
import { hasManagedBrowserActivity } from './managedBrowserActivity';

const logger = createLogger('IdleManagedBrowsers');

type CloseReason = 'shell-exit-resident' | 'residency-idle' | 'shutdown';

type InUseGuard = 'pool-in-use' | 'activity' | 'lease';
type SkippedBrowser = {
  key: string;
  reason: InUseGuard | 'no-managed-process' | 'close-failed';
  guards?: InUseGuard[];
  bindingKinds?: Array<'panel' | 'agent'>;
};

function collectIdleManagedBrowsers(bundledCloses?: Map<string, Promise<void>>) {
  let closed = 0;
  const skipped: SkippedBrowser[] = [];
  for (const { key, service, inUse } of browserPool.managedServices()) {
    try {
      const guards: InUseGuard[] = [];
      if (inUse) guards.push('pool-in-use');
      if (hasManagedBrowserActivity(service)) guards.push('activity');
      if (service.isLeaseInUse()) guards.push('lease');
      const [guard] = guards;
      if (guard) {
        const bindingKinds = guards.includes('lease')
          ? getManagedBrowserProviderAdapter().getLeaseBindingKinds(service)
          : undefined;
        skipped.push({ key, reason: guard, guards, ...(bindingKinds && { bindingKinds }) });
        continue;
      }
      const outcome = service.terminateIdleManagedProcess();
      if (outcome === 'terminated') {
        closed += 1;
        continue;
      }
      if (outcome === 'no-managed-process' && bundledCloses) {
        const closing = service.closeIdleBundledBrowser();
        if (closing) {
          bundledCloses.set(key, closing);
          continue;
        }
      }
      skipped.push({ key, reason: outcome === 'in-use' ? 'lease' : outcome });
    } catch (error) {
      skipped.push({ key, reason: 'close-failed' });
      logger.warn('Failed to close idle managed browser', { key, error });
    }
  }
  return { closed, skipped };
}

function reportIdleClose(reason: CloseReason, result: ReturnType<typeof collectIdleManagedBrowsers>) {
  const skippedInUse = result.skipped.filter((entry) => entry.guards || entry.reason === 'lease').length;
  logger.info(`[managed-browser.idle-close] reason=${reason} closed=${result.closed} skipped-because-in-use=${skippedInUse} skipped=${JSON.stringify(result.skipped)}`);
  return result;
}

/** Keep the shutdown preflight synchronous for owned system-Chrome processes. */
export function closeIdleManagedBrowsers(reason: CloseReason) {
  return reportIdleClose(reason, collectIdleManagedBrowsers());
}

/** Release panel runs, then wait for Playwright-owned Chromium before the daemon rechecks exit. */
export async function closeDetachedManagedBrowsers(reason: 'shell-exit-resident' | 'residency-idle') {
  try {
    await getUserBrowserLinkService().endAll('shell-exit');
  } catch (error) {
    logger.warn('Failed to release browser panels on shell exit', { error });
  }
  const bundledCloses = new Map<string, Promise<void>>();
  const result = collectIdleManagedBrowsers(bundledCloses);
  await Promise.all(Array.from(bundledCloses, async ([key, closing]) => {
    try {
      await closing;
      result.closed += 1;
    } catch (error) {
      result.skipped.push({ key, reason: 'close-failed' });
      logger.warn('Failed to close idle bundled Chromium', { key, error });
    }
  }));
  return reportIdleClose(reason, result);
}
