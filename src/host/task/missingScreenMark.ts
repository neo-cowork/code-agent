import type { Message, ToolResult } from '../../shared/contract';
import { TOOL_ALIASES } from '../../shared/constants/toolAliases';
import { HostReasonCode } from '../../shared/contract/permission';
import { missingScreenMarkText } from '../../shared/i18n/missingScreenMark';
import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { parseCuaToolName } from '../permissions/cuaAppTarget';
import { delegatedOriginalUserRequest, isDelegatedTaskPrompt } from '../services/commandCenter/delegationGuidance';
import type { resolveBackgroundRunTerminal } from './backgroundRunOutcome';
import { extractTaskOutcome } from './taskOutcomeMarkerStrip';

// Built-in tools that cannot press a key, click or move the pointer. Anything else may.
const noInputTools = new Set([
  'Read', 'ReadDocument', 'ListDirectory', 'Glob', 'Grep', 'Write', 'Append', 'Edit', 'DocEdit',
  'WebSearch', 'WebFetch', 'MemoryRead', 'MemoryWrite', 'AskUserQuestion',
  'read_pdf', 'read_docx', 'read_xlsx', 'read_tool_result_archive', 'declare_deliverables',
]);

type Terminal = ReturnType<typeof resolveBackgroundRunTerminal>;

// Match only the host prefix. A quoted screen label can itself contain a comma,
// quotes or a direction. Never search the label or the coordinate suffix for a target.
function readTarget(error: string) {
  const match = /^The mark was not shown\. Target(?: \(untrusted screen text\): ("(?:[^"\\]|\\.)*"), |: )(?:(in the menu bar at the top of the screen);|((?:(?:upper|lower) )?(?:left|center|right)) of the window\.)/u.exec(error);
  if (!match) return;
  const position = match[2] ? 'menu' : match[3];
  if (!match[1]) return { position };
  try {
    const name: unknown = JSON.parse(match[1]);
    if (typeof name === 'string' && !/^AX[A-Z]\w*$/.test(name) && !/[\p{C}<>]|https?:|\]\(/iu.test(name) && !coordinates.test(name)) {
      return { position, name };
    }
  } catch {
    // A malformed label is not needed to give the location.
  }
  return { position };
}

