// ============================================================================
// Worktree Domain Schemas - domain:worktree action contract
// ============================================================================

import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema } from './core';

const WorktreeDomainRequestSchema = z.object({
  action: z.enum([
    'attach',
    'create',
    'detectRepos',
    'discard',
    'getDiff',
    'list',
    'merge',
    'updateStatus',
  ]),
  payload: z.unknown().optional(),
  requestId: z.string().optional(),
});

export type WorktreeDomainRequest = z.infer<typeof WorktreeDomainRequestSchema>;

export const WorktreeSchemas = {
  REQUEST: channelSchema({ channel: IPC_DOMAINS.WORKTREE, payload: WorktreeDomainRequestSchema }),
  ACTIONS: WorktreeDomainRequestSchema.shape.action.options,
} as const;
