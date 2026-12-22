import { isDeepStrictEqual } from 'node:util';
import type { CronJobDefinition } from '../../shared/contract/cron';
import { isCronJobRunnable } from '../../shared/utils/cronLoginWallPause';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

export const demoActionSchema = z.object({
  type: z.literal('demonstration'),
  roleId: z.string().min(1),
  skillId: z.string().startsWith('browser-steps-'),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  startUrl: z.string().refine(value => {
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  }),
  folder: z.string().refine(isAbsolute),
  answers: z.array(z.union([z.literal('lastWeek'), z.object({ text: z.string().trim().min(1) }).strict()])),
  stop: z.enum(['revoked', 'expert', 'folder', 'changed', 'disabled']).optional(),
}).strict();

// Cannot cross JSON IPC. Only the dedicated host route may bind a demonstration.
export const demoWriter = Symbol('demoWriter');

// Reconciliation deserializes a fresh action, even when the binding is unchanged.
export function sameRoutine(live: CronJobDefinition | null | undefined, expected: CronJobDefinition) {
  return !!live && live.id === expected.id && live.action.type === 'demonstration' &&
    live.enabled === expected.enabled && isCronJobRunnable(live) === isCronJobRunnable(expected) &&
    live.schedule.type === 'cron' && expected.schedule.type === 'cron' &&
    live.schedule.expression === expected.schedule.expression && live.schedule.timezone === expected.schedule.timezone &&
    isDeepStrictEqual(live.action, expected.action);
}
