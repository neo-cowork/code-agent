import type { SwarmRunScope } from './swarm';

export interface TeamPost {
  seq: number;
  postId: string;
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

export interface TeamRecordPage {
  posts: TeamPost[];
  through: number;
  nextAfter: number;
  hasMore: boolean;
  incomplete: boolean;
}
