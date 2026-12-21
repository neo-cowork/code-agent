import type { SwarmRunScope } from './swarm';

export interface TeamPost {
  seq: number;
  postId: string;
  revision?: number;
  kind: 'assign' | 'submit' | 'return' | 'accept' | 'block' | 'cancel';
  goalId: string;
  workstreamId: string;
  taskId: string;
  /** Host-authored attribution. A missing member denotes the host. */
  memberId?: string;
  version?: string;
  /** Empty for host-only receipts. */
  audience: string[];
  originalPostIds: string[];
  recordedAt: number;
}

export interface TeamRecordQuery extends SwarmRunScope {
  memberId?: string;
  after?: number;
  limit?: number;
}

interface TeamBlocker {
  blocker: 'assignment' | 'handoff';
  owner: string;
  taskId: string;
}

export interface TeamRecordPage {
  members?: Array<{
    memberId: string;
    status: string;
    received: number;
    applied: number;
    revision: number;
  }>;
  waiting?: 'approval' | 'input';
  stall?: TeamBlocker;
  /** All actionable waits in roster order, including the primary stall. */
  stallBlockers?: TeamBlocker[];
  posts: TeamPost[];
  through: number;
  nextAfter: number;
  hasMore: boolean;
  incomplete: boolean;
}
