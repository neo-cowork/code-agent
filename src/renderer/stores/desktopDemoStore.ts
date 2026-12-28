import { create } from 'zustand';
import { WorkspaceSchemas } from '@shared/ipc/schemas/workspace';
import { typedInvokeDomain } from '../services/typedInvoke';

type Command = 'desktopAvailable' | 'desktopAllow' | 'desktopList' | 'desktopStart' |
  'desktopState' | 'desktopFinish' | 'desktopDiscard' |
  'desktopReplayAccess' | 'desktopReplayWorkbooks' | 'desktopReplaySkills' | 'desktopReplayTrial' |
  'desktopReplayProgress' | 'desktopReplayRun' | 'desktopReplayState' | 'desktopReplayStop';
export async function desktopRequest<T>(action: Command, conversationId?: string, extra?: Record<string, unknown>) {
  const result = await typedInvokeDomain(WorkspaceSchemas.REQUEST, { action, payload: { conversationId, ...extra } }) as {
    success: boolean; data: T; error?: { message?: string } | string;
  };
  if (!result?.success) throw new Error(typeof result?.error === 'string' ? result.error : result?.error?.message);
  return result.data;
}

export const useDesktopDemoStore = create<{ session?: string }>(() => ({}));
