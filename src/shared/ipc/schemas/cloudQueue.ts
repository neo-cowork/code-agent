import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema, IPCResponseSchema } from './core';

export const cloudBudgetBlockSchema = z.object({
  code: z.enum(['CLOUD_BUDGET_REACHED', 'CLOUD_USAGE_UNAVAILABLE']),
  limit: z.number().finite().nonnegative().nullable(),
  resetAt: z.number().int().positive().max(8640000000000000).nullable(),
});

const snapshot = z.array(z.object({
  budgetBlock: cloudBudgetBlockSchema.optional(),
  sessionId: z.string(),
  runId: z.string(),
  queuePosition: z.number().int().positive(),
  ahead: z.number().int().nonnegative(),
  estimatedStartAt: z.number().int().positive().optional(),
}));

export type CloudQueueSnapshot = z.infer<typeof snapshot>;

export const CloudQueueSchemas = {
  REQUEST: channelSchema({
    channel: IPC_DOMAINS.CLOUD_QUEUE,
    payload: z.object({ action: z.literal('snapshot') }),
    response: IPCResponseSchema(snapshot),
  }),
};
