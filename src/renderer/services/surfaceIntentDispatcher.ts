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
const background = /后台|\bin the background\b|without opening/i;
const delegated = /委派|委托|派助手|\bdelegate\b/i;
const negated = /(?:不要|不用|无需|别|don't|do not|never|no need to)\s*(?:再|自动|auto[- ]?)?(?:打开|展示|显示|查看|并排|对照|比较|对比|标注|验收|给我看|让我看|open|show|view|compare|annotate|inspect|review)/i;
const compare = /对照|比较|对比|\bcompare\b/i;
const display = /给我看|让我看|并排看|展示|显示|查看|\b(?:show|view)\b/i;
const comparisonData = /价格|月费|报价|费用|条款|套餐|定价|\b(?:prices?|costs?|fees?|quotes?|terms|plans?)\b/i;
const derivedOutput = /(?:只给我|给我|整理|生成|输出).{0,12}(?:报价|表格|清单|报告)|\b(?:only|just|prepare|return)\b.{0,32}\b(?:table|quotes?|report)\b/i;

// Keep the object of each instruction local. A site before a verb, or in a
// trailing prepositional phrase, describes where to work, not what to show.
const instructionBoundary = /[,，。！？;；!?]|\.\s+|\b(?:but|then)\b|(?:并且|并|再|然后|\band\s+)(?=打开|比较|对照|对比|查看|展示|标注|验收|整理|生成|输出|return\b|prepare\b|compare\b|show\b|open\b|view\b)/i;
const pageObject = /(?:<page>|<url>|浏览器|\bbrowser)(?:之间)?(?:放在一起|并排|一起|给我看|让我看|看看|一下|吧|吗|呢|please|\s)*$/i;
const visualObject = /布局|排版|版式|样式|界面|外观|配色|\b(?:layouts?|appearance|designs?|styling)\b/i;

function instructionIntent(clause: string): 'view' | 'compare-pages' | 'other' {
  if (negated.test(clause)) return 'other';
  const target = hasBrowserTarget(clause);
  const passive = background.test(clause);
  if (target && !passive && /打开|标注|验收|\b(?:open|annotate|inspect|review)\b/i.test(clause)) return 'view';

  const action = compare.exec(clause) ?? display.exec(clause);
  if (!action) return 'other';
  const before = clause.slice(0, action.index).trim();
  const after = clause.slice(action.index + action[0].length).replace(/(?:给我看|让我看)$/, '').trim();
  // Chinese topicalization ("把…给我看", "…放在一起对照") puts the object first.
  const object = (after || before)
    .replace(/^[:：]\s*/, '').split(/[:：]/, 1)[0]
    .replace(/\s+\b(?:on|from|at|across|via|using|between|among|for)\b.*$/i, '')
    .replace(/\s+side by side$/i, '').trim();
  const sideBySide = /并排|\bside by side\b/i.test(clause);
  if (passive && !sideBySide) return 'other';
  // Visual attributes may be coordinated or followed by a question. Only
  // classify them inside this object, excluding derived documents.
  const report = /报告|表格|清单|结果|\b(?:reports?|tables?|summary|results?)\b/i.test(object);
  if (hasBrowserTarget(object) && visualObject.test(object) && !report) return 'view';
  if (!pageObject.test(object)) return 'other';
  if (sideBySide || /给我看|让我看/.test(clause) || !compare.test(action[0])) return 'view';
  return object.includes('<page>') ? 'compare-pages' : 'other';
}

function hasBrowserTarget(text: string): boolean {
  return /<page>|<url>|浏览器|\bbrowser\b/i.test(text);
}

// Both the early task signal and the later managed session must agree on who owns focus.
function browserIntent(prompt: string): 'none' | 'inline' | 'show' {
  const text = prompt.replace(source, '<url>')
    .replace(/(?:管理|商家|商户|卖家|运营|店铺|网站|系统|管理员)后台|后台(?=页面|首页|(?:管理|演示|登录|设置|详情)页)|官方网站|官网/g, '<site>');
  const normalized = text.replace(/<site>|网页|页面|链接|网站|主页|首页|(?:定价|价格|月费|报价|费用|条款|套餐|报告|表格|订单|详情|登录|设置|这两|那两)页(?:面)?|\b(?:pages?|links?|websites?|sites?|tabs?|admin portal)\b/gi, '<page>');
  const hasSource = hasBrowserTarget(normalized);
  if (hasSource) {
    const intents = normalized.split(instructionBoundary).map(instructionIntent);
    if (intents.includes('view')) return 'show';
    if (derivedOutput.test(text) || background.test(text) || delegated.test(text)) return 'inline';
    if (intents.includes('compare-pages')) return 'show';
    if (compare.test(text) || display.test(text) || negated.test(text)) return 'inline';
  }
  if (!hasSource && compare.test(text) && comparisonData.test(text) && derivedOutput.test(text)) return 'inline';
  const siteTask = /(?:用|启动|通过|在|去).{0,8}(?:浏览器|网页|网站|<site>|website)|(?:调研|浏览|访问|查找|核对|修改|调整|更改).{0,60}(?:浏览器|网页|网站|<site>|website|<url>)|(?:网页|网站|<site>|website).{0,24}(?:设置|配置|报价|价格|订单|调研)/i;
  const englishSiteTask = /\b(?:research|visit|change|update|adjust|configure)\b.{0,60}(?:<url>|\b(?:websites?|sites?|admin portal)\b)|\b(?:websites?|sites?|admin portal)\b.{0,32}\bsettings\b/i;
  const operation = /下载|填(?:写|报)?.{0,8}表|查(?:看|询)?订单|\b(?:download|fill (?:in |out )?(?:the |a )?form|check (?:my )?orders?|(?:use|using|via|in) (?:the |a )?(?:neo )?(?:managed )?(?:browser|chrome))/i;
  return siteTask.test(text) || englishSiteTask.test(text) || operation.test(text)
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
