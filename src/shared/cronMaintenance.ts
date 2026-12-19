import { BUILTIN_MAINTENANCE_JOB_TAGS } from './constants/memory';

type MaintenanceTag = typeof BUILTIN_MAINTENANCE_JOB_TAGS[keyof typeof BUILTIN_MAINTENANCE_JOB_TAGS];
const maintenanceTags = new Set<string>(Object.values(BUILTIN_MAINTENANCE_JOB_TAGS));

export function isMaintenanceTag(tag: string): tag is MaintenanceTag {
  return maintenanceTags.has(tag);
}