const visualCue = /标[记注出示识好上线了明定绘]|[画框圈][出上好了]|[红黄蓝绿白黑橙紫色亮小圆光]点|浮层|亮起|已框|已指|指给|高亮|圈|箭头|指[向到针示]|光标|鼠标|框出|移到|\b(?:mark(?:ed|ing|s|ers?)?|highlight\w*|circl\w*|arrow\w*|point(?:s|ers?|ing|ed)?|cursor\w*|mouse|overlay|indicator|dots?|crosshairs?|outline[ds]?|spotlight\w*)\b/iu;
const nonOverlayMark = /标记(?:(?!按钮|控件|窗口|屏幕|菜单|高亮|[红黄蓝绿白黑橙紫色亮小圆光][点圈框]|框|圈|箭|光标|鼠标)[^。！？!?\n，,]){0,24}为(?!高亮|[红黄蓝绿白黑橙紫色亮小圆光][点圈框]|框|圈|箭)|\bmark(?:ed|ing|s)?\b(?![^.!?\n]{0,40}\b(?:button|control|window|screen|menu|overlay|highlight|circle|arrow|cursor|mouse)\b)[^.!?\n,;]{0,40}\bas\s+(?:read|unread|done|complete(?:d)?|resolved|closed|open|important|starred|spam|archived|pending|reviewed|approved)\b/giu;
const click = /点击|点[了按它一下过选]|单击|双击|替你点|自己点|帮你点|\b(?:click\w*|tapped|tap)\b/iu;
const direction = /左|右|上[方边侧半]|下[方边侧半]|顶[端部]|底[端部]|中[央间]|居中|菜单栏|位于|位置|\b(?:left|right|upper|lower|top|bottom|cent(?:er|re)|middle|above|below|corner|menu bar|located|position)\b/iu;
const coordinates = /坐标|coordinates?|(?:[(（]|\[)\s*-?\d+\s*[,，]|[xy]["']?\s*[:=]\s*-?\d|\d\s*[,，×x]\s*-?(?!\d{3}(?!\d))\d/iu;
const driverTrace = /mcp__|cua-driver|point_on_screen|SCREEN_ANNOTATION_UNAVAILABLE|ToolSearch|get_window_state|list_windows|window_id|element_index|\bpid\s*[:=]?\s*\d/iu;

type PointedTarget = { position: string; name?: string };

// Mixed runs also report other work, so a sentence stays unless it is about the pointing.
// The cues below count only next to the pointed control or a screen reference. The `bare`
// patterns are complete claims ("I marked it.") that name no other object.
const screenRef = /窗口(?!期)|菜单栏|按钮|控件|屏幕|弹[窗框]|对话框|工具栏|登录入口|\b(?:button|menu bar|on[- ]screen|(?:the|this|that|your|its)\s+(?:[\w“”"'-]+\s+){0,2}(?:window|control|screen|dialog|toolbar))\b/iu;
const screenCue = /标[记注]|(?<![目指商图投招中达])标[出好](?!现)|[圈框][出好住]|[红黄蓝绿白黑橙紫]色?的?[小圆]*[点圈框]|圆[点圈]|箭头|高亮|光标|鼠标|浮层|亮起|指[向到给着]|\b(?:mark(?:ed|ers?|ing|s)?|highlight\w*|circl(?:e[ds]?|ing)|arrows?|cursor|mouse|pointers?|point(?:s|ed|ing)|overlay|crosshairs?|outlined?|spotlight\w*|dots?|ring)\b/iu;
const screenPlace = /[左右][上下方侧边]|[上下][方侧边]|[顶底][部端]|正?中央|正中|居中|菜单栏|\b(?:(?:upper|lower|top|bottom)[- ](?:left|right|cent(?:er|re))|(?:in|at|on|to|near) the (?:(?:far|very) )?(?:top|bottom|left|right|cent(?:er|re)|middle|corner)(?! of (?!the (?:window|screen|dialog)))|menu bar|above|below)\b/iu;
const screenPoint = /\b[xy]["']?\s*[:=]\s*-?\d|[(（[]\s*-?\d+(?:\.\d+)?\s*[,，](?!\d{3}[)）\]])\s*-?\d+(?:\.\d+)?\s*[)）\]]|(?:在|位于|\bat)\s*[(（[]\s*-?\d+\s*[,，]/iu;
const barePoint = /^\P{L}*(?:(?:坐标|coordinates?)(?:是|为|\s+(?:is|are))?\P{L}*)?[(（[]\s*-?\d+\s*[,，](?!\d{3}[)）\]])\s*-?\d+\s*[)）\]]\P{L}*$/iu;
const bareMark = new RegExp([
  '(?:标[记注]|高亮|[红黄蓝绿白黑橙紫]色?[点圈框])(?:标记)?(?:已经?|现在|正|仍然?|还|没有?|未能?|成功)*(?:显示|出现|可见|生效|还?在)(?:出来|在?那里|在?这里|了)*$',
  '(?:光标|鼠标|箭头|指针)(?:已经?|现在|正|就)*(?:指|停|移动?|放)?[到在向着](?:了)?(?:那里|这里|那儿|这儿|它|上面|目标|位置)?$',
  '^(?:我|Neo)?\\s*(?:已经?|刚刚?|现在|也|并)*(?:[帮为替给][你您])?(?:把(?:它|位置|目标))?(?:标[记注出好]|[圈框][出好]|高亮|指[出给])(?:出?来|好|给[你您]看|了|它|位置|那里)*$',
  "\\b(?:mark|marker|highlight|circle|arrow|ring|outline|spotlight|indicator|dot|overlay|crosshairs?)\\s+(?:(?:is|are|was|has|now|already|still)\\s+)*(?:visible|shown|showing|displayed|appeared|active|live|present|there|in place|fades|stays)(?:\\s+(?:now|there|for \\d+\\s*\\w+))*$",
  "\\b(?:cursor|mouse|pointer|arrow)\\s+(?:(?:is|has|was|now|already|points?|pointing|hovering|been|resting|sits)\\s+)+(?:(?:at|to|over|on)\\s+)?(?:there|here|it|moved|in place|the (?:spot|place|target))$",
  "^(?:(?:I|we|Neo)(?:['’]ve|\\s+ha(?:ve|s))?\\s+)?(?:(?:already|just|now|also)\\s+)*(?:marked|highlighted|circled|outlined|pointed (?:at|to)|(?:placed|put|drew|added) an? (?:\\w+ )?(?:mark|marker|highlight|circle|box|arrow|dot|ring))(?:\\s+(?:it|this|that|there|here|(?:on|around|over) it|the (?:spot|place|location|target)|for you|in \\w+))*$",
  '[替帮为代][你您]点(?:[击按它]|了?$)|(?:^|请|[你您])自己(?:去)?点(?:[击按它]|一下)',
  "\\bnothing (?:was|is|has been|will be) (?:clicked|tapped|pressed)\\b",
  "^it(?:['’]s| is| has been)(?: now| already)? (?:marked|highlighted|circled|outlined)(?: (?:for you|there|in \\w+))*$",
].join('|'), 'iu');
const clickZh = '(?:我|Neo|[你您]|自己|亲自|请|^)\\s*(?:并|也|还|刚|已经?|没有?|未|不会|需要|可以|只需|直接|然后|再|去|自己|动手|手动|[替帮为][你您])*\\s*(?:点击(?![率量数热流])|[单双]击|点)';
const clickEn = "(?:^(?:(?:I|we|Neo|you|please)\\b)?|\\b(?:I|we|Neo|you|please)\\b)\\s*(?:['’]ve\\s+)?(?:(?:have|has|did|do|will|can|should|need to|must|not|did(?:n['’]t| not)|have(?:n['’]t| not)|already|just|then|also|only|simply)\\s+)*(?:click|tap)(?:ped|ed)?\\b(?!-| (?:rate|through|count|data|volume))";
const targetClick = new RegExp(`${clickZh}|${clickEn}|(?:已经?|未|没有?)被?点击了?$|\\b(?:was|been) (?:clicked|tapped)\\b`, 'iu');
const bareClick = new RegExp(`(?:${clickZh})(?:[了过它]|一下|鼠标|任何(?:东西|地方|内容)|这里|那里)*$|(?:${clickEn})(?:\\s+(?:on|it|this|that|here|there|anything|yourself|for you))*$`, 'iu');
// Only the desktop driver's own names. Another tool, process or server may be the result.
const mixedDriverTrace = /cua-driver|point_on_screen|SCREEN_ANNOTATION_UNAVAILABLE|get_window_state|window_id|element_index/iu;

function namesTarget(part: string, name: string | undefined): boolean {
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A label is often an ordinary word. Without quotes it must not start a longer
  // phrase, such as "Sign in failures" or 登录人数.
  return new RegExp(`["“「『*\`]${escaped}["”」』*\`]|(?<![\\p{L}\\p{N}])${escaped}(?=\\s*(?:$|[\\p{P}]|在|是|位于|按钮|(?:is|in|at|on|to|button|for you)\\b))`, 'u').test(part);
}

function aboutPointing(clause: string, target: PointedTarget | undefined): boolean {
  const text = clause.replace(nonOverlayMark, '').replace(/^[\s\p{P}]+(?=[\p{L}])|[\s\p{P}]+$/gu, '');
  if (mixedDriverTrace.test(clause) || barePoint.test(clause) || bareMark.test(text) || bareClick.test(text)) return true;
  if (!screenRef.test(text) && !namesTarget(clause, target?.name)) return false;
  return screenCue.test(text) || screenPoint.test(clause) || targetClick.test(text) || (!!target && screenPlace.test(text));
}

// One sentence can report a result and the pointing ("The report is saved, and I marked
// the button."). Keep clauses that stand alone without the part being removed.
const dependentClause = /^(?:如果|要|当|所以|因此|因为|只能|只好|也[没不]|按[你您]|再|然后|以便|这样|即可|一眼|很|点|它|(?:就)?在.{0,6}$)|(?:的话|时|后|之前|[看找][到见]它?了?|[那这][里儿个])$|就(?:能|可以|行|好)|^(?:if|when|once|after|before|or|to|so|as|because|since|just|which|where|with|it|that|this|is|are|was)\b|^(?:in|at|on|under|above|below|next|near|beside)\b(?!.*\d)(?:\s+\S+){0,5}$|\byou(?:['’]ll| can| should)\b|\b(?:(?:see|find|miss) it|there|here)$/iu;

function mixedAccount(sentence: string, target: PointedTarget | undefined): string {
  const clauses = sentence.split(/(?<=[，；])|(?<=[,;])\s+(?!\d)|\s+(?=(?:and|but|then)\s)/u)
    .map(raw => ({ raw, text: raw.replace(/^\s*(?:and|but|then)\s+|^\s*(?:但是?|不过|而且|并且?|同时)|[\s，；,;：:。.!！]+[）)]?$/giu, '').trim() }));
  // A control in one clause and a direction in another can be two separate results.
  if (!clauses.some(({ text }) => aboutPointing(text, target))
    && !(aboutPointing(sentence, target) && clauses.some(({ text }) => dependentClause.test(text)))) return sentence;
  const standsAlone = ({ text }: { text: string }) => !aboutPointing(text, target) && !dependentClause.test(text)
    && (/\p{Script=Han}/u.test(text) ? text.length > 4 : text.split(/\s+/).length > 2);
  const kept = clauses.filter(standsAlone)
    .map(({ text }) => text.replace(/^[（(](?=[^（）()]*$)/u, '').replace(/^([^（(]*)[）)]$/u, '$1'));
  const isMenu = target?.position === 'menu';
  const rest = clauses.filter(clause => !standsAlone(clause)).map(({ raw }) => raw).join('').trim();
  const path = !target || isMenu ? instructionTarget(rest, isMenu) : '';
  if (!kept.length) return path;
  const han = /\p{Script=Han}/u.test(kept.join(''));
  return (/^\s+/u.exec(sentence)?.[0] ?? '') + kept.join(han ? '，' : ', ') + (han ? '。' : '.') + path;
}

// Retain a quoted menu path (or lone control description when no location was returned)
// as labels only. Never carry over the helper's assertion that anyone clicked or marked it.
function instructionTarget(sentence: string, menuOnly = false) {
  if (/(?:请?点击|打开|选择)?菜单栏|(?:please )?(?:click|open) .*\bmenu\b/iu.test(sentence)) {
    const labels = Array.from(sentence.matchAll(/[「『“"]([^」』”"\n]+)[」』”"]/gu), match => match[0]);
    if (labels.length > 1) return labels.join(' → ');
  }
  if (menuOnly) return '';
  // Keep a lone control description when the tool could not return a position.
  const target = sentence.replace(/^(?:请?点击|(?:please )?click (?:on )?)/iu, '').trim();
  if (target !== sentence && !click.test(target) && direction.test(target)
    && /窗口|按钮|控件|\b(?:window|button|control)\b/iu.test(target)) return target;
  return '';
}

function independentAccount(text: string, target: PointedTarget | undefined, mixed = false) {
  const located = !!target;
  const isMenu = target?.position === 'menu';
  return text.split('\n').map(line => line.split(/(?<=[。！？!?][）」』”"]?)(?![）」』”"])|(?<=\.[)”"]?)(?=\s)/u).map(part => {
    if (mixed) return mixedAccount(part, target);
    const description = part.replace(/指标|\bkey points\b/giu, '');
    if (driverTrace.test(part) || visualCue.test(description) || coordinates.test(part)) return '';
    if (click.test(part)) return !located || isMenu ? instructionTarget(part.trim(), isMenu) : '';
    if (located && direction.test(part)) return isMenu ? instructionTarget(part.trim(), true) : '';
    return part;
  }).join('').trim()).filter(line => !line || /[\p{L}\p{N}]/u.test(line)).join('\n').trim();
}

export function settleMissingScreenMark(terminal: Terminal, messages: readonly Message[], ui: 'zh' | 'en'): Terminal {
  if (terminal.type !== 'task_completed' && !(terminal.type === 'task_error' && !terminal.data.verdict)) return terminal;

  const calls = messages.flatMap(message => message.toolCalls ?? []);
  const points = new Set(calls.filter(call => call.name === 'point_on_screen').map(call => call.id));
  if (!points.size) return terminal;
  let last: ToolResult | undefined;
  let shown = false;
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      if (!points.has(result.toolCallId)) continue;
      last = result;
      shown ||= result.success;
    }
  }
  if (last?.success !== false || last.metadata?.code !== 'SCREEN_ANNOTATION_UNAVAILABLE') return terminal;

  let noInput = true;
  let onlyPointing = !shown;
  for (const call of calls) {
    if (points.has(call.id) || call.name === 'ToolSearch') continue;
    const desktop = parseCuaToolName(call.name);
    if (desktop && CUA_READONLY_TOOLS.has(desktop)) continue;
    onlyPointing = false;
    // A server can use any name, so "did not click" needs a known non-input tool.
    if (!noInputTools.has(TOOL_ALIASES[call.name] ?? call.name)) noInput = false;
  }

  const prompt = messages.find(message => message.role === 'user')?.content ?? '';
  const request = delegatedOriginalUserRequest(prompt) ?? (isDelegatedTaskPrompt(prompt) ? '' : prompt);
  const target = readTarget(last.error ?? '');
  const error = missingScreenMarkText(detectMessageLanguage(request) ?? ui, noInput, target?.position, target?.name);
  const final = messages.findLast(message => message.role === 'assistant' && message.content?.trim());
  const { text, outcome } = extractTaskOutcome(final?.content);
  // Prefer the terminal's verified account. Going back to the model after a
  // denial or a sensitive hand-back would discard the host's corrections.
  const priorReport = terminal.data.sensitiveStepReport;
  const denied = messages.some(message => message.toolResults?.some(result =>
    !result.success && result.metadata?.executionStarted === false && result.metadata.denialSource === 'user'
    && (result.metadata.hostReason as { code?: unknown } | undefined)?.code === HostReasonCode.PermissionDeniedByUser));
  const detail = terminal.type === 'task_completed' ? terminal.data.conclusion : terminal.data.rawDetail;
  const account = priorReport ?? (onlyPointing ? text : detail ?? (denied ? '' : text));
  const reason = outcome?.reason;
  const withoutReason = reason ? account.split('\n\n').filter(part => part !== reason).join('\n\n') : account;
  // The first paragraph of an existing hand-back is host copy, including its
  // own "Neo did not click" guarantee. Filter only the independent account.
  const [receipt, ...rest] = withoutReason.split('\n\n');
  const mixed = !onlyPointing;
  const filtered = priorReport
    ? [receipt, independentAccount(rest.join('\n\n'), target, mixed)].filter(Boolean).join('\n\n')
    : independentAccount(withoutReason, target, mixed);
  const denial = denied && terminal.type === 'task_error' && !priorReport
    ? independentAccount(terminal.data.error, target, mixed) : '';
  const parts = [denial, filtered].filter(Boolean);
  if (mixed && !priorReport && reason) {
    const independentReason = independentAccount(reason, target, true);
    if (independentReason && !parts.some(part => part.includes(independentReason))) parts.push(independentReason);
  }
  const rawDetail = parts.join('\n\n');
  return {
    type: 'task_error',
    data: {
      error, outcome: { status: 'partial' },
      ...(terminal.data.desktopVerification && { desktopVerification: terminal.data.desktopVerification }),
      ...(rawDetail && { rawDetail }),
      ...((onlyPointing || priorReport) && { sensitiveStepReport: [error, rawDetail].filter(Boolean).join('\n\n') }),
    },
  };
}
