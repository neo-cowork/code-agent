import type { SwarmRunScope } from './swarm';

export interface TeamPost {
  seq: number;
  postId: string;
  revision?: number;
  /** `revise` records that a member received a new scope. Only `assign` hands work to anyone. */
  kind: 'assign' | 'revise' | 'submit' | 'return' | 'accept' | 'block' | 'cancel';
  /** The scope the user gave in the main conversation when naming this member. Never a private note. */
  assignment?: string;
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

/** The provider and model a member was dispatched on, from its own run checkpoint. */
export interface TeamMemberModel {
  memberId: string;
  provider: string;
  model: string;
}

export interface TeamRecordPage {
  brief?: { taskId: string; itemId: string };
  members?: Array<{
    memberId: string;
    divisionDuty?: 'author' | 'review' | 'lead';
    role?: string;
    explicitName?: string;
    status: string;
    received: number;
    applied: number;
    revision: number;
    /** The last revision that named this member. Absent until one does. */
    assigned?: number;
    /** Still waiting for the user to name this member in the main conversation. */
    assignable?: true;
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
  /** Only members that were dispatched. A member that has not started has no actual model yet. */
  models: TeamMemberModel[];
}
