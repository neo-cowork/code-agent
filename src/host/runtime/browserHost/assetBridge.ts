import type { ASSET } from './protocol';

const pending = new Map<typeof ASSET, Promise<boolean>>();

export function prepareAsset(id: typeof ASSET): Promise<boolean> {
  const existing = pending.get(id);
  if (existing) return existing;
  const task = import('../../services/cloud/updateService').then(async (service) => {
    if (!service.isUpdateServiceInitialized()) return false;
    await service.prepareRuntimeAssetOnDemand(id);
    return true;
  }).catch(() => false).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}
