import { beginManagedBrowserActivity } from '../../services/infra/browser/managedBrowserActivity';
import { browserPool } from '../../services/infra/browserPool';
import type { BrowserService } from '../../services/infra/browserService';
import type { Tool } from '../types';

type Prefetch = (service: BrowserService) => BrowserService;

export function withBrowserActionPrefetch(
  execute: (...args: [...Parameters<Tool['execute']>, Prefetch]) => ReturnType<Tool['execute']>,
): Tool['execute'] {
  return async (params, context) => {
    let finish: (() => Promise<void>) | undefined;
    try {
      return await execute(params, context, (service) => {
        const endActivity = beginManagedBrowserActivity(service);
        finish = async () => {
          endActivity();
          await browserPool.releaseUnusedService(service);
        };
        return service;
      });
    } finally {
      await finish?.();
    }
  };
}
