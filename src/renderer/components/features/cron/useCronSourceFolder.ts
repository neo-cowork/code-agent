import { useSessionStore } from '../../../stores/sessionStore';

export function useCronSourceFolder(sourceSessionId?: string) {
  return useSessionStore((state) => sourceSessionId
    ? state.sessions.find((session) => session.id === sourceSessionId)?.workingDirectory ?? undefined
    : undefined);
}
