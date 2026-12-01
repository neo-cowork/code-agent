import { getManagedBrowserProviderAdapter } from '../../surfaceExecution/ManagedBrowserProviderAdapter';
import { getUserBrowserLinkService } from '../../surfaceExecution/UserBrowserLinkService';
import { browserPool } from '../browserPool';
import { createLogger } from '../logger';
import { hasManagedBrowserActivity } from './managedBrowserActivity';

const logger = createLogger('IdleManagedBrowsers');

type InUseGuard = 'pool-in-use' | 'activity' | 'lease';
type SkippedBrowser = {
  key: string;
  reason: InUseGuard | 'no-managed-process';
  guards?: InUseGuard[];
  bindingKinds?: Array<'panel' | 'agent'>;
};

/** Synchronous lease check + bounded SIGTERM; never wait for Playwright close or a drain. */
export function closeIdleManagedBrowsers(reason: 'shell-exit-resident' | 'residency-idle' | 'shutdown'): {
  closed: number;
  skipped: SkippedBrowser[];
} {
  let closed = 0;
  const skipped: SkippedBrowser[] = [];
  for (const { key, service, inUse } of browserPool.managedServices()) {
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
    if (outcome === 'terminated') closed += 1;
    else skipped.push({ key, reason: outcome === 'in-use' ? 'lease' : outcome });
  }
  logger.info(`[managed-browser.idle-close] reason=${reason} closed=${closed} skipped-because-in-use=${skipped.filter((entry) => entry.reason !== 'no-managed-process').length} skipped=${JSON.stringify(skipped)}`);
  return { closed, skipped };
}

/** End the detached shell's browser panel runs before checking process ownership. */
export async function closeDetachedManagedBrowsers(reason: 'shell-exit-resident' | 'residency-idle') {
  await getUserBrowserLinkService().endAll('shell-exit');
  return closeIdleManagedBrowsers(reason);
}
