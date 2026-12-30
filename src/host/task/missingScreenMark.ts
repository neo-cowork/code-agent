import type { Message, ToolResult } from '../../shared/contract';
import { HostReasonCode } from '../../shared/contract/permission';
import { missingScreenMarkText } from '../../shared/i18n/missingScreenMark';
import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { parseCuaToolName } from '../permissions/cuaAppTarget';
import { delegatedOriginalUserRequest, isDelegatedTaskPrompt } from '../services/commandCenter/delegationGuidance';
import type { resolveBackgroundRunTerminal } from './backgroundRunOutcome';
import { extractTaskOutcome } from './taskOutcomeMarkerStrip';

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
const click = /点击|点[了按它一下过选]|单击|双击|替你点|自己点|帮你点|\b(?:click\w*|tapped|tap)\b/iu;
const direction = /左|右|上[方边侧半]|下[方边侧半]|顶[端部]|底[端部]|中[央间]|居中|菜单栏|位于|位置|\b(?:left|right|upper|lower|top|bottom|cent(?:er|re)|middle|above|below|corner|menu bar|located|position)\b/iu;
const coordinates = /坐标|coordinates?|(?:[(（]|\[)\s*-?\d+\s*[,，]|[xy]["']?\s*[:=]\s*-?\d|\d\s*[,，×x]\s*-?(?!\d{3}(?!\d))\d/iu;
const driverTrace = /mcp__|cua-driver|point_on_screen|SCREEN_ANNOTATION_UNAVAILABLE|ToolSearch|get_window_state|list_windows|window_id|element_index|\bpid\s*[:=]?\s*\d/iu;

// With no target in the receipt, retain a quoted menu path as labels only.
// Never carry over the helper's assertion that anyone clicked or marked it.
function instructionTarget(sentence: string) {
  // Keep a lone control description when the tool could not return a position.
  const target = sentence.replace(/^(?:请?点击|(?:please )?click (?:on )?)/iu, '').trim();
  if (target !== sentence && !click.test(target) && direction.test(target)
    && /窗口|按钮|控件|\b(?:window|button|control)\b/iu.test(target)) return target;
  if (!/^(?:请点击菜单栏|(?:please )?click .*\bmenu\b)/iu.test(sentence)) return '';
  const labels = Array.from(sentence.matchAll(/[「『“"]([^」』”"\n]+)[」』”"]/gu), match => match[0]);
  return labels.length > 1 ? labels.join(' → ') : '';
}

function independentAccount(text: string, located: boolean) {
  return text.split('\n').map(line => line.split(/(?<=[。！？!?][）」』”"]?)|(?<=\.[)”"]?)(?=\s)/u).map(part => {
    const description = part.replace(/指标|\bkey points\b/giu, '');
    if (driverTrace.test(part) || visualCue.test(description) || coordinates.test(part)) return '';
    if (click.test(part)) return located ? '' : instructionTarget(part.trim());
    return located && direction.test(part) ? '' : part;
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
    if (desktop || /^(computer|computer_use|browser|browser_action|bash)$/i.test(call.name)) noInput = false;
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
  const filtered = priorReport
    ? [receipt, independentAccount(rest.join('\n\n'), !!target)].filter(Boolean).join('\n\n')
    : independentAccount(withoutReason, !!target);
  const denial = denied && terminal.type === 'task_error' && !priorReport
    ? independentAccount(terminal.data.error, !!target) : '';
  const rawDetail = [denial, filtered].filter(Boolean).join('\n\n');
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
