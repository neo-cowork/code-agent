export const EXPERT_THREAD_METADATA_KEY = 'expertThread';

export interface PersistedExpertThread {
  roleId: string;
  setAt: number;
}

export function readPersistedExpertThread(
  metadata: Record<string, unknown> | undefined,
): PersistedExpertThread | null {
  const raw = metadata?.[EXPERT_THREAD_METADATA_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const marker = raw as Record<string, unknown>;
  if (typeof marker.roleId !== 'string' || marker.roleId.length === 0) return null;
  if (typeof marker.setAt !== 'number') return null;
  return { roleId: marker.roleId, setAt: marker.setAt };
}

// A fork carries the speaker identity but is never itself a home marker.
export function readPersistedExpertIdentity(metadata: Record<string, unknown> | undefined) {
  const thread = readPersistedExpertThread(metadata);
  if (thread) return thread;
  const side = metadata?.expertSide;
  if (!side || typeof side !== 'object' || !('homeId' in side) || typeof side.homeId !== 'string' || !side.homeId) return null;
  return readPersistedExpertThread({ [EXPERT_THREAD_METADATA_KEY]: side });
}

export interface ExpertHomeRequest {
  roleId: string;
  title?: string;
  workspaceSessionId?: string;
  choiceId?: string;
  /** Draft intent only applies when creating a new home. */
  memoryMode?: 'off';
}

export interface ExpertChatLink {
  sessionId: string;
  title: string;
  workspace: string | null;
  updatedAt: number;
}

export type ExpertHomeResult =
  | { kind: 'archivedProject' }
  | { kind: 'home'; sessionId: string }
  | { kind: 'choose'; candidates: ExpertChatLink[] };

export interface ExpertHomeLinks {
  homes: ExpertChatLink[];
  sides: (ExpertChatLink & { busy: boolean })[];
}

export type ExpertRosterChatKind = 'home' | 'side' | 'wake' | 'other';

export interface ExpertRosterChat extends ExpertChatLink {
  kind: ExpertRosterChatKind;
  busy: boolean;
  waiting: boolean;
  workspaceKey?: string;
  bound?: boolean;
}

export type ExpertRosterActivity = Record<string, ExpertRosterChat[]>;
