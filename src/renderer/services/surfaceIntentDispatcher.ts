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
  return !prompt || browserIntent(prompt.content) === 'none';
}

// Both the early task signal and the later managed session must agree on who owns focus.
function browserIntent(prompt: string): 'none' | 'inline' | 'show' {
  // A named admin console is the destination. Keep any separate background instruction intact.
  const text = prompt.replace(/(?:管理|商家|商户|卖家|运营|店铺|网站|系统|管理员)后台|后台(?=页面|首页|(?:管理|演示|登录|设置|详情)页)|官方网站|官网/g, 'website');
  const background = /后台|in the background|without opening/i.test(text);
  const requests = text.split(/[,，。！？;；!?]|\.\s+|\bbut\b/i).filter(clause =>
    !/(?:不要|不用|无需|别|don't|do not|never|no need to)\s*(?:再|自动|auto[- ]?)?(?:打开|展示|显示|查看|对照|标注|验收|open|show|compare|annotate|inspect|review)/i.test(clause),
  );
  const asksToView = /(?:打开|展示|显示|查看|标注|验收).{0,32}(?:https?:\/\/|网页|页面|链接|网站|website|浏览器|主页|首页|[\w-]+\.[a-z]{2,})|(?:网页|网站|website|页面).{0,16}(?:标注|验收)|\b(?:open|show|annotate|inspect|review)\b.{0,48}(?:https?:\/\/|\b(?:pages?|links?|websites?|sites?|browser|tabs?)\b|[\w-]+\.[a-z]{2,})/i;
  // A site can be the source of a comparison. Require the page itself as the
  // object, or a trailing request to compare the pages already named.
  const pageComparison = /对照.{0,24}(?:(?:网页|页面|链接|网站|website|主页|首页)(?=\s*(?:$|和|与|并|再|吧|一下|给我看|让我看|供我|展示|的布局|的设计))|https?:\/\/|[\w-]+\.[a-z]{2,})|(?:网页|网站|website|页面|首页).{0,16}对照(?:分析)?(?:一下)?[吧\s]*$/i;
  const englishPageComparison = /\bcompare\s+(?:(?!(?:on|from|at|across|between|via|using|of|for|in)\b)[\w-]+\s+){0,6}(?:(?:pages?|links?|websites?|sites?|tabs?)\b(?=\s*(?:[.]?$|and\b|with\b|of\b|side by side))|https?:\/\/|[\w-]+\.[a-z]{2,})/i;
  if (!background && requests.some(clause =>
    asksToView.test(clause) || pageComparison.test(clause) || englishPageComparison.test(clause),
  )) return 'show';
  // Even a suppressed viewing request must not cause the task tab to open instead.
  const siteTask = /(?:用|启动|通过|在|去).{0,8}(?:浏览器|网页|网站|website)|(?:调研|浏览|访问|查找|核对|修改|调整|更改).{0,60}(?:浏览器|网页|网站|website|https?:\/\/)|(?:网页|网站|website).{0,24}(?:设置|配置|报价|价格|订单|调研)/i;
  const englishSiteTask = /\b(?:research|visit|change|update|adjust|configure)\b.{0,60}(?:https?:\/\/|\b(?:websites?|sites?|admin portal)\b)|\b(?:websites?|sites?|admin portal)\b.{0,32}\bsettings\b/i;
  const operation = /下载|填(?:写|报)?.{0,8}表|查(?:看|询)?订单|\b(?:download|fill (?:in |out )?(?:the |a )?form|check (?:my )?orders?|(?:use|using|via|in) (?:the |a )?(?:neo )?(?:managed )?(?:browser|chrome))/i;
  const siteComparison = /(?:网页|网站|website|页面|首页).{0,16}对照|对照.{0,32}(?:网页|网站|website|页面|链接|主页|首页|https?:\/\/|[\w-]+\.[a-z]{2,})|\bcompare\b.{0,48}(?:https?:\/\/|\b(?:pages?|links?|websites?|sites?|tabs?)\b|[\w-]+\.[a-z]{2,})/i;
  return asksToView.test(text) || siteComparison.test(text) || siteTask.test(text) || englishSiteTask.test(text) || operation.test(text)
    ? 'inline' : 'none';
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
