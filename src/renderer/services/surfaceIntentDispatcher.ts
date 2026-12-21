import { selectActiveBrowserSurfaceSessionV1, useSurfaceExecutionStore } from '../stores/surfaceExecutionStore';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import {
  deriveSurfaceIntentTurnId,
  type SurfaceArtifact,
  type SurfaceIntentDecision,
} from '../utils/surfaceIntent';
import { requestSurfaceIntent } from './surfaceIntentRuntime';

// Delegation can announce background work before the first browser session exists.
// It must not consume the turn's focus before the user can see the page or keep reading a file.
export function shouldRevealBackgroundActivity(state: Pick<ReturnType<typeof useSessionStore.getState>, 'messages' | 'isHydratingSession'>): boolean {
  // On session switch the task list can arrive before the user message that determines focus.
  if (state.isHydratingSession) return false;
  const prompt = state.messages.findLast(message => message.role === 'user' && !message.isMeta
    && message.metadata?.workbench?.runtimeInputMode !== 'supplement');
  return !prompt || !isBrowserTask(prompt.content);
}

function isBrowserTask(text: string): boolean {
  return wantsBrowserScene(text)
    || /下载|填(?:写|报)?.{0,8}表|查(?:看|询)?订单|(?:用|启动|通过|在).{0,8}(?:浏览器|网页|网站)|(?:调研|浏览|访问|查找|核对).{0,60}(?:网页|网站|https?:\/\/)|\b(?:download|fill (?:in |out )?(?:the |a )?form|check (?:my )?orders?|(?:use|using|via|in) (?:the |a )?(?:neo )?(?:managed )?(?:browser|chrome)|(?:research|visit).{0,60}https?:\/\/)/i.test(text);
}

function wantsBrowserScene(text: string): boolean {
  if (/后台|in the background|without opening/i.test(text)) return false;
  const request = text.split(/[,，。！？;；]|\bbut\b/i).filter(clause =>
    !/(?:不要|不用|无需|别|don't|do not|never|no need to)\s*(?:再|自动|auto[- ]?)?(?:打开|展示|显示|查看|对照|标注|验收|open|show|compare|annotate|inspect|review)/i.test(clause),
  ).join(' ');
  return /(?:打开|展示|显示|查看|对照|标注|验收).{0,32}(?:https?:\/\/|网页|页面|网站|浏览器|主页|首页|官网|[\w-]+\.[a-z]{2,})|(?:网页|网站|页面).{0,16}(?:对照|标注|验收)|\b(?:open|show|compare|annotate|inspect|review)\b.{0,48}(?:https?:\/\/|\b(?:pages?|websites?|sites?|browser|tabs?)\b|[\w-]+\.[a-z]{2,})/i.test(request);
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
    if (!prompt || prompt.timestamp > browser.session.startedAt || !wantsBrowserScene(prompt.content)) return null;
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
      appState.openPreview(decision.filePath, { source: 'auto' });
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
