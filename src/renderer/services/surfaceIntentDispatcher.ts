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

// URLs identify sources. Mask their contents before looking for instructions or page nouns.
const source = /https?:\/\/[^\s，。！？；、\u4e00-\u9fff]+|\b[\w-]+(?:\.[\w-]+)*\.(?!(?:pptx?|xlsx?|docx?|pdf|md|csv|txt)\b)[a-z]{2,}\b/gi;
const page = /网页|页面|链接|网站|主页|首页|\b(?:pages?|links?|websites?|sites?|tabs?|admin portal)\b/i;
const background = /后台|\bin the background\b|without opening/i;
const delegated = /委派|委托|派助手|\bdelegate\b/i;
const negated = /(?:不要|不用|无需|别|don't|do not|never|no need to)\s*(?:再|自动|auto[- ]?)?(?:打开|展示|显示|查看|并排|对照|比较|对比|标注|验收|给我看|让我看|open|show|compare|annotate|inspect|review)/i;
const compare = /对照|比较|对比|\bcompare\b/i;
// Normalize noun phrases before deciding intent. In “pricing page”, pricing
// qualifies the page. In “prices on the page”, prices remain the object.
const namedPage = /(?:价格|月费|报价|费用|条款|套餐|定价|报告|表格){1,3}(?:网页|页面|页)|\b(?:prices?|pricing|monthly|costs?|fees?|quotes?|terms|plans?|reports?|tables?)\s+pages?\b/gi;
const comparisonData = /价格|月费|报价|费用|条款|套餐|定价|\b(?:prices?|costs?|fees?|quotes?|terms|plans?)\b/i;
const resultNoun = /表格|清单|报告|汇总|结果|\b(?:tables?|reports?|summaries|results?)\b/i;
const display = /给我看|让我看|展示|显示|查看|\bshow\b/i;
const derivedOutput = /(?:只给我|给我|整理|生成|输出).{0,12}(?:报价|表格|清单|报告)|\b(?:only|just|prepare|return)\b.{0,32}\b(?:table|quotes?|report)\b/i;

function hasBrowserTarget(text: string): boolean {
  return page.test(text) || /<url>|浏览器|\bbrowser\b/i.test(text);
}

function requestsView(clause: string): boolean {
  // “Open in the background” describes an operation, not a request for focus.
  if (negated.test(clause)) return false;
  const target = hasBrowserTarget(clause);
  if (target && !background.test(clause) && /打开|标注|验收|\b(?:open|annotate|inspect|review)\b/i.test(clause)) return true;
  if (comparisonData.test(clause) || resultNoun.test(clause)) return false;
  if (/给我看|让我看|并排.*(?:看|对照|比较|对比)|\bside by side\b/i.test(clause)) return true;
  return target && !background.test(clause) && display.test(clause);
}

// Both the early task signal and the later managed session must agree on who owns focus.
function browserIntent(prompt: string): 'none' | 'inline' | 'show' {
  const text = prompt.replace(source, '<url>')
    .replace(/(?:管理|商家|商户|卖家|运营|店铺|网站|系统|管理员)后台|后台(?=页面|首页|(?:管理|演示|登录|设置|详情)页)|官方网站|官网/g, '<site>')
    .replace(namedPage, '<page>');
  const clauses = text.split(/[,，。！？;；!?]|\.\s+|\bbut\b/i);
  const hasSource = hasBrowserTarget(text);
  if (hasSource && clauses.some(requestsView)) return 'show';
  const comparesData = compare.test(text) && comparisonData.test(text);
  if (hasSource && (comparesData || display.test(text))) return 'inline';
  if ((hasSource || comparesData) && derivedOutput.test(text)) return 'inline';
  if (hasSource && (background.test(text) || delegated.test(text))) return 'inline';

  // A plain comparison needs a page as its object. Bare source lists stay inline.
  if (clauses.some(clause => !negated.test(clause) && compare.test(clause) && page.test(clause)
    && !/\b(?:on|from|at|across|via|using)\b.*\b(?:sites?|websites?|pages?)\b/i.test(clause))) return 'show';
  const siteTask = /(?:用|启动|通过|在|去).{0,8}(?:浏览器|网页|网站|<site>|website)|(?:调研|浏览|访问|查找|核对|修改|调整|更改).{0,60}(?:浏览器|网页|网站|<site>|website|<url>)|(?:网页|网站|<site>|website).{0,24}(?:设置|配置|报价|价格|订单|调研)/i;
  const englishSiteTask = /\b(?:research|visit|change|update|adjust|configure)\b.{0,60}(?:<url>|\b(?:websites?|sites?|admin portal)\b)|\b(?:websites?|sites?|admin portal)\b.{0,32}\bsettings\b/i;
  const operation = /下载|填(?:写|报)?.{0,8}表|查(?:看|询)?订单|\b(?:download|fill (?:in |out )?(?:the |a )?form|check (?:my )?orders?|(?:use|using|via|in) (?:the |a )?(?:neo )?(?:managed )?(?:browser|chrome))/i;
  return (hasSource && (compare.test(text) || negated.test(text))) || siteTask.test(text) || englishSiteTask.test(text) || operation.test(text)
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
