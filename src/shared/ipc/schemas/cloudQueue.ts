import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema, IPCResponseSchema } from './core';

const snapshot = z.array(z.object({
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
