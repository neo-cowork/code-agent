import { createLogger } from '../../services/infra/logger';
import { diagnostic, type ASSET } from './protocol';

const logger = createLogger('BrowserHost');
const pending = new Map<typeof ASSET, Promise<boolean>>();

export function prepareAsset(id: typeof ASSET): Promise<boolean> {
  const existing = pending.get(id);
  if (existing) return existing;
  const task = import('../../services/cloud/updateService').then(async (service) => {
    if (!service.isUpdateServiceInitialized()) return false;
    await service.prepareRuntimeAssetOnDemand(id);
    return true;
  }).catch((error: unknown) => {
    logger.warn('Runtime asset preparation failed', { id, detail: diagnostic(error) });
    return false;
  }).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}
