export const EXPERT_THREAD_METADATA_KEY = 'expertThread';

export interface PersistedExpertThread {
  roleId: string;
  setAt: number;
}

export function readPersistedExpertThread(
  metadata: Record<string, unknown> | undefined,
): PersistedExpertThread | null {
  const raw = metadata?.[EXPERT_THREAD_METADATA_KEY] ?? metadata?.expertSide;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const marker = raw as Record<string, unknown>;
  if (typeof marker.roleId !== 'string' || marker.roleId.length === 0) return null;
  if (typeof marker.setAt !== 'number') return null;
  return { roleId: marker.roleId, setAt: marker.setAt };
}

export interface ExpertHomeRequest {
  roleId: string;
  title?: string;
  workspaceSessionId?: string;
  choiceId?: string;
}

export interface ExpertChatLink {
  sessionId: string;
  title: string;
  workspace: string | null;
  updatedAt: number;
}

export type ExpertHomeResult =
  | { kind: 'home'; sessionId: string }
  | { kind: 'choose'; candidates: ExpertChatLink[] };

export interface ExpertHomeLinks {
  homes: ExpertChatLink[];
  sides: (ExpertChatLink & { busy: boolean })[];
}
