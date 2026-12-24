import { selectActiveBrowserSurfaceSessionV1, useSurfaceExecutionStore } from '../stores/surfaceExecutionStore';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import {
  deriveSurfaceIntentTurnId,
  type SurfaceArtifact,
  type SurfaceIntentDecision,
} from '../utils/surfaceIntent';
import { browserIntent } from '../utils/browserIntent';
import { requestSurfaceIntent } from './surfaceIntentRuntime';

// Delegation can announce background work before the first browser session exists.
// It must not consume the turn's focus before the user can see the page or keep reading a file.
export function shouldRevealBackgroundActivity(state: Pick<ReturnType<typeof useSessionStore.getState>, 'messages' | 'isHydratingSession'>): boolean {
  // On session switch the task list can arrive before the user message that determines focus.
  if (state.isHydratingSession) return false;
  const prompt = state.messages.findLast(message => message.role === 'user' && !message.isMeta
    && message.metadata?.workbench?.runtimeInputMode !== 'supplement');
  return !prompt || browserIntent(prompt.content) === 'none';
}

export function openSurfaceForArtifact(input: {
  artifact: SurfaceArtifact;
  artifactSessionId?: string;
}): SurfaceIntentDecision | null {
  const sessionState = useSessionStore.getState();
  const currentSessionId = sessionState.currentSessionId;
  // A direct workbench request has no running surface. Only automatic session-start
  // notifications need to establish viewing intent before consuming the turn's focus.
  const browser = input.artifact.kind === 'managed-browser' && selectActiveBrowserSurfaceSessionV1(
    useSurfaceExecutionStore.getState().sessionsByScope, currentSessionId, { excludeUserOpened: true, managedOnly: true },
  );
  if (browser) {
    const prompt = sessionState.messages.findLast(message => message.role === 'user' && !message.isMeta
      && message.metadata?.workbench?.runtimeInputMode !== 'supplement');
    if (!prompt || prompt.timestamp > browser.session.startedAt || browserIntent(prompt.content) !== 'show') return null;
  }
  const decision = requestSurfaceIntent({
    artifact: input.artifact,
    artifactSessionId: input.artifactSessionId,
    currentSessionId,
    turnId: deriveSurfaceIntentTurnId(sessionState.messages),
  });
  if (!decision) return null;

  const appState = useAppStore.getState();
  switch (decision.view) {
    case 'workspace-preview':
      appState.openWorkspacePreview({ source: 'auto' });
      break;
    case 'file-preview':
      appState.openPreview(decision.filePath, { source: 'auto', artifactSessionId: input.artifactSessionId });
      break;
    case 'design-canvas':
      appState.openWorkbenchTab('design-canvas', { source: 'auto' });
      break;
    case 'task-monitor':
      appState.openWorkbenchTab('task', { source: 'auto' });
      appState.setTaskPanelTab('monitor');
      break;
    case 'browser':
      appState.openWorkbenchTab('browser', { source: 'auto' });
      break;
    case 'terminal':
      appState.openWorkbenchTab('terminal', { source: 'auto' });
      break;
  }
  return decision;
}
