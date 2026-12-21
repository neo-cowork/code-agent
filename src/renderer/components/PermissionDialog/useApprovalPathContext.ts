import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { resolveApprovalWorkspaceRoot, type ApprovalPathContext } from './utils';

export function useApprovalPathContext(requestSessionId?: string | null): ApprovalPathContext {
  const homeDir = useAppStore((state) => state.hostHomeDir);
  const appWorkingDirectory = useAppStore((state) => state.workingDirectory);
  const workspaceRoot = useSessionStore(({ sessions, currentSessionId }) =>
    resolveApprovalWorkspaceRoot({ requestSessionId, sessions, currentSessionId, appWorkingDirectory }));
  return { homeDir, workspaceRoot };
}
