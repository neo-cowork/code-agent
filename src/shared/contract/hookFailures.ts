import { z } from 'zod';

export const hookFailuresSchema = z.array(z.object({
  kind: z.enum([
    'timeout', 'not_found', 'exit_error', 'invalid_config', 'access_denied',
    'request_rejected', 'request_failed', 'unknown',
  ]),
  name: z.string().optional(),
  source: z.enum(['global', 'project']),
}));

// Only short, human-readable labels. Never derive a label from executable text.
export function readableRuleName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const label = value.trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ()（）&'-]{0,79}$/u.test(label)) return undefined;
  if (/\s-|&&/.test(label)) return undefined;
  return label;
}
