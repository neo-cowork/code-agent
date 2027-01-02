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

/** Task states in which an expert is getting on with the work. Paused and stopped chats are not. */
export function isWorkingTaskStatus(status: string | undefined): boolean {
  return status === 'running' || status === 'queued' || status === 'cancelling';
}

export type ExpertRosterChatKind = 'home' | 'side' | 'wake' | 'other';

export interface ExpertRosterChat extends ExpertChatLink {
  kind: ExpertRosterChatKind;
  busy: boolean;
  waiting: boolean;
  workspaceKey?: string;
  bound?: boolean;
  /** Latest visible request in this chat, shortened. Only set while the chat is waiting or busy. */
  currentTask?: string;
}

export interface ExpertRosterActivityRequest {
  /** Chats holding an unsent draft on this device. The host cannot see drafts. */
  draftSessionIds?: string[];
}

export type ExpertRosterActivity = Record<string, ExpertRosterChat[]>;
