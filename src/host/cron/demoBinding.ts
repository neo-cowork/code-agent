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
